package dev.novadeck.app.computerview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val own = "https://abcdefghijklmnopqrstuvwxyz.novadeck.link"
private const val other = "https://zyxwvutsrqponmlkjihgfedcba.novadeck.link"

class NavigationTest {
    private val navigation = Navigation(Relay(dev = false))

    @Test
    fun `the view's own origin stays, with a tap or without`() {
        for (url in listOf("$own/", "$own/app/", "$own/?paired", "$own/app/files/a.txt?x=1#y", "$own:443/"))
            for (gesture in listOf(true, false)) assertEquals(url, Verdict.Stay, navigation.verdict(own, url, gesture))
    }

    @Test
    fun `another https site opens in the browser on a tap, and nowhere without one`() {
        for (url in listOf("https://example.com/", "https://novadeck.dev/docs", "https://novadeck.link/")) {
            assertEquals(url, Verdict.Browser, navigation.verdict(own, url, gesture = true))
            assertEquals(url, Verdict.Cancel, navigation.verdict(own, url, gesture = false))
        }
    }

    @Test
    fun `another computer's origin is refused by every route, a pairing link included`() {
        for (url in listOf("$other/", "$other/app/", "$other/?add#t1.key.code", "$other/#t1.key.code"))
            for (gesture in listOf(true, false)) assertEquals(url, Verdict.Refuse, navigation.verdict(own, url, gesture))
    }

    @Test
    fun `another computer's address is refused however it is spelled`() {
        val host = other.removePrefix("https://")
        for (url in listOf(
            "https://u@$host/?add#t1.key.code",
            "https://u:p@$host/",
            "https://$host./?add#t1.key.code",
            "https://$host:8443/?add#t1.key.code",
            "https://${host.uppercase()}/#t1.key.code",
            "https://deeper.$host/",
            "https://not-a-slot.novadeck.link/#t1.key.code",
            "http://$host/",
            // The view's own address, spelled as some other origin.
            "$own./app/",
            "$own:8443/app/",
            "http://${own.removePrefix("https://")}/app/",
        )) for (gesture in listOf(true, false)) assertEquals(url, Verdict.Refuse, navigation.verdict(own, url, gesture))
    }

    @Test
    fun `a page of the view's own origin stays, whatever its path, query or fragment holds`() {
        for (url in listOf(
            "$own/app/?q=a|b",
            "$own/app/?q=^{x}`",
            "$own/app/#x{y}",
            "$own/app/%zz",
            "$own/app/?q=100%",
            "$own/app/[1]",
            "https://u@${own.removePrefix("https://")}/app/",
        )) {
            assertEquals(url, Verdict.Stay, navigation.verdict(own, url, gesture = false))
            assertTrue(url, navigation.onOrigin(own, url))
        }
        assertEquals(Mark.ReachedApp, navigation.mark(own, "$own/app/?q=a|b#x{y}"))
    }

    @Test
    fun `a url the reader can't make out is refused`() {
        for (url in listOf(
            "https://exa mple.com/",
            "https://example.com/a b",
            "https://example.com/\n",
            "https://[::1]/",
            "https://example.com:99999/",
            "https://example.com:8x/",
            "https://exa\\mple.com/",
            "https://example.com\\@$own/",
        )) for (gesture in listOf(true, false)) assertEquals(url, Verdict.Refuse, navigation.verdict(own, url, gesture))
    }

    @Test
    fun `every other scheme is refused, with a tap or without`() {
        for (url in listOf(
            "http://example.com/",
            "http://abcdefghijklmnopqrstuvwxyz.novadeck.link/",
            "intent://example.com/#Intent;scheme=https;package=com.android.chrome;end",
            "market://details?id=dev.novadeck.app",
            "tel:123",
            "mailto:someone@example.com",
            "sms:123",
            "blob:$own/1234-5678",
            "data:text/html,<h1>hello</h1>",
            "about:blank",
            "about:srcdoc",
            "javascript:alert(1)",
            "file:///sdcard/a.html",
            "content://dev.novadeck.app/a",
            "novadeck://open",
            "https:///no-host",
            "",
        )) for (gesture in listOf(true, false)) assertEquals(url, Verdict.Refuse, navigation.verdict(own, url, gesture))
    }

    @Test
    fun `a look-alike of the view's origin is not the view's origin`() {
        for (url in listOf(
            "$own.evil.example/",
            "https://abcdefghijklmnopqrstuvwxyz.novadeck.link@evil.example/",
            "https://evil.example/$own",
            "$own:8443/",
        )) assertFalse(url, navigation.verdict(own, url, gesture = false) == Verdict.Stay)
    }

    @Test
    fun `the last guard knows the view's own origin from any other`() {
        assertTrue(navigation.onOrigin(own, "$own/app/"))
        assertFalse(navigation.onOrigin(own, "$other/app/"))
        assertFalse(navigation.onOrigin(own, "about:blank"))
        assertFalse(navigation.onOrigin(own, "data:text/html,x"))
    }

    @Test
    fun `the loader's marks are read from the top-level url of the view's own origin`() {
        assertEquals(Mark.Paired, navigation.mark(own, "$own/?paired"))
        assertEquals(Mark.Unpaired, navigation.mark(own, "$own/?unpaired"))
        assertEquals(Mark.ReachedApp, navigation.mark(own, "$own/app/"))
        assertEquals(Mark.ReachedApp, navigation.mark(own, "$own/app/index.html?x#y"))
        assertEquals(Mark.Paired, navigation.mark(own, "$own/?paired#anything"))
    }

    @Test
    fun `nothing else is a mark`() {
        for (url in listOf(
            "$own/",
            "$own/?add",
            "$own/?paired=1",
            "$own/?paired&x",
            "$own/x?paired",
            "$own/app",
            "$own/apparatus/",
            "$own/#?paired",
            "$other/?paired",
            "$other/app/",
            "https://example.com/?unpaired",
            "about:blank",
        )) assertNull(url, navigation.mark(own, url))
    }

    @Test
    fun `only a live main frame can request a native confirmation`() {
        val page = PoolChannel(false)
        assertNull(page.receive("1 unpair", false, true, true, false))
        assertNull(page.receive("1 unpair", true, false, true, false))
        assertNull(page.receive("1 unpair", true, true, false, false))
        assertNull(page.receive("2 pair", true, true, true, false))
        assertNull(page.receive("1 signOut", true, true, true, true))
        assertEquals("1 ok", page.receive("1 unpair", true, true, true, false))
        assertNull(page.receive("1 pair", true, true, true, false))
    }

    @Test
    fun onlyThePoolPageCanReportATerminalClose() {
        for (text in listOf("1 signedOut moved", "1 signedOut revoked")) {
            val page = PoolChannel(false)
            assertNull(page.receive("1 signedOut", true, true, true, false))
            assertNull(page.receive("1 signedOut offline", true, true, true, false))
            assertNull(page.receive(text, false, true, true, false))
            assertNull(page.receive(text, true, false, true, false))
            assertNull(page.receive(text, true, true, false, false))
            assertNull(PoolChannel(true).receive(text, true, true, true, true))
            assertEquals("1 ok", page.receive(text, true, true, true, false))
            assertNull(page.receive(text, true, true, true, false))
        }
    }

    @Test
    fun aReloadCannotReportSuccess() {
        val page = PoolChannel(true)
        assertEquals(false, page.interrupted())
        assertEquals("1 authorized", page.receive("1 signOut", true, true, true, true))
        assertEquals(true, page.interrupted())
        assertNull(page.receive("1 told", true, true, true, true))
    }

    @Test
    fun `only a dedicated view can authorize one sign-out and report its result once`() {
        val page = PoolChannel(true)
        assertNull(page.receive("1 told", true, true, true, true))
        assertNull(page.receive("1 signOut", true, true, true, false))
        assertEquals("1 authorized", page.receive("1 signOut", true, true, true, true))
        assertNull(page.receive("1 signOut", true, true, true, true))
        assertNull(page.receive("1 told", true, false, true, true))
        assertNull(page.receive("1 told", false, true, true, true))
        assertNull(page.receive("1 told", true, true, false, true))
        assertNull(page.receive("1 told", true, true, true, false))
        assertEquals("1 ok", page.receive("1 unconfirmed", true, true, true, true))
        assertNull(page.receive("1 told", true, true, true, true))
    }
}
