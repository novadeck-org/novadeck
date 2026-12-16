package dev.novadeck.app.computerview

import android.annotation.SuppressLint
import android.content.Context
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.WebView
import androidx.core.view.inputmethod.EditorInfoCompat
import androidx.core.view.inputmethod.InputConnectionCompat
import androidx.core.view.inputmethod.InputContentInfoCompat
import java.io.ByteArrayOutputStream
import java.io.InputStream

/** A page's request for the images the person gives their keyboard. */
internal const val wantsImages = "1 images"

/** An image the keyboard gave, once its bytes are read. */
internal class KeyboardImage(val type: String, val bytes: ByteArray)

/** The images a page takes, by type. */
internal val imageTypes = arrayOf("image/png", "image/jpeg", "image/gif", "image/webp")

/** The most a page saves (contract/protocol's `maxUploadBytes`). */
internal const val maxImageBytes = 32 * 1024 * 1024

/**
 * An image's bytes, up to one past `most`: enough for the page to see that it's too large and
 * say so, however large it is.
 */
internal fun readImage(from: InputStream, most: Int = maxImageBytes): ByteArray {
    val bytes = ByteArrayOutputStream()
    val part = ByteArray(64 * 1024)
    while (bytes.size() <= most) {
        val read = from.read(part, 0, minOf(part.size, most + 1 - bytes.size()))
        if (read < 0) break
        bytes.write(part, 0, read)
    }
    return bytes.toByteArray()
}

/**
 * A computer's web view, whose keyboard may give it images. A keyboard offers one, such as an
 * image just copied, only to a field that says it takes them, and a web view's never does.
 */
@SuppressLint("ViewConstructor")
internal class PageView(
    context: Context,
    /** Whether the page asked for images. */
    private val takes: () -> Boolean,
    private val give: (KeyboardImage) -> Unit,
) : WebView(context) {
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val connection = super.onCreateInputConnection(outAttrs) ?: return null
        if (!takes()) return connection
        EditorInfoCompat.setContentMimeTypes(outAttrs, imageTypes)
        return InputConnectionCompat.createWrapper(connection, outAttrs) { content, flags, _ ->
            takes() && receive(content, flags)
        }
    }

    private fun receive(content: InputContentInfoCompat, flags: Int): Boolean {
        val type = imageTypes.firstOrNull(content.description::hasMimeType) ?: return false
        // Only another app's, through its provider, and never a file of the app's own.
        if (!handedOver(content.contentUri.scheme, content.contentUri.authority, context.packageName)) return false
        val asks = flags and InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION != 0
        try {
            if (asks) content.requestPermission()
        } catch (_: Exception) {
            return false
        }
        val resolver = context.applicationContext.contentResolver
        Thread {
            val bytes = try {
                resolver.openInputStream(content.contentUri)?.use { readImage(it) }
            } catch (_: Exception) {
                null
            } finally {
                if (asks) content.releasePermission()
            }
            if (bytes != null && bytes.isNotEmpty()) post { give(KeyboardImage(type, bytes)) }
        }.start()
        return true
    }
}

/**
 * Whether an address is another app's to hand over: `content`, and not the app's own, which
 * Android also finds behind a user's number (`0@`).
 */
internal fun handedOver(scheme: String?, authority: String?, own: String): Boolean =
    scheme == "content" && authority != null && !authority.substringAfterLast('@').startsWith(own)
