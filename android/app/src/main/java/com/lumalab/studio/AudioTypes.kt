package com.lumalab.studio

import android.media.AudioDeviceInfo

/** Pure helpers for classifying Android audio input devices (unit-tested on the JVM). */
object AudioTypes {
    private const val TYPE_BLE_HEADSET = 26 // AudioDeviceInfo.TYPE_BLE_HEADSET (API 31)

    fun isUsb(type: Int): Boolean = type == AudioDeviceInfo.TYPE_USB_DEVICE ||
        type == AudioDeviceInfo.TYPE_USB_HEADSET || type == AudioDeviceInfo.TYPE_USB_ACCESSORY

    private const val TYPE_BLE_SPEAKER = 27 // AudioDeviceInfo.TYPE_BLE_SPEAKER (API 32)
    private const val TYPE_BLE_BROADCAST = 30 // AudioDeviceInfo.TYPE_BLE_BROADCAST (API 33)

    /** any Bluetooth device type (classic A2DP / SCO and LE audio) */
    fun isBluetooth(type: Int): Boolean = type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
        type == TYPE_BLE_HEADSET || type == TYPE_BLE_SPEAKER || type == TYPE_BLE_BROADCAST

    /** a Bluetooth microphone (headset profile or LE audio headset) */
    fun isBluetoothMic(type: Int): Boolean = type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || type == TYPE_BLE_HEADSET

    /** short route name for the web layer */
    fun bluetoothKind(type: Int): String = when (type) {
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "a2dp"
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "sco"
        TYPE_BLE_HEADSET, TYPE_BLE_SPEAKER, TYPE_BLE_BROADCAST -> "le"
        else -> ""
    }

    fun typeName(type: Int): String = when (type) {
        AudioDeviceInfo.TYPE_BUILTIN_MIC -> "Built-in mic"
        AudioDeviceInfo.TYPE_USB_DEVICE -> "USB"
        AudioDeviceInfo.TYPE_USB_HEADSET -> "USB headset"
        AudioDeviceInfo.TYPE_USB_ACCESSORY -> "USB accessory"
        AudioDeviceInfo.TYPE_WIRED_HEADSET -> "Wired headset"
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "Bluetooth"
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "Bluetooth (media)"
        TYPE_BLE_HEADSET -> "Bluetooth LE"
        AudioDeviceInfo.TYPE_TELEPHONY -> "Telephony"
        AudioDeviceInfo.TYPE_FM_TUNER -> "FM tuner"
        AudioDeviceInfo.TYPE_REMOTE_SUBMIX -> "Remote submix"
        AudioDeviceInfo.TYPE_LINE_ANALOG -> "Line in"
        AudioDeviceInfo.TYPE_LINE_DIGITAL -> "Digital in"
        AudioDeviceInfo.TYPE_HDMI -> "HDMI"
        else -> "Other ($type)"
    }

    /** "versionName 1.2.3" -> versionCode 10203 (same scheme as the Gradle config) */
    fun versionCode(versionName: String): Int {
        val p = versionName.split('.', '-').take(3).map { it.toIntOrNull() ?: 0 }
        return p.getOrElse(0) { 0 } * 10000 + p.getOrElse(1) { 0 } * 100 + p.getOrElse(2) { 0 }
    }
}
