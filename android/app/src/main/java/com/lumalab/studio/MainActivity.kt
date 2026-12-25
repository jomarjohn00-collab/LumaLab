package com.lumalab.studio

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebChromeClient

/** LumaLab shell: Capacitor WebView running the shared web studio + the native LumaAudio plugin. */
class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(LumaAudioPlugin::class.java)
        super.onCreate(savedInstanceState)
        // 1.5.0: "Import audio or video" must show both Audio and Videos in the system picker
        bridge?.let { b -> b.webView?.setWebChromeClient(MediaPickerChromeClient(b)) }
        // 1.6.9 (crackle work): keep the WebView's renderer process — where Web Audio runs — at "important" priority while
        // the app is visible, so Android doesn't deprioritise it under memory/CPU pressure mid-playback (dropouts).
        bridge?.webView?.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
    }
}

/**
 * Capacitor's file chooser, with one change: the WebView uses the FIRST accepted type (audio/…) as the picker's main
 * type, so some pickers would hide videos. When the page accepts audio AND video, open the picker for any file and let
 * Capacitor pass the full list (audio/…, video/…) as EXTRA_MIME_TYPES, so the picker offers both Audio and Videos.
 * Everything else (camera capture, single-type pickers, the result handling) is Capacitor's own code.
 */
class MediaPickerChromeClient(bridge: Bridge) : BridgeWebChromeClient(bridge) {
    override fun onShowFileChooser(
        webView: WebView?,
        filePathCallback: ValueCallback<Array<Uri>>?,
        fileChooserParams: WebChromeClient.FileChooserParams?
    ): Boolean {
        val params = fileChooserParams ?: return super.onShowFileChooser(webView, filePathCallback, fileChooserParams)
        val types = params.acceptTypes?.toList().orEmpty()
        val audioAndVideo = types.any { it.startsWith("audio/") } && types.any { it.startsWith("video/") }
        if (!audioAndVideo || params.isCaptureEnabled) return super.onShowFileChooser(webView, filePathCallback, params)
        return super.onShowFileChooser(webView, filePathCallback, AnyMediaParams(params))
    }

    private class AnyMediaParams(private val p: WebChromeClient.FileChooserParams) : WebChromeClient.FileChooserParams() {
        override fun getMode(): Int = p.mode
        override fun getAcceptTypes(): Array<String> = p.acceptTypes
        override fun isCaptureEnabled(): Boolean = p.isCaptureEnabled
        override fun getTitle(): CharSequence? = p.title
        override fun getFilenameHint(): String? = p.filenameHint
        override fun createIntent(): Intent = p.createIntent().apply { type = "*/*" }
    }
}
