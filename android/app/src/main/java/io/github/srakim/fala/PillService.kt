package io.github.srakim.fala

import android.Manifest.permission.RECORD_AUDIO
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager.PERMISSION_GRANTED
import android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
import android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
import android.content.res.Configuration
import android.media.AudioManager
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import androidx.core.content.IntentCompat
import org.json.JSONObject

/** Keeps the pill on screen and feeds it sound while other apps are in front. */
class PillService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var pill: PillWindow? = null
    private var projection: MediaProjection? = null
    // Other apps and the microphone are recorded side by side.
    private val system = ears("system")
    private val mic = ears("mic")

    private fun ears(name: String) = Ears { slice ->
        val data = Base64.encodeToString(slice, Base64.NO_WRAP)
        main.post { pill?.run("falaPcm('$name','$data')") }
    }

    private val speaker by lazy { Speaker(this) }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, id: Int): Int {
        if (intent?.action == CLOSE) {
            stopSelf()
            return START_NOT_STICKY
        }
        val consent = intent?.let { IntentCompat.getParcelableExtra(it, CONSENT, Intent::class.java) }
        val canRecord = checkSelfPermission(RECORD_AUDIO) == PERMISSION_GRANTED
        var types = if (canRecord) FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        if (consent != null || projection != null) types = types or FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        try {
            if (Build.VERSION.SDK_INT >= 30) startForeground(1, notice(), types)
            else startForeground(1, notice(), types and FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } catch (err: RuntimeException) {
            Log.w(TAG, "Couldn't start", err)
            stopSelf()
            return START_NOT_STICKY
        }

        if (consent != null) hearApps(consent)
        val open = pill
        if (open == null) floatPill()
        else if (consent != null) open.run("falaHearsApps()")
        return START_NOT_STICKY
    }

    private fun floatPill() {
        pill = PillWindow(this, Bridge()) {
            system.close()
            mic.close()
            speaker.giveBack()
            pill?.close()
            floatPill()
        }
    }

    private fun hearApps(consent: Intent) {
        projection?.stop()
        projection = getSystemService(MediaProjectionManager::class.java)
            .getMediaProjection(android.app.Activity.RESULT_OK, consent)
            ?.also { fresh ->
                fresh.registerCallback(object : MediaProjection.Callback() {
                    override fun onStop() {
                        if (projection !== fresh) return
                        projection = null
                        system.close()
                        pill?.run("falaStopped('Android stopped sharing sound from your apps.')")
                    }
                }, main)
            }
    }

    override fun onCreate() {
        super.onCreate()
        running = true
    }

    override fun onConfigurationChanged(config: Configuration) {
        super.onConfigurationChanged(config)
        pill?.keepOnScreen()
    }

    override fun onDestroy() {
        running = false
        system.close()
        mic.close()
        speaker.giveBack()
        pill?.close()
        pill = null
        projection?.also { projection = null }?.stop()
        super.onDestroy()
    }

    private fun notice(): Notification {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel("pill", "Floating pill", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val close = PendingIntent.getService(this, 1, Intent(this, PillService::class.java).setAction(CLOSE), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, "pill")
            .setSmallIcon(R.drawable.ic_pill)
            .setContentTitle("Fala is floating")
            .setContentText("Tap Start on the pill, then play a voice note.")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Close pill", close).build())
            .build()
    }

    /** What the pill's page can ask for. Calls arrive on a background thread. */
    inner class Bridge {
        @JavascriptInterface
        fun canHearApps() = projection != null

        @JavascriptInterface
        fun blurs() = PillWindow.canBlur(this@PillService)

        /** The page's size, and where its two pieces of glass are. */
        @JavascriptInterface
        fun shape(json: String) {
            main.post { pill?.shape(JSONObject(json)) }
        }

        @JavascriptInterface
        fun where() = pill?.where() ?: "right high"

        /** Mutes other apps and gives Fala the speaker, or puts things back. */
        @JavascriptInterface
        fun takeSpeaker(take: Boolean): Boolean {
            if (take) return speaker.take()
            speaker.giveBack()
            return false
        }

        @JavascriptInterface
        fun say(data: String) = speaker.say(Base64.decode(data, Base64.NO_WRAP))

        @JavascriptInterface
        fun hushVoice() = speaker.hush()

        /** Whether any app is playing something, even one that won't let itself be heard. */
        @JavascriptInterface
        fun playing() = getSystemService(AudioManager::class.java).isMusicActive

        @JavascriptInterface
        fun share(name: String, data: String) = shareVoice(name, data)

        @JavascriptInterface
        fun listen(from: String) {
            main.post {
                runCatching {
                    if (from == "mic") mic.open(null) else system.open(checkNotNull(projection))
                }.onFailure {
                    Log.w(TAG, "Couldn't listen", it)
                    pill?.run("falaStopped(${JSONObject.quote("Fala couldn’t start listening. Close other apps that record and try again.")})")
                }
            }
        }

        @JavascriptInterface
        fun hush(from: String) {
            main.post { (if (from == "mic") mic else system).close() }
        }

        @JavascriptInterface
        fun askForApps() = browse(Intent(this@PillService, HearAppsActivity::class.java))

        @JavascriptInterface
        fun openApp() = browse(Intent(this@PillService, MainActivity::class.java))

        @JavascriptInterface
        fun close() {
            main.post { stopSelf() }
        }
    }

    companion object {
        @Volatile var running = false
            private set
        const val CONSENT = "consent"
        const val CLOSE = "close"
        const val TAG = "Fala"
    }
}
