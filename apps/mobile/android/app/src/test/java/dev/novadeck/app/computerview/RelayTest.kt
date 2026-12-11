package dev.novadeck.app.computerview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val slot = "abcdefghijklmnopqrstuvwxyz"
private const val other = "zyxwvutsrqponmlkjihgfedcba"
private const val fragment = "t1.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdEfG.0123456789ABCDEF"

class RelayTest {
    private val relay = Relay(dev = false)
    private val dev = Relay(dev = true)

    @Test
    fun `a computer is https, a slot under a built-in relay domain, on the default port`() {
        assertEquals("https://$slot.novadeck.link", relay.computerOrigin("https://$slot.novadeck.link"))
        assertEquals("https://$slot.novadeck.link", relay.computerOrigin("https://$slot.novadeck.link/app/x?y#z"))
        assertEquals("https://$slot.novadeck.link", relay.computerOrigin("HTTPS://${slot.uppercase()}.NOVADECK.LINK/"))
        assertEquals("https://$slot.novadeck.link", relay.computerOrigin("https://$slot.novadeck.link:443/"))
    }

    @Test
    fun `nothing else is a computer`() {
        for (url in listOf(
            "http://$slot.novadeck.link/",
            "https://$slot.novadeck.link:8443/",
            "https://novadeck.link/",
            "https://www.novadeck.link/",
            "https://${slot.dropLast(1)}.novadeck.link/",
            "https://${slot}a.novadeck.link/",
            "https://${slot.dropLast(1)}1.novadeck.link/",
            "https://$slot.novadeck.link.evil.example/",
            "https://$slot.evil.example/",
            "https://$slot.sub.novadeck.link/",
            "https://user@$slot.novadeck.link/",
            "https://user:pass@$slot.novadeck.link/",
            "https://$slot.novadeck.link@evil.example/",
            "https://evil.example/#https://$slot.novadeck.link",
            "https://evil.example\\@$slot.novadeck.link/",
            "intent://$slot.novadeck.link/#Intent;scheme=https;end",
            "blob:https://$slot.novadeck.link/1234",
            "data:text/html,hello",
            "about:blank",
            "javascript:alert(1)",
            "file:///data/data/dev.novadeck.app/files/computers.json",
            "$slot.novadeck.link",
            "",
        )) assertNull(url, relay.computerOrigin(url))
    }

    @Test
    fun `a relay on this machine is a computer in a debug build only`() {
        assertEquals("http://$slot.localhost:8787", dev.computerOrigin("http://$slot.localhost:8787/"))
        assertNull(relay.computerOrigin("http://$slot.localhost:8787/"))
        assertNull(dev.computerOrigin("http://$slot.localhost/"))
        assertNull(dev.computerOrigin("http://$slot.localhost:80/"))
        assertNull(dev.computerOrigin("https://$slot.localhost:8787/"))
        assertNull(dev.computerOrigin("http://$slot.novadeck.link:8787/"))
        assertNull(dev.computerOrigin("http://localhost:8787/"))
    }

    @Test
    fun `an origin is the scheme, host and port, and nothing for a url with no host`() {
        assertEquals("https://example.com", relay.originOf("https://Example.COM/a?b#c"))
        assertEquals("http://example.com:8080", relay.originOf("http://example.com:8080/"))
        assertEquals("https://example.com", relay.originOf("https://example.com:443/"))
        assertEquals("https://example.com:80", relay.originOf("https://example.com:80/"))
        assertNull(relay.originOf("blob:https://example.com/1"))
        assertNull(relay.originOf("about:blank"))
        assertNull(relay.originOf("not a url"))
    }

    @Test
    fun `a pairing link is a computer's bare origin with a well-formed fragment`() {
        assertEquals(
            Invite.Link("https://$slot.novadeck.link", fragment),
            relay.invite("https://$slot.novadeck.link/#$fragment"),
        )
        assertEquals(
            Invite.Link("https://$slot.novadeck.link", fragment),
            relay.invite("  https://$slot.novadeck.link#$fragment\n"),
        )
    }

    @Test
    fun `anything else isn't a link`() {
        for (text in listOf(
            "",
            "hello",
            "https://$slot.novadeck.link/",
            "https://$slot.novadeck.link/#",
            "https://$slot.novadeck.link/#short",
            "https://$slot.novadeck.link/#${"a".repeat(201)}",
            "https://$slot.novadeck.link/#t1.<script>",
            "https://$slot.novadeck.link/#t1.abc%20def",
            "https://$slot.novadeck.link/app/#$fragment",
            "https://$slot.novadeck.link/?add#$fragment",
            "https://$slot.novadeck.link/?x=1#$fragment",
            "https://user@$slot.novadeck.link/#$fragment",
            "http://$slot.novadeck.link/#$fragment",
            "http://$slot.localhost:8787/#$fragment",
            "http://relay.example/#$fragment",
            "intent://$slot.novadeck.link/#$fragment",
            "https://$slot.novadeck.link/#$fragment https://$other.novadeck.link/#$fragment",
        )) assertEquals(text, Invite.NotALink, relay.invite(text))
    }

    @Test
    fun `the same shape on another https host is another relay's link, kept as its host alone`() {
        assertEquals(Invite.OtherRelay("$slot.relay.example"), relay.invite("https://$slot.Relay.Example/#$fragment"))
        assertEquals(Invite.OtherRelay("relay.example"), relay.invite("https://relay.example:8443/#$fragment"))
    }

    @Test
    fun `a damaged link under this app's relay is no link, and no other relay's either`() {
        for (text in listOf(
            "https://$slot.novadeck.link:8443/#$fragment",
            "https://$slot.novadeck.link./#$fragment",
            "https://not-a-slot.novadeck.link/#$fragment",
            "https://deeper.$slot.novadeck.link/#$fragment",
            "https://novadeck.link/#$fragment",
        )) assertEquals(text, Invite.NotALink, relay.invite(text))
    }

    @Test
    fun `everything under a relay's domain is a computer's ground, however a url spells it`() {
        for (url in listOf(
            "https://$slot.novadeck.link/",
            "https://u:p@$slot.novadeck.link/",
            "https://$slot.novadeck.link./",
            "https://$slot.NOVADECK.link:8443/x?y#z",
            "http://anything.novadeck.link/",
            "https://a.b.novadeck.link/",
        )) assertTrue(url, relay.underRelay(url))
        for (url in listOf(
            "https://novadeck.link/",
            "https://example.com/",
            "https://novadeck.link.example.com/",
            "https://notnovadeck.link/",
            "https://example.com/?next=https://$slot.novadeck.link/",
            "https://$slot.localhost:8789/",
            "about:blank",
        )) assertFalse(url, relay.underRelay(url))
        assertTrue(dev.underRelay("http://$slot.localhost:8789/"))
    }

    @Test
    fun `a url keeps its origin whatever its path, query or fragment holds`() {
        val origin = "https://$slot.novadeck.link"
        for (rest in listOf("/a|b", "/?q=^{x}`", "/#x{y}", "/%zz", "/?q=a\\b", "?x", "#y", ""))
            assertEquals(rest, origin, relay.originOf("$origin$rest"))
        assertNull(relay.originOf("$origin\\x/"))
        assertNull(relay.originOf("$origin/a b"))
    }

    @Test
    fun `a debug build takes a link to a relay on this machine`() {
        assertEquals(
            Invite.Link("http://$slot.localhost:8789", fragment),
            dev.invite("http://$slot.localhost:8789/#$fragment"),
        )
    }
}
