package com.orch.app.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.runCatchingSuspend
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean

class VoicePromptRecorder {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lifecycleMutex = Mutex()
    private val stateMutex = Mutex()
    private val recording = AtomicBoolean(false)
    private var audioRecord: AudioRecord? = null
    private var captureJob: Job? = null
    @Volatile
    private var closed = false

    @SuppressLint("MissingPermission")
    suspend fun start(
        onChunk: (ByteArray) -> Unit,
        onLimit: () -> Unit,
        onError: (String) -> Unit
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatchingSuspend {
            lifecycleMutex.withLock {
                stopAndRelease()
                if (closed) error("Microphone recorder has been closed.")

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

                stateMutex.withLock {
                    audioRecord = record
                    recording.set(true)
                    captureJob = scope.launch {
                        val buf = ByteArray(CHUNK_BYTES)
                        var totalBytes = 0L
                        try {
                            while (isActive && recording.get()) {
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
                                    OrchSentry.captureMessage(
                                        message = "AudioRecord read failed with code $n",
                                        area = "voice",
                                        action = "audio_read_error",
                                        extras = mapOf("code" to n)
                                    )
                                    if (recording.compareAndSet(true, false)) {
                                        onError("Microphone recording was interrupted.")
                                    }
                                    break
                                }
                            }
                        } catch (ce: CancellationException) {
                            throw ce
                        } finally {
                            runCatching { record.stop() }
                            runCatching { record.release() }
                        }
                    }
                }
            }
        }.onFailure { err ->
            OrchSentry.captureError(err, area = "voice", action = "recorder_start")
        }
    }

    fun stop() {
        recording.set(false)
        scope.launch {
            lifecycleMutex.withLock {
                stopAndRelease()
            }
        }
    }

    private suspend fun stopAndRelease() {
        val jobToJoin: Job?
        val recToStop: AudioRecord?
        stateMutex.withLock {
            recording.set(false)
            jobToJoin = captureJob
            recToStop = audioRecord
            captureJob = null
            audioRecord = null
        }
        recToStop?.let { runCatching { it.stop() } }
        jobToJoin?.cancel()
        jobToJoin?.join()
    }

    fun shutdown() {
        closed = true
        recording.set(false)
        scope.launch {
            lifecycleMutex.withLock {
                stopAndRelease()
            }
            scope.cancel()
        }
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val CHUNK_BYTES = 1_600
        const val MAX_SECONDS = 60L
        const val MAX_BYTES = SAMPLE_RATE * 2L * MAX_SECONDS
    }
}
