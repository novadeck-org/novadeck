package dev.novadeck.app.computerview

import android.graphics.Typeface
import android.util.Size
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCase
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import dev.novadeck.app.R
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** How a scan ended. */
internal sealed interface Scanned {
    /** A QR code's text. It's the caller's to check: it may be anything. */
    class Text(val text: String) : Scanned {
        // It may be a pairing link: nothing that prints this prints it.
        override fun toString() = "Text"
    }
    data object Cancelled : Scanned

    /** The camera couldn't be used. */
    data object NoCamera : Scanned
}

/**
 * The scanner: a native screen with the camera's picture, which ends with the first QR code it
 * reads, with the person's way back, or with a camera that won't start. Frames are read on the
 * phone and kept nowhere; what a code says is handed on once and never logged.
 */
internal class Scanner(private val activity: AppCompatActivity, private val done: (Scanned) -> Unit) {
    private val picture = PreviewView(activity)
    private val reading: ExecutorService = Executors.newSingleThreadExecutor()
    private var provider: ProcessCameraProvider? = null
    private var bound: List<UseCase> = emptyList()
    private var frames: ImageAnalysis? = null

    @Volatile
    private var ended = false

    val screen: View = screenOf()

    fun start() {
        val starting = ProcessCameraProvider.getInstance(activity)
        starting.addListener({
            if (ended) return@addListener
            try {
                val found = starting.get()
                val camera = listOf(CameraSelector.DEFAULT_BACK_CAMERA, CameraSelector.DEFAULT_FRONT_CAMERA)
                    .firstOrNull(found::hasCamera)
                if (camera == null) {
                    end(Scanned.NoCamera)
                    return@addListener
                }
                val preview = Preview.Builder().build().also { it.surfaceProvider = picture.surfaceProvider }
                // A link's code is dense: the default 640 by 480 reads it only from close up.
                val detail = ResolutionSelector.Builder()
                    .setResolutionStrategy(
                        ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER),
                    ).build()
                val analysis = ImageAnalysis.Builder()
                    .setResolutionSelector(detail)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                analysis.setAnalyzer(reading, ::read)
                found.bindToLifecycle(activity, camera, preview, analysis)
                provider = found
                frames = analysis
                bound = listOf(preview, analysis)
            } catch (_: Exception) {
                // The camera is in use, switched off by policy, or broken: all one answer.
                end(Scanned.NoCamera)
            }
        }, ContextCompat.getMainExecutor(activity))
    }

    /** One frame, off the main thread. Only its brightness is looked at. */
    private fun read(frame: ImageProxy) {
        val text = frame.use {
            if (ended) return
            val plane = it.planes[0]
            QrReader.read(plane.buffer, plane.rowStride, it.width, it.height)
        } ?: return
        activity.runOnUiThread { end(Scanned.Text(text)) }
    }

    /** The person's way back. */
    fun cancel() = end(Scanned.Cancelled)

    /** Lets the camera go without an answer: the screen is going away with its activity. */
    fun close() {
        if (ended) return
        ended = true
        frames?.clearAnalyzer()
        frames = null
        provider?.unbind(*bound.toTypedArray())
        bound = emptyList()
        reading.shutdown()
    }

    private fun end(how: Scanned) {
        if (ended) return
        close()
        done(how)
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), activity.resources.displayMetrics).toInt()

    private fun screenOf(): View {
        val leave = TextView(activity).apply {
            text = "‹"
            contentDescription = activity.getString(R.string.back_to_add)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f)
            setTextColor(activity.getColor(R.color.ink))
            gravity = Gravity.CENTER
            minimumWidth = dp(48)
            minimumHeight = dp(48)
            isClickable = true
            isFocusable = true
            setOnClickListener { cancel() }
        }
        val title = TextView(activity).apply {
            text = activity.getString(R.string.scan_title)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(activity.getColor(R.color.ink))
        }
        val strip = LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, dp(16), 0)
            addView(leave)
            addView(title, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        }
        val hint = TextView(activity).apply {
            text = activity.getString(R.string.scan_hint)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTextColor(activity.getColor(R.color.muted))
            setPadding(dp(20), dp(16), dp(20), dp(16))
        }
        return LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(activity.getColor(R.color.paper))
            // Nothing passes through to the shell underneath.
            isClickable = true
            addView(strip, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            addView(picture, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
            addView(hint, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        }
    }
}
