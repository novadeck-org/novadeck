package dev.novadeck.app.computerview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private const val origin = "https://gggggggggggggggggggggggggg.novadeck.link"
private val other = Invite.Link("https://hhhhhhhhhhhhhhhhhhhhhhhhhh.novadeck.link", "test")

class PoolActionsTest {
    private val phone = Phone()
    private val process = phone.start()
    private val keeper = process.keeper
    private val row = keeper.add(origin).row
    private val results = mutableListOf<Boolean>()
    private val timers = mutableListOf<() -> Unit>()
    private var closes = 0
    private val actions = PoolActions(keeper, { closes++ }) { old, timeout ->
        assertFalse(keeper.mayOpen(old))
        assertTrue(keeper.computers.unconfirmed)
        assertTrue(old.storeId in keeper.computers.deletions)
        timers += timeout
    }

    @Test
    fun `finish consumes a replacement once after the authorized result and ignores a late timer`() {
        keeper.paired(row.id)
        actions.replace(other)
        assertThrows(IllegalStateException::class.java) { actions.unpair(row.id, false, results::add) }
        actions.unpair(row.id, true, results::add)
        assertThrows(IllegalStateException::class.java) { actions.finish(true) }
        actions.cancelReplacement()
        assertTrue(actions.complete("1 told"))
        assertFalse(actions.complete("1 unconfirmed"))
        assertFalse(keeper.computers.unconfirmed)
        assertEquals(other, actions.finish(true))
        assertNull(actions.finish(true))
        val next = keeper.add(other.origin).row
        actions.unpair(next.id, false, results::add)
        timers.first()()
        assertTrue(actions.signingOut)
        timers.last()()
        assertEquals(listOf(true, false), results)
        assertEquals(2, closes)
    }

    @Test
    fun `timeout leaves a warning until finish acknowledges it`() {
        actions.replace(other)
        actions.unpair(row.id, true, results::add)
        timers.single()()
        assertFalse(actions.complete("1 told"))
        assertTrue(keeper.computers.unconfirmed)
        assertEquals(listOf(false), results)
        assertEquals(other, actions.finish(true))
        assertFalse(keeper.computers.unconfirmed)
    }

    @Test
    fun `only a never-paired row can resolve with an empty store`() {
        actions.unpair(row.id, false, results::add)
        assertTrue(actions.complete("1 empty"))
        assertEquals(listOf(true), results)
        assertFalse(keeper.computers.unconfirmed)
        assertNull(actions.finish(false))
    }

    @Test
    fun `a missing device on a paired phone is unconfirmed even with a readable store`() {
        keeper.paired(row.id)
        actions.unpair(row.id, false, results::add)
        assertTrue(actions.complete("1 empty"))
        assertEquals(listOf(false), results)
        assertTrue(keeper.computers.unconfirmed)
    }

    @Test
    fun `a restored row without a store keeps its warning on disk`() {
        keeper.paired(row.id)
        process.flush()
        phone.marker = MarkerRead.Absent
        val restored = phone.start().keeper
        val after = checkNotNull(restored.current())
        assertNull(after.storeId)
        assertFalse(after.resolvedBy("1 empty"))
        val views = PoolActions(restored, {}) { _, _ -> error("no store to open") }
        views.unpair(after.id, false, results::add)
        assertEquals(listOf(false), results)
        assertTrue(phone.start().keeper.computers.unconfirmed)
    }

    @Test
    fun `a destroyed view leaves cleanup and the warning for the next process`() {
        actions.unpair(row.id, false, results::add)
        actions.destroy()
        timers.single()()
        assertTrue(results.isEmpty())
        assertTrue(phone.start().keeper.computers.unconfirmed)
    }

    @Test
    fun `a queued action rechecks the URL and document before consuming the channel`() {
        val page = PoolChannel(false)
        val url = "$origin/app/"
        val calls = mutableListOf<String>()
        fun queued() = checkNotNull(page.request("1 unpair", true, true, true, false, url))
        assertEquals("1 refused", queued()(null, calls::add))
        assertEquals("1 refused", queued()("$origin/", calls::add))
        val beforeReload = queued()
        page.interrupted()
        assertEquals("1 refused", beforeReload(url, calls::add))
        assertTrue(calls.isEmpty())
        assertEquals("1 ok", queued()(url, calls::add))
        assertEquals(listOf("1 unpair"), calls)
        assertNull(page.request("1 unpair", true, true, true, false, url))
        val refused = PoolChannel(false).request("1 pair", true, true, true, false, url)!!
        assertEquals("1 refused", refused(url) { false })
    }

    @Test
    fun `empty is exclusive to a dedicated view after authorization`() {
        val page = PoolChannel(true)
        assertNull(PoolChannel(false).receive("1 empty", true, true, true, true))
        assertNull(page.receive("1 empty", true, true, true, true))
        assertEquals("1 authorized", page.receive("1 signOut", true, true, true, true))
        assertNull(page.receive("1 empty", true, true, true, false))
        assertEquals("1 ok", page.receive("1 empty", true, true, true, true))
        assertNull(page.receive("1 told", true, true, true, true))
    }
}
