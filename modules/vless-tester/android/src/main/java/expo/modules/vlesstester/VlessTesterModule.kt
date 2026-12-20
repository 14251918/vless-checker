package expo.modules.vlesstester

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.WindowInsets
import kotlin.math.ceil
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.nio.channels.SelectionKey
import java.nio.channels.Selector
import java.nio.channels.SocketChannel
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class VlessTesterModule : Module() {
  private val procLock = Any()
  @Volatile private var proc: Process? = null
  @Volatile private var bypassRelay: LocalBypassRelay? = null
  private val cancelled = AtomicBoolean(false)
  private val inForeground = AtomicBoolean(true)
  private val ioScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
  private val activeCalls = ConcurrentHashMap.newKeySet<Call>()
  private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
  private val activeSelectors = ConcurrentHashMap.newKeySet<Selector>()
  private val portCursor = AtomicInteger(21000)

  // TTL-кеш системного резолва доменов серверов, сбрасывается при смене сети или режима туннеля.
  private data class DnsCacheEntry(val ip: String, val expiresAt: Long)
  private val dnsCache = ConcurrentHashMap<String, DnsCacheEntry>()
  private val lastNetworkKey = AtomicReference("")

  private val base: OkHttpClient = OkHttpClient.Builder()
    .connectionPool(ConnectionPool(128, 30, TimeUnit.SECONDS))
    .dispatcher(Dispatcher().apply {
      maxRequests = 128
      maxRequestsPerHost = 48
    })
    .followRedirects(false)
    .followSslRedirects(false)
    .retryOnConnectionFailure(false)
    .build()

  private data class NetProfile(
    val handle: Long,
    val isCellular: Boolean,
    val hasIPv4: Boolean,
    val hasIPv6: Boolean,
    val label: String,
    val vpnOnDevice: Boolean,
    val activeIsVpn: Boolean,
    val canBypassVpn: Boolean,
    val vpnMode: String, // none | excluded | bypass | routed
    val physicalNetwork: Network?,
  )

  companion object {
    private const val BROWSER_UA =
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    private const val WIFI_TCP_WAVE = 80
    private const val CELLULAR_TCP_WAVE = 45
    private const val VPN_TCP_WAVE = 24
    private const val WIFI_TCP_TIMEOUT_MS = 1600
    private const val CELLULAR_TCP_TIMEOUT_MS = 2200
    private const val VPN_TCP_TIMEOUT_MS = 3000
    private const val WIFI_PROBE_CONCURRENCY = 44
    private const val CELLULAR_PROBE_CONCURRENCY = 20
    private const val VPN_PROBE_CONCURRENCY = 12
    private const val CELLULAR_DOMAIN_CONCURRENCY = 12
    private const val VPN_DOMAIN_CONCURRENCY = 8
    private const val CELLULAR_MIN_TIMEOUT_MS = 6000
    private const val VPN_MIN_TIMEOUT_MS = 6500
    private const val DNS_CACHE_TTL_MS = 5 * 60 * 1000L
  }

  override fun definition() = ModuleDefinition {
    Name("VlessTester")
    Events("onProbeBatch", "onForegroundStop", "onSwitchStatus")
    OnCreate {
      CheckerForegroundService.onStopRequested = {
        cancelActive()
        stopCore()
        try {
          sendEvent("onForegroundStop", emptyMap<String, Any>())
        } catch (_: Exception) {}
      }
      V2RayTunSwitchService.onStatusChanged = { st ->
        if (inForeground.get()) {
          try {
            sendEvent(
              "onSwitchStatus",
              mapOf(
                "status" to st.status,
                "message" to st.message,
                "at" to st.at.toDouble(),
              ),
            )
          } catch (_: Exception) {}
        }
      }
    }
    OnActivityEntersBackground {
      inForeground.set(false)
    }
    OnActivityEntersForeground {
      inForeground.set(true)
    }
    OnDestroy {
      inForeground.set(false)
      CheckerForegroundService.onStopRequested = null
      V2RayTunSwitchService.onStatusChanged = null
      safeContext()?.let { CheckerForegroundService.stop(it) }
      cancelActive()
      stopCore()
      ioScope.cancel()
    }
    AsyncFunction("findFreeBasePort") { count: Int -> findFreeBasePort(count) }.runOnQueue(ioScope)
    AsyncFunction("getNetworkInfo") { getNetworkInfo() }.runOnQueue(ioScope)
    AsyncFunction("getSystemInsets") { getSystemInsets() }.runOnQueue(Queues.MAIN)
    AsyncFunction("isV2RayTunInstalled") { isV2RayTunInstalled() }.runOnQueue(Queues.MAIN)
    AsyncFunction("isSwitchHelperEnabled") { isSwitchHelperEnabled() }.runOnQueue(Queues.MAIN)
    AsyncFunction("getSwitchHelperState") { getSwitchHelperState() }.runOnQueue(Queues.MAIN)
    AsyncFunction("getLastSwitchStatus") { getLastSwitchStatus() }.runOnQueue(Queues.MAIN)
    AsyncFunction("openAccessibilitySettings") { openAccessibilitySettings() }.runOnQueue(Queues.MAIN)
    AsyncFunction("openAppDetailsSettings") { openAppDetailsSettings() }.runOnQueue(Queues.MAIN)
    AsyncFunction("openV2RayTun") { openV2RayTun() }.runOnQueue(Queues.MAIN)
    AsyncFunction("openV2RayTunBypass") { openV2RayTunBypass() }.runOnQueue(Queues.MAIN)
    AsyncFunction("switchInV2RayTun") { raw: String, name: String, host: String ->
      switchInV2RayTun(raw, name, host)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("importInV2RayTun") { raw: String ->
      importInV2RayTun(raw)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("startForegroundNotice") { text: String ->
      safeContext()?.let { CheckerForegroundService.startOrUpdate(it, text) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopForegroundNotice") {
      safeContext()?.let { CheckerForegroundService.stop(it) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("tcpPrefilter") { targetsJson: String, timeoutMs: Int ->
      tcpPrefilter(targetsJson, timeoutMs)
    }.runOnQueue(ioScope)
    AsyncFunction("startCore") { config: String, checkPort: Int -> startCore(config, checkPort) }.runOnQueue(ioScope)
    AsyncFunction("isCoreRunning") { isCoreRunning() }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopCore") { stopCore() }.runOnQueue(ioScope)
    AsyncFunction("cancelActive") { cancelActive() }.runOnQueue(ioScope)
    AsyncFunction("probe") { ports: List<Int>, url: String, fallbackUrl: String, timeoutMs: Int, concurrency: Int ->
      probe(ports, url, fallbackUrl, timeoutMs, concurrency)
    }.runOnQueue(ioScope)
    AsyncFunction("probeMulti") { ports: List<Int>, urls: List<String>, timeoutMs: Int, concurrency: Int ->
      probeMulti(ports, urls, timeoutMs, concurrency)
    }.runOnQueue(ioScope)
    AsyncFunction("throughput") { ports: List<Int>, url: String, durationMs: Int, concurrency: Int ->
      throughput(ports, url, durationMs, concurrency)
    }.runOnQueue(ioScope)
  }

  private fun isV2RayTunInstalled(): Boolean {
    val ctx = safeContext() ?: return false
    return try {
      ctx.packageManager.getLaunchIntentForPackage(V2RayTunSwitchService.TARGET_PKG) != null
    } catch (_: Exception) {
      false
    }
  }

  private fun getSystemInsets(): String {
    val activity = appContext.currentActivity
    val ctx = safeContext()
    val res = (activity ?: ctx)?.resources
      ?: return JSONObject().put("top", 0).put("bottom", 0).toString()
    val density = res.displayMetrics.density.coerceAtLeast(1f)
    val dimenId = res.getIdentifier("status_bar_height", "dimen", "android")
    val dimenStatusPx = if (dimenId > 0) res.getDimensionPixelSize(dimenId) else 0
    val wi = activity?.window?.decorView?.rootWindowInsets
    var topPx = dimenStatusPx
    var bottomPx = 0
    if (wi != null) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val topBars = wi.getInsets(WindowInsets.Type.statusBars() or WindowInsets.Type.displayCutout()).top
        val botBars = wi.getInsets(WindowInsets.Type.navigationBars()).bottom
        topPx = maxOf(topBars, dimenStatusPx)
        bottomPx = botBars
      } else {
        @Suppress("DEPRECATION")
        topPx = maxOf(wi.systemWindowInsetTop, dimenStatusPx)
        @Suppress("DEPRECATION")
        bottomPx = wi.systemWindowInsetBottom
      }
    }
    val topDp = ceil(topPx / density).toInt()
    val bottomDp = ceil(bottomPx / density).toInt()
    return JSONObject().put("top", topDp).put("bottom", bottomDp).toString()
  }

  private fun isSwitchHelperRunning(): Boolean =
    V2RayTunSwitchService.isRunning && V2RayTunSwitchService.activeInstance != null

  private fun isSwitchHelperEnabledInSettings(): Boolean {
    val ctx = safeContext() ?: return false
    return try {
      val enabled = Settings.Secure.getString(
        ctx.contentResolver,
        Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
      ) ?: return false
      enabled.contains(V2RayTunSwitchService::class.java.simpleName) &&
        enabled.contains(ctx.packageName)
    } catch (_: Exception) {
      false
    }
  }

  private fun isSwitchHelperEnabled(): Boolean = isSwitchHelperRunning()

  private fun getSwitchHelperState(): String {
    val running = isSwitchHelperRunning()
    val enabled = running || isSwitchHelperEnabledInSettings()
    return JSONObject().put("enabled", enabled).put("running", running).toString()
  }

  private fun getLastSwitchStatus(): String {
    val st = V2RayTunSwitchService.lastStatus
      ?: return JSONObject()
        .put("status", "idle")
        .put("message", "")
        .put("at", 0.0)
        .toString()
    return JSONObject()
      .put("status", st.status)
      .put("message", st.message)
      .put("at", st.at.toDouble())
      .toString()
  }

  private fun openAccessibilitySettings(): Boolean {
    val ctx = safeContext() ?: return false
    return try {
      val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      ctx.startActivity(intent)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun openAppDetailsSettings(): Boolean {
    val ctx = safeContext() ?: return false
    return try {
      val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${ctx.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      ctx.startActivity(intent)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun openV2RayTun(): Boolean {
    val ctx = safeContext() ?: return false
    return try {
      val intent = ctx.packageManager.getLaunchIntentForPackage(V2RayTunSwitchService.TARGET_PKG)?.apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      } ?: return false
      ctx.startActivity(intent)
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun openV2RayTunBypass(): String {
    if (!isV2RayTunInstalled()) {
      return JSONObject()
        .put("ok", false)
        .put("mode", "not_installed")
        .put("message", "v2RayTun не установлен")
        .toString()
    }
    if (isSwitchHelperRunning()) {
      V2RayTunSwitchService.armOpenBypass()
      if (openV2RayTun()) {
        return JSONObject()
          .put("ok", true)
          .put("mode", "accessibility")
          .put("message", "Открываю раздел обхода в v2RayTun…")
          .toString()
      }
      V2RayTunSwitchService.clear()
      return JSONObject()
        .put("ok", false)
        .put("mode", "error")
        .put("message", "Не удалось открыть v2RayTun")
        .toString()
    }
    if (isSwitchHelperEnabledInSettings()) {
      return JSONObject()
        .put("ok", false)
        .put("mode", "killed")
        .put("message", "Служба автопоиска выгружена системой")
        .toString()
    }
    val opened = openV2RayTun()
    return JSONObject()
      .put("ok", opened)
      .put("mode", if (opened) "app" else "error")
      .put(
        "message",
        if (opened) {
          "Откройте: Настройки → Маршрутизация → Маршрутизация выбранных приложений"
        } else {
          "Не удалось открыть v2RayTun"
        },
      )
      .toString()
  }

  private fun switchInV2RayTun(raw: String, name: String, host: String): String {
    val ctx = safeContext()
      ?: return JSONObject().put("ok", false).put("mode", "error").put("message", "Нет контекста").toString()
    if (!isV2RayTunInstalled()) {
      return JSONObject()
        .put("ok", false)
        .put("mode", "not_installed")
        .put("message", "v2RayTun не установлен")
        .toString()
    }
    if (isSwitchHelperRunning()) {
      V2RayTunSwitchService.arm(name, host, raw)
      val launched = openV2RayTun()
      if (launched) {
        return JSONObject()
          .put("ok", true)
          .put("mode", "accessibility")
          .put("message", "Ищу в v2RayTun…")
          .toString()
      }
      V2RayTunSwitchService.clear()
    } else if (isSwitchHelperEnabledInSettings()) {
      return JSONObject()
        .put("ok", false)
        .put("mode", "killed")
        .put("message", "Служба автопоиска выгружена системой")
        .toString()
    }
    val opened = openV2RayTun()
    return JSONObject()
      .put("ok", opened)
      .put("mode", if (opened) "app" else "error")
      .put(
        "message",
        if (opened) {
          "Открыт v2RayTun (ссылка в буфере; для автопоиска включите Автопереход)"
        } else {
          "Не удалось открыть v2RayTun"
        },
      )
      .toString()
  }

  private fun importInV2RayTun(raw: String): Boolean {
    val ctx = safeContext() ?: return false
    if (!isV2RayTunInstalled()) return false
    return V2RayTunSwitchService.openImportFallback(ctx, raw)
  }

  private fun cancelActive() {
    cancelled.set(true)
    for (sel in activeSelectors) {
      try {
        sel.wakeup()
      } catch (_: Exception) {}
    }
    for (call in activeCalls) {
      try {
        call.cancel()
      } catch (_: Exception) {}
    }
    activeCalls.clear()
    for (sock in activeSockets) {
      try {
        sock.close()
      } catch (_: Exception) {}
    }
    activeSockets.clear()
  }

  private fun safeContext(): Context? =
    appContext.reactContext?.applicationContext ?: appContext.currentActivity?.applicationContext

  private fun isCoreRunning(): Boolean {
    val p = proc ?: return false
    return isAlive(p)
  }

  private fun testPhysicalBind(net: Network): Boolean {
    val s = Socket()
    return try {
      net.bindSocket(s)
      true
    } catch (_: Exception) {
      false
    } finally {
      try {
        s.close()
      } catch (_: Exception) {}
    }
  }

  private fun inspectNetwork(ctx: Context): NetProfile {
    val fallback = NetProfile(-1L, false, true, false, "Сеть", false, false, false, "none", null)
    return try {
      val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        ?: return fallback
      val activeNet = cm.activeNetwork
      val activeCaps = activeNet?.let { cm.getNetworkCapabilities(it) }
      val activeIsVpn = activeCaps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true

      var vpnOnDevice = activeIsVpn
      var bestPhysical: Network? = null
      var bestScore = -1

      @Suppress("DEPRECATION")
      val allNets = cm.allNetworks
      for (n in allNets) {
        val c = cm.getNetworkCapabilities(n) ?: continue
        if (c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
          vpnOnDevice = true
          continue
        }
        if (!c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) continue
        val isWifiOrEth = c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
          c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
        val isCell = c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
        if (!isWifiOrEth && !isCell) continue
        val validated = c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        val s = (if (validated) 10 else 0) + (if (isWifiOrEth) 5 else 2)
        if (s > bestScore) {
          bestScore = s
          bestPhysical = n
        }
      }

      if (activeNet == null && bestPhysical == null) {
        return NetProfile(-1L, false, true, false, "Нет сети", vpnOnDevice, false, false, "none", null)
      }

      val effectiveNet = if (activeIsVpn && bestPhysical != null) bestPhysical else (activeNet ?: bestPhysical!!)
      val effCaps = cm.getNetworkCapabilities(effectiveNet)
      val hasWifi = effCaps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true ||
        effCaps?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true
      val isCellular = !hasWifi && (effCaps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true)

      val lp = cm.getLinkProperties(effectiveNet)
      var hasV4 = false
      var hasV6 = false
      if (lp != null) {
        for (la in lp.linkAddresses) {
          val a = la.address
          if (a.isLoopbackAddress || a.isLinkLocalAddress) continue
          if (a is Inet4Address) hasV4 = true
          if (a is Inet6Address) hasV6 = true
        }
      }
      if (!hasV4 && !hasV6) hasV4 = true

      val canBypass = activeIsVpn && bestPhysical != null && testPhysicalBind(bestPhysical)
      val vpnMode = when {
        !vpnOnDevice -> "none"
        !activeIsVpn -> "excluded"
        canBypass -> "bypass"
        else -> "routed"
      }

      val baseLabel = when {
        hasWifi -> "Wi-Fi"
        isCellular -> "Моб. сеть"
        else -> "Сеть"
      }
      val label = when (vpnMode) {
        "excluded", "bypass" -> "$baseLabel · прямой"
        "routed" -> "$baseLabel · через туннель"
        else -> baseLabel
      }

      NetProfile(
        handle = effectiveNet.networkHandle,
        isCellular = isCellular,
        hasIPv4 = hasV4,
        hasIPv6 = hasV6,
        label = label,
        vpnOnDevice = vpnOnDevice,
        activeIsVpn = activeIsVpn,
        canBypassVpn = canBypass,
        vpnMode = vpnMode,
        physicalNetwork = bestPhysical,
      )
    } catch (_: Exception) {
      fallback
    }
  }

  private fun getNetworkInfo(): String {
    val ctx = safeContext()
    val np = if (ctx != null) inspectNetwork(ctx) else
      NetProfile(-1L, false, true, false, "Сеть", false, false, false, "none", null)
    return JSONObject()
      .put("isCellular", np.isCellular)
      .put("hasIPv4", np.hasIPv4)
      .put("hasIPv6", np.hasIPv6)
      .put("label", np.label)
      .put("vpnOnDevice", np.vpnOnDevice)
      .put("activeIsVpn", np.activeIsVpn)
      .put("canBypassVpn", np.canBypassVpn)
      .put("vpnMode", np.vpnMode)
      .toString()
  }

  private fun findFreeBasePort(count: Int): Int {
    val needed = maxOf(1, minOf(count, 500))
    val minPort = 21000
    val maxStart = 46000 - needed
    for (attempt in 0 until 40) {
      val basePort = portCursor.getAndUpdate { cur ->
        val next = cur + maxOf(needed + 32, 300)
        if (next > maxStart) minPort else next
      }
      if (isRangeFree(basePort, needed)) return basePort
    }
    return 21000
  }

  private fun isRangeFree(start: Int, count: Int): Boolean {
    val step = if (count <= 16) 1 else maxOf(1, count / 12)
    val check = HashSet<Int>()
    var p = start
    while (p < start + count) {
      check.add(p)
      p += step
    }
    check.add(start + count - 1)
    for (port in check) {
      try {
        ServerSocket().use { ss ->
          ss.reuseAddress = true
          ss.bind(InetSocketAddress("127.0.0.1", port))
        }
      } catch (_: Exception) {
        return false
      }
    }
    return true
  }

  private fun stopCore() {
    cancelActive()
    val p: Process?
    val r: LocalBypassRelay?
    synchronized(procLock) {
      p = proc
      proc = null
      r = bypassRelay
      bypassRelay = null
    }
    if (p != null) {
      try {
        p.destroy()
        waitExit(p, 1500)
        if (isAlive(p) && Build.VERSION.SDK_INT >= 26) {
          p.destroyForcibly()
          waitExit(p, 800)
        }
      } catch (_: Exception) {}
    }
    if (r != null) {
      try {
        r.close()
      } catch (_: Exception) {}
    }
    try {
      base.connectionPool.evictAll()
    } catch (_: Exception) {}
  }

  private fun waitExit(p: Process, ms: Long) {
    val deadline = System.currentTimeMillis() + ms
    while (isAlive(p) && System.currentTimeMillis() < deadline) Thread.sleep(20)
  }

  private fun isAlive(p: Process): Boolean =
    try {
      p.exitValue()
      false
    } catch (_: IllegalThreadStateException) {
      true
    }

  private fun isIpLiteral(host: String): Boolean {
    if (host.contains(':')) return true
    val parts = host.split('.')
    if (parts.size != 4) return false
    return parts.all { p -> p.isNotEmpty() && p.all { it.isDigit() } }
  }

  private fun pickBestResolved(addrs: Array<InetAddress>, ipv6Only: Boolean): String? {
    var bestV4: String? = null
    var bestV6: String? = null
    for (a in addrs) {
      if (!isPublicAddress(a)) continue
      val ip = a.hostAddress?.substringBefore('%') ?: continue
      if (a is Inet4Address && bestV4 == null) bestV4 = ip
      else if (a is Inet6Address && bestV6 == null) bestV6 = ip
    }
    return if (ipv6Only) (bestV6 ?: bestV4) else (bestV4 ?: bestV6)
  }

  /**
   * Параллельно резолвит уникальные хосты через DNS физической сети (при активном туннеле)
   * с общим TTL-кешем (сбрасывается при смене сети или режима туннеля).
   * FakeIP (198.18.0.0/15) и локальные адреса отбрасываются в `isPublicAddress`.
   */
  private fun resolveHosts(hosts: Collection<String>, np: NetProfile): Map<String, String> {
    val netKey = "${np.handle}:${np.vpnMode}"
    val prevKey = lastNetworkKey.getAndSet(netKey)
    if (prevKey != netKey) {
      dnsCache.clear()
    }
    val ipv6Only = !np.hasIPv4 && np.hasIPv6
    val now = System.currentTimeMillis()
    val result = HashMap<String, String>(hosts.size)
    val missing = ArrayList<String>()

    for (h in hosts) {
      if (isIpLiteral(h)) {
        result[h] = h
        continue
      }
      val cached = dnsCache[h]
      if (cached != null && cached.expiresAt > now) {
        result[h] = cached.ip
      } else {
        missing.add(h)
      }
    }

    if (missing.isNotEmpty() && !cancelled.get()) {
      val workers = minOf(missing.size, if (np.isCellular) 12 else 24)
      val ex = Executors.newFixedThreadPool(workers)
      try {
        val futures = missing.map { host ->
          host to ex.submit(Callable {
            if (cancelled.get()) return@Callable null
            var ip: String? = null
            if (np.physicalNetwork != null && (np.vpnMode == "bypass" || np.vpnMode == "routed")) {
              ip = try {
                pickBestResolved(np.physicalNetwork.getAllByName(host), ipv6Only)
              } catch (_: Exception) {
                null
              }
            }
            if (ip == null && np.vpnMode != "bypass") {
              ip = try {
                pickBestResolved(InetAddress.getAllByName(host), ipv6Only)
              } catch (_: Exception) {
                null
              }
            }
            ip
          })
        }
        val deadline = System.currentTimeMillis() + 2800L
        for ((host, fut) in futures) {
          if (cancelled.get()) {
            fut.cancel(true)
            continue
          }
          val left = maxOf(50L, deadline - System.currentTimeMillis())
          val ip = try {
            fut.get(left, TimeUnit.MILLISECONDS)
          } catch (_: Exception) {
            fut.cancel(true)
            null
          }
          if (!ip.isNullOrEmpty()) {
            if (dnsCache.size > 4000) dnsCache.clear()
            dnsCache[host] = DnsCacheEntry(ip, now + DNS_CACHE_TTL_MS)
            result[host] = ip
          }
        }
      } finally {
        ex.shutdownNow()
      }
    }
    return result
  }

  /**
   * Этап 1: быстрый TCP-префильтр.
   * - В режиме `bypass`: сокеты привязываются напрямую к физической сети через `Network.bindSocket()`.
   * - В режимах `none` / `excluded` / `routed`: неблокирующий Java NIO `Selector`.
   * - Домены, которые не удалось зарезолвить при активном туннеле (FakeIP / закрытый DNS),
   *   возвращаются в `unresolved`, чтобы Xray все равно проверил их напрямую.
   */
  private fun tcpPrefilter(targetsJson: String, timeoutMs: Int): String {
    cancelled.set(false)
    val ctx = safeContext()
    val np = if (ctx != null) inspectNetwork(ctx) else
      NetProfile(-1L, false, true, false, "Сеть", false, false, false, "none", null)
    val effTimeout = if (timeoutMs > 0) timeoutMs else when {
      np.vpnMode == "routed" -> VPN_TCP_TIMEOUT_MS
      np.isCellular -> CELLULAR_TCP_TIMEOUT_MS
      else -> WIFI_TCP_TIMEOUT_MS
    }
    val waveSize = when {
      np.vpnMode == "routed" -> VPN_TCP_WAVE
      np.isCellular -> CELLULAR_TCP_WAVE
      else -> WIFI_TCP_WAVE
    }

    val arr = JSONArray(targetsJson)
    data class Target(val key: String, val host: String, val port: Int)
    val targets = ArrayList<Target>(arr.length())
    val uniqueHosts = LinkedHashSet<String>()
    for (i in 0 until arr.length()) {
      val o = arr.optJSONObject(i) ?: continue
      val host = o.optString("host").trim()
      val port = o.optInt("port", 0)
      if (host.isEmpty() || port !in 1..65535) continue
      val key = "$host:$port"
      targets.add(Target(key, host, port))
      uniqueHosts.add(host)
    }

    val resolvedMap = resolveHosts(uniqueHosts, np)
    val alive = ArrayList<String>()
    val unresolved = ArrayList<String>()
    val tcpMs = JSONObject()

    data class PendingConn(val key: String, val ip: String, val port: Int)
    val queue = ArrayList<PendingConn>(targets.size)
    for (t in targets) {
      val ip = resolvedMap[t.host]
      if (ip == null) {
        if (np.activeIsVpn && !isIpLiteral(t.host)) {
          unresolved.add(t.key)
        }
        continue
      }
      queue.add(PendingConn(t.key, ip, t.port))
    }

    if (np.vpnMode == "bypass" && np.physicalNetwork != null) {
      val phys = np.physicalNetwork
      val poolSize = maxOf(1, minOf(queue.size, if (np.isCellular) CELLULAR_TCP_WAVE else 64))
      if (queue.isNotEmpty()) {
        val aliveLock = Any()
        val ex = Executors.newFixedThreadPool(poolSize)
        try {
          val tasks = queue.map { item ->
            Callable<Unit> {
              if (cancelled.get()) return@Callable
              val sock = Socket()
              activeSockets.add(sock)
              val t0 = System.nanoTime()
              try {
                sock.tcpNoDelay = true
                phys.bindSocket(sock)
                sock.connect(InetSocketAddress(item.ip, item.port), effTimeout)
                val ms = maxOf(1L, (System.nanoTime() - t0) / 1_000_000)
                synchronized(aliveLock) {
                  alive.add(item.key)
                  tcpMs.put(item.key, ms)
                }
              } catch (_: Exception) {
              } finally {
                activeSockets.remove(sock)
                try {
                  sock.close()
                } catch (_: Exception) {}
              }
            }
          }
          ex.invokeAll(tasks).forEach {
            try {
              it.get()
            } catch (_: Exception) {}
          }
        } finally {
          ex.shutdownNow()
        }
      }
    } else {
      data class InFlight(val key: String, val channel: SocketChannel, val startNs: Long, val deadlineMs: Long)
      val inFlight = HashMap<SelectionKey, InFlight>(waveSize)
      var nextIdx = 0

      val selector = Selector.open()
      activeSelectors.add(selector)
      try {
        while (!cancelled.get() && (nextIdx < queue.size || inFlight.isNotEmpty())) {
          while (!cancelled.get() && inFlight.size < waveSize && nextIdx < queue.size) {
            val item = queue[nextIdx++]
            var ch: SocketChannel? = null
            try {
              ch = SocketChannel.open()
              ch.configureBlocking(false)
              val nowNs = System.nanoTime()
              val connected = ch.connect(InetSocketAddress(item.ip, item.port))
              if (connected) {
                val ms = maxOf(1L, (System.nanoTime() - nowNs) / 1_000_000)
                alive.add(item.key)
                tcpMs.put(item.key, ms)
                try { ch.close() } catch (_: Exception) {}
              } else {
                val sk = ch.register(selector, SelectionKey.OP_CONNECT)
                inFlight[sk] = InFlight(item.key, ch, nowNs, System.currentTimeMillis() + effTimeout)
              }
            } catch (_: Exception) {
              try { ch?.close() } catch (_: Exception) {}
            }
          }

          if (inFlight.isEmpty()) break
          selector.select(40L)
          if (cancelled.get()) break

          val ready = selector.selectedKeys().iterator()
          while (ready.hasNext()) {
            val sk = ready.next()
            ready.remove()
            val entry = inFlight.remove(sk) ?: continue
            try {
              if (sk.isValid && sk.isConnectable && entry.channel.finishConnect()) {
                val ms = maxOf(1L, (System.nanoTime() - entry.startNs) / 1_000_000)
                alive.add(entry.key)
                tcpMs.put(entry.key, ms)
              }
            } catch (_: Exception) {
            } finally {
              try { sk.cancel() } catch (_: Exception) {}
              try { entry.channel.close() } catch (_: Exception) {}
            }
          }

          val nowMs = System.currentTimeMillis()
          val expired = ArrayList<SelectionKey>()
          for ((sk, entry) in inFlight) {
            if (nowMs >= entry.deadlineMs) expired.add(sk)
          }
          for (sk in expired) {
            val entry = inFlight.remove(sk) ?: continue
            try { sk.cancel() } catch (_: Exception) {}
            try { entry.channel.close() } catch (_: Exception) {}
          }
        }
      } finally {
        for ((sk, entry) in inFlight) {
          try { sk.cancel() } catch (_: Exception) {}
          try { entry.channel.close() } catch (_: Exception) {}
        }
        inFlight.clear()
        activeSelectors.remove(selector)
        try { selector.close() } catch (_: Exception) {}
      }
    }

    return JSONObject()
      .put("alive", JSONArray(alive))
      .put("unresolved", JSONArray(unresolved))
      .put("tcpMs", tcpMs)
      .put("total", targets.size)
      .put("vpnMode", np.vpnMode)
      .toString()
  }

  private fun activeSystemDns(ctx: Context, np: NetProfile, ipv6Only: Boolean): List<String> {
    val result = ArrayList<String>()
    try {
      val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return result
      val net = if (np.activeIsVpn && np.physicalNetwork != null) np.physicalNetwork else (cm.activeNetwork ?: return result)
      val lp = cm.getLinkProperties(net) ?: return result
      val v4 = ArrayList<String>()
      val v6 = ArrayList<String>()
      for (dns in lp.dnsServers) {
        val host = dns.hostAddress?.substringBefore('%') ?: continue
        if (np.activeIsVpn && !isPublicAddress(dns)) continue
        if (dns.isLoopbackAddress || dns.isLinkLocalAddress) continue
        if (dns is Inet4Address) v4.add(host) else if (ipv6Only) v6.add("[$host]:53")
      }
      result.addAll(v4)
      if (ipv6Only) result.addAll(v6)
    } catch (_: Exception) {}
    return result
  }

  private fun enrichConfigWithAndroidDns(
    ctx: Context,
    rawConfig: String,
    np: NetProfile,
    bypassRelayPort: Int,
  ): String {
    return try {
      val ipv6Only = !np.hasIPv4 && np.hasIPv6
      val strategy = if (ipv6Only) "UseIP" else "UseIPv4"

      val root = JSONObject(rawConfig)
      val hostsToResolve = LinkedHashSet<String>()
      val outbounds = root.optJSONArray("outbounds")
      if (outbounds != null) {
        for (i in 0 until outbounds.length()) {
          val ob = outbounds.optJSONObject(i) ?: continue
          val proto = ob.optString("protocol")
          if (proto == "freedom") {
            ob.optJSONObject("settings")?.put("domainStrategy", strategy)
            continue
          }
          if (proto != "vless" && proto != "vmess" && proto != "trojan" && proto != "shadowsocks" && proto != "hysteria") continue
          val settings = ob.optJSONObject("settings")
          var hasIpv6Literal = false
          if (proto == "hysteria") {
            val addr = settings?.optString("address")?.trim() ?: ""
            if (addr.contains(':')) hasIpv6Literal = true
            if (addr.isNotEmpty() && !isIpLiteral(addr)) hostsToResolve.add(addr)
          } else {
            val endpoints = settings?.optJSONArray("vnext") ?: settings?.optJSONArray("servers") ?: continue
            for (j in 0 until endpoints.length()) {
              val addr = endpoints.optJSONObject(j)?.optString("address")?.trim() ?: continue
              if (addr.contains(':')) hasIpv6Literal = true
              if (addr.isNotEmpty() && !isIpLiteral(addr)) hostsToResolve.add(addr)
            }
          }
          val ss = ob.optJSONObject("streamSettings") ?: JSONObject().also { ob.put("streamSettings", it) }
          val sockopt = ss.optJSONObject("sockopt") ?: JSONObject().also { ss.put("sockopt", it) }
          val netType = ss.optString("network", "tcp")
          if (bypassRelayPort > 0 && netType != "kcp" && netType != "hysteria") {
            sockopt.put("dialerProxy", "bypass-relay")
            sockopt.put("domainStrategy", "AsIs")
          } else if (!hasIpv6Literal) {
            sockopt.put("domainStrategy", strategy)
          }
        }
        if (bypassRelayPort > 0) {
          outbounds.put(
            JSONObject()
              .put("tag", "bypass-relay")
              .put("protocol", "socks")
              .put(
                "settings",
                JSONObject().put(
                  "servers",
                  JSONArray().put(
                    JSONObject()
                      .put("address", "127.0.0.1")
                      .put("port", bypassRelayPort),
                  ),
                ),
              ),
          )
        }
      }

      val resolvedMap = resolveHosts(hostsToResolve, np)
      val resolvedHosts = JSONObject()
      for ((host, ip) in resolvedMap) {
        if (!isIpLiteral(host)) resolvedHosts.put(host, ip)
      }

      val dnsObj = root.optJSONObject("dns") ?: JSONObject().also { root.put("dns", it) }
      dnsObj.put("queryStrategy", strategy)
      if (resolvedHosts.length() > 0) {
        dnsObj.put("hosts", resolvedHosts)
      }

      val mergedServers = LinkedHashSet<String>()
      mergedServers.addAll(activeSystemDns(ctx, np, ipv6Only))
      val existing = dnsObj.optJSONArray("servers")
      if (existing != null) {
        for (i in 0 until existing.length()) {
          val s = existing.optString(i)
          if (s.isNotEmpty()) mergedServers.add(s)
        }
      }
      if (mergedServers.isEmpty()) {
        mergedServers.addAll(listOf("1.1.1.1", "8.8.8.8", "77.88.8.8", "223.5.5.5"))
      }
      dnsObj.put("servers", JSONArray(mergedServers.toList()))
      root.toString()
    } catch (_: Exception) {
      rawConfig
    }
  }

  private fun startCore(config: String, checkPort: Int): String {
    stopCore()
    cancelled.set(false)
    val ctx = safeContext() ?: throw Exception("no context")
    val bin = File(ctx.applicationInfo.nativeLibraryDir, "libxray.so")
    if (!bin.exists()) throw Exception("libxray.so not found in ${bin.parent}")

    val np = inspectNetwork(ctx)
    val ipv6Only = !np.hasIPv4 && np.hasIPv6
    var relayPort = 0
    if (np.vpnMode == "bypass" && np.physicalNetwork != null) {
      try {
        val relay = LocalBypassRelay(np.physicalNetwork, ipv6Only)
        relay.start()
        synchronized(procLock) { bypassRelay = relay }
        relayPort = relay.port
      } catch (_: Exception) {
        relayPort = 0
      }
    }

    val enriched = enrichConfigWithAndroidDns(ctx, config, np, relayPort)
    val cfg = File(ctx.filesDir, "xray.json")
    cfg.writeText(enriched)
    val pb = ProcessBuilder(bin.absolutePath, "run", "-c", cfg.absolutePath)
    pb.directory(ctx.filesDir)
    pb.redirectErrorStream(true)
    pb.environment()["XRAY_LOCATION_ASSET"] = ctx.filesDir.absolutePath
    val p = pb.start()
    synchronized(procLock) { proc = p }
    val out = StringBuffer()
    thread(isDaemon = true) {
      try {
        p.inputStream.bufferedReader().forEachLine {
          synchronized(out) {
            out.append(it).append('\n')
            if (out.length > 4000) out.delete(0, out.length - 4000)
          }
        }
      } catch (_: Exception) {}
    }
    try {
      val deadline = System.currentTimeMillis() + 10000
      while (System.currentTimeMillis() < deadline) {
        if (cancelled.get()) {
          throw Exception("cancelled")
        }
        if (!isAlive(p)) throw Exception("xray exited: $out")
        try {
          Socket().use { it.connect(InetSocketAddress("127.0.0.1", checkPort), 150) }
          return "ok"
        } catch (_: Exception) {
          Thread.sleep(20)
        }
      }
      throw Exception("xray did not start: $out")
    } catch (e: Exception) {
      stopCore()
      throw e
    }
  }

  private fun client(port: Int, timeoutMs: Int): OkHttpClient =
    base.newBuilder()
      .proxy(Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", port)))
      .connectTimeout(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .readTimeout(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .writeTimeout(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .callTimeout(timeoutMs.toLong(), TimeUnit.MILLISECONDS)
      .build()

  private fun buildRequest(url: String, closeConn: Boolean = false): Request {
    val b = Request.Builder()
      .url(url)
      .header("User-Agent", BROWSER_UA)
      .header("Accept", "*/*")
    if (closeConn) b.header("Connection", "close")
    return b.build()
  }

  private fun executeCancellable(client: OkHttpClient, req: Request): okhttp3.Response? {
    if (cancelled.get()) return null
    val call = client.newCall(req)
    activeCalls.add(call)
    return try {
      call.execute()
    } finally {
      activeCalls.remove(call)
    }
  }

  private data class HttpProbeRes(val code: Int, val latMs: Long, val err: String, val loc: String)

  private fun extractTraceLoc(chunk: String): String {
    val idx = chunk.indexOf("loc=")
    if (idx < 0 || idx + 6 > chunk.length) return ""
    val c1 = chunk[idx + 4]
    val c2 = chunk[idx + 5]
    return if (c1 in 'A'..'Z' && c2 in 'A'..'Z') "$c1$c2" else ""
  }

  private fun probeHttpViaLocalProxy(port: Int, targetUrl: String, timeoutMs: Int): HttpProbeRes {
    if (cancelled.get()) return HttpProbeRes(-1, -1L, "cancel", "")
    val uri = URI(targetUrl)
    val host = uri.host ?: return HttpProbeRes(-1, -1L, "badurl", "")
    val hostHeader = if (uri.port > 0 && uri.port != 80) "$host:${uri.port}" else host
    val wantTrace = targetUrl.contains("cdn-cgi/trace")
    val sock = Socket()
    activeSockets.add(sock)
    val t0 = System.nanoTime()
    return try {
      sock.tcpNoDelay = true
      sock.soTimeout = timeoutMs
      sock.connect(InetSocketAddress("127.0.0.1", port), minOf(timeoutMs, 2000))
      val req = "GET $targetUrl HTTP/1.1\r\n" +
        "Host: $hostHeader\r\n" +
        "User-Agent: $BROWSER_UA\r\n" +
        "Accept: */*\r\n" +
        "Proxy-Connection: close\r\n" +
        "Connection: close\r\n\r\n"
      val out = sock.getOutputStream()
      out.write(req.toByteArray(Charsets.US_ASCII))
      out.flush()

      val inp = BufferedInputStream(sock.getInputStream(), 1024)
      val line = StringBuilder(64)
      var count = 0
      while (count < 256) {
        val b = inp.read()
        if (b < 0) break
        count++
        if (b == '\n'.code) break
        if (b != '\r'.code) line.append(b.toChar())
      }
      val statusLine = line.toString().trim()
      if (!statusLine.startsWith("HTTP/")) {
        HttpProbeRes(-1, -1L, if (statusLine.isEmpty()) "eof" else "proto", "")
      } else {
        val parts = statusLine.split(' ')
        val code = parts.getOrNull(1)?.toIntOrNull() ?: -1
        val lat = maxOf(1L, (System.nanoTime() - t0) / 1_000_000)
        var loc = ""
        if (code == 200 && wantTrace) {
          try {
            sock.soTimeout = 500
            val buf = ByteArray(1024)
            var total = 0
            while (total < buf.size) {
              val n = inp.read(buf, total, buf.size - total)
              if (n <= 0) break
              total += n
              val str = String(buf, 0, total, Charsets.ISO_8859_1)
              loc = extractTraceLoc(str)
              if (loc.isNotEmpty()) break
            }
          } catch (_: Exception) {}
        }
        HttpProbeRes(code, lat, if (code in 200..299) "" else "http$code", loc)
      }
    } catch (_: SocketTimeoutException) {
      HttpProbeRes(-1, -1L, "timeout", "")
    } catch (_: Exception) {
      HttpProbeRes(-1, -1L, "conn", "")
    } finally {
      activeSockets.remove(sock)
      try {
        sock.close()
      } catch (_: Exception) {}
    }
  }

  private fun <T> runPool(items: List<T>, workers: Int, staggerMs: Long, fn: (T) -> Unit) {
    if (items.isEmpty()) return
    val poolSize = maxOf(1, minOf(workers, items.size))
    val ex = Executors.newFixedThreadPool(poolSize)
    val started = AtomicInteger(0)
    try {
      val tasks = items.map { item ->
        Callable<Unit> {
          if (cancelled.get()) return@Callable
          if (staggerMs > 0) {
            val idx = started.getAndIncrement()
            if (idx < poolSize && idx > 0) {
              try {
                Thread.sleep(idx * staggerMs)
              } catch (_: InterruptedException) {
                return@Callable
              }
            }
          }
          if (!cancelled.get()) fn(item)
        }
      }
      ex.invokeAll(tasks).forEach {
        try {
          it.get()
        } catch (_: Exception) {}
      }
    } finally {
      ex.shutdownNow()
    }
  }

  /**
   * Этап 2: реальная проверка узлов через локальные HTTP-входы Xray с адаптацией
   * конкурентности и таймаутов под Wi-Fi, LTE и режим туннеля.
   */
  private fun probe(
    ports: List<Int>,
    url: String,
    fallbackUrl: String,
    timeoutMs: Int,
    concurrency: Int,
  ): String {
    cancelled.set(false)
    val ctx = safeContext()
    val np = if (ctx != null) inspectNetwork(ctx) else
      NetProfile(-1L, false, true, false, "Сеть", false, false, false, "none", null)
    val effWorkers = when {
      np.vpnMode == "routed" -> minOf(concurrency, VPN_PROBE_CONCURRENCY)
      np.isCellular -> minOf(concurrency, CELLULAR_PROBE_CONCURRENCY)
      else -> minOf(concurrency, WIFI_PROBE_CONCURRENCY)
    }
    val effTimeout = when {
      np.vpnMode == "routed" -> maxOf(timeoutMs, VPN_MIN_TIMEOUT_MS)
      np.isCellular -> maxOf(timeoutMs, CELLULAR_MIN_TIMEOUT_MS)
      else -> timeoutMs
    }
    val staggerMs = when {
      np.vpnMode == "routed" -> 20L
      np.isCellular -> 12L
      else -> 0L
    }

    val results = ConcurrentHashMap<Int, JSONObject>()
    val doneCount = AtomicInteger(0)
    val emitLock = Any()
    val pending = ArrayList<JSONObject>(8)
    var lastEmitMs = System.currentTimeMillis()
    val totalPorts = ports.size

    fun flushPending(doneNow: Int, force: Boolean) {
      val payload: String?
      synchronized(emitLock) {
        val now = System.currentTimeMillis()
        if (pending.isEmpty()) return
        if (!force && pending.size < 3 && now - lastEmitMs < 150L) return
        payload = JSONArray(pending).toString()
        pending.clear()
        lastEmitMs = now
      }
      if (payload != null && !cancelled.get() && inForeground.get()) {
        try {
          sendEvent(
            "onProbeBatch",
            mapOf(
              "items" to payload,
              "done" to doneNow,
              "total" to totalPorts,
            ),
          )
        } catch (_: Exception) {}
      }
    }

    runPool(ports, effWorkers, staggerMs) { port ->
      var ok = false
      var latency = -1L
      var err = ""
      var loc = ""

      val isPlainHttp = url.startsWith("http://", ignoreCase = true)
      var tryFallback = false

      if (isPlainHttp) {
        val r1 = probeHttpViaLocalProxy(port, url, effTimeout)
        if (r1.code == 204 || r1.code == 200) {
          ok = true
          latency = r1.latMs
          loc = r1.loc
        } else {
          err = r1.err
          if (r1.code > 0 && r1.code != 502 && r1.code != 503 && r1.code != 504) {
            tryFallback = true
          }
        }
      } else {
        val c = client(port, effTimeout)
        val t0 = System.nanoTime()
        try {
          executeCancellable(c, buildRequest(url, closeConn = true))?.use { r ->
            if (r.code == 204 || r.code == 200) {
              ok = true
              latency = maxOf(1L, (System.nanoTime() - t0) / 1_000_000)
            } else {
              err = "http${r.code}"
              if (r.code != 502 && r.code != 503 && r.code != 504) tryFallback = true
            }
          }
        } catch (_: javax.net.ssl.SSLException) {
          err = "tls"
          tryFallback = true
        } catch (_: SocketTimeoutException) {
          err = "timeout"
        } catch (_: Exception) {
          err = "conn"
        }
      }

      if (!ok && tryFallback && fallbackUrl.isNotEmpty() && !cancelled.get()) {
        val fbTimeout = minOf(effTimeout, 4500)
        if (fallbackUrl.startsWith("http://", ignoreCase = true)) {
          val r2 = probeHttpViaLocalProxy(port, fallbackUrl, fbTimeout)
          if (r2.code == 204 || r2.code == 200) {
            ok = true
            latency = r2.latMs
            loc = r2.loc
            err = ""
          } else if (r2.code > 0 && r2.code != 502 && r2.code != 503 && r2.code != 504) {
            val c = client(port, fbTimeout)
            val t2 = System.nanoTime()
            try {
              executeCancellable(c, buildRequest("https://cp.cloudflare.com/generate_204", closeConn = true))?.use { r ->
                if (r.code == 204 || r.code == 200) {
                  ok = true
                  latency = maxOf(1L, (System.nanoTime() - t2) / 1_000_000)
                  err = ""
                }
              }
            } catch (_: Exception) {}
          } else {
            err = r2.err
          }
        } else {
          val c = client(port, fbTimeout)
          val t1 = System.nanoTime()
          try {
            executeCancellable(c, buildRequest(fallbackUrl, closeConn = true))?.use { r ->
              if (r.code in 200..399) {
                ok = true
                latency = maxOf(1L, (System.nanoTime() - t1) / 1_000_000)
                err = ""
              }
            }
          } catch (_: Exception) {}
        }
      }

      val obj = JSONObject()
        .put("port", port)
        .put("ok", ok)
        .put("latency", latency)
        .put("success", if (ok) 1 else 0)
        .put("err", err)
        .put("loc", loc)
      results[port] = obj
      val doneNow = doneCount.incrementAndGet()
      synchronized(emitLock) {
        pending.add(obj)
      }
      flushPending(doneNow, force = doneNow >= totalPorts)
    }
    flushPending(doneCount.get(), force = true)

    val arr = JSONArray()
    for (p in ports) {
      arr.put(
        results[p] ?: JSONObject()
          .put("port", p)
          .put("ok", false)
          .put("latency", -1L)
          .put("success", 0)
          .put("err", "cancel"),
      )
    }
    return arr.toString()
  }

  private fun probeMulti(
    ports: List<Int>,
    urls: List<String>,
    timeoutMs: Int,
    concurrency: Int,
  ): String {
    cancelled.set(false)
    val ctx = safeContext()
    val np = if (ctx != null) inspectNetwork(ctx) else
      NetProfile(-1L, false, true, false, "Сеть", false, false, false, "none", null)
    val effWorkers = when {
      np.vpnMode == "routed" -> minOf(concurrency, VPN_DOMAIN_CONCURRENCY)
      np.isCellular -> minOf(concurrency, CELLULAR_DOMAIN_CONCURRENCY)
      else -> minOf(concurrency, WIFI_PROBE_CONCURRENCY)
    }
    val effTimeout = when {
      np.vpnMode == "routed" -> maxOf(timeoutMs, 7500)
      np.isCellular -> maxOf(timeoutMs, 7000)
      else -> timeoutMs
    }
    val staggerMs = when {
      np.vpnMode == "routed" -> 20L
      np.isCellular -> 12L
      else -> 0L
    }

    val matrix = ConcurrentHashMap<Int, BooleanArray>()
    for (p in ports) matrix[p] = BooleanArray(urls.size)

    val pairs = ArrayList<Pair<Int, Int>>(ports.size * urls.size)
    for (p in ports) {
      for (idx in urls.indices) pairs.add(p to idx)
    }

    runPool(pairs, effWorkers, staggerMs) { (port, idx) ->
      val c = client(port, effTimeout)
      var ok = false
      try {
        executeCancellable(c, buildRequest(urls[idx], closeConn = true))?.use { r ->
          if (r.code in 200..399) ok = true
        }
      } catch (_: Exception) {}
      matrix[port]?.set(idx, ok)
    }

    val arr = JSONArray()
    for (p in ports) {
      val row = matrix[p] ?: BooleanArray(urls.size)
      val flags = JSONArray()
      for (b in row) flags.put(b)
      arr.put(JSONObject().put("port", p).put("ok", flags))
    }
    return arr.toString()
  }

  private fun throughput(ports: List<Int>, url: String, durationMs: Int, concurrency: Int): String {
    cancelled.set(false)
    val ctx = safeContext()
    val np = if (ctx != null) inspectNetwork(ctx) else
      NetProfile(-1L, false, true, false, "Сеть", false, false, false, "none", null)
    val effWorkers = when {
      np.vpnMode == "routed" -> 1
      np.isCellular -> minOf(concurrency, 2)
      else -> minOf(concurrency, 6)
    }
    val results = ConcurrentHashMap<Int, JSONObject>()

    runPool(ports, effWorkers, 0L) { port ->
      val c = client(port, durationMs + 8000)
      var bytes = 0L
      var first = 0L
      var last = 0L
      try {
        executeCancellable(c, buildRequest(url, closeConn = true))?.use { r ->
          if (r.code in 200..299) {
            val s = r.body?.byteStream()
            if (s != null) {
              val buf = ByteArray(65536)
              val end = System.nanoTime() + durationMs * 1_000_000L
              while (!cancelled.get()) {
                val n = s.read(buf)
                if (n < 0) break
                val now = System.nanoTime()
                if (first == 0L) first = now else bytes += n
                last = now
                if (now > end) break
              }
            }
          }
        }
      } catch (_: Exception) {}
      val sec = (last - first) / 1e9
      val mbps = if (bytes > 0 && sec > 0.25) bytes * 8 / sec / 1e6 else 0.0
      results[port] = JSONObject().put("port", port).put("mbps", mbps)
    }

    val arr = JSONArray()
    for (p in ports) {
      arr.put(results[p] ?: JSONObject().put("port", p).put("mbps", 0.0))
    }
    return arr.toString()
  }
}
