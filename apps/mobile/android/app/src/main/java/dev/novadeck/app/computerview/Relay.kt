package dev.novadeck.app.computerview

import java.net.URI
import java.net.URISyntaxException

/** How a scanned or pasted text reads as a pairing link. */
sealed interface Invite {
    /** A computer's link: its canonical origin, and the fragment only its own loader may read. */
    data class Link(val origin: String, val fragment: String) : Invite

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

    private fun parse(url: String): URI? =
        try {
            URI(url).takeIf { it.isAbsolute && !it.isOpaque }
        } catch (_: URISyntaxException) {
            null
        }

    /** `scheme://host[:port]` of a hierarchical URL, lower-cased, without the scheme's usual port, or null. */
    fun originOf(url: String): String? {
        val uri = parse(url) ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        val usual = (scheme == "https" && uri.port == 443) || (scheme == "http" && uri.port == 80)
        val port = if (uri.port == -1 || usual) "" else ":${uri.port}"
        return "$scheme://$host$port"
    }

    /** The scheme of any URL, hierarchical or not (`blob`, `data`, `intent`), lower-cased. */
    fun schemeOf(url: String): String? =
        Regex("^([A-Za-z][A-Za-z0-9+.-]*):").find(url)?.groupValues?.get(1)?.lowercase()

    /** The canonical origin when `url` is on a computer's origin, whatever its path. */
    fun computerOrigin(url: String): String? {
        val uri = parse(url) ?: return null
        if (uri.rawUserInfo != null) return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        val label = host.substringBefore('.')
        val rest = host.substringAfter('.', "")
        if (!slot.matches(label)) return null
        return when {
            scheme == "https" && rest in domains && (uri.port == -1 || uri.port == 443) -> "https://$host"
            dev && scheme == "http" && rest == "localhost" && uri.port in 1024..65535 -> "http://$host:${uri.port}"
            else -> null
        }
    }

    /** Reads a scanned or pasted text: a computer's origin, no path or query, and a well-formed fragment. */
    fun invite(text: String): Invite {
        val uri = parse(text.trim()) ?: return Invite.NotALink
        val found = uri.rawFragment ?: return Invite.NotALink
        val bare = (uri.rawPath.isNullOrEmpty() || uri.rawPath == "/") && uri.rawQuery == null
        if (!bare || !fragment.matches(found) || uri.rawUserInfo != null) return Invite.NotALink
        val origin = computerOrigin(text.trim())
        if (origin != null) return Invite.Link(origin, found)
        val host = uri.host?.lowercase() ?: return Invite.NotALink
        // The same shape on another https host: someone's own relay, which their browser opens.
        return if (uri.scheme.equals("https", ignoreCase = true)) Invite.OtherRelay(host) else Invite.NotALink
    }
}
