package io.github.srakim.fala

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioManager.STREAM_ALARM
import android.media.AudioManager.STREAM_MUSIC
import android.media.AudioTrack
import android.util.Log
import java.util.concurrent.Executors
import kotlin.math.pow

/**
 * Gives Fala the speaker to itself. Other apps are muted but can still be
 * heard by [Ears], and Fala talks on the alarm channel, which has a volume of
 * its own.
 */
class Speaker(private val context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    // On disk, so the volume comes back even if the app is killed while holding it.
    private val saved = context.getSharedPreferences("speaker", Context.MODE_PRIVATE)
    private val line = Executors.newSingleThreadExecutor()
    @Volatile private var track: AudioTrack? = null

    /** False when it isn't possible, and then nothing has been changed. */
    fun take(): Boolean {
        val out = output()
        // Bluetooth headphones have one volume for everything, so muting would silence Fala too.
        if (out == null || out.type in BLUETOOTH || audio.isVolumeFixed) return false
        if (track != null) return true
        giveBack()
        val before = audio.getStreamVolume(STREAM_MUSIC)
        val gain = matching(before, out)
        return runCatching {
            saved.edit().putInt(VOLUME, before).commit()
            audio.setStreamVolume(STREAM_MUSIC, 0, 0)
            track = open(out, gain)
        }.onFailure {
            Log.w(PillService.TAG, "Couldn't take the speaker", it)
            giveBack()
        }.isSuccess
    }

    fun giveBack() {
        hush()
        track?.release()
        track = null
        val before = saved.getInt(VOLUME, -1)
        if (before < 0) return
        // If it isn't zero any more, someone pressed the volume keys, and that wins.
        if (audio.getStreamVolume(STREAM_MUSIC) == 0) runCatching { audio.setStreamVolume(STREAM_MUSIC, before, 0) }
        saved.edit().remove(VOLUME).apply()
    }

    /** Queues 24 kHz mono speech. */
    fun say(pcm: ByteArray) {
        line.execute { track?.runCatching { write(pcm, 0, pcm.size) } }
    }

    fun hush() {
        track?.runCatching {
            pause()
            flush()
            play()
        }
    }

    private fun open(out: AudioDeviceInfo, gain: Float) = AudioTrack.Builder()
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build(),
        )
        .setAudioFormat(
            AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                .build(),
        )
        .setBufferSizeInBytes(RATE / 2)
        .setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
        .build()
        .apply {
            // Alarms ring out of headphones and speaker together unless told otherwise.
            preferredDevice = out
            setVolume(gain)
            play()
        }

    /** As loud on the alarm channel as media was, but never inaudible. */
    @SuppressLint("WrongConstant") // it wants an output device, and these all are
    private fun matching(before: Int, out: AudioDeviceInfo): Float {
        val index = before.coerceAtLeast(audio.getStreamMaxVolume(STREAM_MUSIC) / 3)
        val media = audio.getStreamVolumeDb(STREAM_MUSIC, index, out.type)
        val alarm = audio.getStreamVolumeDb(STREAM_ALARM, audio.getStreamVolume(STREAM_ALARM), out.type)
        return 10f.pow((media - alarm) / 20).takeIf { it.isFinite() }?.coerceIn(0.05f, 1f) ?: 1f
    }

    private fun output(): AudioDeviceInfo? {
        val all = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        return all.firstOrNull { it.type in BLUETOOTH }
            ?: all.firstOrNull { it.type in WIRED }
            ?: all.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
    }

    private companion object {
        const val VOLUME = "music"
        const val RATE = 24000
        val WIRED = setOf(
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE,
        )
        @SuppressLint("InlinedApi") // newer types simply never turn up on older phones
        val BLUETOOTH = setOf(
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET,
            AudioDeviceInfo.TYPE_BLE_SPEAKER, AudioDeviceInfo.TYPE_BLE_BROADCAST,
        )
    }
}
