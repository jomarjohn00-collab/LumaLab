package com.lumalab.studio

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.Base64
import android.webkit.WebView
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.view.WindowManager
import android.provider.Settings
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import androidx.core.content.FileProvider
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest

/**
 * LumaAudio — native audio helpers for the LumaLab web studio.
 *  - listInputs(): every audio input from AudioManager.getDevices(GET_DEVICES_INPUTS), USB devices flagged,
 *    with supported sample rates / channel counts (USB mics via USB-C or OTG show up here).
 *  - "inputsChanged" event on connect / disconnect (AudioDeviceCallback).
 *  - checkMicrophone() / requestMicrophone(): RECORD_AUDIO runtime permission, with a native explanation dialog
 *    when Android says a rationale should be shown. openAppSettings() for permanently denied permission.
 *  - getAudioInfo(): native output sample rate / buffer size and low-latency / pro-audio feature flags.
 * Recording itself runs in the WebView (getUserMedia + AudioWorklet) so web and Android share one engine.
 */
@CapacitorPlugin(
    name = "LumaAudio",
    permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")]
)
class LumaAudioPlugin : Plugin() {
    companion object {
        /** 1.8.3: app salt for the hashed device id (keep in sync with DEVICE_SALT in src/js/model/moderation-rules.js) */
        const val DEVICE_SALT = "lumalab.device.v1"
    }
    private var audioManager: AudioManager? = null

    private val deviceCallback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) = emitChange("added", addedDevices)
        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) = emitChange("removed", removedDevices)
    }

    override fun load() {
        audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        audioManager?.registerAudioDeviceCallback(deviceCallback, Handler(Looper.getMainLooper()))
    }

    override fun handleOnDestroy() {
        audioManager?.unregisterAudioDeviceCallback(deviceCallback)
        super.handleOnDestroy()
    }

    private fun emitChange(event: String, devices: Array<out AudioDeviceInfo>) {
        // 1.6.7: Bluetooth outputs/inputs coming and going -> "routeChanged" so the web layer can fade and re-check
        if (devices.any { AudioTypes.isBluetooth(it.type) }) {
            val r = JSObject(); r.put("event", event); r.put("bluetoothOutput", audioManager?.let { bluetoothOut(it) } ?: false)
            notifyListeners("routeChanged", r)
        }
        val inputs = devices.filter { it.isSource }
        if (inputs.isEmpty()) return
        val arr = JSArray()
        inputs.forEach { arr.put(deviceJson(it)) }
        val data = JSObject()
        data.put("event", event)
        data.put("devices", arr)
        notifyListeners("inputsChanged", data)
    }

    private fun deviceJson(d: AudioDeviceInfo): JSObject {
        val o = JSObject()
        o.put("id", d.id)
        o.put("name", d.productName.toString().ifBlank { AudioTypes.typeName(d.type) })
        o.put("type", d.type)
        o.put("typeName", AudioTypes.typeName(d.type))
        o.put("isUsb", AudioTypes.isUsb(d.type))
        o.put("isBuiltIn", d.type == AudioDeviceInfo.TYPE_BUILTIN_MIC)
        o.put("isBluetooth", AudioTypes.isBluetooth(d.type))
        val rates = JSArray(); d.sampleRates.forEach { rates.put(it) }
        val chans = JSArray(); d.channelCounts.forEach { chans.put(it) }
        o.put("sampleRates", rates)   // empty = device accepts any rate
        o.put("channelCounts", chans)
        if (Build.VERSION.SDK_INT >= 28) o.put("address", d.address)
        return o
    }

    @PluginMethod
    fun listInputs(call: PluginCall) {
        val am = audioManager ?: return call.reject("AudioManager unavailable")
        val arr = JSArray()
        am.getDevices(AudioManager.GET_DEVICES_INPUTS).filter { it.isSource }.forEach { arr.put(deviceJson(it)) }
        val res = JSObject(); res.put("devices", arr)
        call.resolve(res)
    }

    @PluginMethod
    fun getAudioInfo(call: PluginCall) {
        val am = audioManager ?: return call.reject("AudioManager unavailable")
        val pm = context.packageManager
        val res = JSObject()
        res.put("outputSampleRate", am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 0)
        res.put("framesPerBuffer", am.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 0)
        res.put("lowLatency", pm.hasSystemFeature(PackageManager.FEATURE_AUDIO_LOW_LATENCY))
        res.put("proAudio", pm.hasSystemFeature(PackageManager.FEATURE_AUDIO_PRO))
        res.put("usbHost", pm.hasSystemFeature(PackageManager.FEATURE_USB_HOST))
        res.put("sdk", Build.VERSION.SDK_INT)
        // 1.8.5 recording latency: what Android reports for the music stream (ms, buffer + mixer + device; -1 = unknown)
        // and the route that is playing, so the app can keep one calibrated delay per output (speaker / wired / Bluetooth / USB)
        res.put("outputLatencyMs", nativeOutputLatencyMs(am))
        val route = currentOutput(am)
        res.put("outputRoute", route?.let { routeKind(it.type) } ?: "speaker")
        res.put("outputName", route?.productName?.toString() ?: "")
        res.put("outputId", route?.id ?: 0)
        call.resolve(res)
    }

    /** AudioManager.getOutputLatency(int) is hidden API; read through reflection, -1 when it is not there */
    private fun nativeOutputLatencyMs(am: AudioManager): Int = try {
        val m = AudioManager::class.java.getMethod("getOutputLatency", Int::class.javaPrimitiveType)
        (m.invoke(am, AudioManager.STREAM_MUSIC) as? Int) ?: -1
    } catch (e: Exception) { -1 }

    /** the output media plays through: Bluetooth A2DP / LE > wired / USB > the built-in speaker */
    private fun currentOutput(am: AudioManager): AudioDeviceInfo? {
        val outs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        return outs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP }
            ?: outs.firstOrNull { AudioTypes.isBluetooth(it.type) && it.type != AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
            ?: outs.firstOrNull { it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET }
            ?: outs.firstOrNull { it.type == AudioDeviceInfo.TYPE_USB_HEADSET || it.type == AudioDeviceInfo.TYPE_USB_DEVICE }
            ?: outs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
    }

    private fun routeKind(type: Int): String = when {
        AudioTypes.isBluetooth(type) -> "bluetooth"
        type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || type == AudioDeviceInfo.TYPE_WIRED_HEADSET -> "wired"
        type == AudioDeviceInfo.TYPE_USB_HEADSET || type == AudioDeviceInfo.TYPE_USB_DEVICE -> "usb"
        else -> "speaker"
    }

    private fun micState(): String = when (getPermissionState("microphone")) {
        PermissionState.GRANTED -> "granted"
        PermissionState.DENIED -> "denied"
        else -> "prompt"
    }

    @PluginMethod
    fun checkMicrophone(call: PluginCall) {
        val res = JSObject(); res.put("microphone", micState()); call.resolve(res)
    }

    @PluginMethod
    fun requestMicrophone(call: PluginCall) {
        val state = getPermissionState("microphone")
        if (state == PermissionState.GRANTED) { checkMicrophone(call); return }
        if (state == PermissionState.PROMPT_WITH_RATIONALE) {
            activity.runOnUiThread {
                AlertDialog.Builder(activity)
                    .setTitle("Microphone access")
                    .setMessage("LumaLab records your voice and instruments, including USB microphones. Audio stays on this phone and is never uploaded.")
                    .setPositiveButton("Continue") { _, _ -> requestPermissionForAlias("microphone", call, "micPermissionCallback") }
                    .setNegativeButton("Not now") { _, _ -> checkMicrophone(call) }
                    .setOnCancelListener { checkMicrophone(call) }
                    .show()
            }
            return
        }
        requestPermissionForAlias("microphone", call, "micPermissionCallback")
    }

    @PermissionCallback
    fun micPermissionCallback(call: PluginCall) { checkMicrophone(call) }

    /**
     * Audio route while recording. The WebView's getUserMedia switches Android into "call" mode
     * (MODE_IN_COMMUNICATION) and may start Bluetooth SCO. With Bluetooth earbuds that makes the backing
     * track go silent or come out of the phone. route = "media" (default) puts Android back in normal media
     * mode so playback stays on the earbuds (A2DP, full quality) and records from the phone/USB mic.
     * route = "bluetoothMic" keeps the earbuds' own mic (call quality, 8–16 kHz).
     */
    @Suppress("DEPRECATION")
    @PluginMethod
    fun setRecordRoute(call: PluginCall) {
        val am = audioManager ?: return call.reject("AudioManager unavailable")
        val route = call.getString("route", "media")
        activity.runOnUiThread {
            try {
                var connected = false
                if (route == "bluetoothMic") {
                    am.mode = AudioManager.MODE_IN_COMMUNICATION
                    if (Build.VERSION.SDK_INT >= 31) {
                        // prefer an LE audio headset (wideband) over classic SCO
                        val devs = am.availableCommunicationDevices
                        val dev = devs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLE_HEADSET } ?: devs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO }
                        connected = dev?.let { am.setCommunicationDevice(it) } ?: false
                    } else {
                        am.startBluetoothSco()
                        am.isBluetoothScoOn = true
                        connected = am.isBluetoothScoOn
                    }
                } else {
                    if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice()
                    if (am.isBluetoothScoOn) { am.isBluetoothScoOn = false; am.stopBluetoothSco() }
                    am.isSpeakerphoneOn = false
                    am.mode = AudioManager.MODE_NORMAL
                }
                val res = JSObject(); res.put("route", route); res.put("mode", am.mode); res.put("bluetoothOutput", bluetoothOut(am)); res.put("bluetoothMicConnected", connected)
                call.resolve(res)
            } catch (e: Exception) { call.reject("Could not change the audio route: ${e.message}") }
        }
    }

    private fun bluetoothOut(am: AudioManager): Boolean = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { AudioTypes.isBluetooth(it.type) }

    /**
     * 1.6.7: what Bluetooth is doing right now — the active Bluetooth output (A2DP / LE / SCO) and the Bluetooth
     * microphones (SCO / LE headset) that can be selected for recording.
     */
    @PluginMethod
    fun getBluetoothState(call: PluginCall) {
        val am = audioManager ?: return call.reject("AudioManager unavailable")
        val outs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).filter { AudioTypes.isBluetooth(it.type) }
        val main = outs.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP } ?: outs.firstOrNull()
        val res = JSObject()
        res.put("output", main != null)
        res.put("outputName", main?.productName?.toString() ?: "")
        res.put("outputType", main?.let { AudioTypes.bluetoothKind(it.type) } ?: "")
        val mics = JSArray()
        am.getDevices(AudioManager.GET_DEVICES_INPUTS).filter { it.isSource && AudioTypes.isBluetoothMic(it.type) }.forEach { mics.put(deviceJson(it)) }
        res.put("inputs", mics)
        res.put("mode", am.mode)
        res.put("outputSampleRate", am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 0)
        call.resolve(res)
    }

    @PluginMethod
    fun getOutputRoute(call: PluginCall) {
        val am = audioManager ?: return call.reject("AudioManager unavailable")
        val res = JSObject(); res.put("bluetoothOutput", bluetoothOut(am)); res.put("mode", am.mode); call.resolve(res)
    }

    /**
     * 1.6.9 (crackle work): while the studio plays or records, keep the screen on and — where the phone supports it —
     * switch the window to sustained performance mode, so the CPU isn't thermally throttled half-way through a song
     * (a throttled CPU can't finish the WebView's audio callback in time → underruns heard as crackles).
     */
    @PluginMethod
    fun setAudioActive(call: PluginCall) {
        val on = call.getBoolean("active", false) ?: false
        val recording = call.getBoolean("recording", false) ?: false
        val act = activity ?: return call.reject("No activity")
        // 1.7.6: a foreground service keeps recording / playback going with the screen off or another app in front
        if (on) LumaAudioService.start(context, recording) else LumaAudioService.stop(context)
        act.runOnUiThread {
            val w = act.window
            if (on) w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else w.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            val pm = act.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val sustained = pm?.isSustainedPerformanceModeSupported == true
            if (sustained) { try { w.setSustainedPerformanceMode(on) } catch (_: Exception) { } }
            // 1.8.2 (crackle root cause on Android): MainActivity keeps the WebView renderer — where Web Audio runs — at
            // IMPORTANT priority only while it is visible (waivedWhenNotVisible = true). With the screen off or another
            // app in front, Android dropped it to background priority in the middle of playback / a take, and the audio
            // callback missed its deadlines (underruns = crackle). While audio is active the priority is not waived.
            try { bridge?.webView?.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, !on) } catch (_: Exception) { }
            val res = JSObject(); res.put("active", on); res.put("sustained", sustained); call.resolve(res)
        }
    }

    /**
     * 1.7.0 bug reports: draw what the WebView shows right now into a JPEG (≤ 1080 px wide), returned as base64.
     * Nothing is saved or sent; the report form decides what to do with it.
     */
    @PluginMethod
    fun captureScreen(call: PluginCall) {
        val act = activity ?: return call.reject("No activity")
        act.runOnUiThread {
            try {
                val v = bridge.webView
                val w = v.width
                val h = v.height
                if (w <= 0 || h <= 0) {
                    call.reject("Nothing to capture")
                    return@runOnUiThread
                }
                val scale = minOf(1f, 1080f / w)
                val bw = maxOf(1, (w * scale).toInt())
                val bh = maxOf(1, (h * scale).toInt())
                val bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888)
                val canvas = Canvas(bmp)
                canvas.scale(scale, scale)
                v.draw(canvas)
                val out = ByteArrayOutputStream()
                bmp.compress(Bitmap.CompressFormat.JPEG, 82, out)
                bmp.recycle()
                val res = JSObject()
                res.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
                res.put("mime", "image/jpeg")
                res.put("width", bw)
                res.put("height", bh)
                call.resolve(res)
            } catch (e: Exception) {
                call.reject("Capture failed: ${e.message}")
            }
        }
    }

    /**
     * 1.7.0 bug-report fallback: opens the e-mail app (chooser) with the address, subject, text and — when given —
     * the screenshot attached through the app's FileProvider (cache/bugreports/).
     */
    @PluginMethod
    fun emailReport(call: PluginCall) {
        val to = call.getString("to") ?: return call.reject("Missing address")
        val subject = call.getString("subject") ?: ""
        val text = call.getString("text") ?: ""
        val image = call.getString("image") ?: ""
        val cc = call.getString("cc") ?: ""
        try {
            val intent = Intent(Intent.ACTION_SEND)
            intent.putExtra(Intent.EXTRA_EMAIL, arrayOf(to))
            if (cc.isNotEmpty()) intent.putExtra(Intent.EXTRA_CC, arrayOf(cc))
            intent.putExtra(Intent.EXTRA_SUBJECT, subject)
            intent.putExtra(Intent.EXTRA_TEXT, text)
            if (image.isNotEmpty()) {
                val dir = File(context.cacheDir, "bugreports")
                dir.mkdirs()
                val file = File(dir, "lumalab-screenshot.jpg")
                file.writeBytes(Base64.decode(image, Base64.DEFAULT))
                val uri = FileProvider.getUriForFile(context, context.packageName + ".fileprovider", file)
                intent.type = "image/jpeg"
                intent.putExtra(Intent.EXTRA_STREAM, uri)
                intent.clipData = ClipData.newRawUri("screenshot", uri)
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } else {
                intent.type = "message/rfc822"
            }
            val chooser = Intent.createChooser(intent, "Send bug report")
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(chooser)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not open an e-mail app: ${e.message}")
        }
    }

    /** 1.7.6: open a URL in the system browser (ACTION_VIEW) — never inside the WebView (Google refuses sign-in there) */
    @PluginMethod
    fun openUrl(call: PluginCall) {
        val url = call.getString("url") ?: return call.reject("No url")
        if (!url.startsWith("https://")) return call.reject("Only https links")
        try {
            val i = Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(i); call.resolve()
        } catch (e: Exception) { call.reject("No browser to open the link", e) }
    }

    /**
     * 1.8.3 moderation: a stable device id that survives "Clear data" and reinstalling (Settings.Secure.ANDROID_ID is
     * per app-signing key + user + device; it only changes after a factory reset). The raw id never leaves the phone:
     * the app gets SHA-256(DEVICE_SALT + ":" + ANDROID_ID) as 64 hex characters, which is useless to any other app.
     */
    @SuppressLint("HardwareIds")
    @PluginMethod
    fun getDeviceId(call: PluginCall) {
        val raw = try { Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID) } catch (_: Exception) { null }
        val res = JSObject()
        if (raw.isNullOrBlank() || raw == "9774d56d682e549c") { res.put("source", "none"); call.resolve(res); return } // old emulator / broken-build constant
        res.put("id", sha256Hex("$DEVICE_SALT:$raw")); res.put("source", "android_id"); call.resolve(res)
    }

    private fun sha256Hex(s: String): String =
        MessageDigest.getInstance("SHA-256").digest(s.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        call.resolve()
    }
}
