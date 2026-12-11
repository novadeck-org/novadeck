package dev.novadeck.app

import androidx.activity.OnBackPressedCallback
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import dev.novadeck.app.computerview.AddOutcome
import dev.novadeck.app.computerview.Blocked
import dev.novadeck.app.computerview.ComputerViews
import dev.novadeck.app.computerview.state

/**
 * `ComputerView` as the shell calls it (apps/mobile/src/computers/plugin.ts). It only carries:
 * what each call does is in `computerview`, which knows nothing of Capacitor.
 *
 * No call takes a link, and no answer or event carries one.
 */
@CapacitorPlugin(name = "ComputerView")
class ComputerViewPlugin : Plugin(), ComputerViews.Listener {
    private var views: ComputerViews? = null

    // Back in the shell. The shell says when one of its screens is over the list (`overList`):
    // only then is this on, and Back goes to the shell as an event. It turns itself off as it
    // does, so a shell that doesn't answer never holds the person in the app: the next Back is
    // the phone's own, as it always is on the list.
    private val shellBack = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            isEnabled = false
            notifyListeners("back", JSObject())
        }
    }

    override fun load() {
        // Before the views' own Back, which comes first while a native screen is up.
        activity.onBackPressedDispatcher.addCallback(shellBack)
        views = ComputerViews(activity, this)
    }

    override fun handleOnStop() {
        views?.covered()
    }

    override fun handleOnStart() {
        views?.uncovered()
    }

    override fun handleOnDestroy() {
        shellBack.remove()
        views?.destroy()
        views = null
    }

    /** Capacitor calls a plugin off the main thread; the views are the main thread's. */
    private fun onMain(call: PluginCall, step: (ComputerViews) -> Unit) {
        activity.runOnUiThread {
            val views = views
            if (views == null) {
                call.unavailable()
                return@runOnUiThread
            }
            try {
                step(views)
            } catch (_: Exception) {
                // Said in fixed words: an error's own text could quote what it choked on.
                call.reject("ComputerView couldn't do that")
            }
        }
    }

    private fun id(call: PluginCall): String = checkNotNull(call.getString("id")) { "No id" }

    private fun answer(outcome: AddOutcome): JSObject = when (outcome) {
        AddOutcome.Cancelled -> JSObject().put("outcome", "cancelled")
        is AddOutcome.Opened -> JSObject().put("outcome", "opened").put("id", outcome.id)
            .put("origin", outcome.origin).put("already", outcome.already)
        is AddOutcome.Refused -> JSObject().put("outcome", "refused").put("why", outcome.why)
            .apply { outcome.host?.let { put("host", it) } }
    }

    // Answers when the scanner's screen has gone: with a computer open, a refusal, or a cancel.
    @PluginMethod
    fun scan(call: PluginCall) = onMain(call) { views ->
        views.scan { outcome ->
            if (outcome == null) call.reject("ComputerView couldn't do that") else call.resolve(answer(outcome))
        }
    }

    @PluginMethod
    fun paste(call: PluginCall) = onMain(call) { call.resolve(answer(it.paste())) }

    @PluginMethod
    fun overList(call: PluginCall) {
        val over = call.getBoolean("over", false) == true
        activity.runOnUiThread {
            shellBack.isEnabled = over
            call.resolve()
        }
    }

    // iOS only: its system Paste button.
    @PluginMethod
    fun pasteControl(call: PluginCall) = call.unimplemented("Android reads the clipboard on Paste")

    // Android hands a link to no other app: the system may log it whole. The shell offers no button.
    @PluginMethod
    fun openInBrowser(call: PluginCall) = call.unimplemented("Android hands a link to no other app")

    @PluginMethod
    fun open(call: PluginCall) = onMain(call) {
        if (it.open(id(call))) call.resolve() else call.reject("That computer can't open")
    }

    @PluginMethod
    fun close(call: PluginCall) = onMain(call) {
        it.close(id(call))
        call.resolve()
    }

    @PluginMethod
    fun clear(call: PluginCall) = onMain(call) { call.resolve(JSObject().put("gone", it.clear(id(call)))) }

    @PluginMethod
    fun list(call: PluginCall) = onMain(call) { views ->
        views.ready()
        val computers = JSArray()
        for (row in views.keeper.listed()) computers.put(
            JSObject().put("id", row.id).put("origin", row.origin).put("name", row.name)
                .put("added", row.added).put("state", row.state),
        )
        val listed = JSObject().put("computers", computers)
        when (views.keeper.blocked) {
            Blocked.UpdateWebView -> listed.put("blocked", "updateWebView")
            Blocked.Locked -> listed.put("blocked", "locked")
            null -> Unit
        }
        call.resolve(listed)
    }

    @PluginMethod
    fun rename(call: PluginCall) = onMain(call) {
        it.keeper.rename(id(call), checkNotNull(call.getString("name")) { "No name" })
        call.resolve()
    }

    @PluginMethod
    fun stores(call: PluginCall) = onMain(call) { views ->
        val stores = JSArray()
        for ((id, removing) in views.keeper.stores())
            stores.put(JSObject().put("id", id).put("state", if (removing) "removing" else "kept"))
        call.resolve(JSObject().put("stores", stores))
    }

    override fun paired(id: String) = notifyListeners("paired", JSObject().put("id", id))

    override fun reachedApp(id: String) = notifyListeners("reachedApp", JSObject().put("id", id))

    override fun closed(id: String, why: String) = notifyListeners("closed", JSObject().put("id", id).put("why", why))

    override fun failed(id: String, kind: String) = notifyListeners("failed", JSObject().put("id", id).put("kind", kind))
}
