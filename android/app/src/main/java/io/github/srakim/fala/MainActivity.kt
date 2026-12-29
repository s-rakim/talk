package io.github.srakim.fala

import android.Manifest.permission.POST_NOTIFICATIONS
import android.Manifest.permission.RECORD_AUDIO
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts.GetMultipleContents
import androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONObject
import java.io.File
import kotlin.concurrent.thread

class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private var pageReady = false
    private val shared = mutableListOf<Uri>()
    private var picking: ValueCallback<Array<Uri>>? = null
    private var afterPermissions: (() -> Unit)? = null

    private val picker = registerForActivityResult(GetMultipleContents()) { uris ->
        picking?.onReceiveValue(uris.toTypedArray())
        picking = null
    }
    private val permissions = registerForActivityResult(RequestMultiplePermissions()) {
        afterPermissions?.invoke()
        afterPermissions = null
    }
    private val overlaySettings = registerForActivityResult(StartActivityForResult()) {
        if (Settings.canDrawOverlays(this)) floatPill()
        else toast("The pill needs “Display over other apps” switched on for Fala.")
    }

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)

        web = WebView(this)
        web.setBackgroundColor(getColor(R.color.deep))
        web.addJavascriptInterface(Bridge(), "FalaNative")
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) = runOnUiThread {
                need(RECORD_AUDIO) {
                    if (has(RECORD_AUDIO)) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny()
                }
            }

            override fun onShowFileChooser(view: WebView, done: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                picking?.onReceiveValue(null)
                picking = done
                picker.launch("audio/*")
                return true
            }
        }
        setContentView(web)

        ViewCompat.setOnApplyWindowInsetsListener(web) { view, all ->
            val bars = all.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = all.getInsets(WindowInsetsCompat.Type.ime()).bottom
            view.setPadding(0, 0, 0, keyboard)
            insets = bars.top to if (keyboard > 0) 0 else bars.bottom
            applyInsets()
            all
        }
        // A swipe back closes an open sheet first, then leaves the app.
        onBackPressedDispatcher.addCallback(this) {
            web.evaluateJavascript("(() => { const d = [...document.querySelectorAll('dialog[open]')].pop(); d?.close(); return !!d })()") {
                if (it != "true") moveTaskToBack(true)
            }
        }
        web.showPacked("index.html")
        receive(intent)
    }

    private var insets = 0 to 0

    private fun applyInsets() {
        val d = resources.displayMetrics.density
        web.evaluateJavascript(
            "document.documentElement.style.setProperty('--inset-top','${insets.first / d}px');" +
                "document.documentElement.style.setProperty('--inset-bottom','${insets.second / d}px');" +
                "dispatchEvent(new Event('resize'))",
            null,
        )
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receive(intent)
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    /** Voice notes sent here from another app's share sheet. */
    private fun receive(intent: Intent) {
        when (intent.action) {
            Intent.ACTION_SEND ->
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(shared::add)
            Intent.ACTION_SEND_MULTIPLE ->
                IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(shared::addAll)
            else -> return
        }
        intent.action = null
        passOnShared()
    }

    private fun passOnShared() {
        if (!pageReady) return
        val uris = shared.toList()
        shared.clear()
        for (uri in uris) thread {
            val note = runCatching {
                val bytes = contentResolver.openInputStream(uri)!!.use { it.readBytes() }
                Triple(nameOf(uri), contentResolver.getType(uri) ?: "audio/ogg", Base64.encodeToString(bytes, Base64.NO_WRAP))
            }.getOrNull()
            runOnUiThread {
                if (note == null) toast("That note couldn’t be opened. Try sharing it again.")
                else run("falaShared(${quote(note.first)}, ${quote(note.second)}, ${quote(note.third)})")
            }
        }
    }

    private fun nameOf(uri: Uri): String =
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        } ?: "note.ogg"

    private fun has(permission: String) = checkSelfPermission(permission) == PERMISSION_GRANTED

    private fun need(vararg wanted: String, then: () -> Unit) {
        val missing = wanted.filterNot(::has)
        if (missing.isEmpty()) return then()
        afterPermissions = then
        permissions.launch(missing.toTypedArray())
    }

    private fun floatPill() {
        if (!Settings.canDrawOverlays(this)) {
            overlaySettings.launch(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
            return
        }
        val wanted = mutableListOf(RECORD_AUDIO)
        if (Build.VERSION.SDK_INT >= 33) wanted += POST_NOTIFICATIONS
        need(*wanted.toTypedArray()) {
            if (has(RECORD_AUDIO)) startActivity(Intent(this, HearAppsActivity::class.java))
            else toast("The pill needs the microphone permission to hear anything.")
        }
    }

    private fun run(js: String) = web.evaluateJavascript(js, null)
    private fun quote(text: String) = JSONObject.quote(text)
    private fun toast(text: String) = run("falaToast(${quote(text)})")

    private inner class Bridge {
        @JavascriptInterface
        fun ready() = runOnUiThread {
            pageReady = true
            applyInsets()
            passOnShared()
        }

        /** Keeps the clock and battery readable when the app's look differs from the phone's. */
        @JavascriptInterface
        fun look(look: String, dark: Boolean) = runOnUiThread {
            WindowCompat.getInsetsController(window, web).run {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
        }

        @JavascriptInterface
        fun copy(text: String) = runOnUiThread {
            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Fala", text))
        }

        @JavascriptInterface
        fun share(name: String, data: String) {
            val dir = File(cacheDir, "voice").apply { deleteRecursively(); mkdirs() }
            val file = File(dir, File(name).name).apply { writeBytes(Base64.decode(data, Base64.NO_WRAP)) }
            val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", file)
            val send = Intent(Intent.ACTION_SEND)
                .setType("audio/mpeg")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            send.clipData = ClipData.newRawUri(name, uri)
            runOnUiThread { startActivity(Intent.createChooser(send, null)) }
        }

        @JavascriptInterface
        fun floatPill() = runOnUiThread { this@MainActivity.floatPill() }
    }
}
