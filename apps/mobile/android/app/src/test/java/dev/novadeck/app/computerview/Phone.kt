package dev.novadeck.app.computerview

import java.io.IOException

/**
 * A phone for the keeper's tests: the list's file, the marker's, and a WebView that keeps its
 * profiles the way M1 found the real one does. A new profile takes the next folder and is held in
 * memory; the record of it, and the folder counter, reach the disk only at a `flush` (about ten
 * seconds later on a real phone). A process killed before that leaves the folder and its data,
 * with no record: the next profile made, under any name, takes that folder. A delete is the same:
 * done in memory, real at the next flush. And a profile this process made or loaded can't be
 * deleted by it.
 */
class Phone {
    // On disk: what survives a kill.
    private var recorded = linkedMapOf<String, Int>()
    private var recordedCounter = 0
    private val folders = mutableMapOf<Int, MutableSet<String>>()
    var list: Computers? = null
    var marker: MarkerRead = MarkerRead.Absent

    /** The phone can't write the list now (a full disk). */
    var full = false

    /** Every write and profile call, in order, across processes. */
    val log = mutableListOf<String>()
    private var ids = 0

    inner class Process : Profiles, ListFile, Marker {
        private val live = LinkedHashMap(recorded)
        private var counter = recordedCounter
        private val touched = mutableSetOf<String>()
        private val doomed = mutableSetOf<Int>()

        val keeper = Keeper(this, this, this, newId = { "id${++ids}" }, now = { 1_000L * ids })

        override fun names(): Set<String> = live.keys.toSet()

        override fun create(id: String) {
            log += "create $id"
            touched += id
            if (id in live) return
            counter += 1
            live[id] = counter
            folders.getOrPut(counter) { mutableSetOf() }
        }

        override fun delete(id: String) {
            log += "delete $id"
            if (id in touched) return
            live.remove(id)?.let(doomed::add)
        }

        override fun load(): Computers = list ?: Computers()

        override fun save(computers: Computers) {
            if (full) throw IOException("No space left")
            log += "save"
            list = computers
        }

        override fun read(): MarkerRead = marker

        override fun write(id: String) {
            log += "marker $id"
            marker = MarkerRead.Value(id)
        }

        /** WebView writes its records down. */
        fun flush() {
            recorded = LinkedHashMap(live)
            recordedCounter = counter
            doomed.forEach(folders::remove)
            doomed.clear()
        }

        /** What a computer's page keeps in its store, as its key. */
        fun write(store: String, data: String) {
            touched += store
            folders.getValue(live.getValue(store)) += data
        }

        fun dataOf(store: String): Set<String> = folders[live[store]] ?: emptySet()
    }

    /** A cold start: a new process over what the disk holds. The one before is simply gone. */
    fun start(multiProfile: Boolean = true): Process = Process().also { it.keeper.start(multiProfile) }

    /** WebView loses a store it had written down, as when its own data is cleared. */
    fun lose(store: String) {
        recorded.remove(store)?.let(folders::remove)
    }

    /** How many folders hold data on disk. */
    fun foldersWithData(): Int = folders.values.count { it.isNotEmpty() }
}
