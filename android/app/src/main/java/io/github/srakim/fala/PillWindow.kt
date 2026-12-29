package io.github.srakim.fala

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.Window
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.view.animation.PathInterpolator
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.FrameLayout
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The pill and its panel, above every other app. Android blurs what's behind a
 * window as one rounded box, so each piece of glass has its own empty window for
 * the frost, and the page sits on top of both.
 */
class PillWindow(private val context: Context, bridge: PillService.Bridge, onLost: () -> Unit) {
    private val density = context.resources.displayMetrics.density
    private val margin = dp(12)
    private val pillFrost = Frost(context, dp(30))
    private val panelFrost = Frost(context, dp(28))
    private val web = WebView(context)
    private val dialog = overlay(context, touchable = true)
    private val window = dialog.window!!
    private var pillBox = Rect(0, 0, dp(60), dp(60))
    private var panelBox: Rect? = null

    // Set when the pill last asked, so it keeps growing the same way until then.
    @Volatile private var facing = "right high"

    init {
        web.setBackgroundColor(Color.TRANSPARENT)
        web.isVerticalScrollBarEnabled = false
        web.isHorizontalScrollBarEnabled = false
        web.settings.setSupportZoom(false)
        web.settings.loadWithOverviewMode = false
        web.overScrollMode = View.OVER_SCROLL_NEVER
        web.addJavascriptInterface(bridge, "FalaNative")
        web.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                Log.d(PillService.TAG, m.message())
                return true
            }
        }
        val screen = context.resources.displayMetrics
        window.attributes = window.attributes.apply {
            title = "Fala pill"
            width = dp(340)
            height = dp(60)
            x = screen.widthPixels - width - margin
            y = dp(110)
        }
        dialog.setContentView(Draggable(context).apply { addView(web) })
        dialog.show()
        web.showPacked("pill.html", onLost)
    }

    fun run(js: String) = web.evaluateJavascript(js, null)

    fun where(): String {
        val at = window.attributes
        val screen = context.resources.displayMetrics
        val right = at.x + at.width / 2 > screen.widthPixels / 2
        val low = at.y + at.height / 2 > screen.heightPixels / 2
        facing = "${if (right) "right" else "left"} ${if (low) "low" else "high"}"
        return facing
    }

    fun shape(json: JSONObject) {
        val w = dp(json.getInt("w"))
        val h = dp(json.getInt("h"))
        if (w <= 0 || h <= 0) return
        pillBox = json.getJSONArray("pill").toRect()
        panelBox = json.optJSONArray("panel")?.toRect()
        val at = window.attributes
        val x = if ("right" in facing) at.x + at.width - w else at.x
        val y = if ("low" in facing) at.y + at.height - h else at.y
        at.width = w
        at.height = h
        move(x, y)
    }

    private fun JSONArray.toRect() = Rect(dp(getInt(0)), dp(getInt(1)), dp(getInt(0) + getInt(2)), dp(getInt(1) + getInt(3)))

    fun move(x: Int, y: Int) {
        val at = window.attributes
        val screen = context.resources.displayMetrics
        at.x = x.coerceIn(0, (screen.widthPixels - at.width).coerceAtLeast(0))
        at.y = y.coerceIn(0, (screen.heightPixels - at.height).coerceAtLeast(0))
        window.attributes = at
        pillFrost.put(pillBox, at.x, at.y)
        panelFrost.put(panelBox, at.x, at.y)
    }

    fun keepOnScreen() = move(window.attributes.x, window.attributes.y)

    fun close() {
        dialog.dismiss()
        web.destroy()
        pillFrost.close()
        panelFrost.close()
    }

    private fun dp(value: Int) = (value * density).roundToInt()

    /**
     * Drags on the pill move it. Taps, and scrolling in the panel, go to the page.
     * This decides before the page sees anything, because a WebView can otherwise
     * claim the touch for itself.
     */
    private inner class Draggable(context: Context) : FrameLayout(context) {
        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private var onPill = false
        private var dragging = false
        private var downX = 0f
        private var downY = 0f
        private var fromX = 0
        private var fromY = 0

        override fun dispatchTouchEvent(e: MotionEvent): Boolean {
            if (e.actionMasked == MotionEvent.ACTION_DOWN) {
                onPill = pillBox.contains(e.x.toInt(), e.y.toInt())
                dragging = false
                downX = e.rawX
                downY = e.rawY
                fromX = window.attributes.x
                fromY = window.attributes.y
            }
            // Lifting the finger counts too. On a quick flick the last stretch only shows up there.
            val moved = e.actionMasked == MotionEvent.ACTION_MOVE || e.actionMasked == MotionEvent.ACTION_UP
            if (moved && onPill && !dragging && (abs(e.rawX - downX) > slop || abs(e.rawY - downY) > slop)) {
                dragging = true
                // Lets go of whatever button was under the finger.
                val cancel = MotionEvent.obtain(e).apply { action = MotionEvent.ACTION_CANCEL }
                super.dispatchTouchEvent(cancel)
                cancel.recycle()
            }
            if (!dragging) return super.dispatchTouchEvent(e)
            if (moved) move(fromX + (e.rawX - downX).roundToInt(), fromY + (e.rawY - downY).roundToInt())
            return true
        }
    }

    companion object {
        fun canBlur(context: Context) = Build.VERSION.SDK_INT >= 31 &&
            context.getSystemService(WindowManager::class.java).isCrossWindowBlurEnabled
    }
}

/** A dialog rather than a bare view, because only a real window can blur what's behind it. */
private fun overlay(context: Context, touchable: Boolean): Dialog {
    val dialog = Dialog(context, R.style.Fala_Pill)
    val window: Window = dialog.window!!
    // Creates the window's root view. Turning on the blur crashes without one.
    window.decorView
    window.setType(LayoutParams.TYPE_APPLICATION_OVERLAY)
    window.addFlags(LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL)
    if (!touchable) window.addFlags(LayoutParams.FLAG_NOT_TOUCHABLE)
    window.clearFlags(LayoutParams.FLAG_DIM_BEHIND)
    window.setGravity(Gravity.TOP or Gravity.START)
    window.setBackgroundDrawable(GradientDrawable().apply { setColor(Color.TRANSPARENT) })
    window.setWindowAnimations(0)
    dialog.setCancelable(false)
    return dialog
}

/** The blur behind one piece of glass. It fades in while the page animates over it. */
private class Frost(context: Context, radius: Int) {
    // Made before the page's window so that it stays underneath.
    private val dialog = if (Build.VERSION.SDK_INT >= 31) overlay(context, touchable = false) else null
    private val window = dialog?.window
    private var fade: ValueAnimator? = null
    private var shown = false

    init {
        if (Build.VERSION.SDK_INT >= 31 && window != null) {
            window.setBackgroundDrawable(GradientDrawable().apply {
                cornerRadius = radius.toFloat()
                setColor(Color.TRANSPARENT)
            })
            window.setBackgroundBlurRadius((radius * 0.9f).roundToInt())
            window.attributes = window.attributes.apply {
                title = "Fala frost"
                alpha = 0f
                width = 1
                height = 1
            }
            dialog?.setContentView(View(context))
            dialog?.show()
        }
    }

    fun put(box: Rect?, x: Int, y: Int) {
        val window = window ?: return
        if (box != null) {
            window.attributes = window.attributes.apply {
                this.x = x + box.left
                this.y = y + box.top
                width = box.width()
                height = box.height()
            }
        }
        if (shown == (box != null)) return
        shown = box != null
        fade?.cancel()
        fade = ValueAnimator.ofFloat(window.attributes.alpha, if (shown) 1f else 0f).apply {
            duration = if (shown) 260 else 120
            interpolator = PathInterpolator(0.32f, 0.72f, 0f, 1f)
            addUpdateListener { window.attributes = window.attributes.apply { alpha = it.animatedValue as Float } }
            start()
        }
    }

    fun close() {
        fade?.cancel()
        dialog?.dismiss()
    }
}
