package app.getunidrop.rdrop.localserver

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

class TransferForegroundService : Service() {
  companion object {
    private const val CHANNEL_ID = "rdrop_transfer"
    private const val NOTIFICATION_ID = 4747
    private const val ACTION_START = "app.getunidrop.rdrop.START_SHARING"
    private const val ACTION_UPDATE = "app.getunidrop.rdrop.UPDATE_STATUS"
    private const val ACTION_STOP = "app.getunidrop.rdrop.STOP_SHARING"
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_TEXT = "text"

    fun start(context: Context, title: String, text: String) {
      val intent = Intent(context, TransferForegroundService::class.java).apply {
        action = ACTION_START
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_TEXT, text)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
    }

    fun updateStatus(context: Context, title: String, text: String) {
      val intent = Intent(context, TransferForegroundService::class.java).apply {
        action = ACTION_UPDATE
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_TEXT, text)
      }
      context.startService(intent)
    }

    fun stop(context: Context) {
      val intent = Intent(context, TransferForegroundService::class.java).apply {
        action = ACTION_STOP
      }
      context.startService(intent)
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        releaseLocks()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
        return START_NOT_STICKY
      }
      ACTION_START, ACTION_UPDATE, null -> {
        ensureChannel()
        acquireLocks()
        val title = intent?.getStringExtra(EXTRA_TITLE) ?: "RSync Local Sharing"
        val text = intent?.getStringExtra(EXTRA_TEXT) ?: "Local server active over Wi-Fi / Hotspot"
        val notification = buildNotification(title, text)
        if (intent?.action == ACTION_UPDATE) {
          val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
          nm.notify(NOTIFICATION_ID, notification)
        } else {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
              NOTIFICATION_ID,
              notification,
              ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            )
          } else {
            startForeground(NOTIFICATION_ID, notification)
          }
        }
      }
    }
    return START_STICKY
  }

  override fun onDestroy() {
    releaseLocks()
    super.onDestroy()
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (nm.getNotificationChannel(CHANNEL_ID) == null) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "RSync Local Transfers",
          NotificationManager.IMPORTANCE_LOW
        )
        nm.createNotificationChannel(channel)
      }
    }
  }

  private fun buildNotification(title: String, text: String): Notification {
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setContentTitle(title)
      .setContentText(text)
      .setSmallIcon(android.R.drawable.stat_sys_upload_done)
      .setColor(0x37474F)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .build()
  }

  private fun acquireLocks() {
    if (wakeLock == null) {
      val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
      wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RDrop::ServerWakeLock")?.apply {
        setReferenceCounted(false)
      }
    }
    if (wakeLock?.isHeld == false) {
      try {
        wakeLock?.acquire(4 * 60 * 60 * 1000L) // 4 hour safety cap
      } catch (_: Exception) {
      }
    }

    if (wifiLock == null) {
      val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
      @Suppress("DEPRECATION")
      val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        WifiManager.WIFI_MODE_FULL_LOW_LATENCY
      } else {
        WifiManager.WIFI_MODE_FULL_HIGH_PERF
      }
      wifiLock = wm?.createWifiLock(mode, "RDrop::ServerWifiLock")?.apply {
        setReferenceCounted(false)
      }
    }
    if (wifiLock?.isHeld == false) {
      try {
        wifiLock?.acquire()
      } catch (_: Exception) {
      }
    }
  }

  private fun releaseLocks() {
    try {
      if (wakeLock?.isHeld == true) wakeLock?.release()
    } catch (_: Exception) {
    }
    try {
      if (wifiLock?.isHeld == true) wifiLock?.release()
    } catch (_: Exception) {
    }
  }
}
