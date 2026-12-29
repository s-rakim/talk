package io.github.srakim.fala

import android.content.Intent
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult

/**
 * Android only lets an app hear other apps after the person agrees to its
 * capture prompt. Saying no still floats the pill, listening by microphone.
 */
class HearAppsActivity : ComponentActivity() {
    private val prompt = registerForActivityResult(StartActivityForResult()) { result ->
        val start = Intent(this, PillService::class.java)
        if (result.resultCode == RESULT_OK) start.putExtra(PillService.CONSENT, result.data)
        startForegroundService(start)
        finish()
    }

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        if (saved != null) return
        val manager = getSystemService(MediaProjectionManager::class.java)
        prompt.launch(
            // Sharing a single app would leave out sound from the others.
            if (Build.VERSION.SDK_INT >= 34) manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
            else manager.createScreenCaptureIntent(),
        )
    }
}
