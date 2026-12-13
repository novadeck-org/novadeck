package dev.novadeck.app.computerview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private const val g = "https://gggggggggggggggggggggggggg.novadeck.link"
private const val h = "https://hhhhhhhhhhhhhhhhhhhhhhhhhh.novadeck.link"

class KeeperTest {
    private val phone = Phone()

    /** A computer paired in a process that lived long enough for WebView to write it down. */
    private fun paired(origin: String, key: String): Row {
        val process = phone.start()
        val row = process.keeper.add(origin).row
        process.write(row.storeId!!, key)
        process.keeper.paired(row.id)
        process.flush()
        return process.keeper.computers.row(row.id)!!
    }

    // The first start, and the install marker.

    @Test
    fun `the first start writes the marker, then its id into the list, then makes a spare it recorded first`() {
        val process = phone.start()
        val spare = process.keeper.computers.spare!!
        assertEquals(listOf("marker id1", "save", "save", "create $spare"), phone.log)
        assertEquals("id1", process.keeper.computers.deviceId)
        assertEquals(MarkerRead.Value("id1"), phone.marker)
        assertTrue(spare.startsWith(storePrefix))
        assertEquals(listOf(StoreMeta(spare, confirmed = false)), process.keeper.computers.stores)
    }

    @Test
    fun `a start interrupted between the marker and the list finishes as a first start`() {
        phone.marker = MarkerRead.Value("written")
        assertEquals(Start.First, phone.Process().keeper.start(true))
        assertEquals("written", phone.list?.deviceId)
    }

    @Test
    fun `a matching marker changes nothing`() {
        val row = paired(g, "key of G")
        val process = phone.Process()
        assertEquals(Start.Match, process.keeper.start(true))
        assertEquals(row, process.keeper.listed().single())
        assertTrue(process.keeper.mayOpen(row))
    }

    @Test
    fun `a list with no marker came from a backup, and every store it names is retired before anything opens`() {
        val row = paired(g, "key of G")
        val spare = phone.list!!.spare!!
        phone.marker = MarkerRead.Absent
        val process = phone.Process()
        assertEquals(Start.Restore, process.keeper.start(true))
        val restored = process.keeper.listed().single()
        assertEquals(row.name, restored.name)
        assertTrue(restored.pairAgain)
        assertNull(restored.storeId)
        assertFalse(process.keeper.mayOpen(restored))
        // The stores came with the backup here, as a transfer between phones may bring them.
        assertFalse(row.storeId!! in process.names())
        assertFalse(spare in process.names())
        assertNotEquals(spare, process.keeper.computers.spare)
        assertNotEquals("id1", process.keeper.computers.deviceId)
    }

    @Test
    fun `a marker that differs is a restore too, and the list adopts this phone's`() {
        paired(g, "key of G")
        phone.marker = MarkerRead.Value("another phone")
        val process = phone.Process()
        assertEquals(Start.Restore, process.keeper.start(true))
        assertEquals("another phone", process.keeper.computers.deviceId)
        assertEquals(Start.Match, phone.Process().keeper.start(true))
    }

    @Test
    fun `a restored computer pairs again in a fresh store, and is never retired a second time`() {
        val before = paired(g, "key of G")
        phone.marker = MarkerRead.Absent
        val restored = phone.start()
        val again = restored.keeper.add(g)
        assertFalse(again.already)
        assertEquals(before.id, again.row.id)
        assertNotEquals(before.storeId, again.row.storeId)
        assertEquals(emptySet<String>(), restored.dataOf(again.row.storeId!!))
        restored.keeper.paired(again.row.id)
        restored.flush()
        val next = phone.Process()
        assertEquals(Start.Match, next.keeper.start(true))
        assertEquals(again.row.storeId, next.keeper.listed().single().storeId)
        assertFalse(next.keeper.listed().single().pairAgain)
    }

    @Test
    fun `a marker that can't be read blocks everything and deletes nothing`() {
        val row = paired(g, "key of G")
        phone.marker = MarkerRead.Unreadable
        val before = phone.log.size
        val process = phone.Process()
        assertEquals(Start.Unreadable, process.keeper.start(true))
        assertEquals(Blocked.Locked, process.keeper.blocked)
        assertEquals(emptyList<String>(), phone.log.drop(before))
        assertFalse(process.keeper.mayOpen(row))
        assertThrows(IllegalStateException::class.java) { process.keeper.add(h) }
        assertEquals(setOf("key of G"), process.dataOf(row.storeId!!))
    }

    @Test
    fun `a marker that can be read again unblocks the same process, at the next ask`() {
        val row = paired(g, "key of G")
        phone.marker = MarkerRead.Unreadable
        val process = phone.Process()
        assertEquals(Start.Unreadable, process.keeper.start(true))
        assertEquals(Blocked.Locked, process.keeper.blocked)
        // The phone is unlocked.
        phone.marker = MarkerRead.Value("id1")
        assertEquals(Start.Match, process.keeper.start(true))
        assertNull(process.keeper.blocked)
        assertTrue(process.keeper.mayOpen(row))
    }

    @Test
    fun `a start the phone can't write blocks, deletes nothing, and is done again when it can`() {
        val row = paired(g, "key of G")
        phone.start().keeper.remove(row.id)
        phone.full = true
        val before = phone.log.size
        val process = phone.Process()
        assertEquals(Start.Unreadable, process.keeper.start(true))
        assertEquals(Blocked.Locked, process.keeper.blocked)
        assertThrows(IllegalStateException::class.java) { process.keeper.add(h) }
        assertFalse("save" in phone.log.drop(before))
        phone.full = false
        assertEquals(Start.Match, process.keeper.start(true))
        assertNull(process.keeper.blocked)
        assertEquals(emptyList<Row>(), process.keeper.listed())
    }

    @Test
    fun `a start tried twice in one process confirms nothing the first try made`() {
        val first = phone.start()
        first.flush()
        // The computer takes the spare WebView wrote down. The new spare dies unwritten.
        val row = first.keeper.add(g).row
        val spare = first.keeper.computers.spare!!
        val second = phone.Process()
        phone.full = true
        // This try makes the spare again, and then can't save.
        assertEquals(Start.Unreadable, second.keeper.start(true))
        assertTrue("create $spare" in phone.log)
        phone.full = false
        assertEquals(Start.Match, second.keeper.start(true))
        val stores = second.keeper.computers.stores.associate { it.id to it.confirmed }
        // WebView lists it now, by this process's own doing: that confirms nothing.
        assertTrue(spare in second.names())
        assertEquals(mapOf(row.storeId to true, spare to false), stores)
    }

    @Test
    fun `a restore drops a row that was being removed, with the rest of what it retires`() {
        val going = paired(h, "key of H")
        val process = phone.start()
        process.write(going.storeId!!, "more of H")
        assertFalse(process.keeper.remove(going.id))
        phone.marker = MarkerRead.Absent
        val restored = phone.start()
        assertNull(restored.keeper.computers.pool)
        phone.start()
        assertNull(phone.list!!.pool)
        assertEquals(emptyList<String>(), phone.list!!.deletions)
    }

    @Test
    fun `a confirmed store WebView no longer lists is forgotten, and its computer pairs again`() {
        val row = paired(g, "key of G")
        // Confirmed by a later process.
        phone.start().flush()
        phone.lose(row.storeId!!)
        val before = phone.log.size
        val process = phone.start()
        // Never made again under its old name: nothing would record the making.
        assertFalse("create ${row.storeId}" in phone.log.drop(before))
        val listed = process.keeper.listed().single()
        assertEquals("pairAgain", listed.state)
        assertFalse(process.keeper.mayOpen(listed))
        assertFalse(process.keeper.computers.stores.any { it.id == row.storeId })
        val again = process.keeper.add(g)
        assertEquals(row.id, again.row.id)
        assertNotEquals(row.storeId, again.row.storeId)
        assertTrue(process.keeper.mayOpen(again.row))
    }

    @Test
    fun `a row whose store nothing records can't open`() {
        val row = paired(g, "key of G")
        val process = phone.start()
        assertFalse(process.keeper.mayOpen(row.copy(storeId = "nd-computer-unknown")))
        assertFalse(process.keeper.mayOpen(row.copy(storeId = "Default")))
    }

    @Test
    fun `a WebView without profiles blocks everything, and its profiles are never touched`() {
        val process = phone.Process()
        assertEquals(Start.NoProfiles, process.keeper.start(false))
        assertEquals(Blocked.UpdateWebView, process.keeper.blocked)
        assertEquals(emptyList<String>(), phone.log)
    }

    @Test
    fun `a second start in one process does nothing, so it confirms nothing this process made`() {
        val process = phone.start()
        val before = phone.log.size
        assertEquals(Start.First, process.keeper.start(true))
        assertEquals(emptyList<String>(), phone.log.drop(before))
        assertEquals(listOf(false), process.keeper.computers.stores.map { it.confirmed })
    }

    // Adding.

    @Test
    fun `a new computer takes the spare, saved before anything loads, and a new spare is made`() {
        val process = phone.start()
        val spare = process.keeper.computers.spare!!
        val before = phone.log.size
        val added = process.keeper.add(g)
        assertEquals(Added(Row("id3", "Novadeck", g, spare, permanent = false, added = 3_000), already = false), added)
        val next = process.keeper.computers.spare!!
        assertNotEquals(spare, next)
        // The row, then the record of the next spare, then that spare itself.
        assertEquals(listOf("save", "save", "create $next"), phone.log.drop(before))
        assertEquals(listOf(spare, next), process.keeper.computers.stores.map { it.id })
    }

    @Test
    fun `one origin has one row, a link for a computer not finished reuses its row and store`() {
        val process = phone.start()
        val first = process.keeper.add(g)
        val second = process.keeper.add(g)
        assertEquals(first, second)
        assertEquals(1, process.keeper.listed().size)
    }

    @Test
    fun `a link for a computer listed and paired adds nothing`() {
        val row = paired(g, "key of G")
        val process = phone.start()
        val before = phone.log.size
        assertEquals(Added(row, already = true), process.keeper.add(g))
        assertEquals(emptyList<String>(), phone.log.drop(before))
    }

    @Test
    fun `a new pool cannot open without unpairing the current pool first`() {
        val process = phone.start()
        val row = process.keeper.add(g).row
        assertThrows(IllegalStateException::class.java) { process.keeper.add(h) }
        assertEquals(row, process.keeper.current())
        assertThrows(IllegalStateException::class.java) { process.keeper.beginUnpair("stale") }
        assertEquals(row, process.keeper.current())
    }

    @Test
    fun `a store is confirmed once WebView lists it in a later process`() {
        val first = phone.start()
        first.flush()
        assertEquals(listOf(false), first.keeper.computers.stores.map { it.confirmed })
        val second = phone.start()
        assertEquals(listOf(true), second.keeper.computers.stores.map { it.confirmed })
        assertEquals(first.keeper.computers.spare, second.keeper.computers.spare)
    }

    @Test
    fun `a store that lost its record to an early kill is made again and gets its own folder back`() {
        val first = phone.start()
        val row = first.keeper.add(g).row
        first.write(row.storeId!!, "key of G")
        first.keeper.paired(row.id)
        // Killed before WebView wrote anything down: the folders stay, the records don't.
        val second = phone.start()
        assertEquals(setOf(row.storeId, second.keeper.computers.spare), second.names())
        assertEquals(setOf("key of G"), second.dataOf(row.storeId))
        assertEquals(emptySet<String>(), second.dataOf(second.keeper.computers.spare!!))
    }

    @Test
    fun `two stores lost in a row are made again in the order they were first made`() {
        val first = phone.start()
        val one = first.keeper.add(g).row
        first.write(one.storeId!!, "key of G")
        first.keeper.remove(one.id)
        val two = first.keeper.add(h).row
        first.write(two.storeId!!, "key of H")
        val second = phone.start()
        assertEquals(setOf("key of G"), second.dataOf(one.storeId))
        assertEquals(setOf("key of H"), second.dataOf(two.storeId))
    }

    @Test
    fun `a new computer never opens with a removed one's key, through a kill after each step`() {
        // G pairs and the process dies at once. Then G is removed, and H is added.
        val first = phone.start()
        val gone = first.keeper.add(g).row
        first.write(gone.storeId!!, "key of G")
        val second = phone.start()
        assertFalse(second.keeper.remove(gone.id))
        val added = second.keeper.add(h).row
        assertEquals(emptySet<String>(), second.dataOf(added.storeId!!))
        second.write(added.storeId, "key of H")
        // Dies again, before any record is written.
        val third = phone.start()
        assertEquals(setOf("key of H"), third.dataOf(added.storeId))
        third.flush()
        // Now WebView lists them all, so the removed store can go.
        val fourth = phone.start()
        assertFalse(gone.storeId in fourth.names())
        assertEquals(setOf("key of H"), fourth.dataOf(added.storeId))
        fourth.flush()
        assertEquals(1, phone.foldersWithData())
    }

    @Test
    fun `a store made again at this start is not deleted at this start`() {
        val first = phone.start()
        val row = first.keeper.add(g).row
        first.write(row.storeId!!, "key of G")
        first.keeper.remove(row.id)
        val before = phone.log.size
        val second = phone.start()
        assertFalse("delete ${row.storeId}" in phone.log.drop(before))
        assertTrue(row.storeId in second.keeper.computers.deletions)
        assertEquals(emptyList<Row>(), second.keeper.listed())
    }

    // Remove.

    @Test
    fun `remove is recorded before the delete is tried`() {
        val row = paired(g, "key of G")
        val process = phone.start()
        val before = phone.log.size
        assertTrue(process.keeper.remove(row.id))
        assertEquals(listOf("save", "delete ${row.storeId}", "save"), phone.log.drop(before))
        assertNull(process.keeper.computers.pool)
        assertEquals(emptyList<String>(), process.keeper.computers.deletions)
        assertFalse(row.storeId in process.keeper.computers.stores.map { it.id })
    }

    @Test
    fun `a store this process loaded goes at the next start, and its row can't open meanwhile`() {
        val row = paired(g, "key of G")
        val process = phone.start()
        process.create(row.storeId!!)
        assertFalse(process.keeper.remove(row.id))
        assertEquals(emptyList<Row>(), process.keeper.listed())
        val held = process.keeper.computers.row(row.id)!!
        assertTrue(held.disabled)
        assertFalse(process.keeper.mayOpen(held))
        assertEquals(listOf(row.storeId to true), process.keeper.stores().filter { it.second })
        process.flush()
        val next = phone.start()
        assertFalse(row.storeId in next.names())
        assertNull(next.keeper.computers.pool)
        assertEquals(emptyList<String>(), next.keeper.computers.deletions)
    }

    @Test
    fun `a kill after the record and before the delete leaves a row that can't open, and the next start deletes`() {
        val row = paired(g, "key of G")
        // The record alone, as a kill right after it leaves things.
        phone.list = phone.list!!.withRow(row.id) { it.copy(disabled = true) }.let { it.copy(deletions = listOf(row.storeId!!)) }
        val next = phone.start()
        assertFalse(row.storeId in next.names())
        assertNull(next.keeper.computers.pool)
    }

    @Test
    fun `a delete WebView never wrote down is done again at the next start`() {
        val row = paired(g, "key of G")
        val process = phone.start()
        assertTrue(process.keeper.remove(row.id))
        assertEquals(emptyList<String>(), process.keeper.computers.deletions)
        // Killed before WebView wrote the delete: it lists the store again, with its data, and
        // nothing records it any more. It's one of the app's own that nothing knows, so it goes.
        assertEquals(1, phone.foldersWithData())
        val next = phone.start()
        assertFalse(row.storeId!! in next.names())
        next.flush()
        assertEquals(0, phone.foldersWithData())
    }

    @Test
    fun `a crash during sign-out keeps the old store retired and its warning until acknowledged`() {
        val old = paired(g, "key of G")
        val keeper = phone.start().keeper
        assertEquals(old, keeper.beginUnpair(old.id))
        assertFalse(keeper.mayOpen(old))
        assertTrue(old.storeId in keeper.computers.deletions)
        val next = phone.start().keeper
        assertNull(next.current())
        assertTrue(next.computers.unconfirmed)
        assertThrows(IllegalStateException::class.java) { next.add(h) }
        next.acknowledge()
        val replacement = next.add(h).row
        assertFalse(next.computers.unconfirmed)
        assertNotEquals(old.storeId, replacement.storeId)
        next.remove(old.id)
        assertEquals(replacement, next.current())
    }

    @Test
    fun `only the app's own stores are ever reconciled`() {
        val seed = phone.start()
        seed.create("Default")
        seed.create("someone-elses-profile")
        seed.create(storePrefix + "nobody-knows")
        seed.flush()
        val next = phone.start()
        assertTrue("Default" in next.names())
        assertTrue("someone-elses-profile" in next.names())
        assertFalse(storePrefix + "nobody-knows" in next.names())
    }

    // The loader's marks.

    @Test
    fun `a failed pairing discards a row that never finished, with its store`() {
        val process = phone.start()
        val row = process.keeper.add(g).row
        assertTrue(process.keeper.unpaired(row.id))
        assertEquals(emptyList<Row>(), process.keeper.listed())
        assertTrue(row.storeId!! in process.keeper.computers.deletions)
    }

    @Test
    fun `a paired row ignores a failed pairing`() {
        val row = paired(g, "key of G")
        val process = phone.start()
        assertFalse(process.keeper.unpaired(row.id))
        assertEquals(listOf(row), process.keeper.listed())
    }

    @Test
    fun `a restored row keeps its place when its new pairing fails, and loses that attempt's store`() {
        val row = paired(g, "key of G")
        phone.marker = MarkerRead.Absent
        val process = phone.start()
        val attempt = process.keeper.add(g).row
        assertTrue(process.keeper.unpaired(row.id))
        val after = process.keeper.listed().single()
        assertTrue(after.pairAgain)
        assertNull(after.storeId)
        assertTrue(attempt.storeId!! in process.keeper.computers.deletions)
    }

    @Test
    fun `either mark makes a row permanent, once`() {
        val process = phone.start()
        val row = process.keeper.add(g).row
        process.keeper.paired(row.id)
        assertTrue(process.keeper.listed().single().permanent)
        val before = phone.log.size
        process.keeper.paired(row.id)
        assertEquals(emptyList<String>(), phone.log.drop(before))
    }

    // Names and permission answers.

    @Test
    fun `a name is trimmed and capped, and an empty one changes nothing`() {
        val process = phone.start()
        val row = process.keeper.add(g).row
        process.keeper.rename(row.id, "  Studio  ")
        assertEquals("Studio", process.keeper.listed().single().name)
        process.keeper.rename(row.id, "   ")
        assertEquals("Studio", process.keeper.listed().single().name)
        process.keeper.rename(row.id, "x".repeat(200))
        assertEquals(60, process.keeper.listed().single().name.length)
    }

    @Test
    fun `an answer is remembered per computer, for what was asked`() {
        val process = phone.start()
        val one = process.keeper.add(g).row
        assertEquals(Decision.Ask, decide(one, camera = true, mic = false))
        process.keeper.remember(one.id, camera = true, mic = false, allow = true)
        val answered = process.keeper.computers.row(one.id)!!
        assertEquals(Decision.Grant, decide(answered, camera = true, mic = false))
        assertEquals(Decision.Ask, decide(answered, camera = false, mic = true))
        assertEquals(Decision.Ask, decide(answered, camera = true, mic = true))
        process.keeper.remember(one.id, camera = false, mic = true, allow = false)
        val refused = process.keeper.computers.row(one.id)!!
        assertEquals(Decision.Deny, decide(refused, camera = false, mic = true))
        assertEquals(Decision.Deny, decide(refused, camera = true, mic = true))
        assertEquals(Decision.Grant, decide(refused, camera = true, mic = false))
        process.keeper.remove(one.id)
        val two = process.keeper.add(h).row
        assertEquals(Decision.Ask, decide(two, camera = true, mic = false))
    }

    @Test
    fun `a request for neither the camera nor the microphone is denied`() {
        val process = phone.start()
        assertEquals(Decision.Deny, decide(process.keeper.add(g).row, camera = false, mic = false))
    }

    @Test
    fun `the answers survive a restart`() {
        val row = paired(g, "key of G")
        val process = phone.start()
        process.keeper.remember(row.id, camera = true, mic = true, allow = true)
        assertEquals(Decision.Grant, decide(phone.start().keeper.listed().single(), camera = true, mic = true))
    }
}

class RowStateTest {
    private val row = Row("a", "Studio", g, "nd-computer-1", permanent = true)

    @Test
    fun `the shell is told a row is paired, not finished, or to pair again`() {
        assertEquals("paired", row.state)
        assertEquals("notFinished", row.copy(permanent = false).state)
        // Restored from a backup: no store, so nothing to open until a fresh link comes.
        assertEquals("pairAgain", row.copy(storeId = null, pairAgain = true).state)
        // With that link taken, it opens again and its pairing isn't finished yet.
        assertEquals("notFinished", row.copy(pairAgain = true).state)
    }
}
