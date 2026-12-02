package com.orch.app.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.util.concurrent.atomic.AtomicBoolean

class VoicePromptRecorder {
    private val recording = AtomicBoolean(false)
    private var audioRecord: AudioRecord? = null
    private var worker: Thread? = null

    @SuppressLint("MissingPermission")
    fun start(onChunk: (ByteArray) -> Unit, onLimit: () -> Unit): Result<Unit> = runCatching {
        stop()
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        require(minBuf > 0) { "Microphone audio format unsupported." }
        val bufBytes = maxOf(minBuf * 2, CHUNK_BYTES * 4)
        val record = AudioRecord(
            MediaRecorder.AudioSource.MIC,
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            bufBytes
        )
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            error("Unable to initialize microphone.")
        }
        audioRecord = record
        recording.set(true)
        record.startRecording()

        val t = Thread({
            val buf = ByteArray(CHUNK_BYTES)
            var totalBytes = 0L
            while (recording.get()) {
                val n = record.read(buf, 0, buf.size)
                if (n > 0) {
                    totalBytes += n
                    onChunk(if (n == buf.size) buf.copyOf() else buf.copyOfRange(0, n))
                    if (totalBytes >= MAX_BYTES) {
                        recording.set(false)
                        onLimit()
                        break
                    }
                } else if (n < 0) {
                    break
                }
            }
        }, "orch-pcm-capture")
        worker = t
        t.start()
    }

    fun stop() {
        recording.set(false)
        val rec = audioRecord
        audioRecord = null
        if (rec != null) {
            runCatching { rec.stop() }
        }
        worker?.let { t ->
            if (t !== Thread.currentThread()) {
                runCatching { t.join(2000) }
            }
        }
        worker = null
        if (rec != null) {
            runCatching { rec.release() }
        }
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val CHUNK_BYTES = 1_600
        const val MAX_SECONDS = 60L
        const val MAX_BYTES = SAMPLE_RATE * 2L * MAX_SECONDS
    }
}
