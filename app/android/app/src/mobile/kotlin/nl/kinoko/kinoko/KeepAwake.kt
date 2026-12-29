package nl.kinoko.kinoko

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build

/** Lets downloads go on in the background, through [DownloadService]. */
object KeepAwake {
    private var asked = false

    fun start(activity: Activity, text: String, percent: Int) {
        // Without this permission the service still runs; only its notification stays hidden.
        if (Build.VERSION.SDK_INT >= 33 && !asked) {
            asked = true
            if (activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 71)
            }
        }
        DownloadService.show(activity.applicationContext, text, percent)
    }

    fun stop(activity: Activity) = DownloadService.end(activity.applicationContext)
}
