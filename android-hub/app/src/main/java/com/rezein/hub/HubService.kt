package com.rezein.hub

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/** Keeps the hub running in the background, with a notification, and keeps the tablet awake enough to do it. */
class HubService : Service() {
    private var worker: Thread? = null
    @Volatile private var stopping = false
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private val refresh: () -> Unit = { updateNotification() }
    private var relay: Relay? = null
    private var announcedAt = 0L
    private val heartbeat = Heartbeat()
    private var watchdog: java.util.Timer? = null

    private fun startWorker(config: Config) {
        heartbeat.beat()
        worker = Thread({ loop(config.baseUrl!!, config.token!!) }, "hub-loop").also { it.isDaemon = true; it.start() }
    }

    /** Once a minute: is the worker still going round? A dead or hung one is replaced, and the hub's log says so. Tickets wait on the server meanwhile. */
    private fun startWatchdog() {
        watchdog?.cancel()
        watchdog = java.util.Timer("hub-watchdog", true).also {
            it.schedule(object : java.util.TimerTask() {
                override fun run() {
                    if (stopping) return
                    val why = heartbeat.verdict(worker?.isAlive == true) ?: return
                    try {
                        val config = Config(this@HubService)
                        if (!config.isLinked) return
                        HubState.log("!! The hub's worker was started again: $why. Nothing is lost; waiting tickets print now.")
                        worker?.interrupt()
                        startWorker(config)
                    } catch (_: Throwable) { /* tried again in a minute */ }
                }
            }, 60_000, 60_000)
        }
    }

    /**
     * The relay for the shop's own devices (Relay.kt). While the internet works, the hub tells the server where the relay is, once a
     * minute, and keeps the outlet's key it is given; with no internet the relay runs on the key kept from last time.
     */
    private fun relayUp(client: HubClient) {
        val config = Config(this)
        val ip = lanAddress()
        if (ip != null && System.currentTimeMillis() - announcedAt > 60_000) {
            try {
                val key = client.announceRelay("http://$ip:$RELAY_PORT")
                announcedAt = System.currentTimeMillis()
                if (key != config.relayKey) { config.relayKey = key; relay?.stop(); relay = null }
            } catch (_: Exception) { /* no internet: the key kept from last time is used */ }
        }
        if (relay == null && config.relayKey.isNotEmpty()) {
            try {
                relay = Relay(config.relayKey, java.io.File(filesDir, "relay.log"), config.name)
                HubState.log("Relay for the shop's devices on port $RELAY_PORT")
            } catch (e: Exception) { HubState.log("!! The relay could not start: ${e.message ?: e.javaClass.simpleName}") }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val config = Config(this)
        if (intent?.action == ACTION_STOP || !config.isLinked) {
            config.wantRunning = false
            stopSelf()
            return START_NOT_STICKY
        }
        config.wantRunning = true
        createChannel()
        startForeground(NOTIFICATION_ID, buildNotification())
        if (worker?.isAlive != true) {
            stopping = false
            acquireLocks()
            HubState.running = true
            HubState.onChange(refresh)
            HubState.log("Hub started for ${config.baseUrl}")
            if (config.smsNumber.isNotEmpty()) Thread { try { HubClient(config.baseUrl!!, config.token!!).setSmsNumber(config.smsNumber) } catch (_: Exception) {} }.start()
            startWorker(config)
            startWatchdog()
        }
        scheduleRevival(this)
        return START_STICKY
    }

    private fun loop(baseUrl: String, token: String) {
        val client = HubClient(baseUrl, token, log = { heartbeat.beat(); HubState.log(it) })
        var wait = 0L
        val me = Thread.currentThread()
        // `worker === me`: a worker the watchdog has replaced stops going round as soon as it comes back from what it was stuck on.
        while (!stopping && (worker == null || worker === me)) {
            heartbeat.beat()
            try {
                relayUp(client)
                val r = client.runOnce()
                if (HubState.online != true) HubState.log("Connected to the shop")
                HubState.online = true
                HubState.lastProblem = null
                wait = 0
                if (r.delivered > 0) { HubState.printed += r.delivered; HubState.lastPrintedAt = System.currentTimeMillis() }
                if (r.failed > 0) { HubState.failed += r.failed; HubState.lastProblem = "A printer did not take a job"; sleep(3000) }
                updateNotification()
                sleep(2000)
            } catch (e: InterruptedException) {
                return
            } catch (e: Exception) {
                val message = e.message ?: e.javaClass.simpleName
                if (HubState.online != false) HubState.log("!! Cannot reach the shop: $message. Will keep trying; nothing is lost.")
                HubState.online = false
                HubState.lastProblem = message
                updateNotification()
                wait = if (e is NotLinked) 60_000 else minOf(if (wait == 0L) 2000 else wait * 2, 30_000)
                sleep(wait)
            } catch (e: Throwable) {
                // Anything else (out of memory, a fault in the device's own code): the worker must not die of it in silence.
                HubState.log("!! The hub hit a problem (${e.javaClass.simpleName}). Carrying on.")
                HubState.lastProblem = e.message ?: e.javaClass.simpleName
                sleep(5000)
            }
        }
    }

    private fun sleep(ms: Long) {
        try { Thread.sleep(ms) } catch (e: InterruptedException) { stopping = true }
    }

    override fun onDestroy() {
        stopping = true
        watchdog?.cancel(); watchdog = null
        worker?.interrupt()
        HubState.running = false
        HubState.removeListener(refresh)
        HubState.log("Hub stopped")
        relay?.stop(); relay = null
        releaseLocks()
        super.onDestroy()
    }

    private fun acquireLocks() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rezein:hub").also { it.setReferenceCounted(false); it.acquire() }
        val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        @Suppress("DEPRECATION")
        wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "rezein:hub").also { it.setReferenceCounted(false); it.acquire() }
    }

    private fun releaseLocks() {
        try { if (wake?.isHeld == true) wake?.release() } catch (_: Exception) {}
        try { if (wifi?.isHeld == true) wifi?.release() } catch (_: Exception) {}
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Rezein", NotificationManager.IMPORTANCE_LOW))
        }
    }

    private fun buildNotification(): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val text = "${HubState.summary()}. Printed ${HubState.printed}" + (if (HubState.failed > 0) ", ${HubState.failed} failed" else "")
        return Notification.Builder(this, CHANNEL)
            .setContentTitle("Rezein")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setOngoing(true)
            .setContentIntent(open)
            .build()
    }

    private fun updateNotification() {
        try { getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, buildNotification()) } catch (_: Exception) {}
    }

    companion object {
        const val CHANNEL = "hub"
        const val NOTIFICATION_ID = 1
        const val ACTION_STOP = "com.rezein.hub.STOP"
        const val ACTION_REVIVE = "com.rezein.hub.REVIVE"

        fun start(context: Context) {
            val i = Intent(context, HubService::class.java)
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i) else context.startService(i)
        }

        fun stop(context: Context) {
            cancelRevival(context)
            context.startService(Intent(context, HubService::class.java).setAction(ACTION_STOP))
        }

        /**
         * If Android (or a phone maker's battery saver) ends the whole app, nothing inside it can bring it back. So Android itself is asked
         * to wake the app about every quarter of an hour; BootReceiver then starts the hub again if it should be running. It needs
         * "Keep it running in the background" to be allowed (step 5 of setting up), which the app already asks for.
         */
        private fun revival(context: Context): PendingIntent =
            PendingIntent.getBroadcast(context, 1, Intent(context, BootReceiver::class.java).setAction(ACTION_REVIVE), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

        fun scheduleRevival(context: Context) {
            try {
                val am = context.getSystemService(Context.ALARM_SERVICE) as android.app.AlarmManager
                am.setInexactRepeating(android.app.AlarmManager.ELAPSED_REALTIME_WAKEUP, android.os.SystemClock.elapsedRealtime() + android.app.AlarmManager.INTERVAL_FIFTEEN_MINUTES, android.app.AlarmManager.INTERVAL_FIFTEEN_MINUTES, revival(context))
            } catch (_: Exception) { /* the device refuses alarms: the hub still restarts with the tablet and when the app is opened */ }
        }

        fun cancelRevival(context: Context) {
            try { (context.getSystemService(Context.ALARM_SERVICE) as android.app.AlarmManager).cancel(revival(context)) } catch (_: Exception) {}
        }
    }
}
