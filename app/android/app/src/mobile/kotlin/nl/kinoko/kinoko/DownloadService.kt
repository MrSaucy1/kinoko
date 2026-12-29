package nl.kinoko.kinoko

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * Does no work itself: the Flutter side downloads. While this service is in the
 * foreground Android leaves the app alone, and its notification shows how far it is.
 * When it cannot run, downloads pause with the app and go on when it is opened again.
 */
class DownloadService : Service() {
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            val notification = build(this)
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(ID, notification)
            }
        } catch (e: Exception) {
            // Not allowed right now (for example the daily limit of Android 15).
            blocked = true
            stopSelf()
            return START_NOT_STICKY
        }
        running = true
        if (!wanted) {
            // Finished before the service was up. Stopping only here: Android
            // punishes a service that is stopped before it went to the foreground.
            stopSelf()
            return START_NOT_STICKY
        }
        if (wake == null) {
            val power = getSystemService(Context.POWER_SERVICE) as PowerManager
            val lock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kinoko:downloads")
            lock.setReferenceCounted(false)
            lock.acquire(6 * 60 * 60 * 1000L)
            wake = lock
        }
        return START_NOT_STICKY
    }

    /** The app was swiped away: the Flutter side is gone, so nothing downloads any more. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        wanted = false
        stopSelf()
    }

    /** Android 15 allows this kind of service six hours a day; not stopping then is a crash. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        wanted = false
        blocked = true
        stopSelf()
    }

    override fun onDestroy() {
        running = false
        val lock = wake
        if (lock != null && lock.isHeld) lock.release()
        wake = null
        super.onDestroy()
    }

    companion object {
        private const val ID = 41
        private const val CHANNEL = "downloads"
        private var running = false
        private var wanted = false

        /** Refused once: asking again would only end in a crash. Until the app starts anew. */
        private var blocked = false
        private var text = ""
        private var percent = 0

        fun show(context: Context, text: String, percent: Int) {
            this.text = text
            this.percent = percent
            if (blocked) return
            try {
                if (running && wanted) {
                    manager(context).notify(ID, build(context))
                } else if (!wanted) {
                    wanted = true
                    val intent = Intent(context, DownloadService::class.java)
                    if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
                }
            } catch (e: Exception) {
                // Android refuses to start one from the background: then without.
                wanted = false
            }
        }

        fun end(context: Context) {
            wanted = false
            if (running) context.stopService(Intent(context, DownloadService::class.java))
        }

        private fun manager(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        @Suppress("DEPRECATION")
        private fun build(context: Context): Notification {
            val builder = if (Build.VERSION.SDK_INT >= 26) {
                manager(context).createNotificationChannel(NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW))
                Notification.Builder(context, CHANNEL)
            } else {
                Notification.Builder(context)
            }
            builder.setSmallIcon(android.R.drawable.stat_sys_download)
            builder.setContentTitle("Downloaden")
            builder.setContentText(text)
            builder.setProgress(100, percent, percent <= 0)
            builder.setOngoing(true)
            builder.setOnlyAlertOnce(true)
            val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
            if (open != null) builder.setContentIntent(PendingIntent.getActivity(context, 1, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            return builder.build()
        }
    }
}
