package dev.novadeck.app.computerview

import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/** Reads a QR code out of one camera frame's brightness. Nothing but QR is read. */
object QrReader {
    private val hints = mapOf(DecodeHintType.TRY_HARDER to true)

    /**
     * The text of the QR code in a frame, or null when it shows none that can be read.
     * `luminance` is the frame's brightness, one byte a pixel, row after row.
     */
    fun read(luminance: ByteArray, width: Int, height: Int): String? {
        if (width <= 0 || height <= 0 || luminance.size < width * height) return null
        val source = PlanarYUVLuminanceSource(luminance, width, height, 0, 0, width, height, false)
        // A screen in dark mode may show the code light on dark.
        return decode(source) ?: decode(source.invert())
    }

    private fun decode(source: LuminanceSource): String? =
        try {
            QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), hints).text
        } catch (_: ReaderException) {
            null
        }
}
