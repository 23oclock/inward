import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const androidAppDir = path.join(__dirname, 'gen', 'android', 'app');
const androidDir = path.join(androidAppDir, 'src', 'main');
const javaPkgDir = path.join(androidDir, 'java', 'app', 'inward', 'notes');

const writeFile = (filePath, content) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
};

// 1. MainActivity.kt (edge-to-edge WindowInsets + InwardAndroidBridge JS bridge for in-app APK updates)
const mainActivityContent = `package app.inward.notes

import android.Manifest
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

class InwardAndroidBridge(
  private val activity: AppCompatActivity,
  private val webView: WebView,
) {
  private val downloading = AtomicBoolean(false)

  private fun emitEvent(payload: JSONObject) {
    val json = payload.toString()
    webView.post {
      webView.evaluateJavascript(
        "window.__inwardAndroidUpdateEvent && window.__inwardAndroidUpdateEvent($json)",
        null,
      )
    }
  }

  private fun emitError(message: String) {
    emitEvent(
      JSONObject().apply {
        put("type", "error")
        put("message", message)
      },
    )
  }

  @JavascriptInterface
  fun getVersionName(): String {
    return try {
      val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        activity.packageManager.getPackageInfo(
          activity.packageName,
          PackageManager.PackageInfoFlags.of(0),
        )
      } else {
        @Suppress("DEPRECATION")
        activity.packageManager.getPackageInfo(activity.packageName, 0)
      }
      info.versionName ?: ""
    } catch (_: Exception) {
      ""
    }
  }

  @JavascriptInterface
  fun canInstallPackages(): Boolean {
    return Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
      activity.packageManager.canRequestPackageInstalls()
  }

  @JavascriptInterface
  fun requestNotificationPermission() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        activity,
        Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) {
        activity.runOnUiThread {
          ActivityCompat.requestPermissions(
            activity,
            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
            1001,
          )
        }
      }
    }
  }

  @JavascriptInterface
  fun syncTaskReminders(remindersJson: String) {
    TaskReminderReceiver.rescheduleAll(activity, remindersJson)
  }

  @JavascriptInterface
  fun showTaskNotification(id: String, title: String, body: String) {
    val code = (id.hashCode() and 0x7fffffff)
    TaskReminderReceiver.showNotification(activity, code, title, body)
  }

  @JavascriptInterface
  fun isIgnoringBatteryOptimizations(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
    val pm = activity.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
    return pm.isIgnoringBatteryOptimizations(activity.packageName)
  }

  @JavascriptInterface
  fun requestBackgroundKeepAlive() {
    requestNotificationPermission()
    activity.runOnUiThread {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !isIgnoringBatteryOptimizations()) {
          val intent = Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:\${activity.packageName}"),
          ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          try {
            activity.startActivity(intent)
            return@runOnUiThread
          } catch (_: Exception) {
            try {
              activity.startActivity(
                Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                  addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                },
              )
              return@runOnUiThread
            } catch (_: Exception) {
              // fall through to app details
            }
          }
        }
        val alarmManager = activity.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
          alarmManager != null &&
          !alarmManager.canScheduleExactAlarms()
        ) {
          try {
            activity.startActivity(
              Intent(
                Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                Uri.parse("package:\${activity.packageName}"),
              ).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              },
            )
            return@runOnUiThread
          } catch (_: Exception) {
            // fall through to app details
          }
        }
        activity.startActivity(
          Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:\${activity.packageName}"),
          ).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          },
        )
      } catch (_: Exception) {
        // ignore settings launch failure
      }
    }
  }

  @JavascriptInterface
  fun openInstallPermissionSettings() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      activity.runOnUiThread {
        val intent = Intent(
          Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:\${activity.packageName}"),
        ).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(intent)
      }
    }
  }

  @JavascriptInterface
  fun downloadAndInstallApk(apkUrl: String, versionName: String) {
    if (!canInstallPackages()) {
      emitEvent(JSONObject().apply { put("type", "need_permission") })
      openInstallPermissionSettings()
      return
    }
    if (!downloading.compareAndSet(false, true)) {
      return
    }

    Thread {
      var conn: HttpURLConnection? = null
      val tmpFile = File(activity.cacheDir, "inward-update.apk.tmp")
      val outFile = File(activity.cacheDir, "inward-update.apk")
      try {
        emitEvent(
          JSONObject().apply {
            put("type", "progress")
            put("percent", 0)
            put("downloaded", 0)
            put("total", 0)
            put("version", versionName)
          },
        )

        var currentUrl = apkUrl
        var redirects = 0
        while (true) {
          val url = URL(currentUrl)
          val c = (url.openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = 15000
            readTimeout = 60000
            setRequestProperty("User-Agent", "Inward-Android-Updater")
          }
          val code = c.responseCode
          if (code in listOf(301, 302, 303, 307, 308)) {
            val loc = c.getHeaderField("Location")
            c.disconnect()
            if (loc.isNullOrBlank() || redirects >= 8) {
              throw IllegalStateException("下载重定向失败 (HTTP $code)")
            }
            currentUrl = URL(url, loc).toString()
            redirects += 1
            continue
          }
          conn = c
          break
        }

        val status = conn!!.responseCode
        if (status !in 200..299) {
          throw IllegalStateException("下载失败 (HTTP $status)")
        }

        val total = conn.contentLengthLong.coerceAtLeast(0L)
        if (tmpFile.exists()) tmpFile.delete()

        var downloaded = 0L
        var lastEmit = 0L
        conn.inputStream.use { input ->
          FileOutputStream(tmpFile).use { output ->
            val buf = ByteArray(16 * 1024)
            while (true) {
              val read = input.read(buf)
              if (read <= 0) break
              output.write(buf, 0, read)
              downloaded += read
              val now = System.currentTimeMillis()
              if (now - lastEmit >= 150) {
                lastEmit = now
                val percent = if (total > 0) ((downloaded * 100) / total).toInt().coerceIn(0, 99) else -1
                emitEvent(
                  JSONObject().apply {
                    put("type", "progress")
                    put("percent", percent)
                    put("downloaded", downloaded)
                    put("total", total)
                  },
                )
              }
            }
            output.flush()
          }
        }

        if (!tmpFile.exists() || tmpFile.length() < 100_000L) {
          throw IllegalStateException("下载的安装包不完整")
        }
        if (outFile.exists()) outFile.delete()
        if (!tmpFile.renameTo(outFile)) {
          tmpFile.copyTo(outFile, overwrite = true)
          tmpFile.delete()
        }

        emitEvent(
          JSONObject().apply {
            put("type", "installing")
            put("percent", 100)
          },
        )

        activity.runOnUiThread {
          try {
            val uri = FileProvider.getUriForFile(
              activity,
              "\${activity.packageName}.fileprovider",
              outFile,
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
              setDataAndType(uri, "application/vnd.android.package-archive")
              addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(intent)
          } catch (e: Exception) {
            emitError(e.message ?: "无法调起系统安装器")
          }
        }
      } catch (e: Exception) {
        tmpFile.delete()
        emitError(e.message ?: "更新下载失败")
      } finally {
        conn?.disconnect()
        downloading.set(false)
      }
    }.start()
  }
}

class MainActivity : TauriActivity() {
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(InwardAndroidBridge(this, webView), "InwardAndroid")
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)

    val contentView = findViewById<View>(android.R.id.content)
    contentView.setBackgroundColor(Color.parseColor("#fbfaf8"))
    ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(
        bars.left,
        bars.top,
        bars.right,
        maxOf(bars.bottom, ime.bottom),
      )
      WindowInsetsCompat.CONSUMED
    }
  }
}
`;
writeFile(path.join(javaPkgDir, 'MainActivity.kt'), mainActivityContent);

// 2. QuickCaptureActivity.kt (native floating quick-capture sheet launched from long-press app shortcut)
const quickCaptureActivityContent = `package app.inward.notes

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

class QuickCaptureActivity : AppCompatActivity() {

  companion object {
    private val INBOX_LOCK = Any()
    private val TODO_PREFIX_REGEX =
      Regex("^(TODO|DOING|DONE|WAITING|SOMEDAY|CANCELED)\\\\s+", RegexOption.IGNORE_CASE)
  }

  private var isTodoMode = false

  private fun dp(value: Int): Int =
    TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value.toFloat(),
      resources.displayMetrics,
    ).toInt()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    WindowCompat.setDecorFitsSystemWindows(window, false)

    val root = FrameLayout(this).apply {
      setBackgroundColor(Color.TRANSPARENT)
      setOnClickListener { finish() }
    }

    val cardBg = GradientDrawable().apply {
      setColor(Color.parseColor("#fbfaf8"))
      val r = dp(20).toFloat()
      cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
      setStroke(dp(1), Color.parseColor("#e7e5e4"))
    }

    val card = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      background = cardBg
      setPadding(dp(16), dp(14), dp(16), dp(14))
      setOnClickListener { /* Consume taps inside card */ }
    }

    val editText = EditText(this).apply {
      background = null
      hint = "记录到今日日记..."
      setTextColor(Color.parseColor("#292524"))
      setHintTextColor(Color.parseColor("#a8a29e"))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
      minLines = 2
      maxLines = 6
      gravity = Gravity.TOP or Gravity.START
      inputType = InputType.TYPE_CLASS_TEXT or
        InputType.TYPE_TEXT_FLAG_MULTI_LINE or
        InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
      imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI
      setPadding(dp(4), dp(4), dp(4), dp(10))
    }

    val actionRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(2), dp(6), dp(2), 0)
    }

    val todoPillBgInactive = GradientDrawable().apply {
      setColor(Color.parseColor("#f5f5f4"))
      cornerRadius = dp(999).toFloat()
    }
    val todoPillBgActive = GradientDrawable().apply {
      setColor(Color.parseColor("#fef3c7"))
      cornerRadius = dp(999).toFloat()
    }

    val todoBtn = TextView(this).apply {
      text = "待办"
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setTextColor(Color.parseColor("#57534e"))
      background = todoPillBgInactive
      setPadding(dp(12), dp(6), dp(12), dp(6))
    }
    todoBtn.setOnClickListener {
      isTodoMode = !isTodoMode
      todoBtn.background = if (isTodoMode) todoPillBgActive else todoPillBgInactive
      todoBtn.setTextColor(
        Color.parseColor(if (isTodoMode) "#92400e" else "#57534e"),
      )
    }

    val spacer = android.view.View(this)
    val spacerLp = LinearLayout.LayoutParams(0, 1, 1f)

    val sendBgEnabled = GradientDrawable().apply {
      setColor(Color.parseColor("#1c1917"))
      cornerRadius = dp(999).toFloat()
    }
    val sendBgDisabled = GradientDrawable().apply {
      setColor(Color.parseColor("#e7e5e4"))
      cornerRadius = dp(999).toFloat()
    }

    val sendBtn = TextView(this).apply {
      text = "记录"
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setTextColor(Color.parseColor("#a8a29e"))
      background = sendBgDisabled
      setPadding(dp(16), dp(7), dp(16), dp(7))
      isEnabled = false
    }

    val updateSendState = { raw: String ->
      val hasText = raw.trim().isNotEmpty()
      sendBtn.isEnabled = hasText
      sendBtn.background = if (hasText) sendBgEnabled else sendBgDisabled
      sendBtn.setTextColor(Color.parseColor(if (hasText) "#ffffff" else "#a8a29e"))
    }

    editText.addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
      override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
        updateSendState(s?.toString() ?: "")
      }
      override fun afterTextChanged(s: Editable?) {}
    })

    sendBtn.setOnClickListener {
      val trimmed = editText.text?.toString()?.trim() ?: ""
      if (trimmed.isEmpty()) return@setOnClickListener
      val finalContent =
        if (isTodoMode && !TODO_PREFIX_REGEX.containsMatchIn(trimmed)) {
          "TODO $trimmed"
        } else {
          trimmed
        }
      appendToInbox(finalContent)
      Toast.makeText(this, "已记录到今日日记", Toast.LENGTH_SHORT).show()
      finish()
    }

    actionRow.addView(todoBtn)
    actionRow.addView(spacer, spacerLp)
    actionRow.addView(sendBtn)

    card.addView(
      editText,
      LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ),
    )
    card.addView(
      actionRow,
      LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ),
    )

    val cardLp = FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT,
      FrameLayout.LayoutParams.WRAP_CONTENT,
      Gravity.BOTTOM,
    )
    root.addView(card, cardLp)

    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      val bottomInset = maxOf(bars.bottom, ime.bottom)
      card.setPadding(dp(16), dp(14), dp(16), dp(14) + bottomInset)
      insets
    }

    setContentView(root)

    editText.post {
      editText.requestFocus()
      WindowInsetsControllerCompat(window, editText).show(WindowInsetsCompat.Type.ime())
    }
  }

  private fun appendToInbox(content: String) {
    val today = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
    val now = System.currentTimeMillis()
    val obj = JSONObject().apply {
      put("id", UUID.randomUUID().toString())
      put("content", content)
      put("journalDate", today)
      put("createdAt", now)
    }

    synchronized(INBOX_LOCK) {
      val inboxFile = File(filesDir, "quick_capture_inbox.json")
      val arr = if (inboxFile.exists()) {
        try {
          JSONArray(inboxFile.readText(Charsets.UTF_8))
        } catch (_: Exception) {
          JSONArray()
        }
      } else {
        JSONArray()
      }
      arr.put(obj)
      val tmpFile = File(filesDir, "quick_capture_inbox.json.tmp")
      tmpFile.writeText(arr.toString(), Charsets.UTF_8)
      if (!tmpFile.renameTo(inboxFile)) {
        inboxFile.writeText(arr.toString(), Charsets.UTF_8)
        tmpFile.delete()
      }
    }
  }

  override fun finish() {
    super.finish()
    overridePendingTransition(0, 0)
  }
}
`;
writeFile(path.join(javaPkgDir, 'QuickCaptureActivity.kt'), quickCaptureActivityContent);

// 2b. TaskReminderReceiver.kt (background AlarmManager receiver for task reminders)
writeFile(
  path.join(javaPkgDir, 'TaskReminderReceiver.kt'),
  `package app.inward.notes

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONArray

class TaskReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
      val prefs = context.getSharedPreferences("inward_reminders", Context.MODE_PRIVATE)
      val saved = prefs.getString("reminders_json", null)
      if (!saved.isNullOrEmpty()) {
        rescheduleAll(context, saved)
      }
      return
    }
    val title = intent.getStringExtra("title") ?: "任务提醒"
    val body = intent.getStringExtra("body") ?: ""
    val code = intent.getIntExtra("code", (System.currentTimeMillis() and 0x7fffffff).toInt())
    showNotification(context, code, title, body)
  }

  companion object {
    private const val CHANNEL_ID = "inward_task_alarms_v2"

    fun showNotification(context: Context, code: Int, title: String, body: String) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      val alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val ch = NotificationChannel(
          CHANNEL_ID,
          "任务闹钟提醒",
          NotificationManager.IMPORTANCE_HIGH,
        ).apply {
          description = "Inward 任务计划时间到达闹钟提醒"
          val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
          setSound(alarmUri, attrs)
          enableVibration(true)
          vibrationPattern = longArrayOf(0, 400, 200, 400)
          setBypassDnd(true)
          setShowBadge(true)
        }
        nm.createNotificationChannel(ch)
      }

      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pending = if (launchIntent != null) {
        PendingIntent.getActivity(
          context,
          code,
          launchIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
      } else {
        null
      }

      val notification = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(R.mipmap.ic_launcher)
        .setContentTitle("任务提醒 · $title")
        .setContentText(body)
        .setCategory(NotificationCompat.CATEGORY_ALARM)
        .setPriority(NotificationCompat.PRIORITY_MAX)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        .setSound(alarmUri)
        .setVibrate(longArrayOf(0, 400, 200, 400))
        .setAutoCancel(true)
        .apply { if (pending != null) setContentIntent(pending) }
        .build()

      nm.notify(code, notification)
    }

    fun rescheduleAll(context: Context, remindersJson: String) {
      try {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val prefs = context.getSharedPreferences("inward_reminders", Context.MODE_PRIVATE)
        val prevCodes = prefs.getStringSet("active_codes", emptySet()) ?: emptySet()
        for (codeStr in prevCodes) {
          val code = codeStr.toIntOrNull() ?: continue
          val cancelIntent = Intent(context, TaskReminderReceiver::class.java)
          val pi = PendingIntent.getBroadcast(
            context,
            code,
            cancelIntent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
          )
          if (pi != null) {
            alarmManager.cancel(pi)
            pi.cancel()
          }
        }

        val arr = JSONArray(remindersJson)
        val nextCodes = HashSet<String>()
        val now = System.currentTimeMillis()
        for (i in 0 until arr.length()) {
          val item = arr.optJSONObject(i) ?: continue
          val id = item.optString("id", "")
          val title = item.optString("title", "任务提醒")
          val body = item.optString("body", "")
          val triggerAt = item.optLong("triggerAt", 0L)
          if (id.isEmpty() || triggerAt <= now) continue

          val reqCode = (id.hashCode() and 0x7fffffff)
          nextCodes.add(reqCode.toString())
          val intent = Intent(context, TaskReminderReceiver::class.java).apply {
            putExtra("id", id)
            putExtra("title", title)
            putExtra("body", body)
            putExtra("code", reqCode)
          }
          val pi = PendingIntent.getBroadcast(
            context,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
          )
          val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
          if (canExact) {
            val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
              flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val showIntent = if (launchIntent != null) {
              PendingIntent.getActivity(
                context,
                reqCode,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
              )
            } else {
              pi
            }
            alarmManager.setAlarmClock(AlarmManager.AlarmClockInfo(triggerAt, showIntent), pi)
          } else {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi)
          }
        }
        prefs.edit()
          .putStringSet("active_codes", nextCodes)
          .putString("reminders_json", remindersJson)
          .apply()
      } catch (_: Exception) {
        // ignore alarm scheduling errors
      }
    }
  }
}
`,
);

// 3. Shortcut icon & shortcuts.xml
writeFile(
  path.join(androidDir, 'res', 'drawable', 'ic_shortcut_quick_capture.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="48dp"
    android:height="48dp"
    android:viewportWidth="48"
    android:viewportHeight="48">
    <path
        android:fillColor="#fbfaf8"
        android:pathData="M24,4a20,20 0,1 1,0 40a20,20 0,1 1,0 -40z" />
    <path
        android:strokeColor="#e7e5e4"
        android:strokeWidth="1.5"
        android:pathData="M24,4.75a19.25,19.25 0,1 1,0 38.5a19.25,19.25 0,1 1,0 -38.5z" />
    <path
        android:fillColor="#b45309"
        android:pathData="M16.5,29.1V31.5H18.9L28.7,21.7L26.3,19.3L16.5,29.1ZM30.8,19.6C31.1,19.3 31.1,18.8 30.8,18.5L29.5,17.2C29.2,16.9 28.7,16.9 28.4,17.2L27.2,18.4L29.6,20.8L30.8,19.6Z" />
</vector>
`,
);

writeFile(
  path.join(androidDir, 'res', 'xml', 'shortcuts.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
    <shortcut
        android:shortcutId="quick_capture"
        android:enabled="true"
        android:icon="@drawable/ic_shortcut_quick_capture"
        android:shortcutShortLabel="@string/shortcut_quick_capture_short"
        android:shortcutLongLabel="@string/shortcut_quick_capture_long">
        <intent
            android:action="app.inward.notes.ACTION_QUICK_CAPTURE"
            android:targetPackage="app.inward.notes"
            android:targetClass="app.inward.notes.QuickCaptureActivity" />
    </shortcut>
</shortcuts>
`,
);

// 4. Launcher background gradient
writeFile(
  path.join(androidDir, 'res', 'drawable', 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <gradient
        android:angle="315"
        android:startColor="#FAF6EE"
        android:endColor="#EDE6D8"
        android:type="linear" />
</shape>
`,
);

// 5. strings.xml (idempotent)
const stringsPath = path.join(androidDir, 'res', 'values', 'strings.xml');
if (fs.existsSync(stringsPath)) {
  let stringsXml = fs.readFileSync(stringsPath, 'utf8');
  if (!stringsXml.includes('shortcut_quick_capture_short')) {
    stringsXml = stringsXml.replace(
      '</resources>',
      `    <string name="shortcut_quick_capture_short">快速记录</string>\n    <string name="shortcut_quick_capture_long">快速记录到今日日记</string>\n</resources>`,
    );
    fs.writeFileSync(stringsPath, stringsXml, 'utf8');
  }
}

// 6. themes.xml & values-night/themes.xml (idempotent)
const quickCaptureThemeBlock = `
    <style name="Theme.Inward.QuickCapture" parent="Theme.Material3.DayNight.NoActionBar">
        <item name="android:windowIsTranslucent">true</item>
        <item name="android:windowBackground">@android:color/transparent</item>
        <item name="android:windowContentOverlay">@null</item>
        <item name="android:backgroundDimEnabled">true</item>
        <item name="android:backgroundDimAmount">0.32</item>
        <item name="android:statusBarColor">@android:color/transparent</item>
        <item name="android:navigationBarColor">@android:color/transparent</item>
    </style>
</resources>`;

for (const themeRel of ['values/themes.xml', 'values-night/themes.xml']) {
  const themePath = path.join(androidDir, 'res', themeRel);
  if (fs.existsSync(themePath)) {
    let themeXml = fs.readFileSync(themePath, 'utf8');
    if (!themeXml.includes('Theme.Inward.QuickCapture')) {
      themeXml = themeXml.replace('</resources>', quickCaptureThemeBlock);
      fs.writeFileSync(themePath, themeXml, 'utf8');
    }
  }
}

// 7. Network security config & AndroidManifest.xml (idempotent)
writeFile(
  path.join(androidDir, 'res', 'xml', 'network_security_config.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="true" />
</network-security-config>
`,
);

const manifestPath = path.join(androidDir, 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  manifest = manifest.replace(
    'android:usesCleartextTraffic="${usesCleartextTraffic}"',
    'android:usesCleartextTraffic="true"',
  );
  if (!manifest.includes('android:networkSecurityConfig')) {
    manifest = manifest.replace(
      'android:usesCleartextTraffic="true"',
      'android:usesCleartextTraffic="true"\n        android:networkSecurityConfig="@xml/network_security_config"',
    );
  }
  if (!manifest.includes('android.permission.REQUEST_INSTALL_PACKAGES')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
    );
  }
  if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    );
  }
  if (!manifest.includes('android.permission.SCHEDULE_EXACT_ALARM')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />',
    );
  }
  if (!manifest.includes('android.permission.USE_EXACT_ALARM')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.USE_EXACT_ALARM" />',
    );
  }
  if (!manifest.includes('android.permission.RECEIVE_BOOT_COMPLETED')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />',
    );
  }
  if (!manifest.includes('android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />',
    );
  }
  if (!manifest.includes('android:windowSoftInputMode')) {
    manifest = manifest.replace(
      'android:name=".MainActivity"',
      'android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"',
    );
  }
  if (!manifest.includes('android.app.shortcuts')) {
    manifest = manifest.replace(
      '        </activity>',
      `            <meta-data\n                android:name="android.app.shortcuts"\n                android:resource="@xml/shortcuts" />\n        </activity>`,
    );
  }
  if (!manifest.includes('android:name=".QuickCaptureActivity"')) {
    manifest = manifest.replace(
      '        <provider',
      `        <activity
            android:name=".QuickCaptureActivity"
            android:exported="true"
            android:theme="@style/Theme.Inward.QuickCapture"
            android:excludeFromRecents="true"
            android:noHistory="true"
            android:taskAffinity=""
            android:launchMode="singleInstance"
            android:windowSoftInputMode="stateAlwaysVisible|adjustResize">
            <intent-filter>
                <action android:name="app.inward.notes.ACTION_QUICK_CAPTURE" />
                <category android:name="android.intent.category.DEFAULT" />
            </intent-filter>
        </activity>

        <provider`,
    );
  }
  if (!manifest.includes('android:name=".TaskReminderReceiver"')) {
    manifest = manifest.replace(
      '        <provider',
      `        <receiver
            android:name=".TaskReminderReceiver"
            android:exported="false">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
            </intent-filter>
        </receiver>

        <provider`,
    );
  }
  fs.writeFileSync(manifestPath, manifest, 'utf8');
}

// 8. ProGuard keep rules for release R8 builds
writeFile(
  path.join(androidAppDir, 'proguard-rules.pro'),
  `-keepclassmembers class app.inward.notes.InwardAndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class app.inward.notes.QuickCaptureActivity { *; }
-keep class app.inward.notes.TaskReminderReceiver { *; }
`,
);

console.log('Patched Android native files (InwardAndroidBridge updater, QuickCaptureActivity, shortcuts, manifest, proguard).');
