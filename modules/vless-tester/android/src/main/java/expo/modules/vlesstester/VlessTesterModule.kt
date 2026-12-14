package expo.modules.vlesstester

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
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
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

class VlessTesterModule : Module() {
  private val procLock = Any()
  @Volatile private var proc: Process? = null
  private val cancelled = AtomicBoolean(false)
  private val inForeground = AtomicBoolean(true)
  private val activeCalls = ConcurrentHashMap.newKeySet<Call>()
  private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
  private val activeSelectors = ConcurrentHashMap.newKeySet<Selector>()
  private val portCursor = AtomicInteger(21000)

  // TTL-кеш системного резолва доменов VLESS-серверов, сбрасывается при смене сети (Wi-Fi <-> LTE).
  private data class DnsCacheEntry(val ip: String, val expiresAt: Long)
  private val dnsCache = ConcurrentHashMap<String, DnsCacheEntry>()
  private val lastNetworkHandle = AtomicLong(-1L)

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
  )

  companion object {
    private const val BROWSER_UA =
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    private const val WIFI_TCP_WAVE = 80
    private const val CELLULAR_TCP_WAVE = 45
    private const val WIFI_TCP_TIMEOUT_MS = 1600
    private const val CELLULAR_TCP_TIMEOUT_MS = 2200
    private const val WIFI_PROBE_CONCURRENCY = 44
    private const val CELLULAR_PROBE_CONCURRENCY = 20
    private const val CELLULAR_DOMAIN_CONCURRENCY = 12
    private const val CELLULAR_MIN_TIMEOUT_MS = 6000
    private const val DNS_CACHE_TTL_MS = 5 * 60 * 1000L
  }

  override fun definition() = ModuleDefinition {
    Name("VlessTester")
    Events("onProbeBatch", "onForegroundStop")
    OnCreate {
      CheckerForegroundService.onStopRequested = {
        cancelActive()
        stopCore()
        try {
          sendEvent("onForegroundStop", emptyMap<String, Any>())
        } catch (_: Exception) {}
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
      safeContext()?.let { CheckerForegroundService.stop(it) }
      cancelActive()
      stopCore()
    }
    AsyncFunction("findFreeBasePort") { count: Int -> findFreeBasePort(count) }
    AsyncFunction("getNetworkInfo") { getNetworkInfo() }
    AsyncFunction("startForegroundNotice") { text: String ->
      safeContext()?.let { CheckerForegroundService.startOrUpdate(it, text) }
    }
    AsyncFunction("stopForegroundNotice") {
      safeContext()?.let { CheckerForegroundService.stop(it) }
    }
    AsyncFunction("tcpPrefilter") { targetsJson: String, timeoutMs: Int ->
      tcpPrefilter(targetsJson, timeoutMs)
    }
    AsyncFunction("startCore") { config: String, checkPort: Int -> startCore(config, checkPort) }
    AsyncFunction("isCoreRunning") { isCoreRunning() }
    AsyncFunction("stopCore") { stopCore() }
    AsyncFunction("cancelActive") { cancelActive() }
    AsyncFunction("probe") { ports: List<Int>, url: String, fallbackUrl: String, timeoutMs: Int, concurrency: Int ->
      probe(ports, url, fallbackUrl, timeoutMs, concurrency)
    }
    AsyncFunction("probeMulti") { ports: List<Int>, urls: List<String>, timeoutMs: Int, concurrency: Int ->
      probeMulti(ports, urls, timeoutMs, concurrency)
    }
    AsyncFunction("throughput") { ports: List<Int>, url: String, durationMs: Int, concurrency: Int ->
      throughput(ports, url, durationMs, concurrency)
    }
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

  private fun inspectNetwork(ctx: Context): NetProfile {
    return try {
      val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        ?: return NetProfile(-1L, false, true, false, "Сеть")
      val net = cm.activeNetwork ?: return NetProfile(-1L, false, true, false, "Нет сети")
      val caps = cm.getNetworkCapabilities(net)
      val hasWifi = caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true ||
        caps?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true
      val isCellular = !hasWifi && (caps?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true)
      val lp = cm.getLinkProperties(net)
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
      val label = when {
        hasWifi -> "Wi-Fi"
        isCellular -> "Моб. сеть"
        else -> "Сеть"
      }
      NetProfile(net.networkHandle, isCellular, hasV4, hasV6, label)
    } catch (_: Exception) {
      NetProfile(-1L, false, true, false, "Сеть")
    }
  }

  private fun getNetworkInfo(): String {
    val ctx = safeContext()
    val np = if (ctx != null) inspectNetwork(ctx) else NetProfile(-1L, false, true, false, "Сеть")
    return JSONObject()
      .put("isCellular", np.isCellular)
      .put("hasIPv4", np.hasIPv4)
      .put("hasIPv6", np.hasIPv6)
      .put("label", np.label)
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
    synchronized(procLock) {
      p = proc
      proc = null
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

  private fun isPublicAddress(addr: InetAddress): Boolean {
    if (addr.isAnyLocalAddress || addr.isLoopbackAddress || addr.isLinkLocalAddress ||
      addr.isSiteLocalAddress || addr.isMulticastAddress
    ) return false
    val bytes = addr.address
    if (bytes.size == 4) {
      val a = bytes[0].toInt() and 0xFF
      val b = bytes[1].toInt() and 0xFF
      if (a == 0 || a == 10 || a == 127 || a >= 224) return false
      if (a == 100 && b in 64..127) return false
      if (a == 169 && b == 254) return false
      if (a == 172 && b in 16..31) return false
      if (a == 192 && b == 168) return false
      if (a == 198 && (b == 18 || b == 19)) return false
    } else if (bytes.size == 16) {
      val b0 = bytes[0].toInt() and 0xFF
      if ((b0 and 0xFE) == 0xFC) return false
    }
    return true
  }

  private fun isIpLiteral(host: String): Boolean {
    if (host.contains(':')) return true
    val parts = host.split('.')
    if (parts.size != 4) return false
    return parts.all { p -> p.isNotEmpty() && p.all { it.isDigit() } }
  }

  /**
   * Параллельно резолвит уникальные хосты через системный Android DNS с общим TTL-кешем
   * (сбрасывается при переключении Wi-Fi <-> LTE).
   */
  private fun resolveHosts(hosts: Collection<String>, np: NetProfile): Map<String, String> {
    val prevHandle = lastNetworkHandle.getAndSet(np.handle)
    if (prevHandle != np.handle) {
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
      val ex = Executors.newFixedThreadPool(minOf(missing.size, if (np.isCellular) 12 else 24))
      try {
        val futures = missing.map { host ->
          host to ex.submit(Callable {
            if (cancelled.get()) return@Callable null
            try {
              val addrs = InetAddress.getAllByName(host)
              var bestV4: String? = null
              var bestV6: String? = null
              for (a in addrs) {
                if (!isPublicAddress(a)) continue
                val ip = a.hostAddress?.substringBefore('%') ?: continue
                if (a is Inet4Address && bestV4 == null) bestV4 = ip
                else if (a is Inet6Address && bestV6 == null) bestV6 = ip
              }
              if (ipv6Only) (bestV6 ?: bestV4) else (bestV4 ?: bestV6)
            } catch (_: Exception) {
              null
            }
          })
        }
        val deadline = System.currentTimeMillis() + 2500L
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
   * Этап 1 турбо-проверки: сверхбыстрый неблокирующий TCP SYN префильтр через Java NIO Selector.
   * Отсекает 70-85% мертвых IP/портов за ~2-3 секунды (1 поток, 60-байтный SYN без TLS)
   * ДО запуска Xray, чтобы мертвые узлы не занимали рабочие слоты Xray по 6-8 секунд.
   */
  private fun tcpPrefilter(targetsJson: String, timeoutMs: Int): String {
    cancelled.set(false)
    val ctx = safeContext()
    val np = if (ctx != null) inspectNetwork(ctx) else NetProfile(-1L, false, true, false, "Сеть")
    val effTimeout = if (timeoutMs > 0) timeoutMs else {
      if (np.isCellular) CELLULAR_TCP_TIMEOUT_MS else WIFI_TCP_TIMEOUT_MS
    }
    val waveSize = if (np.isCellular) CELLULAR_TCP_WAVE else WIFI_TCP_WAVE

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
    val tcpMs = JSONObject()

    // Резолвнутые цели (те, у кого DNS не ответил, сразу не тратят сокеты)
    data class PendingConn(val key: String, val ip: String, val port: Int)
    val queue = ArrayList<PendingConn>(targets.size)
    for (t in targets) {
      val ip = resolvedMap[t.host] ?: continue
      queue.add(PendingConn(t.key, ip, t.port))
    }

    data class InFlight(val key: String, val channel: SocketChannel, val startNs: Long, val deadlineMs: Long)
    val inFlight = HashMap<SelectionKey, InFlight>(waveSize)
    var nextIdx = 0

    val selector = Selector.open()
    activeSelectors.add(selector)
    try {
      while (!cancelled.get() && (nextIdx < queue.size || inFlight.isNotEmpty())) {
        // Поддерживаем скользящее окно из `waveSize` активных SYN-соединений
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

        // Закрываем истекшие каналы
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

    return JSONObject()
      .put("alive", JSONArray(alive))
      .put("tcpMs", tcpMs)
      .put("total", targets.size)
      .toString()
  }

  private fun activeSystemDns(ctx: Context, ipv6Only: Boolean): List<String> {
    val result = ArrayList<String>()
    try {
      val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return result
      val net = cm.activeNetwork ?: return result
      val lp = cm.getLinkProperties(net) ?: return result
      val v4 = ArrayList<String>()
      val v6 = ArrayList<String>()
      for (dns in lp.dnsServers) {
        val host = dns.hostAddress?.substringBefore('%') ?: continue
        if (dns.isLoopbackAddress || dns.isLinkLocalAddress) continue
        if (dns is Inet4Address) v4.add(host) else if (ipv6Only) v6.add("[$host]:53")
      }
      result.addAll(v4)
      if (ipv6Only) result.addAll(v6)
    } catch (_: Exception) {}
    return result
  }

  private fun enrichConfigWithAndroidDns(ctx: Context, rawConfig: String): String {
    return try {
      val np = inspectNetwork(ctx)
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
          if (proto != "vless" && proto != "vmess" && proto != "trojan" && proto != "shadowsocks") continue
          val settings = ob.optJSONObject("settings")
          val endpoints = settings?.optJSONArray("vnext") ?: settings?.optJSONArray("servers") ?: continue
          var hasIpv6Literal = false
          for (j in 0 until endpoints.length()) {
            val addr = endpoints.optJSONObject(j)?.optString("address")?.trim() ?: continue
            if (addr.contains(':')) hasIpv6Literal = true
            if (addr.isNotEmpty() && !isIpLiteral(addr)) hostsToResolve.add(addr)
          }
          val ss = ob.optJSONObject("streamSettings")
          val sockopt = ss?.optJSONObject("sockopt")
          if (sockopt != null && !hasIpv6Literal) {
            sockopt.put("domainStrategy", strategy)
          }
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
      mergedServers.addAll(activeSystemDns(ctx, ipv6Only))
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
    val enriched = enrichConfigWithAndroidDns(ctx, config)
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
          // Тело cdn-cgi/trace (~180 байт) приходит в том же пакете - считываем до 1 КБ за 0 лишних RTT.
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
   * Этап 2: реальная проверка VLESS-туннелей (после TCP-префильтра сюда доходят только
   * TCP-живые серверы, поэтому на LTE уверенно работают 20 потоков с таймаутом 6 с и
   * мгновенной потоковой отдачей в UI каждые ~150 мс).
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
    val np = if (ctx != null) inspectNetwork(ctx) else NetProfile(-1L, false, true, false, "Сеть")
    val effWorkers = if (np.isCellular) {
      minOf(concurrency, CELLULAR_PROBE_CONCURRENCY)
    } else {
      minOf(concurrency, WIFI_PROBE_CONCURRENCY)
    }
    val effTimeout = if (np.isCellular) maxOf(timeoutMs, CELLULAR_MIN_TIMEOUT_MS) else timeoutMs
    val staggerMs = if (np.isCellular) 12L else 0L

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
          .put("err", "cancel")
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
    val np = if (ctx != null) inspectNetwork(ctx) else NetProfile(-1L, false, true, false, "Сеть")
    val effWorkers = if (np.isCellular) {
      minOf(concurrency, CELLULAR_DOMAIN_CONCURRENCY)
    } else {
      minOf(concurrency, WIFI_PROBE_CONCURRENCY)
    }
    val effTimeout = if (np.isCellular) maxOf(timeoutMs, 7000) else timeoutMs
    val staggerMs = if (np.isCellular) 12L else 0L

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
    val np = if (ctx != null) inspectNetwork(ctx) else NetProfile(-1L, false, true, false, "Сеть")
    val effWorkers = if (np.isCellular) minOf(concurrency, 2) else minOf(concurrency, 6)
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
