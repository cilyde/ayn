package com.ayn.ayn_shell

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.annotation.RequiresApi
import java.util.concurrent.atomic.AtomicBoolean

class AudioCaptureService : Service() {

    companion object {
        const val ACTION_START = "com.ayn.ayn_shell.ACTION_START"
        const val ACTION_STOP = "com.ayn.ayn_shell.ACTION_STOP"
        const val EXTRA_MODE = "mode"
        const val EXTRA_DEVICE_ID = "deviceId"
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_PROJECTION_DATA = "projectionData"
        const val EXTRA_REQUEST_ID = "requestId"

        private const val CHANNEL_ID = "ayn_audio_capture"
        private const val NOTIFICATION_ID = 4101
        private const val SAMPLE_RATE = 16000
        private const val CHUNK_BYTES = 1280 // 40 ms @ 16 kHz Int16 mono

        @Volatile
        var onPcmChunk: ((ByteArray) -> Unit)? = null

        @Volatile
        var onCaptureEvent: ((Map<String, Any?>) -> Unit)? = null

        @Volatile
        var onStartOutcome: ((Long, Boolean, String?) -> Unit)? = null

        val isPaused = AtomicBoolean(false)
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val running = AtomicBoolean(false)
    private var captureThread: Thread? = null
    private var audioRecord: AudioRecord? = null
    private var mediaProjection: MediaProjection? = null
    private var activeRequestId: Long = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null || intent.action == ACTION_STOP) {
            stopRecording()
            stopSelf()
            return START_NOT_STICKY
        }

        if (intent.action == ACTION_START) {
            stopRecording()
            isPaused.set(false)

            val mode = intent.getStringExtra(EXTRA_MODE) ?: "microphone"
            val deviceId = intent.getStringExtra(EXTRA_DEVICE_ID) ?: ""
            activeRequestId = intent.getLongExtra(EXTRA_REQUEST_ID, 0L)

            ensureNotificationChannel()
            val notification = buildNotification(mode)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val fgsType = if (mode == "device") {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                } else {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                }
                startForeground(NOTIFICATION_ID, notification, fgsType)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }

            if (mode == "device") {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    notifyStart(false, "Device audio capture requires Android 10 or newer.")
                    stopSelf()
                    return START_NOT_STICKY
                }
                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
                val projectionData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(EXTRA_PROJECTION_DATA, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(EXTRA_PROJECTION_DATA)
                }
                if (projectionData == null) {
                    notifyStart(false, "Screen audio capture permission was not granted.")
                    stopSelf()
                    return START_NOT_STICKY
                }
                startDevicePlaybackCapture(resultCode, projectionData)
            } else {
                startMicrophoneCapture(deviceId)
            }
        }
        return START_NOT_STICKY
    }

    private fun startMicrophoneCapture(deviceId: String) {
        val audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val supportsUnprocessed = audioManager.getProperty(
            AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED
        ) == "true"
        val source = if (supportsUnprocessed) {
            MediaRecorder.AudioSource.UNPROCESSED
        } else {
            MediaRecorder.AudioSource.MIC
        }

        val record = try {
            buildAudioRecord { setAudioSource(source) }
        } catch (t: Throwable) {
            notifyStart(false, "Could not open the microphone: ${t.message}")
            stopSelf()
            return
        }

        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            notifyStart(false, "The microphone could not be initialized.")
            stopSelf()
            return
        }

        if (deviceId.isNotEmpty()) {
            val targetId = deviceId.toIntOrNull()
            if (targetId != null) {
                val devices = audioManager.getDevices(AudioManager.GET_DEVICES_INPUTS)
                val match = devices.firstOrNull { it.id == targetId }
                if (match != null) {
                    record.setPreferredDevice(match)
                }
            }
        }

        beginReadLoop(record)
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun startDevicePlaybackCapture(resultCode: Int, data: Intent) {
        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection = try {
            mgr.getMediaProjection(resultCode, data)
        } catch (t: Throwable) {
            notifyStart(false, "Could not start device audio capture: ${t.message}")
            stopSelf()
            return
        }
        if (projection == null) {
            notifyStart(false, "Device audio capture was cancelled.")
            stopSelf()
            return
        }

        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                mainHandler.post {
                    if (running.get()) {
                        stopRecording()
                        onCaptureEvent?.invoke(mapOf("type" to "ended", "message" to "Device audio capture ended."))
                        stopSelf()
                    }
                }
            }
        }, mainHandler)
        mediaProjection = projection

        val captureConfig = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()

        val record = try {
            buildAudioRecord { setAudioPlaybackCaptureConfig(captureConfig) }
        } catch (t: Throwable) {
            notifyStart(false, "Device audio capture could not start: ${t.message}")
            stopRecording()
            stopSelf()
            return
        }

        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            notifyStart(false, "Device audio capture could not initialize.")
            stopRecording()
            stopSelf()
            return
        }

        beginReadLoop(record)
    }

    private fun beginReadLoop(record: AudioRecord) {
        audioRecord = record
        try {
            record.startRecording()
        } catch (t: Throwable) {
            notifyStart(false, "Audio recording failed to start: ${t.message}")
            stopRecording()
            stopSelf()
            return
        }

        running.set(true)
        notifyStart(true, null)

        captureThread = Thread({
            val chunk = ByteArray(CHUNK_BYTES)
            var offset = 0
            while (running.get()) {
                val read = record.read(chunk, offset, CHUNK_BYTES - offset)
                if (read > 0) {
                    offset += read
                    if (offset == CHUNK_BYTES) {
                        if (!isPaused.get()) {
                            val copy = chunk.copyOf()
                            mainHandler.post { onPcmChunk?.invoke(copy) }
                        }
                        offset = 0
                    }
                } else if (read < 0) {
                    break
                }
            }
        }, "ayn-audio-capture").apply { start() }
    }

    private fun buildAudioRecord(configure: AudioRecord.Builder.() -> Unit): AudioRecord {
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(CHUNK_BYTES * 4)

        return AudioRecord.Builder()
            .apply(configure)
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                    .build()
            )
            .setBufferSizeInBytes(minBuf)
            .build()
    }

    private fun notifyStart(ok: Boolean, error: String?) {
        val cb = onStartOutcome
        val reqId = activeRequestId
        if (cb != null) {
            mainHandler.post { cb(reqId, ok, error) }
        }
    }

    private fun stopRecording() {
        running.set(false)
        try {
            audioRecord?.stop()
        } catch (_: Throwable) {}
        try {
            audioRecord?.release()
        } catch (_: Throwable) {}
        audioRecord = null

        try {
            mediaProjection?.stop()
        } catch (_: Throwable) {}
        mediaProjection = null

        try {
            captureThread?.join(250)
        } catch (_: InterruptedException) {}
        captureThread = null
    }

    override fun onDestroy() {
        stopRecording()
        super.onDestroy()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (mgr.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "Ayn Audio Recognition",
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = "Active while Ayn is listening for Quran recitation"
                    setShowBadge(false)
                }
                mgr.createNotificationChannel(ch)
            }
        }
    }

    private fun buildNotification(mode: String): Notification {
        val text = if (mode == "device") "Listening to device audio" else "Listening via microphone"
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("Ayn")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .build()
    }
}
