package ai.rookie.mobile.directshare

import android.content.Context
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Standard Android TYPE_APPLICATION_OVERLAY floating teleprompter window.
 * Uses FLAG_NOT_FOCUSABLE so external camera apps (Samsung Camera, BeautyCam, CapCut, Douyin, etc.)
 * keep full camera/shutter focus while the script stays pinned near the lens in portrait OR landscape.
 * Zero AccessibilityService usage.
 */
object RookieFloatingPrompterController {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var windowManager: WindowManager? = null
  @Volatile
  private var rootView: LinearLayout? = null
  private var layoutParams: WindowManager.LayoutParams? = null
  private var scrollView: ScrollView? = null
  private var scriptView: TextView? = null
  private var playBtn: TextView? = null
  private var speedBtn: TextView? = null
  private var orientBtn: TextView? = null

  private var isPlaying = false
  private var isLandscapeMode = false
  private var speedPxPerSec = 36f
  private var scrollYFloat = 0f

  private val scrollRunnable = object : Runnable {
    override fun run() {
      val sv = scrollView
      if (!isPlaying || sv == null || rootView == null) return
      val step = speedPxPerSec / 30f
      scrollYFloat += step
      sv.scrollTo(0, scrollYFloat.roundToInt())
      mainHandler.postDelayed(this, 33L)
    }
  }

  fun isActive(): Boolean = rootView != null

  fun show(
    appContext: Context,
    title: String,
    script: String,
    fontSizeSp: Float,
    speed: Float,
    opacity: Float,
    landscape: Boolean,
    onResult: (Boolean, String?) -> Unit,
  ) {
    mainHandler.post {
      try {
        removeInternal()
        val wm = appContext.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = wm
        isLandscapeMode = landscape
        speedPxPerSec = speed.coerceIn(14f, 90f)
        scrollYFloat = 0f
        isPlaying = false

        val density = appContext.resources.displayMetrics.density
        fun dp(v: Int): Int = (v * density).roundToInt()

        val alphaInt = (opacity.coerceIn(0.32f, 0.94f) * 255f).roundToInt()
        val container = object : LinearLayout(appContext) {
          override fun onConfigurationChanged(newConfig: Configuration?) {
            super.onConfigurationChanged(newConfig)
            isLandscapeMode =
              newConfig?.orientation == Configuration.ORIENTATION_LANDSCAPE ||
              appContext.resources.displayMetrics.widthPixels > appContext.resources.displayMetrics.heightPixels
            orientBtn?.text = if (isLandscapeMode) "横" else "竖"
            applyDimensions(appContext)
          }
        }.apply {
          orientation = LinearLayout.VERTICAL
          setPadding(dp(12), dp(8), dp(12), dp(10))
          background = GradientDrawable().apply {
            setColor(Color.argb(alphaInt, 17, 17, 19))
            cornerRadius = dp(14).toFloat()
            setStroke(dp(1), Color.argb(64, 255, 255, 255))
          }
        }

        val header = LinearLayout(appContext).apply {
          orientation = LinearLayout.HORIZONTAL
          gravity = Gravity.CENTER_VERTICAL
          setPadding(0, 0, 0, dp(6))
        }

        fun makeChip(label: String, bgColor: Int = Color.argb(38, 255, 255, 255), textColor: Int = Color.WHITE): TextView {
          return TextView(appContext).apply {
            text = label
            setTextColor(textColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(8), dp(4), dp(8), dp(4))
            background = GradientDrawable().apply {
              setColor(bgColor)
              cornerRadius = dp(8).toFloat()
            }
            val lp = LinearLayout.LayoutParams(
              LinearLayout.LayoutParams.WRAP_CONTENT,
              LinearLayout.LayoutParams.WRAP_CONTENT,
            )
            lp.marginStart = dp(5)
            layoutParams = lp
          }
        }

        val dragTitle = TextView(appContext).apply {
          text = "⠿ ${title.ifBlank { "Rookie 提词" }}"
          setTextColor(Color.argb(210, 232, 232, 235))
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
          maxLines = 1
          layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }

        val playToggle = makeChip("▶ 滚", Color.rgb(232, 232, 235), Color.rgb(14, 14, 16))
        val resetChip = makeChip("↺")
        val speedChip = makeChip("${speedPxPerSec.roundToInt()}")
        val orientChip = makeChip(if (isLandscapeMode) "横" else "竖")
        val closeChip = makeChip("✕", Color.argb(72, 248, 113, 113), Color.WHITE)

        playBtn = playToggle
        speedBtn = speedChip
        orientBtn = orientChip

        playToggle.setOnClickListener {
          isPlaying = !isPlaying
          playToggle.text = if (isPlaying) "⏸ 停" else "▶ 滚"
          mainHandler.removeCallbacks(scrollRunnable)
          if (isPlaying) {
            mainHandler.post(scrollRunnable)
          }
        }

        resetChip.setOnClickListener {
          scrollYFloat = 0f
          scrollView?.scrollTo(0, 0)
        }

        speedChip.setOnClickListener {
          speedPxPerSec = when {
            speedPxPerSec < 26f -> 34f
            speedPxPerSec < 42f -> 48f
            speedPxPerSec < 56f -> 64f
            else -> 20f
          }
          speedChip.text = "${speedPxPerSec.roundToInt()}"
        }

        orientChip.setOnClickListener {
          isLandscapeMode = !isLandscapeMode
          orientChip.text = if (isLandscapeMode) "横" else "竖"
          applyDimensions(appContext)
        }

        closeChip.setOnClickListener {
          removeInternal()
        }

        header.addView(dragTitle)
        header.addView(playToggle)
        header.addView(resetChip)
        header.addView(speedChip)
        header.addView(orientChip)
        header.addView(closeChip)

        val sv = ScrollView(appContext).apply {
          isVerticalScrollBarEnabled = false
          layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            0,
            1f,
          )
        }

        val bodyText = TextView(appContext).apply {
          text = "${script.trim()}\n\n\n\n"
          setTextColor(Color.WHITE)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSizeSp.coerceIn(14f, 30f))
          typeface = Typeface.DEFAULT_BOLD
          setLineSpacing(dp(4).toFloat(), 1.25f)
        }
        sv.addView(bodyText)

        sv.setOnTouchListener { _, ev ->
          if (ev.action == MotionEvent.ACTION_UP || ev.action == MotionEvent.ACTION_MOVE) {
            scrollYFloat = sv.scrollY.toFloat()
          }
          false
        }

        container.addView(header)
        container.addView(sv)

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
          @Suppress("DEPRECATION")
          WindowManager.LayoutParams.TYPE_PHONE
        }

        val dims = computeOverlayRect(appContext, isLandscapeMode)
        val params = WindowManager.LayoutParams(
          dims.first,
          dims.second,
          overlayType,
          WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
          PixelFormat.TRANSLUCENT,
        ).apply {
          gravity = Gravity.TOP or Gravity.START
          x = dims.third
          y = dp(28)
        }

        var startX = 0
        var startY = 0
        var touchX = 0f
        var touchY = 0f
        dragTitle.setOnTouchListener { _, event ->
          val lp = layoutParams ?: return@setOnTouchListener false
          when (event.action) {
            MotionEvent.ACTION_DOWN -> {
              startX = lp.x
              startY = lp.y
              touchX = event.rawX
              touchY = event.rawY
              true
            }
            MotionEvent.ACTION_MOVE -> {
              val metrics = appContext.resources.displayMetrics
              val maxX = max(0, metrics.widthPixels - lp.width)
              val maxY = max(0, metrics.heightPixels - lp.height)
              lp.x = (startX + (event.rawX - touchX).roundToInt()).coerceIn(0, maxX)
              lp.y = (startY + (event.rawY - touchY).roundToInt()).coerceIn(0, maxY)
              try {
                windowManager?.updateViewLayout(container, lp)
              } catch (_: WindowManager.BadTokenException) {
                removeInternal()
              } catch (_: IllegalArgumentException) {
                removeInternal()
              } catch (_: Exception) {
              }
              true
            }
            else -> false
          }
        }

        wm.addView(container, params)
        rootView = container
        layoutParams = params
        scrollView = sv
        scriptView = bodyText
        onResult(true, null)
      } catch (e: Exception) {
        removeInternal()
        onResult(false, e.message ?: "overlay_error")
      }
    }
  }

  private fun computeOverlayRect(context: Context, landscape: Boolean): Triple<Int, Int, Int> {
    val metrics = context.resources.displayMetrics
    val screenW = metrics.widthPixels
    val screenH = metrics.heightPixels
    val density = metrics.density
    val isDeviceWide = screenW > screenH

    return if (landscape || isDeviceWide) {
      val width = min((screenW * 0.62f).roundToInt(), (540 * density).roundToInt())
      val height = (132 * density).roundToInt()
      val x = max(0, (screenW - width) / 2)
      Triple(width, height, x)
    } else {
      val width = min((screenW * 0.86f).roundToInt(), (380 * density).roundToInt())
      val height = (196 * density).roundToInt()
      val x = max(0, (screenW - width) / 2)
      Triple(width, height, x)
    }
  }

  private fun applyDimensions(context: Context) {
    val lp = layoutParams ?: return
    val view = rootView ?: return
    val dims = computeOverlayRect(context, isLandscapeMode)
    val metrics = context.resources.displayMetrics
    lp.width = dims.first
    lp.height = dims.second
    lp.x = dims.third.coerceIn(0, max(0, metrics.widthPixels - lp.width))
    lp.y = lp.y.coerceIn(0, max(0, metrics.heightPixels - lp.height))
    try {
      windowManager?.updateViewLayout(view, lp)
    } catch (_: WindowManager.BadTokenException) {
      removeInternal()
    } catch (_: IllegalArgumentException) {
      removeInternal()
    } catch (_: Exception) {
    }
  }

  fun hide(onDone: (() -> Unit)? = null) {
    mainHandler.post {
      removeInternal()
      onDone?.invoke()
    }
  }

  private fun removeInternal() {
    isPlaying = false
    mainHandler.removeCallbacks(scrollRunnable)
    val view = rootView
    if (view != null) {
      try {
        windowManager?.removeViewImmediate(view)
      } catch (_: Exception) {
        try {
          windowManager?.removeView(view)
        } catch (_: Exception) {
        }
      }
    }
    rootView = null
    layoutParams = null
    scrollView = null
    scriptView = null
    playBtn = null
    speedBtn = null
    orientBtn = null
    windowManager = null
  }
}
