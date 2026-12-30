package ai.rookie.mobile.directshare

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class RookieDirectShareModule : Module() {
  companion object {
    @Volatile
    private var pendingSharedText: String? = null

    @Volatile
    private var pendingSharedSubject: String? = null
  }

  private fun captureIntentIfTextShare(intent: Intent?): Boolean {
    if (intent == null) return false
    if (intent.action == Intent.ACTION_SEND && intent.type?.startsWith("text/") == true) {
      val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
      if (!text.isNullOrEmpty()) {
        pendingSharedText = text
        pendingSharedSubject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim()
        intent.removeExtra(Intent.EXTRA_TEXT)
        intent.removeExtra(Intent.EXTRA_SUBJECT)
        return true
      }
    }
    return false
  }

  override fun definition() = ModuleDefinition {
    Name("RookieDirectShare")

    Events("onSharedText")

    OnNewIntent { intent ->
      if (captureIntentIfTextShare(intent)) {
        try {
          sendEvent("onSharedText", mapOf("available" to true))
        } catch (_: Exception) {
        }
      }
    }

    Function("isPackageInstalled") { packageName: String ->
      val ctx = appContext.reactContext ?: return@Function false
      try {
        ctx.packageManager.getPackageInfo(packageName, 0)
        true
      } catch (_: Exception) {
        false
      }
    }

    Function("canDrawOverlays") {
      val ctx = appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        Settings.canDrawOverlays(ctx)
      } else {
        true
      }
    }

    Function("requestOverlayPermission") {
      val ctx = appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return@Function true
      val intent = Intent(
        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
        Uri.parse("package:${ctx.packageName}"),
      ).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      ctx.startActivity(intent)
      true
    }

    Function("isFloatingTeleprompterActive") {
      RookieFloatingPrompterController.isActive()
    }

    AsyncFunction("showFloatingTeleprompter") {
      title: String,
      script: String,
      fontSizeSp: Double,
      speedPxPerSec: Double,
      opacity: Double,
      landscape: Boolean,
      promise: Promise ->
      val ctx = appContext.reactContext
      if (ctx == null) {
        promise.resolve(mapOf("shown" to false, "reason" to "no_context"))
        return@AsyncFunction
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(ctx)) {
        promise.resolve(mapOf("shown" to false, "reason" to "overlay_permission_required"))
        return@AsyncFunction
      }
      RookieFloatingPrompterController.show(
        appContext = ctx.applicationContext,
        title = title,
        script = script,
        fontSizeSp = fontSizeSp.toFloat(),
        speed = speedPxPerSec.toFloat(),
        opacity = opacity.toFloat(),
        landscape = landscape,
      ) { ok, err ->
        if (ok) {
          promise.resolve(mapOf("shown" to true))
        } else {
          promise.resolve(mapOf("shown" to false, "reason" to (err ?: "overlay_error")))
        }
      }
    }

    AsyncFunction("hideFloatingTeleprompter") { promise: Promise ->
      RookieFloatingPrompterController.hide {
        promise.resolve(true)
      }
    }

    Function("consumeSharedText") {
      captureIntentIfTextShare(appContext.currentActivity?.intent)
      val text = pendingSharedText
      val subject = pendingSharedSubject
      pendingSharedText = null
      pendingSharedSubject = null
      if (text.isNullOrEmpty()) {
        null
      } else {
        mapOf(
          "text" to text,
          "subject" to (subject ?: ""),
        )
      }
    }

    AsyncFunction("shareVideoToPackage") { fileUri: String, packageName: String, title: String?, text: String? ->
      val ctx = appContext.reactContext
        ?: return@AsyncFunction mapOf("launched" to false, "reason" to "no_context")

      try {
        val parsed = Uri.parse(fileUri)
        val contentUri: Uri = if (parsed.scheme == "content") {
          parsed
        } else {
          val rawPath = parsed.path ?: fileUri.removePrefix("file://")
          val file = File(rawPath)
          if (!file.exists()) {
            return@AsyncFunction mapOf("launched" to false, "reason" to "file_not_found")
          }
          val authority = "${ctx.packageName}.rookie.fileprovider"
          FileProvider.getUriForFile(ctx, authority, file)
        }

        val intent = Intent(Intent.ACTION_SEND).apply {
          type = "video/mp4"
          setPackage(packageName)
          putExtra(Intent.EXTRA_STREAM, contentUri)
          if (!title.isNullOrBlank()) {
            putExtra(Intent.EXTRA_SUBJECT, title)
          }
          if (!text.isNullOrBlank()) {
            putExtra(Intent.EXTRA_TEXT, text)
          }
          clipData = ClipData.newRawUri("Rookie Video", contentUri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }

        val resolved = intent.resolveActivity(ctx.packageManager)
        if (resolved == null) {
          return@AsyncFunction mapOf("launched" to false, "reason" to "app_not_found")
        }

        ctx.grantUriPermission(packageName, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val activity = appContext.currentActivity
        if (activity != null) {
          activity.startActivity(intent)
        } else {
          ctx.startActivity(intent)
        }

        mapOf("launched" to true, "mode" to "direct_package")
      } catch (e: Exception) {
        mapOf("launched" to false, "reason" to (e.message ?: "share_error"))
      }
    }
  }
}
