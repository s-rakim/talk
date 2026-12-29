package io.github.srakim.fala

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.WindowManager.LayoutParams
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.FrameLayout
import android.util.Log
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * A small window above every other app. It's a dialog rather than a bare view
 * because only a real window gets the system's blur behind it.
 */
class PillWindow(private val context: Context, bridge: PillService.Bridge) {
    private val density = context.resources.displayMetrics.density
    private val web = WebView(context)
    private val dialog = Dialog(context, R.style.Fala_Pill)
    private val window = dialog.window!!

    init {
        web.setBackgroundColor(Color.TRANSPARENT)
        web.isVerticalScrollBarEnabled = false
        web.addJavascriptInterface(bridge, "FalaNative")
        web.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                Log.d(PillService.TAG, m.message())
                return true
            }
        }

        window.setType(LayoutParams.TYPE_APPLICATION_OVERLAY)
        window.addFlags(LayoutParams.FLAG_NOT_FOCUSABLE or LayoutParams.FLAG_NOT_TOUCH_MODAL)
        window.clearFlags(LayoutParams.FLAG_DIM_BEHIND)
        window.setGravity(Gravity.TOP or Gravity.START)
        window.setBackgroundDrawable(GradientDrawable().apply {
            cornerRadius = 30 * density
            setColor(Color.TRANSPARENT)
        })
        if (Build.VERSION.SDK_INT >= 31) window.setBackgroundBlurRadius((26 * density).roundToInt())
        window.attributes = window.attributes.apply {
            title = "Fala pill"
            x = (12 * density).roundToInt()
            y = (96 * density).roundToInt()
            width = (172 * density).roundToInt()
            height = (60 * density).roundToInt()
        }
        dialog.setCancelable(false)
        dialog.setContentView(Draggable(context).apply { addView(web) })
        dialog.show()
        web.showPacked("pill.html")
    }

    fun run(js: String) = web.evaluateJavascript(js, null)

    fun size(width: Int, height: Int) {
        val at = window.attributes
        val w = (width * density).roundToInt()
        val h = (height * density).roundToInt()
        if (w <= 0 || h <= 0 || (at.width == w && at.height == h)) return
        window.attributes = at.apply {
            this.width = w
            this.height = h
        }
        keepOnScreen()
    }

    fun move(x: Int, y: Int) {
        val at = window.attributes
        val screen = context.resources.displayMetrics
        at.x = x.coerceIn(0, (screen.widthPixels - at.width).coerceAtLeast(0))
        at.y = y.coerceIn(0, (screen.heightPixels - at.height).coerceAtLeast(0))
        window.attributes = at
    }

    fun keepOnScreen() = move(window.attributes.x, window.attributes.y)

    fun close() {
        dialog.dismiss()
        web.destroy()
    }

    /** Drags move the pill. Taps, and scrolling inside the captions, go to the page. */
    private inner class Draggable(context: Context) : FrameLayout(context) {
        private val slop = ViewConfiguration.get(context).scaledTouchSlop
        private var downX = 0f
        private var downY = 0f
        private var fromX = 0
        private var fromY = 0

        override fun onInterceptTouchEvent(e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = e.rawX
                    downY = e.rawY
                    fromX = window.attributes.x
                    fromY = window.attributes.y
                }
                MotionEvent.ACTION_MOVE -> {
                    val onHandle = e.y < 60 * density
                    val far = abs(e.rawX - downX) > slop || abs(e.rawY - downY) > slop
                    return far && (onHandle || abs(e.rawX - downX) > abs(e.rawY - downY))
                }
            }
            return false
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(e: MotionEvent): Boolean {
            if (e.actionMasked == MotionEvent.ACTION_MOVE) {
                move(fromX + (e.rawX - downX).roundToInt(), fromY + (e.rawY - downY).roundToInt())
            }
            return true
        }
    }

    companion object {
        fun canBlur(context: Context) = Build.VERSION.SDK_INT >= 31 &&
            context.getSystemService(WindowManager::class.java).isCrossWindowBlurEnabled
    }
}
