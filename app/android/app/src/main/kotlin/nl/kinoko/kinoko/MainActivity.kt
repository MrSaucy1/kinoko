package nl.kinoko.kinoko

import android.content.Context
import android.net.ConnectivityManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // The Flutter side hands over what the home-screen widget should show.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "kinoko/widget").setMethodCallHandler { call, result ->
            if (call.method == "update") {
                val editor = getSharedPreferences(ContinueWidget.PREFS, Context.MODE_PRIVATE).edit()
                val values = call.arguments as? Map<*, *>
                if (values != null) {
                    for ((key, value) in values) editor.putString(key.toString(), value?.toString() ?: "")
                }
                editor.apply()
                ContinueWidget.refresh(this)
                result.success(null)
            } else {
                result.notImplemented()
            }
        }
        // Android TV: the rows on the home screen (a no-op in the phone variant).
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "kinoko/tvhome").setMethodCallHandler { call, result ->
            if (call.method == "update") {
                val data = call.arguments as? Map<*, *>
                if (data != null) TvHome.update(this, data)
                result.success(null)
            } else {
                result.notImplemented()
            }
        }
        // Questions about the phone itself, and keeping downloads going in the background.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "kinoko/device").setMethodCallHandler { call, result ->
            when (call.method) {
                "freeBytes" -> result.success(filesDir.usableSpace)
                "metered" -> result.success(metered())
                "keepAwake" -> {
                    KeepAwake.start(this, call.argument<String>("text") ?: "", call.argument<Int>("percent") ?: 0)
                    result.success(null)
                }
                "letSleep" -> {
                    KeepAwake.stop(this)
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }

    /** Null without any connection: then there is nothing to say about it. */
    private fun metered(): Boolean? {
        val manager = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        if (manager.activeNetwork == null) return null
        return manager.isActiveNetworkMetered
    }

    override fun onDestroy() {
        // The Flutter side stops with this screen, and the downloads with it.
        if (isFinishing) KeepAwake.stop(this)
        super.onDestroy()
    }
}
