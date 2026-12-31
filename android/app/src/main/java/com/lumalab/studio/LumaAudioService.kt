package com.lumalab.studio

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * 1.7.6 foreground service (mediaPlayback + microphone): while the studio plays or records, Android keeps LumaLab
 * running with the screen off or another app in front, so long takes and playback don't stop. A small ongoing
 * notification says what is happening and opens the app. Started / stopped from LumaAudioPlugin.setAudioActive().
 */
class LumaAudioService : Service() {
    companion object {
        private const val CHANNEL = "lumalab_audio"
        private const val ID = 1706
        const val EXTRA_RECORDING = "recording"

        fun start(ctx: Context, recording: Boolean) {
            val i = Intent(ctx, LumaAudioService::class.java).putExtra(EXTRA_RECORDING, recording)
            try { ContextCompat.startForegroundService(ctx, i) } catch (_: Exception) { /* not allowed right now (app in background): skip */ }
        }

        fun stop(ctx: Context) {
            try { ctx.stopService(Intent(ctx, LumaAudioService::class.java)) } catch (_: Exception) { }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    // 1.8.2: a partial wake lock while recording / playing, so the CPU never drops into deep idle with the screen off
    // (the WebView's audio thread then misses deadlines → dropouts). Released in onDestroy; capped at 3 h as a safety net.
    private var wake: PowerManager.WakeLock? = null
    private fun holdWake() {
        if (wake?.isHeld == true) return
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LumaLab:audio").apply { setReferenceCounted(false); acquire(3 * 60 * 60 * 1000L) }
        } catch (_: Exception) { }
    }

    override fun onDestroy() {
        try { if (wake?.isHeld == true) wake?.release() } catch (_: Exception) { }
        wake = null
        super.onDestroy()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val recording = intent?.getBooleanExtra(EXTRA_RECORDING, false) ?: false
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Recording & playback", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Shown while LumaLab records or plays with the screen off"
                setShowBadge(false)
            })
        }
        val open = packageManager.getLaunchIntentForPackage(packageName)?.also { it.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP }
        val pi = open?.let { PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE) }
        val n: Notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(if (recording) android.R.drawable.ic_btn_speak_now else android.R.drawable.ic_media_play)
            .setContentTitle(if (recording) "LumaLab is recording" else "LumaLab is playing")
            .setContentText("Tap to open the studio")
            .setOngoing(true)
            .setSilent(true)
            .setCategory(if (recording) NotificationCompat.CATEGORY_SERVICE else NotificationCompat.CATEGORY_TRANSPORT)
            .setContentIntent(pi)
            .build()
        val micOk = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                if (recording && micOk && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                startForeground(ID, n, type)
            } else {
                startForeground(ID, n)
            }
        } catch (_: Exception) {
            stopSelf()
        }
        holdWake()
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }
}
