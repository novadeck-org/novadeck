package dev.novadeck.app.computerview

import java.io.IOException

/** WebView's profiles, as the keeper needs them. `Stores.kt` is the real one. */
interface Profiles {
    /** Every profile WebView lists now. */
    fun names(): Set<String>

    /** Makes the profile, or loads it. Either way this process can no longer delete it. */
    fun create(id: String)

    /** Asks WebView to delete the profile. It may refuse; `names()` says whether it went. */
    fun delete(id: String)
}

/** What reading the install marker gave. */
sealed interface MarkerRead {
    data object Absent : MarkerRead
    data class Value(val id: String) : MarkerRead

    /** The read failed. Nothing may open and nothing may be deleted until one succeeds. */
    data object Unreadable : MarkerRead
}

/** The install marker: a file a backup never carries, so it tells a restored list from this phone's own. */
interface Marker {
    fun read(): MarkerRead
    fun write(id: String)
}

/**
 * Where the list is kept. `save` is one atomic write. Both throw an `IOException` when the phone
 * can't read or write the file now. A list that is read and can't be made out loads as no list.
 */
interface ListFile {
    fun load(): Computers
    fun save(computers: Computers)
}

/** Why no computer may open. */
enum class Blocked { UpdateWebView, Locked }

/** How a cold start's marker check came out. */
enum class Start { First, Match, Restore, Unreadable, NoProfiles }

/** A link's computer, ready to open. */
data class Added(
    val row: Row,
    /** Listed and paired already: it opens as it is, and the link goes unused. */
    val already: Boolean,
)

/**
 * The app's own store ids. Anything else WebView lists (its default profile, a profile some
 * library made) is never touched.
 */
const val storePrefix = "nd-computer-"

/**
 * Keeps the list and the stores behind it in step, through every crash (mobile-rfc §3.2):
 * the install marker, the ledger of stores and its repair, the spare store, and Remove, which is
 * recorded first and deleted after. It decides and records; `Profiles` and the files do.
 *
 * One keeper lives as long as the process. Much of what it does counts on that: a store counts
 * as confirmed only in a process started after it was made.
 */
class Keeper(
    private val file: ListFile,
    private val profiles: Profiles,
    private val marker: Marker,
    private val newId: () -> String,
    private val now: () -> Long,
) {
    var computers = Computers()
        private set
    var blocked: Blocked? = null
        private set
    private var started: Start? = null

    /** Stores made again at this start: WebView hasn't written them down yet. */
    private val repaired = mutableSetOf<String>()

    /** Every store this process made, a first time or again. None of them counts as confirmed in it. */
    private val made = mutableSetOf<String>()

    private fun save(next: Computers) {
        file.save(next)
        computers = next
    }

    /**
     * The cold start, once per process, before any computer's web view exists: the marker, then
     * the repair, then the deletion records, then the stores nothing knows, then the spare.
     */
    fun start(multiProfile: Boolean): Start {
        started?.let { return it }
        val outcome = try {
            begin(multiProfile)
        } catch (_: IOException) {
            // The phone couldn't read or write a file. Like a marker it can't read: nothing
            // opens and nothing more is deleted, until a start gets through.
            Start.Unreadable
        }
        blocked = when (outcome) {
            Start.NoProfiles -> Blocked.UpdateWebView
            Start.Unreadable -> Blocked.Locked
            else -> null
        }
        // A start that couldn't read is tried again the next time anything asks. Every step can
        // be done twice: each records before it acts.
        if (outcome != Start.Unreadable) started = outcome
        return outcome
    }

    private fun begin(multiProfile: Boolean): Start {
        computers = file.load()
        if (!multiProfile) return Start.NoProfiles
        val outcome = checkMarker()
        if (outcome == Start.Unreadable) return outcome
        repair()
        forgetGone()
        retryDeletions()
        reconcile()
        ensureSpare()
        return outcome
    }

    /**
     * The marker's three outcomes. A match changes nothing. A marker that is definitely absent or
     * different means the list came from a backup: one write retires every store it names and
     * adopts this device, so a restored store is never opened, even if its deletion waits.
     */
    private fun checkMarker(): Start {
        val found = when (val read = marker.read()) {
            MarkerRead.Unreadable -> return Start.Unreadable
            MarkerRead.Absent -> null
            is MarkerRead.Value -> read.id
        }
        val listed = computers.deviceId
        if (listed != null && listed == found) return Start.Match
        // The marker first, then the list: an interruption between them is finished next time.
        val id = found ?: newId().also(marker::write)
        if (listed == null && computers.pool == null && computers.stores.isEmpty()) {
            save(computers.copy(deviceId = id))
            return Start.First
        }
        save(
            computers.copy(
                deviceId = id,
                // A row that was being removed goes now: its store is retired with the rest.
                pool = computers.pool?.takeUnless { it.disabled }
                    ?.let { it.copy(storeId = null, pairAgain = true, permanent = true) },
                deletions = (computers.deletions + listOfNotNull(computers.pool?.storeId) + listOfNotNull(computers.spare))
                    .distinct(),
                spare = null,
            ),
        )
        return Start.Restore
    }

    /**
     * Before any other profile call. A store WebView lists is confirmed. One it doesn't list, and
     * that was never confirmed, may have lost its registration to an early kill: its folder is
     * still on disk, and the next profile made, under any name, would take it. So each such store
     * is made again, in the order it was first made, and takes its own folder back.
     */
    private fun repair() {
        val names = profiles.names()
        val next = computers.stores.map { meta ->
            when {
                // Listed, and not by this process's own doing.
                meta.id in names && meta.id !in made -> meta.copy(confirmed = true)
                meta.confirmed || meta.id in made -> meta
                else -> {
                    profiles.create(meta.id)
                    repaired += meta.id
                    made += meta.id
                    meta
                }
            }
        }
        if (next != computers.stores) save(computers.copy(stores = next))
    }

    /**
     * A confirmed store WebView no longer lists is gone: deleted, or lost with WebView's own
     * data. Its record goes, and a computer that had it pairs again in a fresh store. Opening it
     * instead would make a profile under its name with no record of the making, which is the
     * very hole the ledger closes.
     */
    private fun forgetGone() {
        val names = profiles.names()
        val gone = computers.stores.filter { it.confirmed && it.id !in names }.map { it.id }.toSet()
        if (gone.isEmpty()) return
        save(
            computers.copy(
                stores = computers.stores.filterNot { it.id in gone },
                pool = computers.pool?.takeUnless { it.disabled && it.storeId in gone }
                    ?.let { if (it.storeId in gone) it.copy(storeId = null, pairAgain = true) else it },
                deletions = computers.deletions - gone,
                spare = computers.spare.takeUnless { it in gone },
            ),
        )
    }

    /** One spare store, made ahead of time, and recorded before it's made. */
    private fun ensureSpare() {
        if (computers.spare != null) return
        val id = storePrefix + newId()
        save(computers.copy(stores = computers.stores + StoreMeta(id, false), spare = id))
        made += id
        profiles.create(id)
    }

    /**
     * A pairing takes the spare, confirmed or not: there is one, and a first pairing can't wait
     * for the next start. Whether it's confirmed is on its record in the ledger, which the row's
     * store id names.
     */
    private fun takeSpare(): String {
        ensureSpare()
        return computers.spare!!
    }

    /**
     * Tries each recorded deletion, and clears a record once WebView no longer lists its store.
     * A store made again at this start waits for the next: WebView hasn't written it down, so a
     * delete now could be lost with the process. WebView also refuses any store this process
     * loaded. Either way the record stays, and the next cold start tries again.
     */
    private fun retryDeletions() {
        for (id in computers.deletions) {
            if (id in repaired) continue
            if (id in profiles.names()) profiles.delete(id)
            if (id in profiles.names()) continue
            save(
                computers.copy(
                    deletions = computers.deletions - id,
                    stores = computers.stores.filterNot { it.id == id },
                    pool = computers.pool?.takeUnless { it.disabled && it.storeId == id },
                ),
            )
        }
    }

    /** A store of the app's own that nothing records is deleted like a removed one. */
    private fun reconcile() {
        val known = (listOfNotNull(computers.pool?.storeId) + computers.deletions + computers.stores.map { it.id }).toSet()
        val orphans = profiles.names().filter { it.startsWith(storePrefix) && it !in known }
        if (orphans.isEmpty()) return
        save(computers.copy(deletions = computers.deletions + orphans))
        retryDeletions()
    }

    fun current(): Row? = computers.pool?.takeUnless { it.disabled }

    fun listed(): List<Row> = listOfNotNull(current())

    /**
     * Whether a row may open now: nothing blocks the app, the row isn't being removed, and it
     * has a store the ledger records and WebView lists, so opening it makes nothing.
     */
    fun mayOpen(row: Row): Boolean =
        blocked == null && current()?.id == row.id && row.storeId != null &&
            current()?.storeId == row.storeId && row.storeId !in computers.deletions &&
            computers.stores.any { it.id == row.storeId } && row.storeId in profiles.names()

    /**
     * The row a link's computer opens in, saved before anything loads, so a key the loader makes
     * is never orphaned. There is one row for an origin: a computer listed and paired opens as it
     * is; one not finished takes the new link in the store it has; one that must pair again, or a
     * new one, takes the spare.
     */
    fun add(origin: String): Added {
        check(blocked == null) { "No computer may open" }
        val row = current()
        check(!computers.unconfirmed && (row == null || row.origin == origin)) { "Unpair first" }
        if (row != null && row.permanent && !row.pairAgain) return Added(row, already = true)
        if (row != null && row.storeId != null) return Added(row, already = false)
        val store = takeSpare()
        val next = row?.copy(storeId = store)
            ?: Row(id = newId(), name = "Novadeck", origin = origin, storeId = store, permanent = false, added = now())
        save(
            computers.copy(
                pool = next,
                spare = null,
            ),
        )
        ensureSpare()
        return Added(next, already = false)
    }

    /** The loader signed in, or the computer's own page opened: the row is here to stay. */
    fun paired(id: String) {
        val row = computers.row(id) ?: return
        if (row.permanent && !row.pairAgain) return
        save(computers.withRow(id) { it.copy(permanent = true, pairAgain = false) })
    }

    /**
     * The loader said this pairing failed for good. A row that never finished goes, with its
     * store. One that must pair again keeps its place and loses the store this attempt used. A
     * paired row ignores it. Returns whether anything changed.
     */
    fun unpaired(id: String): Boolean {
        val row = computers.row(id) ?: return false
        if (row.disabled || (row.permanent && !row.pairAgain)) return false
        if (!row.pairAgain) {
            remove(id)
            return true
        }
        val store = row.storeId ?: return false
        save(computers.withRow(id) { it.copy(storeId = null) }.let { it.copy(deletions = it.deletions + store) })
        retryDeletions()
        return true
    }

    /** Commit before opening the sign-out view. If the process dies, the next start
     * retires this store and still warns that the old pool may not have heard. */
    fun beginUnpair(id: String): Row {
        val row = checkNotNull(current()?.takeIf { it.id == id && blocked == null })
        retire(row, warn = row.storeId != null)
        return row
    }

    private fun retire(row: Row, warn: Boolean) {
        save(computers.copy(
            pool = if (row.storeId == null) null else row.copy(disabled = true),
            deletions = (computers.deletions + listOfNotNull(row.storeId)).distinct(),
            unconfirmed = computers.unconfirmed || warn,
        ))
    }

    fun acknowledge() {
        if (computers.unconfirmed) save(computers.copy(unconfirmed = false))
    }

    /** The caller closes the view first. Deferred deletes stay in the ledger even
     * when another pool takes the row before WebView releases the old store. */
    fun remove(id: String): Boolean {
        val row = computers.row(id) ?: return true
        if (!row.disabled) retire(row, warn = false)
        retryDeletions()
        return row.storeId !in computers.deletions
    }

    fun rename(id: String, name: String) {
        val trimmed = name.trim().take(60)
        if (trimmed.isEmpty() || computers.row(id) == null) return
        save(computers.withRow(id) { it.copy(name = trimmed) })
    }

    /** Remembers what the person answered our own prompt, for the things it asked about. */
    fun remember(id: String, camera: Boolean, mic: Boolean, allow: Boolean) {
        val answer = if (allow) Answer.Granted else Answer.Denied
        if (computers.row(id) == null) return
        save(computers.withRow(id) { it.copy(camera = if (camera) answer else it.camera, mic = if (mic) answer else it.mic) })
    }

    /** The app's own stores and what is to become of each. */
    fun stores(): List<Pair<String, Boolean>> = computers.stores.map { it.id to (it.id in computers.deletions) }
}

/** What to do when a computer's page asks for the camera or the microphone (mobile-rfc §3.4). */
enum class Decision { Grant, Deny, Ask }

/** Answers from what the person told our own prompt before, for exactly what is asked now. */
fun decide(row: Row, camera: Boolean, mic: Boolean): Decision {
    val answers = listOfNotNull(row.camera.takeIf { camera }, row.mic.takeIf { mic })
    return when {
        answers.isEmpty() -> Decision.Deny
        Answer.Denied in answers -> Decision.Deny
        answers.all { it == Answer.Granted } -> Decision.Grant
        else -> Decision.Ask
    }
}
