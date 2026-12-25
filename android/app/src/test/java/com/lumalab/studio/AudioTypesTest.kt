package com.lumalab.studio

import android.media.AudioDeviceInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioTypesTest {
    @Test
    fun usbDevicesAreFlagged() {
        assertTrue(AudioTypes.isUsb(AudioDeviceInfo.TYPE_USB_DEVICE))
        assertTrue(AudioTypes.isUsb(AudioDeviceInfo.TYPE_USB_HEADSET))
        assertTrue(AudioTypes.isUsb(AudioDeviceInfo.TYPE_USB_ACCESSORY))
        assertFalse(AudioTypes.isUsb(AudioDeviceInfo.TYPE_BUILTIN_MIC))
        assertFalse(AudioTypes.isUsb(AudioDeviceInfo.TYPE_BLUETOOTH_SCO))
    }

    @Test
    fun typeNamesAreReadable() {
        assertEquals("Built-in mic", AudioTypes.typeName(AudioDeviceInfo.TYPE_BUILTIN_MIC))
        assertEquals("USB headset", AudioTypes.typeName(AudioDeviceInfo.TYPE_USB_HEADSET))
        assertEquals("Other (999)", AudioTypes.typeName(999))
    }

    @Test
    fun bluetoothDevicesAreFlagged() {
        assertTrue(AudioTypes.isBluetooth(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP))
        assertTrue(AudioTypes.isBluetooth(AudioDeviceInfo.TYPE_BLUETOOTH_SCO))
        assertTrue(AudioTypes.isBluetooth(26)) // BLE headset
        assertFalse(AudioTypes.isBluetooth(AudioDeviceInfo.TYPE_WIRED_HEADSET))
        assertTrue(AudioTypes.isBluetoothMic(AudioDeviceInfo.TYPE_BLUETOOTH_SCO))
        assertTrue(AudioTypes.isBluetoothMic(26))
        assertFalse(AudioTypes.isBluetoothMic(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP))
        assertEquals("a2dp", AudioTypes.bluetoothKind(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP))
        assertEquals("le", AudioTypes.bluetoothKind(26))
        assertEquals("", AudioTypes.bluetoothKind(AudioDeviceInfo.TYPE_BUILTIN_MIC))
    }

    @Test
    fun versionCodeMatchesGradle() {
        assertEquals(10000, AudioTypes.versionCode("1.0.0"))
        assertEquals(10203, AudioTypes.versionCode("1.2.3"))
        assertEquals(10607, AudioTypes.versionCode("1.6.7"))
    }
}
