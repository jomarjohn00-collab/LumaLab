package com.lumalab.studio

import android.Manifest
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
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
        call.resolve(res)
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
                if (route == "bluetoothMic") {
                    am.mode = AudioManager.MODE_IN_COMMUNICATION
                    if (Build.VERSION.SDK_INT >= 31) {
                        am.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || (Build.VERSION.SDK_INT >= 33 && it.type == AudioDeviceInfo.TYPE_BLE_HEADSET) }
                            ?.let { am.setCommunicationDevice(it) }
                    } else {
                        am.startBluetoothSco()
                        am.isBluetoothScoOn = true
                    }
                } else {
                    if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice()
                    if (am.isBluetoothScoOn) { am.isBluetoothScoOn = false; am.stopBluetoothSco() }
                    am.isSpeakerphoneOn = false
                    am.mode = AudioManager.MODE_NORMAL
                }
                val res = JSObject(); res.put("route", route); res.put("mode", am.mode); res.put("bluetoothOutput", bluetoothOut(am))
                call.resolve(res)
            } catch (e: Exception) { call.reject("Could not change the audio route: ${e.message}") }
        }
    }

    private fun bluetoothOut(am: AudioManager): Boolean = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
        it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || (Build.VERSION.SDK_INT >= 31 && it.type == AudioDeviceInfo.TYPE_BLE_HEADSET)
    }

    @PluginMethod
    fun getOutputRoute(call: PluginCall) {
        val am = audioManager ?: return call.reject("AudioManager unavailable")
        val res = JSObject(); res.put("bluetoothOutput", bluetoothOut(am)); res.put("mode", am.mode); call.resolve(res)
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
        call.resolve()
    }
}
