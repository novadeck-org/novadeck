package dev.novadeck.app.computerview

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

/** Where the list is kept. `save` is one atomic write. */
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
        computers = file.load()
        val outcome = when {
            !multiProfile -> Start.NoProfiles
            else -> checkMarker()
        }
        started = outcome
        blocked = when (outcome) {
            Start.NoProfiles -> Blocked.UpdateWebView
            Start.Unreadable -> Blocked.Locked
            else -> null
        }
        if (blocked != null) return outcome
        repair()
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
        if (listed == null && computers.rows.isEmpty() && computers.stores.isEmpty()) {
            save(computers.copy(deviceId = id))
            return Start.First
        }
        save(
            computers.copy(
                deviceId = id,
                rows = computers.rows.map { it.copy(storeId = null, pairAgain = true, permanent = true) },
                deletions = (computers.deletions + computers.rows.mapNotNull { it.storeId } + listOfNotNull(computers.spare))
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
                meta.id in names -> meta.copy(confirmed = true)
                meta.confirmed -> meta
                else -> {
                    profiles.create(meta.id)
                    repaired += meta.id
                    meta
                }
            }
        }
        if (next != computers.stores) save(computers.copy(stores = next))
    }

    /** One spare store, made ahead of time, and recorded before it's made. */
    private fun ensureSpare() {
        if (computers.spare != null) return
        val id = storePrefix + newId()
        save(computers.copy(stores = computers.stores + StoreMeta(id, false), spare = id))
        profiles.create(id)
    }

    /** A pairing takes the spare, confirmed or not. */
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
                    rows = computers.rows.filterNot { it.disabled && it.storeId == id },
                ),
            )
        }
    }

    /** A store of the app's own that nothing records is deleted like a removed one. */
    private fun reconcile() {
        val known = (computers.rows.mapNotNull { it.storeId } + computers.deletions + computers.stores.map { it.id }).toSet()
        val orphans = profiles.names().filter { it.startsWith(storePrefix) && it !in known }
        if (orphans.isEmpty()) return
        save(computers.copy(deletions = computers.deletions + orphans))
        retryDeletions()
    }

    /** The rows the person sees: every one not being removed, in the order they were added. */
    fun listed(): List<Row> = computers.rows.filterNot { it.disabled }

    /** Whether a row may open now: it has a store, it isn't being removed, and nothing blocks the app. */
    fun mayOpen(row: Row): Boolean = blocked == null && !row.disabled && row.storeId != null

    private fun freeName(): String {
        val taken = listed().map { it.name }.toSet()
        return generateSequence(1) { it + 1 }.map { "Computer $it" }.first { it !in taken }
    }

    /**
     * The row a link's computer opens in, saved before anything loads, so a key the loader makes
     * is never orphaned. There is one row for an origin: a computer listed and paired opens as it
     * is; one not finished takes the new link in the store it has; one that must pair again, or a
     * new one, takes the spare.
     */
    fun add(origin: String): Added {
        check(blocked == null) { "No computer may open" }
        val row = listed().firstOrNull { it.origin == origin }
        if (row != null && row.permanent && !row.pairAgain) return Added(row, already = true)
        if (row != null && row.storeId != null) return Added(row, already = false)
        val store = takeSpare()
        val next = row?.copy(storeId = store)
            ?: Row(id = newId(), name = freeName(), origin = origin, storeId = store, permanent = false, added = now())
        save(
            computers.copy(
                rows = if (row == null) computers.rows + next else computers.rows.map { if (it.id == next.id) next else it },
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

    /**
     * Remove: one write disables the row and records its store for deletion, so it can't be opened
     * again even after a crash. Then the delete is tried. Returns whether the store is gone
     * already; if not, it goes at the next cold start. The caller closes the row's view first.
     */
    fun remove(id: String): Boolean {
        val row = computers.row(id) ?: return true
        val store = row.storeId
        if (store == null) {
            save(computers.copy(rows = computers.rows - row))
            return true
        }
        if (!row.disabled)
            save(computers.withRow(id) { it.copy(disabled = true) }.let { it.copy(deletions = (it.deletions + store).distinct()) })
        retryDeletions()
        return store !in computers.deletions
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
