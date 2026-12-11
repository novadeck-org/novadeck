package dev.novadeck.app.computerview

import com.google.zxing.BarcodeFormat
import com.google.zxing.oned.Code128Writer
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val link = "https://abcdefghijklmnopqrstuvwxyz.novadeck.link/#t1.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdEfG.0123456789ABCDEF"

class QrReaderTest {
    /** A frame showing a QR code of `text`, dark on light, as a camera's brightness plane. */
    private fun frame(text: String, size: Int = 400, dark: Int = 20, light: Int = 230): ByteArray {
        val code = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size)
        return ByteArray(size * size) { index ->
            (if (code.get(index % size, index / size)) dark else light).toByte()
        }
    }

    @Test
    fun `a pairing link's code is read as its text, whole`() {
        assertEquals(link, QrReader.read(frame(link), 400, 400))
        assertEquals(Invite.Link("https://abcdefghijklmnopqrstuvwxyz.novadeck.link", link.substringAfter('#')),
            Relay(dev = false).invite(QrReader.read(frame(link), 400, 400)!!))
    }

    @Test
    fun `a code shown light on dark is read too`() {
        assertEquals(link, QrReader.read(frame(link, dark = 235, light = 15), 400, 400))
    }

    @Test
    fun `a frame with no code reads as nothing`() {
        assertNull(QrReader.read(ByteArray(400 * 400) { 128.toByte() }, 400, 400))
        assertNull(QrReader.read(ByteArray(400 * 400) { (it * 31 % 251).toByte() }, 400, 400))
    }

    @Test
    fun `only QR codes are read`() {
        val bars = Code128Writer().encode("NOVADECK", BarcodeFormat.CODE_128, 400, 100)
        val luminance = ByteArray(400 * 100) { (if (bars.get(it % 400, it / 400)) 20 else 230).toByte() }
        assertNull(QrReader.read(luminance, 400, 100))
    }

    @Test
    fun `a frame smaller than it claims reads as nothing`() {
        assertNull(QrReader.read(ByteArray(10), 400, 400))
        assertNull(QrReader.read(ByteArray(0), 0, 0))
    }

    @Test
    fun `a code that isn't a pairing link is read, and then isn't a link`() {
        val text = QrReader.read(frame("https://example.com/menu"), 400, 400)
        assertEquals("https://example.com/menu", text)
        assertEquals(Invite.NotALink, Relay(dev = false).invite(text!!))
    }
}
