package nl.kinoko.kinoko_music

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileNotFoundException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Album art for Android Auto. The car does not load pictures from the network;
 * it only opens content addresses, in its own process. This answers those with
 * a picture from the user's own server, kept in the cache after the first time.
 *
 * Read-only, and nothing but covers: any other address is refused, so another
 * app cannot use it to reach the server. Covers need no sign-in there either.
 */
class CoverProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor? {
        val path = uri.path ?: ""
        val context = context
        if (mode != "r" || context == null || !COVER.matches(path)) throw FileNotFoundException()
        // Written by the shared_preferences plugin of the Flutter side.
        val server = context.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE).getString("flutter.server_url", null)
        if (server.isNullOrEmpty()) throw FileNotFoundException()
        val query = uri.encodedQuery
        val address = server + path + (if (query.isNullOrEmpty()) "" else "?$query")
        val folder = File(context.cacheDir, "car_covers")
        val file = File(folder, Integer.toHexString(server.hashCode()) + "_" + path.substringAfterLast("cover/").replace('/', '_') + "_" + Integer.toHexString((query ?: "").hashCode()))
        if (!file.exists() || file.length() == 0L) {
            folder.mkdirs()
            download(address, file)
        }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    /** Runs on a binder thread, so waiting for the network is fine here. */
    private fun download(address: String, file: File) {
        val part = File.createTempFile("cover", ".part", file.parentFile)
        try {
            val connection = URL(address).openConnection() as HttpURLConnection
            connection.connectTimeout = 5000
            connection.readTimeout = 10000
            try {
                if (connection.responseCode != 200) throw FileNotFoundException()
                connection.inputStream.use { input -> part.outputStream().use { output -> input.copyTo(output) } }
            } finally {
                connection.disconnect()
            }
            if (!part.renameTo(file)) throw FileNotFoundException()
        } catch (e: Exception) {
            throw FileNotFoundException(e.message)
        } finally {
            part.delete()
        }
    }

    override fun getType(uri: Uri): String? = "image/*"
    override fun query(uri: Uri, projection: Array<String>?, selection: String?, selectionArgs: Array<String>?, sortOrder: String?): Cursor? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<String>?): Int = 0

    private companion object {
        val COVER = Regex("^/api/music/cover/(album|artist)/\\d+$")
    }
}
