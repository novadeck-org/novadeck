package dev.novadeck.app.computerview

import com.google.zxing.BarcodeFormat
import com.google.zxing.oned.Code128Writer
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import java.nio.ByteBuffer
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

    /** The same frame as a camera hands it over: `padding` bytes of anything after each row. */
    private fun plane(tight: ByteArray, size: Int, padding: Int, lastRowPadded: Boolean = true): ByteBuffer {
        val stride = size + padding
        val bytes = ByteArray(stride * size - if (lastRowPadded) 0 else padding) { 0x55 }
        for (row in 0 until size) tight.copyInto(bytes, row * stride, row * size, (row + 1) * size)
        return ByteBuffer.wrap(bytes)
    }

    @Test
    fun `a camera's rows are read past their padding`() {
        val tight = frame(link)
        assertEquals(link, QrReader.read(plane(tight, 400, padding = 0), 400, 400, 400))
        assertEquals(link, QrReader.read(plane(tight, 400, padding = 64), 464, 400, 400))
        // Cameras leave the padding off the last row.
        assertEquals(link, QrReader.read(plane(tight, 400, padding = 64, lastRowPadded = false), 464, 400, 400))
        // Read as if it had no padding, the same bytes show no code: the padding matters.
        assertNull(QrReader.read(plane(tight, 400, padding = 64), 400, 400, 400))
    }

    @Test
    fun `a plane read twice reads the same, and one too short reads as nothing`() {
        val whole = plane(frame(link), 400, padding = 8)
        assertEquals(link, QrReader.read(whole, 408, 400, 400))
        assertEquals(link, QrReader.read(whole, 408, 400, 400))
        assertNull(QrReader.read(ByteBuffer.wrap(ByteArray(408 * 399)), 408, 400, 400))
        assertNull(QrReader.read(whole, 300, 400, 400))
    }

    @Test
    fun `what a scan or a link prints never holds the link`() {
        val invite = Relay(dev = false).invite(link)
        assertEquals("Link(https://abcdefghijklmnopqrstuvwxyz.novadeck.link)", invite.toString())
        assertEquals("Text", Scanned.Text(link).toString())
    }

    @Test
    fun `a code that isn't a pairing link is read, and then isn't a link`() {
        val text = QrReader.read(frame("https://example.com/menu"), 400, 400)
        assertEquals("https://example.com/menu", text)
        assertEquals(Invite.NotALink, Relay(dev = false).invite(text!!))
    }
}
