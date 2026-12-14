package expo.modules.vlesstester

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * Легкий Foreground Service (type=dataSync) для безопасной фоновой проверки:
 * - тихое уведомление без звука/вибрации с кнопкой «Стоп»;
 * - запускается только на время проверки и сразу завершается после остановки;
 * - обрабатывает Android 15+ onTimeout без краша.
 */
class CheckerForegroundService : Service() {
  companion object {
    const val CHANNEL_ID = "vless_checker_run"
    const val NOTIF_ID = 4102
    const val ACTION_UPDATE = "expo.modules.vlesstester.ACTION_UPDATE"
    const val ACTION_STOP = "expo.modules.vlesstester.ACTION_STOP"
    const val EXTRA_TEXT = "text"

    @Volatile
    var onStopRequested: (() -> Unit)? = null

    fun startOrUpdate(ctx: Context, text: String) {
      try {
        val intent = Intent(ctx, CheckerForegroundService::class.java).apply {
          action = ACTION_UPDATE
          putExtra(EXTRA_TEXT, text)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          ctx.startForegroundService(intent)
        } else {
          ctx.startService(intent)
        }
      } catch (_: Exception) {
        // На Android 12+ startForegroundService из фона может быть отклонен системой - не падаем.
      }
    }

    fun stop(ctx: Context) {
      try {
        ctx.stopService(Intent(ctx, CheckerForegroundService::class.java))
      } catch (_: Exception) {}
    }
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      try {
        onStopRequested?.invoke()
      } catch (_: Exception) {}
      stopSelfClean()
      return START_NOT_STICKY
    }

    val text = intent?.getStringExtra(EXTRA_TEXT)?.take(120) ?: "Проверка серверов…"
    val notif = buildNotification(text)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(NOTIF_ID, notif)
      }
    } catch (_: Exception) {
      stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    try {
      onStopRequested?.invoke()
    } catch (_: Exception) {}
    stopSelfClean()
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    try {
      onStopRequested?.invoke()
    } catch (_: Exception) {}
    stopSelfClean()
    super.onTaskRemoved(rootIntent)
  }

  private fun stopSelfClean() {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (_: Exception) {}
    stopSelf()
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      if (nm.getNotificationChannel(CHANNEL_ID) != null) return
      val ch = NotificationChannel(
        CHANNEL_ID,
        "Проверка серверов",
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        setShowBadge(false)
        enableVibration(false)
        setSound(null, null)
      }
      nm.createNotificationChannel(ch)
    }
  }

  private fun buildNotification(text: String): Notification {
    val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }

    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val openPi = launchIntent?.let { PendingIntent.getActivity(this, 1, it, piFlags) }

    val stopIntent = Intent(this, CheckerForegroundService::class.java).apply {
      action = ACTION_STOP
    }
    val stopPi = PendingIntent.getService(this, 2, stopIntent, piFlags)

    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }

    builder
      .setContentTitle("VLESS Checker")
      .setContentText(text)
      .setSmallIcon(applicationInfo.icon)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .addAction(Notification.Action.Builder(null, "Стоп", stopPi).build())

    if (openPi != null) builder.setContentIntent(openPi)
    return builder.build()
  }
}
