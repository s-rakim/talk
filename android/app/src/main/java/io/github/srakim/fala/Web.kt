package io.github.srakim.fala

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.util.Base64
import android.util.Log
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import java.io.File

private const val HOST = "appassets.androidplatform.net"

/**
 * Loads a page packed inside the app. Links that lead anywhere else open in the browser.
 * [onLost] runs if Android kills the page to free memory. Unhandled, that would take the app with it.
 */
@SuppressLint("SetJavaScriptEnabled")
fun WebView.showPacked(page: String, onLost: () -> Unit) {
    val assets = WebViewAssetLoader.Builder()
        .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(context))
        .build()
    settings.javaScriptEnabled = true
    settings.domStorageEnabled = true
    settings.mediaPlaybackRequiresUserGesture = false
    settings.textZoom = 100
    webViewClient = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            assets.shouldInterceptRequest(request.url)

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.host == HOST) return false
            view.context.browse(Intent(Intent.ACTION_VIEW, request.url))
            return true
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            Log.w(PillService.TAG, "Lost $page, crashed: ${detail.didCrash()}")
            onLost()
            return true
        }
    }
    loadUrl("https://$HOST/$page")
}

fun Context.browse(intent: Intent) {
    runCatching { startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

/** Opens the share sheet with a finished voice note, for WhatsApp or anything else. */
fun Context.shareVoice(name: String, data: String) {
    val dir = File(cacheDir, "voice").apply { deleteRecursively(); mkdirs() }
    val file = File(dir, File(name).name).apply { writeBytes(Base64.decode(data, Base64.NO_WRAP)) }
    val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
    val send = Intent(Intent.ACTION_SEND)
        .setType("audio/mpeg")
        .putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    send.clipData = ClipData.newRawUri(name, uri)
    browse(Intent.createChooser(send, null))
}
