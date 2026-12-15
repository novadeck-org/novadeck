package dev.novadeck.app.computerview

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PageViewTest {
    @Test
    fun `an image is read whole`() {
        val bytes = ByteArray(200_000) { it.toByte() }
        assertArrayEquals(bytes, readImage(bytes.inputStream()))
        assertArrayEquals(bytes, readImage(bytes.inputStream(), most = bytes.size))
    }

    @Test
    fun `one too large is read one byte past the most, for the page to refuse`() {
        assertEquals(101, readImage(ByteArray(5_000).inputStream(), most = 100).size)
    }

    @Test
    fun `only another app's content is opened`() {
        val own = "dev.novadeck.app"
        assertTrue(handedOver("content", "com.example.keyboard.files", own))
        assertFalse(handedOver("file", null, own))
        assertFalse(handedOver("content", null, own))
        assertFalse(handedOver("content", "$own.files", own))
        assertFalse(handedOver("content", "0@$own.files", own))
    }
}
