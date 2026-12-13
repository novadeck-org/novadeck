package dev.novadeck.app.computerview

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewFeature
import dev.novadeck.app.R
import java.io.IOException
import java.util.UUID

/** How an Add ended. */
sealed interface AddOutcome {
    data class Replace(val id: String) : AddOutcome
    data class Opened(val id: String, val origin: String, val already: Boolean) : AddOutcome

    /**
     * `why` is `notALink`, `otherRelay` or `noCamera`; `host` is all of another relay's link
     * that leaves here.
     */
    data class Refused(val why: String, val host: String? = null) : AddOutcome

    /** The person left the scanner. */
    data object Cancelled : AddOutcome
}

/**
 * A single pool view covers the shell. Only the native side ever holds a pairing link.
 */
class ComputerViews(val activity: AppCompatActivity, private val listener: Listener) {
    /** What the shell is told. Ids only: nothing of a page's content, and never a link. */
    interface Listener {
        fun paired(id: String)
        fun reachedApp(id: String)

        /** `why` is `pair`, `unpair`, `unpaired`, `moved` or `revoked`. */
        fun closed(id: String, why: String)

        /** `kind` is `load` or `process`. */
        fun failed(id: String, kind: String)
    }

    private val relay = Relay(dev = activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)
    internal val navigation = Navigation(relay)
    val keeper: Keeper = keeperOf(activity)

    private var page: Page? = null
    private var pending: Invite.Link? = null
    private var signingOut: ((Boolean) -> Unit)? = null
    private var scanner: Scanner? = null

    /** Whether the app is out of sight. */
    private var away = false
    private var screen: View? = null
    private var systemAnswer: ((Boolean) -> Unit)? = null
    private var fileAnswer: ((Int, Intent?) -> Unit)? = null

    private val systemPrompt = activity.activityResultRegistry.register(
        "nd-computer-permissions",
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { granted ->
        val answer = systemAnswer
        systemAnswer = null
        answer?.invoke(granted.isNotEmpty() && granted.values.all { it })
    }

    private val filePicker = activity.activityResultRegistry.register(
        "nd-computer-file",
        ActivityResultContracts.StartActivityForResult(),
    ) { result: ActivityResult ->
        val answer = fileAnswer
        fileAnswer = null
        answer?.invoke(result.resultCode, result.data)
    }

    // Back leaves the scanner. In a computer's page it does the page's own history first, then
    // backgrounds the activity, like Back at the root of any Android app.
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            scanner?.let { return it.cancel() }
            val open = page ?: return
            if (open.signingOut || !open.back()) activity.moveTaskToBack(true)
        }
    }

    init {
        activity.onBackPressedDispatcher.addCallback(back)
        ready()
    }

    /**
     * The keeper's start: once per process, before any computer's web view exists. One that
     * couldn't read the phone's files is tried again each time the shell asks for the list.
     */
    fun ready() {
        keeper.start(WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
    }

    /** The activity is going: so is the page. The shell isn't told; it's going too. */
    fun destroy() {
        pending = null
        signingOut = null
        hide()
        back.remove()
        systemPrompt.unregister()
        filePicker.unregister()
    }

    // --- what the plugin's calls do ---

    /**
     * Scan: the link is read here, by the camera, in a native screen. `done` gets how the Add
     * ended, or null when it couldn't be carried out at all.
     */
    fun scan(done: (AddOutcome?) -> Unit) {
        check(keeper.blocked == null) { "No computer may open" }
        check(scanner == null && page == null) { "Something is open already" }
        if (!activity.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY))
            return done(AddOutcome.Refused("noCamera"))
        if (activity.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
            return showScanner(done)
        // Android's own prompt for the app, the first time.
        askSystem(listOf(Manifest.permission.CAMERA)) { granted ->
            if (granted) showScanner(done) else done(AddOutcome.Refused("noCamera"))
        }
    }

    private fun showScanner(done: (AddOutcome?) -> Unit) {
        if (scanner != null || page != null) return done(null)
        val made = Scanner(activity) { scanned ->
            hide()
            done(
                when (scanned) {
                    Scanned.Cancelled -> AddOutcome.Cancelled
                    Scanned.NoCamera -> AddOutcome.Refused("noCamera")
                    // What the code says is checked like a pasted text, and goes nowhere else.
                    is Scanned.Text -> try {
                        add(scanned.text)
                    } catch (_: Exception) {
                        // Nothing above catches here. The shell is told it couldn't be done.
                        null
                    }
                },
            )
        }
        scanner = made
        // The camera's picture may show the code: it stays out of screenshots, screen
        // recordings and the picture Android keeps of the app for its recent apps.
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        cover(made.screen)
        made.start()
    }

    /**
     * The app went out of sight (another app, Home, the lock screen). The scanner ends as if
     * cancelled, so the camera doesn't start again by itself when the app comes back.
     */
    fun covered() {
        away = true
        scanner?.cancel()
    }

    /** The app is in sight again. */
    fun uncovered() {
        away = false
        if (scanner == null) activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    /** Paste: the link is read here, from the clipboard, after the person's tap. */
    fun paste(): AddOutcome {
        val item = activity.getSystemService(ClipboardManager::class.java)?.primaryClip
            ?.takeIf { it.itemCount > 0 }?.getItemAt(0)
        return add((item?.text ?: item?.uri)?.toString())
    }

    /**
     * Opens the computer a scanned or pasted text names. Its row is saved before anything loads.
     * The code goes to the computer's own loader, in the URL of a fresh view's first load, and
     * nowhere else: not to the shell, not to a log, not to storage.
     */
    fun add(text: String?): AddOutcome {
        check(keeper.blocked == null) { "No computer may open" }
        check(page == null && pending == null && signingOut == null)
        return when (val invite = text?.let(relay::invite) ?: Invite.NotALink) {
            Invite.NotALink -> AddOutcome.Refused("notALink")
            is Invite.OtherRelay -> AddOutcome.Refused("otherRelay", invite.host)
            is Invite.Link -> {
                val row = keeper.current()
                if (row != null && row.origin != invite.origin) {
                    pending = invite
                    AddOutcome.Replace(row.id)
                } else openLink(invite)
            }
        }
    }

    private fun openLink(link: Invite.Link): AddOutcome {
        val added = keeper.add(link.origin)
        show(added.row, if (added.already) "/" else "/?add#${link.fragment}")
        return AddOutcome.Opened(added.row.id, added.row.origin, added.already)
    }

    fun cancelReplacement() {
        check(signingOut == null)
        pending = null
    }

    /** Continue only after a confirmed Unpair or acknowledgement of its outstanding warning. */
    fun finish(replace: Boolean): AddOutcome {
        check(signingOut == null && keeper.current() == null && keeper.blocked == null)
        keeper.acknowledge()
        val link = pending
        pending = null
        return if (replace && link != null) openLink(link) else AddOutcome.Cancelled
    }

    /** Opens a listed computer's page, in a fresh view. False when it can't open. */
    fun open(id: String): Boolean {
        if (signingOut != null || pending != null) return false
        val row = keeper.computers.row(id)?.takeIf(keeper::mayOpen) ?: return false
        show(row, "/")
        return true
    }

    fun unpair(id: String, replace: Boolean, done: (Boolean) -> Unit) {
        check(page == null && signingOut == null && replace == (pending != null))
        val row = checkNotNull(keeper.current()?.takeIf { it.id == id })
        val canAsk = keeper.mayOpen(row)
        keeper.beginUnpair(id)
        signingOut = done
        if (!canAsk) return complete(false)
        try {
            show(row, "/?signOut")
            val opened = checkNotNull(page)
            opened.webView.postDelayed({ if (opened === page) complete(false) }, 30_000)
        } catch (_: Exception) {
            complete(false)
        }
    }

    private fun complete(told: Boolean) {
        val answer = signingOut ?: return
        signingOut = null
        hide()
        // The deletion record and warning already survive a crash. Retrying deletion
        // is best effort. A warning stays until the shell acknowledges it.
        try {
            if (told) keeper.acknowledge()
            keeper.computers.pool?.let { keeper.remove(it.id) }
        } catch (_: IOException) {
            // The next cold start settles the ledger.
        }
        answer(told)
    }

    internal fun isLive(from: Page): Boolean = page === from && !from.closed

    internal fun requested(from: Page, text: String) {
        if (!isLive(from)) return
        when (text) {
            "1 pair" -> leave(from, "pair")
            "1 unpair" -> leave(from, "unpair")
            "1 signedOut moved", "1 signedOut revoked" -> {
                // The client has already forgotten the key on an authenticated terminal close.
                hide()
                try {
                    keeper.remove(from.id)
                    listener.closed(from.id, if (text == "1 signedOut moved") "moved" else "revoked")
                } catch (_: IOException) {
                    listener.failed(from.id, "load")
                }
            }
            "1 told" -> complete(true)
            "1 unconfirmed" -> complete(false)
        }
    }

    // --- what a page tells ---

    internal fun marked(from: Page, mark: Mark) {
        if (from !== page || from.signingOut) return
        when (mark) {
            Mark.Paired -> if (kept(from) { keeper.paired(from.id) }) listener.paired(from.id)
            Mark.ReachedApp -> if (kept(from) { keeper.paired(from.id) }) listener.reachedApp(from.id)
            // The loader refused this link for good. A paired computer's row ignores it. Not from
            // inside the web view's own callback: this destroys the view.
            Mark.Unpaired -> from.webView.post {
                val row = keeper.computers.row(from.id)
                if (from !== page || row == null || (row.permanent && !row.pairAgain)) return@post
                // The view first: its store can't go while it's up.
                hide()
                try {
                    if (keeper.unpaired(from.id)) listener.closed(from.id, "unpaired")
                } catch (_: IOException) {
                    listener.failed(from.id, "load")
                }
            }
        }
    }

    /**
     * Does a step that saves the list, from a page's own callback, where nothing above catches.
     * When the phone can't write the file the page ends as a failed load, and the shell isn't
     * told of a change that wasn't kept. False then.
     */
    internal fun kept(from: Page, step: () -> Unit): Boolean =
        try {
            step()
            true
        } catch (_: IOException) {
            ended(from, End.Load)
            false
        }

    internal fun ended(from: Page, why: End) {
        from.webView.post {
            if (from !== page) return@post
            if (from.signingOut) return@post complete(false)
            hide()
            listener.failed(from.id, if (why == End.Process) "process" else "load")
        }
    }

    internal fun askSystem(permissions: List<String>, answer: (Boolean) -> Unit) {
        // One of Android's prompts at a time. A second request while one is up would be
        // answered with nothing by Android and take the first one's answer with it, so the
        // later asker is told no and the prompt on screen keeps its own.
        if (systemAnswer != null) return answer(false)
        systemAnswer = answer
        systemPrompt.launch(permissions.toTypedArray())
    }

    /** False when the phone has no picker to open. */
    internal fun pickFile(intent: Intent, answer: (Int, Intent?) -> Unit): Boolean {
        fileAnswer = answer
        return try {
            filePicker.launch(intent)
            true
        } catch (_: ActivityNotFoundException) {
            fileAnswer = null
            false
        }
    }

    // --- the screen ---

    private fun leave(open: Page, why: String) {
        if (open !== page) return
        hide()
        listener.closed(open.id, why)
    }

    private fun show(row: Row, path: String) {
        hide()
        val store = checkNotNull(row.storeId) { "A computer with no store can't open" }
        check(relay.computerOrigin(row.origin) == row.origin)
        val opened = Page(this, row.id, row.origin, store, signingOut != null)
        page = opened
        cover(FrameLayout(activity).apply {
            setBackgroundColor(activity.getColor(R.color.paper))
            isClickable = true
            addView(opened.webView, MATCH_PARENT, MATCH_PARENT)
        })
        opened.load(row.origin + path)
    }

    /** Puts a native screen over the shell: a computer's page, or the scanner. */
    private fun cover(made: View) {
        val content = activity.findViewById<ViewGroup>(android.R.id.content)
        // The shell underneath is neither touched nor read out while a native screen is up.
        for (index in 0 until content.childCount)
            content.getChildAt(index).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        // Edge to edge: the screen keeps clear of the bars and the keyboard itself, so a page's
        // own viewport follows the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(made) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
            WindowInsetsCompat.CONSUMED
        }
        content.addView(made, MATCH_PARENT, MATCH_PARENT)
        screen = made
        back.isEnabled = true
        ViewCompat.requestApplyInsets(made)
    }

    private fun hide() {
        back.isEnabled = false
        scanner?.close()
        // While the app is out of sight the window stays secure: Android may take its picture
        // of the app after this.
        if (scanner != null && !away) activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        scanner = null
        page?.close()
        page = null
        val content = activity.findViewById<ViewGroup>(android.R.id.content)
        screen?.let(content::removeView)
        screen = null
        for (index in 0 until content.childCount)
            content.getChildAt(index).importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    }

    private companion object {
        private var kept: Keeper? = null

        /** One keeper for the process, however often its activity is made again. */
        fun keeperOf(context: Context): Keeper {
            kept?.let { return it }
            val app = context.applicationContext
            return Keeper(
                // The one thing the app ever writes to the system log: that its list's file was
                // damaged, in fixed words. Nothing of the list or of any link is in them.
                file = ListOnDisk(app.filesDir) { trouble ->
                    Log.w(
                        "Novadeck",
                        when (trouble) {
                            ListTrouble.UsedTheOneBefore -> "The list of computers was damaged. The copy from one save before is used."
                            ListTrouble.StartedOver -> "The list of computers and its copy were damaged. Starting with no computers."
                        },
                    )
                },
                profiles = WebViewProfiles(),
                // A folder Android never backs up or transfers.
                marker = MarkerOnDisk(app.noBackupFilesDir),
                newId = { UUID.randomUUID().toString() },
                now = System::currentTimeMillis,
            ).also { kept = it }
        }
    }
}
