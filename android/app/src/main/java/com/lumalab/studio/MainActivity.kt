package com.lumalab.studio

import android.os.Bundle
import com.getcapacitor.BridgeActivity

/** LumaLab shell: Capacitor WebView running the shared web studio + the native LumaAudio plugin. */
class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(LumaAudioPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}
