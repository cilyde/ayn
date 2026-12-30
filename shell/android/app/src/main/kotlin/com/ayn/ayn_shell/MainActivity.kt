package com.ayn.ayn_shell

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {

    companion object {
        private const val REQ_RECORD_AUDIO = 4201
        private const val REQ_MEDIA_PROJECTION = 4202
    }

    private var pcmSink: EventChannel.EventSink? = null
    private var eventSink: EventChannel.EventSink? = null
    private var pendingResult: MethodChannel.Result? = null
    private var pendingRequestId: Long = 0L
    private var nextRequestId: Long = 0L
    private var pendingMode: String = "microphone"
    private var pendingDeviceId: String = ""

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)

        EventChannel(flutterEngine.dartExecutor.binaryMessenger, "com.ayn.audio/pcm")
            .setStreamHandler(object : EventChannel.StreamHandler {
                override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                    pcmSink = events
                    AudioCaptureService.onPcmChunk = { chunk -> pcmSink?.success(chunk) }
                }

                override fun onCancel(arguments: Any?) {
                    pcmSink = null
                    AudioCaptureService.onPcmChunk = null
                }
            })

        EventChannel(flutterEngine.dartExecutor.binaryMessenger, "com.ayn.audio/events")
            .setStreamHandler(object : EventChannel.StreamHandler {
                override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
                    eventSink = events
                    AudioCaptureService.onCaptureEvent = { payload -> eventSink?.success(payload) }
                }

                override fun onCancel(arguments: Any?) {
                    eventSink = null
                    AudioCaptureService.onCaptureEvent = null
                }
            })

        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "com.ayn.audio/capture")
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "startCapture" -> {
                        val mode = call.argument<String>("mode") ?: "microphone"
                        val deviceId = call.argument<String>("deviceId") ?: ""
                        handleStartCapture(mode, deviceId, result)
                    }
                    "stopCapture" -> {
                        stopService(Intent(this, AudioCaptureService::class.java))
                        result.success(null)
                    }
                    "pauseCapture" -> {
                        AudioCaptureService.isPaused.set(true)
                        result.success(null)
                    }
                    "resumeCapture" -> {
                        AudioCaptureService.isPaused.set(false)
                        result.success(null)
                    }
                    "listDevices" -> result.success(listInputDevices())
                    else -> result.notImplemented()
                }
            }
    }

    private fun handleStartCapture(mode: String, deviceId: String, result: MethodChannel.Result) {
        pendingResult?.let {
            it.success(mapOf("ok" to false, "error" to "Another capture request replaced this one."))
        }
        val reqId = ++nextRequestId
        pendingRequestId = reqId
        pendingResult = result
        pendingMode = mode
        pendingDeviceId = deviceId

        if (mode == "device") {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                finishPending(false, "Device audio capture requires Android 10 or newer.")
                return
            }
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            @Suppress("DEPRECATION")
            startActivityForResult(mgr.createScreenCaptureIntent(), REQ_MEDIA_PROJECTION)
            return
        }

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED
        ) {
            launchService(mode, deviceId, 0, null)
        } else {
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.RECORD_AUDIO),
                REQ_RECORD_AUDIO
            )
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_RECORD_AUDIO) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            if (granted) {
                launchService(pendingMode, pendingDeviceId, 0, null)
            } else {
                finishPending(false, "Microphone access was denied. Enable it in Android Settings.")
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_MEDIA_PROJECTION) {
            if (resultCode == Activity.RESULT_OK && data != null) {
                launchService("device", pendingDeviceId, resultCode, data)
            } else {
                finishPending(false, "Device audio capture permission was cancelled.")
            }
        }
    }

    private fun launchService(mode: String, deviceId: String, resultCode: Int, data: Intent?) {
        val reqId = pendingRequestId
        AudioCaptureService.onStartOutcome = { outcomeReqId, ok, err ->
            if (outcomeReqId == pendingRequestId) {
                finishPending(ok, err)
            }
        }
        val intent = Intent(this, AudioCaptureService::class.java).apply {
            action = AudioCaptureService.ACTION_START
            putExtra(AudioCaptureService.EXTRA_REQUEST_ID, reqId)
            putExtra(AudioCaptureService.EXTRA_MODE, mode)
            putExtra(AudioCaptureService.EXTRA_DEVICE_ID, deviceId)
            putExtra(AudioCaptureService.EXTRA_RESULT_CODE, resultCode)
            if (data != null) putExtra(AudioCaptureService.EXTRA_PROJECTION_DATA, data)
        }
        ContextCompat.startForegroundService(this, intent)
    }

    private fun finishPending(ok: Boolean, error: String?) {
        val res = pendingResult ?: return
        pendingResult = null
        AudioCaptureService.onStartOutcome = null
        if (ok) {
            res.success(mapOf("ok" to true, "sampleRate" to 16000))
        } else {
            res.success(mapOf("ok" to false, "error" to (error ?: "Audio capture could not start.")))
        }
    }

    private fun listInputDevices(): List<Map<String, String>> {
        val mgr = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val inputs = mgr.getDevices(AudioManager.GET_DEVICES_INPUTS)
        return inputs.map { info ->
            val label = info.productName?.toString()?.takeIf { it.isNotBlank() } ?: "Microphone ${info.id}"
            mapOf("id" to info.id.toString(), "label" to label)
        }
    }
}
