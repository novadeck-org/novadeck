package dev.novadeck.app.computerview

/** What a computer view does with a main-frame navigation (mobile-rfc §3.3). */
enum class Verdict {
    /** The view's own origin: it loads. */
    Stay,

    /** Another https site, on the person's tap: the phone's browser opens it. */
    Browser,

    /** Another https site, with no tap behind it: nothing happens. */
    Cancel,

    /** Everything else, another computer's origin included: never loaded, never handed on. */
    Refuse,
}

/** What the loader says happened, in the view's top-level URL (mobile-rfc §3.6). */
enum class Mark { Paired, Unpaired, ReachedApp }

class Navigation(private val relay: Relay) {
    /**
     * The verdict for a main-frame navigation of the view whose origin is `own`. `gesture` is the
     * platform's word that a tap started it; a redirect hop reports none, even after a tap.
     */
    fun verdict(own: String, url: String, gesture: Boolean): Verdict {
        val origin = relay.originOf(url)
        return when {
            origin != null && origin == own -> Verdict.Stay
            // A view never moves to another computer, and never hands one's link to anything:
            // not the browser either, whose launch the phone may log with the link in it.
            relay.underRelay(url) -> Verdict.Refuse
            relay.schemeOf(url) == "https" && origin != null -> if (gesture) Verdict.Browser else Verdict.Cancel
            else -> Verdict.Refuse
        }
    }

    /** Whether a top-level URL is on the view's own origin: the last guard, after every load. */
    fun onOrigin(own: String, url: String): Boolean = relay.originOf(url) == own

    /** The mark in a top-level URL of the view's own origin, if it carries one. */
    fun mark(own: String, url: String): Mark? {
        if (!onOrigin(own, url)) return null
        val rest = url.substringBefore('#').substringAfter("://").substringAfter('/', "")
        val path = "/" + rest.substringBefore('?')
        val query = rest.substringAfter('?', "")
        return when {
            path == "/" && query == "paired" -> Mark.Paired
            path == "/" && query == "unpaired" -> Mark.Unpaired
            path.startsWith("/app/") -> Mark.ReachedApp
            else -> null
        }
    }
}

/** One instance per view. A URL can never grant a sign-out on its own. */
internal class PoolChannel(private val signingOut: Boolean) {
    private var authorized = false
    private var finished = false
    private var document = 0

    /** Closing a view has to wait for the WebView callback to return. Recheck
     * the sending document and URL before consuming its one request. */
    fun request(text: String, main: Boolean, sameOrigin: Boolean, live: Boolean, atSignOut: Boolean, url: String):
        ((String?, (String) -> Boolean) -> String)? {
        if (!main || !sameOrigin || !live || finished) return null
        val source = document
        return { current, act ->
            if (source != document || current != url) "1 refused"
            else when (val answer = receive(text, main, sameOrigin, live, atSignOut)) {
                null -> "1 refused"
                "1 ok" -> if (act(text)) answer else "1 refused"
                else -> answer
            }
        }
    }

    // A new document must never inherit the previous document's authorization.
    fun interrupted(): Boolean {
        document++
        if (!authorized) return false
        finished = true
        return true
    }

    fun receive(text: String, main: Boolean, sameOrigin: Boolean, live: Boolean, atSignOut: Boolean): String? {
        if (!main || !sameOrigin || !live || finished) return null
        if (!signingOut) {
            when (text) {
                "1 pair", "1 unpair", "1 signedOut moved", "1 signedOut revoked" -> Unit
                else -> return null
            }
        } else {
            if (!atSignOut) return null
            if (!authorized) {
                if (text != "1 signOut") return null
                authorized = true
                return "1 authorized"
            }
            if (text != "1 told" && text != "1 empty" && text != "1 unconfirmed") return null
        }
        finished = true
        return "1 ok"
    }
}
