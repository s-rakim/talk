package io.github.srakim.fala

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.os.Process
import kotlin.concurrent.thread

/** Records 16 kHz mono sound, either from other apps or from the microphone, in 40 ms slices. */
class Ears(private val onSlice: (ByteArray) -> Unit) {
    @Volatile private var record: AudioRecord? = null

    @SuppressLint("MissingPermission")
    fun open(projection: MediaProjection?) {
        close()
        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(16000)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
            .build()
        val builder = AudioRecord.Builder().setAudioFormat(format).setBufferSizeInBytes(SLICE * 8)
        if (projection == null) {
            builder.setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
        } else {
            builder.setAudioPlaybackCaptureConfig(
                AudioPlaybackCaptureConfiguration.Builder(projection)
                    .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                    .addMatchingUsage(AudioAttributes.USAGE_GAME)
                    .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                    .excludeUid(Process.myUid()) // so it never translates its own voice
                    .build(),
            )
        }
        val mine = builder.build()
        check(mine.state == AudioRecord.STATE_INITIALIZED) { "The microphone is busy." }
        mine.startRecording()
        record = mine
        thread(name = "ears") {
            val slice = ByteArray(SLICE)
            var fill = 0
            while (record === mine) {
                val n = mine.read(slice, fill, SLICE - fill)
                if (n < 0) break
                fill += n
                if (fill == SLICE) {
                    onSlice(slice.copyOf())
                    fill = 0
                }
            }
            mine.release()
        }
    }

    fun close() {
        val old = record ?: return
        record = null
        runCatching { old.stop() }
    }

    private companion object {
        const val SLICE = 1280
    }
}
