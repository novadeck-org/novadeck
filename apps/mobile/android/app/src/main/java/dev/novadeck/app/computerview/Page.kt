package dev.novadeck.app.computerview

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Message
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AlertDialog
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebMessageCompat
import dev.novadeck.app.R
import java.io.ByteArrayInputStream

/** Why a page ended without the person closing it. */
internal enum class End { Load, Process, OffOrigin }

/**
 * One computer's page: a web view of its own, in that computer's store, that stays on that
 * computer's origin (mobile-rfc §3).
 *
 * Only the fixed, main-frame pool messages leave the page, and only an image the person gives
 * their keyboard goes in, to a document that asked. No script is injected, nothing in its store
 * is read and no link is logged.
 */
@SuppressLint("SetJavaScriptEnabled")
internal class Page(
    private val views: ComputerViews,
    val id: String,
    val origin: String,
    storeId: String,
    val signingOut: Boolean,
) {
    val webView: WebView = PageView(views.activity, takes = { !closed && images != null }, give = ::give)
    private val channel = PoolChannel(signingOut)
    var closed = false
        private set
    private val latched = mutableSetOf<Mark>()
    private var asking: PermissionRequest? = null

    /** Requests the page took back. One is never answered afterwards, whatever is still on its way. */
    private val withdrawn = java.util.Collections.newSetFromMap(java.util.WeakHashMap<PermissionRequest, Boolean>())
    private var prompt: AlertDialog? = null
    private var choosing: ValueCallback<Array<Uri>>? = null

    /** Where the document in view asked for the keyboard's images, if it did. */
    private var images: JavaScriptReplyProxy? = null

    init {
        // The store first, before anything else touches the view. It's there already: the
        // keeper makes every store, with a record first, and a page only ever loads one.
        checkNotNull(ProfileStore.getInstance().getProfile(storeId)) { "A computer's store must exist before its page" }
        WebViewCompat.setProfile(webView, storeId)
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            setGeolocationEnabled(false)
            // How the computer's page knows it's in the app.
            userAgentString = "$userAgentString NovadeckApp/1"
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(webView, "novadeck", setOf(origin)) { view, message, source, main, reply ->
                fun respond(answer: String) {
                    try {
                        reply.postMessage(answer)
                    } catch (_: IllegalStateException) {
                        // An action may already have retired the sending view.
                        if (views.isLive(this)) views.ended(this, End.Load)
                    }
                }
                if (closed || view !== webView || message.type != WebMessageCompat.TYPE_STRING) {
                    return@addWebMessageListener respond("1 refused")
                }
                val text = message.data ?: return@addWebMessageListener respond("1 refused")
                val url = view.url ?: return@addWebMessageListener respond("1 refused")
                // Answered here and not by the channel: it ends nothing, each document asks for
                // itself, and its address may change as it starts.
                if (text == wantsImages) {
                    val mayTake = main && !signingOut && views.isLive(this) &&
                        views.navigation.onOrigin(origin, source.toString()) &&
                        WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
                    if (mayTake) {
                        images = reply
                        // A field already in use told the keyboard that it takes none.
                        views.activity.getSystemService(InputMethodManager::class.java).restartInput(webView)
                    }
                    return@addWebMessageListener respond(if (mayTake) "1 ok" else "1 refused")
                }
                val request = channel.request(
                    text, main, views.navigation.onOrigin(origin, source.toString()),
                    views.isLive(this) && views.navigation.onOrigin(origin, url), url == "$origin/?signOut", url,
                ) ?: return@addWebMessageListener respond("1 refused")
                view.post {
                    val current = if (views.isLive(this)) view.url else null
                    respond(request(current) { views.requested(this, it) })
                }
            }
        }
        webView.webViewClient = Client()
        webView.webChromeClient = Chrome()
    }

    /** An image's type, then its bytes, to the document that asked. */
    private fun give(image: KeyboardImage) {
        val to = images ?: return
        if (closed || !views.isLive(this)) return
        try {
            to.postMessage("1 image ${image.type}")
            to.postMessage(image.bytes)
        } catch (_: IllegalStateException) {
            // The document went meanwhile, and what was pasted into it with it.
            images = null
        }
    }

    /** `url` is on the page's own origin: the caller made it from one it checked. */
    fun load(url: String) {
        webView.loadUrl(url)
    }

    fun close() {
        if (closed) return
        closed = true
        images = null
        asking?.deny()
        asking = null
        prompt?.dismiss()
        prompt = null
        choosing?.onReceiveValue(null)
        choosing = null
        webView.stopLoading()
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
    }

    /** Back in the page's own history, if it has any. */
    fun back(): Boolean {
        if (closed || !webView.canGoBack()) return false
        webView.goBack()
        return true
    }

    /** A mark is latched the moment it's seen, so a reload that clears it changes nothing. */
    private fun mark(url: String?) {
        if (closed || url == null) return
        val mark = views.navigation.mark(origin, url) ?: return
        // A failed pairing may come again in the same view; the other two count once.
        if (mark == Mark.Unpaired || latched.add(mark)) views.marked(this, mark)
    }

    /** The last guard: the top-level URL is always on the computer's own origin. */
    private fun guardTop(url: String?) {
        if (closed || url == null) return
        if (views.navigation.onOrigin(origin, url) && (!signingOut || url == "$origin/?signOut")) return
        webView.stopLoading()
        views.ended(this, End.OffOrigin)
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            // Subframes are the page's own policy's business. Android asks here about one only for
            // a scheme it can't load itself, and no frame may start another app.
            if (!request.isForMainFrame) return true
            val url = request.url.toString()
            val verdict = views.navigation.verdict(origin, url, request.hasGesture())
            if (signingOut && url != "$origin/?signOut") return true
            if (verdict == Verdict.Browser) openInBrowser(request.url)
            return verdict != Verdict.Stay
        }

        // The backstop. Android doesn't ask the method above about every main-frame load (a form
        // post, for one), but every request passes here.
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (!request.isForMainFrame || views.navigation.onOrigin(origin, request.url.toString())) return null
            return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            images = null
            if (channel.interrupted()) views.ended(this@Page, End.Load)
            else guardTop(url)
        }

        override fun onPageFinished(view: WebView, url: String?) = mark(view.url)

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            guardTop(url)
            mark(url)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) views.ended(this@Page, End.Load)
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
            if (views.navigation.onOrigin(origin, error.url)) views.ended(this@Page, End.Load)
        }

        // A computer's page can't take the app down with it.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            views.ended(this@Page, End.Process)
            return true
        }
    }

    /** Another site, on the person's tap. Never a computer's origin: the policy refuses those. */
    private fun openInBrowser(uri: Uri) {
        try {
            views.activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            // No browser: nothing opens.
        }
    }

    private inner class Chrome : WebChromeClient() {
        // The camera and the microphone: the app's own prompt, naming the computer, the first
        // time its page asks; the answer is kept per computer. Nothing is ever granted to an
        // origin other than the page's own, and nothing else is granted at all.
        override fun onPermissionRequest(request: PermissionRequest) {
            val wanted = request.resources.toSet()
            val camera = PermissionRequest.RESOURCE_VIDEO_CAPTURE in wanted
            val mic = PermissionRequest.RESOURCE_AUDIO_CAPTURE in wanted
            val media = setOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE, PermissionRequest.RESOURCE_AUDIO_CAPTURE)
            val row = views.keeper.computers.row(id)
            val mayAsk = !closed && !signingOut && row != null && wanted.isNotEmpty() && media.containsAll(wanted) &&
                views.navigation.onOrigin(origin, request.origin.toString())
            when (if (mayAsk && row != null) decide(row, camera, mic) else Decision.Deny) {
                Decision.Deny -> request.deny()
                Decision.Grant -> withSystemPermission(request, camera, mic)
                Decision.Ask -> ask(request, row?.name.orEmpty(), camera, mic)
            }
        }

        private fun ask(request: PermissionRequest, name: String, camera: Boolean, mic: Boolean) {
            asking?.deny()
            prompt?.dismiss()
            asking = request
            val title = when {
                camera && mic -> R.string.wants_camera_and_microphone
                camera -> R.string.wants_camera
                else -> R.string.wants_microphone
            }
            prompt = AlertDialog.Builder(views.activity)
                .setTitle(views.activity.getString(title, name))
                .setMessage(Uri.parse(origin).host)
                .setPositiveButton(R.string.allow) { _, _ -> answer(request, camera, mic, allow = true) }
                .setNegativeButton(R.string.dont_allow) { _, _ -> answer(request, camera, mic, allow = false) }
                .setOnCancelListener {
                    // Dismissing the prompt answers this request and remembers nothing.
                    if (asking === request) {
                        asking = null
                        request.deny()
                    }
                }
                .show()
        }

        private fun answer(request: PermissionRequest, camera: Boolean, mic: Boolean, allow: Boolean) {
            if (asking !== request) return
            asking = null
            // An answer that couldn't be kept isn't acted on either: the page ends, and the
            // prompt comes again next time.
            if (!views.kept(this@Page) { views.keeper.remember(id, camera, mic, allow) }) return request.deny()
            if (allow) withSystemPermission(request, camera, mic) else request.deny()
        }

        // Android's own prompt for the app comes on top, the first time.
        private fun withSystemPermission(request: PermissionRequest, camera: Boolean, mic: Boolean) {
            val needed = listOfNotNull(
                Manifest.permission.CAMERA.takeIf { camera },
                Manifest.permission.RECORD_AUDIO.takeIf { mic },
            ).filter { views.activity.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
            if (needed.isEmpty()) {
                request.grant(request.resources)
                return
            }
            asking = request
            views.askSystem(needed) { granted ->
                if (asking === request) asking = null
                if (closed || request in withdrawn) return@askSystem
                if (granted) request.grant(request.resources) else request.deny()
            }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            withdrawn += request
            if (asking !== request) return
            asking = null
            prompt?.dismiss()
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
            callback.invoke(origin, false, false)

        // The system's picker. What it returns is checked, and a result that comes after the
        // page closed or asked again is dropped.
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            choosing?.onReceiveValue(null)
            choosing = callback
            val opened = views.pickFile(params.createIntent()) { resultCode, data ->
                if (closed || choosing !== callback) return@pickFile
                choosing = null
                val picked = pickedFrom(resultCode, data)
                // Only what the picker handed over, and never a file of the app's own.
                val safe = picked.all { it.scheme == "content" && it.authority?.startsWith(views.activity.packageName) != true }
                callback.onReceiveValue(if (picked.isEmpty() || !safe) null else picked.toTypedArray())
            }
            if (!opened) {
                choosing = null
                callback.onReceiveValue(null)
            }
            return true
        }

        /** What the picker handed over: one file, or several for an input that takes several. */
        private fun pickedFrom(resultCode: Int, data: Intent?): List<Uri> {
            if (resultCode != Activity.RESULT_OK || data == null) return emptyList()
            val several = data.clipData ?: return listOfNotNull(data.data)
            return (0 until several.itemCount).mapNotNull { several.getItemAt(it).uri }
        }

        // A page's `window.open` and `target=_blank` go through the navigation policy, in this
        // view. No second view is ever made.
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean = false

        // Left alone, WebView writes a page's console to the system log. It's the page's content.
        override fun onConsoleMessage(message: ConsoleMessage): Boolean = true
    }
}
