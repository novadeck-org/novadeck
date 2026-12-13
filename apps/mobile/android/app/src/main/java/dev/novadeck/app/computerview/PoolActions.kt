package dev.novadeck.app.computerview

import java.io.IOException

/** The replacement and sign-out calls of ComputerViews. Keep the link only
 * in memory, and retire the old store on disk before asking its page. */
internal class PoolActions(
    private val keeper: Keeper,
    private val hide: () -> Unit,
    private val showSignOut: (Row, timeout: () -> Unit) -> Unit,
) {
    private class Attempt(val row: Row, val answer: (Boolean) -> Unit)

    private var attempt: Attempt? = null
    private var pending: Invite.Link? = null
    val signingOut get() = attempt != null
    val busy get() = signingOut || pending != null

    fun destroy() {
        attempt = null
        pending = null
    }

    fun replace(link: Invite.Link) {
        check(!busy)
        pending = link
    }

    fun cancelReplacement() {
        if (!signingOut) pending = null
    }

    fun finish(replace: Boolean): Invite.Link? {
        check(!signingOut && keeper.current() == null && keeper.blocked == null)
        keeper.acknowledge()
        val link = pending
        pending = null
        return if (replace) link else null
    }

    fun unpair(id: String, replace: Boolean, done: (Boolean) -> Unit) {
        check(!signingOut && replace == (pending != null))
        val row = checkNotNull(keeper.current()?.takeIf { it.id == id })
        val canAsk = keeper.mayOpen(row)
        keeper.beginUnpair(id)
        val current = Attempt(row, done)
        attempt = current
        val timeout = { if (attempt === current) complete("1 unconfirmed") }
        if (!canAsk) return timeout()
        try {
            showSignOut(row, timeout)
        } catch (_: Exception) {
            timeout()
        }
    }

    fun complete(result: String): Boolean {
        val current = attempt ?: return false
        attempt = null
        hide()
        val resolved = current.row.resolvedBy(result)
        // The deletion record and warning already survive a crash.
        try {
            if (resolved) keeper.acknowledge()
            keeper.remove(current.row.id)
        } catch (_: IOException) {
            // The next cold start settles the ledger.
        }
        current.answer(resolved)
        return true
    }
}
