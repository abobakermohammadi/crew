// SECURITY FILE. Do not edit. Records one message into the app's own cache and deletes the file as soon as it was
// read. Nothing is sent from here; `Gateway.voice` turns it into words, and the person sends them.
package com.crew.app.voice

import android.content.Context
import android.media.MediaRecorder
import android.os.Build
import java.io.File

class Recorder(private val context: Context) {
    private var recorder: MediaRecorder? = null
    private val file get() = File(context.cacheDir, "voice.m4a")

    val recording get() = recorder != null

    /** Ask for RECORD_AUDIO first. False when the microphone can't be used. */
    fun start(): Boolean {
        cancel()
        @Suppress("DEPRECATION")
        val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
        return runCatching {
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            r.setAudioEncodingBitRate(64_000)
            r.setAudioSamplingRate(44_100)
            r.setMaxDuration(120_000)
            r.setOutputFile(file.absolutePath)
            r.prepare()
            r.start()
            recorder = r
        }.onFailure { r.release(); file.delete() }.isSuccess
    }

    /** The recording, or null when there is nothing. */
    fun stop(): ByteArray? {
        val r = recorder ?: return null
        recorder = null
        val ok = runCatching { r.stop() }.isSuccess
        r.release()
        val bytes = if (ok && file.exists()) file.readBytes() else null
        file.delete()
        return bytes
    }

    fun cancel() { stop() }
}
