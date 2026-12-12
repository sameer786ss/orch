package com.orch.app.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import com.orch.app.protocol.runCatchingSuspend
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean

class VoicePromptRecorder {
    private val lock = Any()
    private val recording = AtomicBoolean(false)
    private val releaseExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "orch-pcm-release").apply { isDaemon = true }
    }
    private var audioRecord: AudioRecord? = null
    private var worker: Thread? = null
    private var pendingRelease: Future<*>? = null
    private var shutdownFlag = false

    @SuppressLint("MissingPermission")
    suspend fun start(
        onChunk: (ByteArray) -> Unit,
        onLimit: () -> Unit,
        onError: (String) -> Unit
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatchingSuspend {
            stop()
            val prior = synchronized(lock) { pendingRelease }
            if (prior != null) {
                runCatching { prior.get() }
            }
            if (synchronized(lock) { shutdownFlag }) {
                error("Microphone recorder has been closed.")
            }

            val minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            require(minBuf > 0) { "Microphone audio format unsupported." }
            val bufBytes = maxOf(minBuf * 2, CHUNK_BYTES * 4)
            val format = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                .build()
            val record = AudioRecord.Builder()
                .setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
                .setAudioFormat(format)
                .setBufferSizeInBytes(bufBytes)
                .build()
            if (record.state != AudioRecord.STATE_INITIALIZED) {
                record.release()
                error("Unable to initialize microphone.")
            }

            try {
                record.startRecording()
            } catch (failure: Throwable) {
                runCatching { record.release() }
                throw failure
            }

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
                        if (recording.compareAndSet(true, false)) {
                            onError("Microphone recording was interrupted.")
                        }
                        break
                    }
                }
            }, "orch-pcm-capture")

            val started = synchronized(lock) {
                if (shutdownFlag) {
                    false
                } else {
                    audioRecord = record
                    worker = t
                    recording.set(true)
                    true
                }
            }
            if (!started) {
                runCatching { record.stop() }
                runCatching { record.release() }
                error("Microphone recorder has been closed.")
            }
            t.start()
        }
    }

    fun stop() {
        val rec: AudioRecord?
        val t: Thread?
        synchronized(lock) {
            recording.set(false)
            rec = audioRecord
            t = worker
            audioRecord = null
            worker = null
            if (rec == null && t == null) return
            if (!releaseExecutor.isShutdown) {
                pendingRelease = releaseExecutor.submit {
                    releaseResources(rec, t)
                }
            } else {
                releaseResources(rec, t)
            }
        }
    }

    fun shutdown() {
        synchronized(lock) {
            shutdownFlag = true
        }
        stop()
        releaseExecutor.shutdown()
    }

    private fun releaseResources(rec: AudioRecord?, t: Thread?) {
        if (rec != null) {
            runCatching { rec.stop() }
        }
        if (t != null && t !== Thread.currentThread()) {
            runCatching { t.join(2000) }
        }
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
