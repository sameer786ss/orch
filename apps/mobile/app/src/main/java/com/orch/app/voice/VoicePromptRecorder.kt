package com.orch.app.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import io.sentry.Sentry
import io.sentry.SentryLevel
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
import java.util.concurrent.atomic.AtomicLong

class VoicePromptRecorder {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lifecycleMutex = Mutex()
    private val stateMutex = Mutex()
    private val recording = AtomicBoolean(false)
    private val sessionGen = AtomicLong(0L)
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
        val myGen = sessionGen.incrementAndGet()
        runCatchingSuspend {
            lifecycleMutex.withLock {
                stopAndRelease()
                if (closed) error("Microphone recorder has been closed.")
                if (sessionGen.get() != myGen) return@withLock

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
                    if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                        error("Microphone is unavailable.")
                    }
                    stateMutex.withLock {
                        if (closed || sessionGen.get() != myGen) {
                            runCatching { record.stop() }
                            runCatching { record.release() }
                            return@withLock
                        }
                        audioRecord = record
                        recording.set(true)
                        captureJob = scope.launch {
                            val buf = ByteArray(CHUNK_BYTES)
                            var totalBytes = 0L
                            try {
                                while (isActive && recording.get() && sessionGen.get() == myGen) {
                                    val n = record.read(buf, 0, buf.size)
                                    if (!recording.get() || sessionGen.get() != myGen) break
                                    if (n > 0) {
                                        val remaining = (MAX_BYTES - totalBytes).coerceAtLeast(0L).toInt()
                                        val emitLen = minOf(n, remaining)
                                        if (emitLen > 0) {
                                            totalBytes += emitLen
                                            onChunk(if (emitLen == buf.size) buf.copyOf() else buf.copyOfRange(0, emitLen))
                                        }
                                        if (totalBytes >= MAX_BYTES) {
                                            if (recording.compareAndSet(true, false)) {
                                                onLimit()
                                            }
                                            break
                                        }
                                    } else if (n < 0) {
                                        Sentry.captureMessage("AudioRecord read failed with code $n") { scope ->
                                            scope.level = SentryLevel.WARNING
                                            scope.setTag("orch.area", "voice")
                                            scope.setTag("orch.action", "audio_read_error")
                                            scope.setExtra("code", n.toString())
                                        }
                                        if (recording.compareAndSet(true, false)) {
                                            onError("Microphone recording was interrupted.")
                                        }
                                        break
                                    }
                                }
                            } catch (ce: CancellationException) {
                                throw ce
                            } catch (t: Throwable) {
                                Sentry.captureException(t) { scope ->
                                    scope.setTag("orch.area", "voice")
                                    scope.setTag("orch.action", "capture_loop")
                                }
                                if (recording.compareAndSet(true, false)) {
                                    runCatching { onError("Microphone recording was interrupted.") }
                                }
                            } finally {
                                runCatching { record.stop() }
                                runCatching { record.release() }
                                kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
                                    stateMutex.withLock {
                                        if (audioRecord === record) {
                                            audioRecord = null
                                            captureJob = null
                                        }
                                    }
                                }
                            }
                        }
                    }
                } catch (failure: Throwable) {
                    val ownsRecord = stateMutex.withLock {
                        if (audioRecord === record) {
                            audioRecord = null
                            captureJob = null
                            false
                        } else {
                            true
                        }
                    }
                    if (ownsRecord) {
                        runCatching { record.stop() }
                        runCatching { record.release() }
                    }
                    throw failure
                }
            }
        }.onFailure { err ->
            Sentry.captureException(err) { scope ->
                scope.setTag("orch.area", "voice")
                scope.setTag("orch.action", "recorder_start")
            }
        }
    }

    fun stop() {
        val targetGen = sessionGen.incrementAndGet()
        recording.set(false)
        scope.launch {
            lifecycleMutex.withLock {
                if (sessionGen.get() == targetGen) {
                    stopAndRelease()
                }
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
        jobToJoin?.cancel()
        // Stop native AudioRecord before joining so a blocking read() wakes immediately.
        recToStop?.let {
            runCatching { it.stop() }
        }
        if (jobToJoin == null) {
            recToStop?.let {
                runCatching { it.release() }
            }
        } else {
            jobToJoin.join()
        }
    }

    fun shutdown() {
        closed = true
        sessionGen.incrementAndGet()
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
