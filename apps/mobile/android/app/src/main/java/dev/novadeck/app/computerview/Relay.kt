package dev.novadeck.app.computerview

/** How a scanned or pasted text reads as a pairing link. */
sealed interface Invite {
    /** A computer's link: its canonical origin, and the fragment only its own loader may read. */
    data class Link(val origin: String, val fragment: String) : Invite {
        // The fragment is the invite: nothing that prints a link prints it.
        override fun toString() = "Link($origin)"
    }

    /** A pairing link for a relay this app isn't built for. Only its host is kept. */
    data class OtherRelay(val host: String) : Invite

    data object NotALink : Invite
}

/**
 * Which origins are computers (mobile-rfc §3.3): https, a slot-shaped first label under a relay
 * domain built into the app, and nothing else. Native code checks this itself, for every link
 * and every navigation.
 *
 * `dev` (debug builds only) also takes a relay on this machine, `http://<slot>.localhost:<port>`,
 * which a dev build reaches through `adb reverse`.
 */
class Relay(private val dev: Boolean) {
    private val domains = setOf("novadeck.link")
    private val slot = Regex("^[a-z2-7]{26}$")

    // Presence, characters and a length cap. What it means is the loader's business.
    private val fragment = Regex("^[A-Za-z0-9._-]{8,200}$")

    /** A URL with an authority, in parts. `rest` is everything from the path on, as written. */
    private class Parts(val scheme: String, val userInfo: String?, val host: String, val port: Int?, val rest: String) {
        val path get() = rest.substringBefore('#').substringBefore('?')
        val query get() = rest.substringBefore('#').substringAfter('?', "").takeIf { '?' in rest.substringBefore('#') }
        val fragment get() = rest.substringAfter('#', "").takeIf { '#' in rest }
    }

    private val shape = Regex("^([A-Za-z][A-Za-z0-9+.-]*)://([^/?#]*)(.*)$", RegexOption.DOT_MATCHES_ALL)
    private val hostShape = Regex("^[a-z0-9._-]+$")

    /**
     * Reads a URL by hand. The authority is read strictly, as every decision here is about it;
     * the rest is kept as written, since a web view's own URLs hold characters in a path, query
     * or fragment that a stricter reader refuses (`|`, `{`, a bare `%`), and a page of the
     * view's own origin must not look like another's for one.
     */
    private fun parse(url: String): Parts? {
        if (url.any { it <= ' ' || it == '\u007f' }) return null
        // A web view reads a backslash before the query as a slash. Its own URLs never hold one there.
        if ('\\' in url.takeWhile { it != '?' && it != '#' }) return null
        val (scheme, authority, rest) = shape.find(url)?.destructured ?: return null
        val userInfo = if ('@' in authority) authority.substringBeforeLast('@') else null
        val hostPort = authority.substringAfterLast('@')
        // No address in brackets: no computer has one, and nothing here opens one.
        val host = hostPort.substringBefore(':').lowercase()
        if (!hostShape.matches(host)) return null
        val port = if (':' in hostPort) hostPort.substringAfter(':') else null
        if (port != null && !Regex("^[0-9]{0,5}$").matches(port)) return null
        val number = port?.takeIf { it.isNotEmpty() }?.toInt()
        if (number != null && number > 65535) return null
        return Parts(scheme.lowercase(), userInfo, host, number, rest)
    }

    /** `scheme://host[:port]` of a URL with a host, lower-cased, without the scheme's usual port, or null. */
    fun originOf(url: String): String? {
        val parts = parse(url) ?: return null
        val usual = (parts.scheme == "https" && parts.port == 443) || (parts.scheme == "http" && parts.port == 80)
        val port = if (parts.port == null || usual) "" else ":${parts.port}"
        return "${parts.scheme}://${parts.host}$port"
    }

    /** The scheme of any URL, with a host or not (`blob`, `data`, `intent`), lower-cased. */
    fun schemeOf(url: String): String? =
        Regex("^([A-Za-z][A-Za-z0-9+.-]*):").find(url)?.groupValues?.get(1)?.lowercase()

    /** The canonical origin when `url` is on a computer's origin, whatever its path. */
    fun computerOrigin(url: String): String? = parse(url)?.let(::computerOrigin)

    private fun computerOrigin(parts: Parts): String? {
        if (parts.userInfo != null) return null
        val label = parts.host.substringBefore('.')
        val rest = parts.host.substringAfter('.', "")
        if (!slot.matches(label)) return null
        val port = parts.port
        return when {
            parts.scheme == "https" && rest in domains && (port == null || port == 443) -> "https://${parts.host}"
            dev && parts.scheme == "http" && rest == "localhost" && port != null && port in 1024..65535 ->
                "http://${parts.host}:$port"
            else -> null
        }
    }

    /**
     * Whether a URL's host is under a relay's domain, however the URL spells it: with a name
     * and password, a port, a dot after the host, any scheme. Every computer lives there, so a
     * view treats all of it but its own origin as another computer, the spellings that aren't
     * anyone's canonical origin included: a web view still loads them.
     */
    fun underRelay(url: String): Boolean {
        val host = parse(url)?.host?.removeSuffix(".") ?: return false
        return domains.any { host.endsWith(".$it") } || (dev && host.endsWith(".localhost"))
    }

    /** Reads a scanned or pasted text: a computer's origin, no path or query, and a well-formed fragment. */
    fun invite(text: String): Invite {
        val parts = parse(text.trim()) ?: return Invite.NotALink
        val found = parts.fragment ?: return Invite.NotALink
        val bare = (parts.path.isEmpty() || parts.path == "/") && parts.query == null
        if (!bare || !fragment.matches(found) || parts.userInfo != null) return Invite.NotALink
        val origin = computerOrigin(parts)
        if (origin != null) return Invite.Link(origin, found)
        // Under this app's relay and still not a computer's link: a damaged one, not another relay's.
        if (underRelay(text.trim()) || parts.host.removeSuffix(".") in domains) return Invite.NotALink
        // The same shape on another https host: someone's own relay, which their browser opens.
        return if (parts.scheme == "https") Invite.OtherRelay(parts.host) else Invite.NotALink
    }
}
