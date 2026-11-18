package dev.projdeck.app

import dev.projdeck.remote.Prefs

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.IBinder
import android.os.SystemClock
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/**
 * 后台通知：与电脑上的 projdeck 保持一条 Server-Sent Events 连接（/api/notify/stream），
 * Claude / Codex 完成或需要处理时显示系统通知，点通知打开对应的会话。
 * 不经过谷歌的推送服务，国内网络也能收到。安卓要求后台常驻的连接显示一条常驻通知。
 */
class NotifyService : Service() {
    @Volatile private var running = false
    @Volatile private var current: HttpURLConnection? = null
    private var worker: Thread? = null

    /** 网络变了就放一个许可，叫醒正在等着重连的 worker，不用等完退避间隔。 */
    private val wake = Semaphore(0)

    /**
     * 切 Wi-Fi / 4G 时旧连接常常是悄悄断的，要等 70 秒读超时才发现；这里一看到默认网络变了就立刻重连。
     * 回调都在系统的同一个线程里，seen / last 不用加锁。
     */
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        private var seen = false
        private var last: Network? = null

        override fun onAvailable(network: Network) {
            if (network == last) return
            // 注册时会先回调一次当前的网络，那次不是变化：正在建的连接不要打断，只叫醒一下
            val changed = seen
            seen = true
            last = network
            if (changed) current?.let { c -> Thread { c.disconnect() }.start() }
            wake.release()
        }

        override fun onLost(network: Network) {
            if (network == last) last = null
        }
    }

    override fun onCreate() {
        super.onCreate()
        try {
            getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(networkCallback)
        } catch (_: RuntimeException) {
            // 注册不上就只靠读超时和退避重连，通知照样能收
        }
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_STATUS, "后台连接", NotificationManager.IMPORTANCE_MIN).apply {
                description = "保持与电脑的连接，用来接收通知（可以在系统设置里把这一类隐藏）"
                setShowBadge(false)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ALERTS, "完成和需处理", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Claude / Codex / DeepSeek 完成了，或者在等你确认"
                enableVibration(true)
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            },
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val ongoing = Notification.Builder(this, CHANNEL_STATUS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("projdeck 正在接收通知")
            .setContentIntent(openApp(null, 0))
            .setOngoing(true)
            .build()
        startForeground(ID_STATUS, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
        if (!running) {
            running = true
            worker = Thread(::loop, "projdeck-notify").also { it.start() }
        }
        return START_STICKY
    }

    /**
     * 断线后重连，连不上时间隔从 2 秒逐步加到 1 分钟。
     * 连上并稳定过一阵之后再断（手机上多半是切网络、读超时，走的是异常而不是正常结束），从 2 秒重新开始；
     * 否则断过几次之后每次重连都要等满 1 分钟。网络变化时立刻重连。
     */
    private fun loop() {
        var backoff = MIN_BACKOFF_MS
        while (running) {
            wake.drainPermits()
            var connectedAt = 0L
            try {
                listen { connectedAt = SystemClock.elapsedRealtime() }
            } catch (_: Exception) {
                // 网络切换、电脑休眠等，稍后重连
            }
            if (!running) break
            // 只要求稳定一阵：连上就立刻被断开（比如中间的代理有问题）时仍然逐步退避，不会每 2 秒狂连
            if (connectedAt != 0L && SystemClock.elapsedRealtime() - connectedAt >= STABLE_MS) backoff = MIN_BACKOFF_MS
            val woken = try {
                wake.tryAcquire(backoff, TimeUnit.MILLISECONDS)
            } catch (_: InterruptedException) {
                break
            }
            backoff = if (woken) MIN_BACKOFF_MS else (backoff * 2).coerceAtMost(MAX_BACKOFF_MS)
        }
    }

    /** 一直读到连接断开；onConnected 在服务器接受连接（200）后调用一次。 */
    private fun listen(onConnected: () -> Unit) {
        val base = Prefs.base(this) ?: throw IllegalStateException("没有连接信息")
        val conn = URL("$base/api/notify/stream").openConnection() as HttpURLConnection
        current = conn
        conn.setRequestProperty("Cookie", "projdeck_key=${Prefs.key(this)}")
        conn.setRequestProperty("Accept", "text/event-stream")
        // 断线（息屏、切网络）期间的通知：带上收到的最后一条的 id，电脑会补发
        lastEventId()?.let { conn.setRequestProperty("Last-Event-ID", it) }
        conn.connectTimeout = 15_000
        // 服务器每 25 秒发一次心跳，超过 70 秒没有任何数据就认为断了
        conn.readTimeout = 70_000
        try {
            if (conn.responseCode != 200) throw IllegalStateException("HTTP ${conn.responseCode}")
            onConnected()
            conn.inputStream.bufferedReader(Charsets.UTF_8).use { r ->
                var id: String? = null
                while (running) {
                    val line = r.readLine() ?: break
                    when {
                        line.startsWith("id: ") -> id = line.substring(4).trim()
                        line.startsWith("data: ") -> {
                            try {
                                show(JSONObject(line.substring(6)))
                            } catch (_: Exception) {
                                // 格式不对的一条跳过，不断开连接
                            }
                            id?.let(::saveLastEventId)
                            id = null
                        }
                    }
                }
            }
        } finally {
            conn.disconnect()
            current = null
        }
    }

    private fun show(p: JSONObject) {
        val tag = p.optString("tag", "projdeck")
        val body = p.optString("body", "")
        // 正在 App 里看着这个会话：已经看到了，不再弹
        val pane = p.optString("paneId", "")
        if (pane.isNotEmpty() && MainActivity.isViewing(pane)) return
        val n = Notification.Builder(this, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(p.optString("title", "projdeck"))
            .setContentText(body)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setContentIntent(openApp(p.optString("url", "/#/"), tag.hashCode()))
            // 消息类通知：国产系统按它决定能否横幅弹出、锁屏显示
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setWhen(System.currentTimeMillis())
            .setShowWhen(true)
            .setAutoCancel(true)
            .build()
        // 同一个会话的新通知替换旧的
        getSystemService(NotificationManager::class.java).notify(tag, 2, n)
    }

    private fun lastEventId(): String? = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_LAST_ID, null)

    private fun saveLastEventId(id: String) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_LAST_ID, id).apply()
    }

    private fun openApp(path: String?, requestCode: Int): PendingIntent {
        val i = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (path != null) i.putExtra(EXTRA_PATH, path)
        return PendingIntent.getActivity(this, requestCode, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    override fun onDestroy() {
        running = false
        try {
            getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(networkCallback)
        } catch (_: RuntimeException) {
            // onCreate 里没注册上
        }
        current?.let { c -> Thread { c.disconnect() }.start() }
        worker?.interrupt()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val EXTRA_PATH = "dev.projdeck.app.PATH"
        private const val CHANNEL_STATUS = "status"
        const val CHANNEL_ALERTS = "alerts"
        private const val PREFS = "projdeck_notify"
        private const val KEY_LAST_ID = "last_event_id"
        private const val ID_STATUS = 1
        private const val MIN_BACKOFF_MS = 2_000L
        private const val MAX_BACKOFF_MS = 60_000L
        /** 连接保持了这么久才算「连上过」，之后断开从最短间隔重连。 */
        private const val STABLE_MS = 10_000L

        fun start(c: Context) {
            c.startForegroundService(Intent(c, NotifyService::class.java))
        }

        fun stop(c: Context) {
            c.stopService(Intent(c, NotifyService::class.java))
        }
    }
}
