package dev.novadeck.app.computerview

import org.json.JSONArray
import org.json.JSONObject

/** What the person answered when a computer's page asked for the camera or the microphone. */
enum class Answer { Unset, Granted, Denied }

/** A row of the native list. */
data class Row(
    val id: String,
    val name: String,
    val origin: String,
    /** The store's id: random, never derived from the origin. Null once retired. */
    val storeId: String?,
    /** False while its pairing hasn't ended either way ("Not finished"). */
    val permanent: Boolean,
    /** Being removed: it can't be opened, and isn't listed, until its store is gone. */
    val disabled: Boolean = false,
    /** Restored from a backup: its store is retired, and it needs a fresh link. */
    val pairAgain: Boolean = false,
    val camera: Answer = Answer.Unset,
    val mic: Answer = Answer.Unset,
    /** When it was added, in milliseconds since 1970. */
    val added: Long = 0,
)

/**
 * How the shell's list shows a row: `pairAgain` when it has no store and needs a fresh link,
 * `notFinished` until its pairing has ended, and `paired` after.
 */
val Row.state: String
    get() = when {
        storeId == null -> "pairAgain"
        !permanent || pairAgain -> "notFinished"
        else -> "paired"
    }

/**
 * A store the app made. WebView writes its own record of a new profile about ten seconds late,
 * so a store is `confirmed` only once WebView listed it in a process started after it was made.
 */
data class StoreMeta(val id: String, val confirmed: Boolean)

/**
 * Everything the app keeps: the list of computers, the deletion records, the ledger of stores in
 * the order they were made, the spare store, and the id of the device the list belongs to. It
 * holds no key and no pairing link, so a backup may carry it.
 */
data class Computers(
    val deviceId: String? = null,
    val rows: List<Row> = emptyList(),
    /** Store ids recorded for deletion, each until WebView no longer lists it. */
    val deletions: List<String> = emptyList(),
    /** Every store made and not yet confirmed gone, in creation order. */
    val stores: List<StoreMeta> = emptyList(),
    /** The store made ahead of time for the next pairing. */
    val spare: String? = null,
) {
    fun row(id: String): Row? = rows.firstOrNull { it.id == id }

    fun withRow(id: String, change: (Row) -> Row): Computers =
        copy(rows = rows.map { if (it.id == id) change(it) else it })

    fun toJson(): String =
        JSONObject()
            .put("deviceId", deviceId ?: "")
            .put(
                "rows",
                JSONArray().also { list ->
                    for (row in rows) list.put(
                        JSONObject()
                            .put("id", row.id).put("name", row.name).put("origin", row.origin)
                            .put("storeId", row.storeId ?: "").put("permanent", row.permanent)
                            .put("disabled", row.disabled).put("pairAgain", row.pairAgain)
                            .put("camera", row.camera.name).put("mic", row.mic.name)
                            .put("added", row.added),
                    )
                },
            )
            .put("deletions", JSONArray(deletions))
            .put(
                "stores",
                JSONArray().also { list ->
                    for (meta in stores) list.put(JSONObject().put("id", meta.id).put("confirmed", meta.confirmed))
                },
            )
            .put("spare", spare ?: "")
            .toString()

    companion object {
        private fun answer(name: String): Answer = Answer.entries.firstOrNull { it.name == name } ?: Answer.Unset

        fun fromJson(text: String): Computers {
            // Every list ever saved has all three. A file without them isn't one.
            val json = JSONObject(text)
            val rows = json.getJSONArray("rows")
            val deletions = json.getJSONArray("deletions")
            val stores = json.getJSONArray("stores")
            return Computers(
                deviceId = json.optString("deviceId").ifEmpty { null },
                rows = (0 until rows.length()).map { index ->
                    val row = rows.getJSONObject(index)
                    Row(
                        id = row.getString("id"),
                        name = row.getString("name"),
                        origin = row.getString("origin"),
                        storeId = row.optString("storeId").ifEmpty { null },
                        permanent = row.getBoolean("permanent"),
                        disabled = row.optBoolean("disabled"),
                        pairAgain = row.optBoolean("pairAgain"),
                        camera = answer(row.optString("camera")),
                        mic = answer(row.optString("mic")),
                        added = row.optLong("added"),
                    )
                },
                deletions = (0 until deletions.length()).map { deletions.getString(it) },
                stores = (0 until stores.length()).map { index ->
                    val meta = stores.getJSONObject(index)
                    StoreMeta(meta.getString("id"), meta.getBoolean("confirmed"))
                },
                spare = json.optString("spare").ifEmpty { null },
            )
        }
    }
}
