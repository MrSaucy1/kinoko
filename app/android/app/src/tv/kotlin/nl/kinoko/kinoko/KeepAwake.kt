package nl.kinoko.kinoko

import android.app.Activity

/** The TV app has no downloads; the phone variant has the real one. */
object KeepAwake {
    fun start(activity: Activity, text: String, percent: Int) {
        // Nothing to keep going on a TV.
    }

    fun stop(activity: Activity) {
        // Nothing was started.
    }
}
