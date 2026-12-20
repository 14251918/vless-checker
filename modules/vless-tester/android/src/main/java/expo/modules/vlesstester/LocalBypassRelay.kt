package expo.modules.vlesstester

import android.net.Network
import java.io.DataInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * Общая проверка: допускаем только публичные адреса (блокируем loopback, LAN,
 * link-local, multicast, CGNAT и FakeIP 198.18.0.0/15).
 */
internal fun isPublicAddress(addr: InetAddress): Boolean {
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

/**
 * Локальный SOCKS5 TCP-релей, привязанный напрямую к физической сети (Wi-Fi / LTE)
 * через `Network.bindSocket()`. Используется Xray (`sockopt.dialerProxy = "bypass-relay"`),
 * когда активный туннель разрешает обход (`allowBypass()`), чтобы дочерний процесс `libxray.so`
 * резолвил и подключался к узлам напрямую мимо туннеля.
 */
class LocalBypassRelay(
  private val physicalNet: Network,
  private val ipv6Only: Boolean,
) : AutoCloseable {
  private val server = ServerSocket(0, 256, InetAddress.getByName("127.0.0.1"))
  private val executor = Executors.newCachedThreadPool { r ->
    Thread(r, "bypass-relay-worker").apply { isDaemon = true }
  }
  private val closed = AtomicBoolean(false)
  private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()

  val port: Int get() = server.localPort

  fun start() {
    thread(isDaemon = true, name = "bypass-relay-accept") {
      while (!closed.get()) {
        val client = try {
          server.accept()
        } catch (_: Exception) {
          break
        }
        if (closed.get()) {
          closeQuiet(client)
          break
        }
        try {
          executor.execute { handleClient(client) }
        } catch (_: Exception) {
          closeQuiet(client)
        }
      }
    }
  }

  private fun reply(out: OutputStream, code: Int) {
    try {
      out.write(byteArrayOf(0x05, code.toByte(), 0x00, 0x01, 0, 0, 0, 0, 0, 0))
      out.flush()
    } catch (_: Exception) {}
  }

  private fun resolveOnPhysical(host: String): InetAddress? {
    return try {
      val addrs = physicalNet.getAllByName(host)
      var bestV4: InetAddress? = null
      var bestV6: InetAddress? = null
      for (a in addrs) {
        if (!isPublicAddress(a)) continue
        if (a is Inet4Address && bestV4 == null) bestV4 = a
        else if (a is Inet6Address && bestV6 == null) bestV6 = a
      }
      if (ipv6Only) (bestV6 ?: bestV4) else (bestV4 ?: bestV6)
    } catch (_: Exception) {
      null
    }
  }

  private fun handleClient(client: Socket) {
    var remote: Socket? = null
    activeSockets.add(client)
    try {
      client.tcpNoDelay = true
      client.soTimeout = 10_000
      val inp = DataInputStream(client.getInputStream())
      val out = client.getOutputStream()

      // 1. Приветствие SOCKS5
      val ver = inp.readUnsignedByte()
      if (ver != 0x05) return
      val nMethods = inp.readUnsignedByte()
      val methods = ByteArray(nMethods)
      inp.readFully(methods)
      if (!methods.any { (it.toInt() and 0xFF) == 0x00 }) {
        out.write(byteArrayOf(0x05, 0xFF.toByte()))
        out.flush()
        return
      }
      out.write(byteArrayOf(0x05, 0x00))
      out.flush()

      // 2. Запрос CONNECT
      val reqVer = inp.readUnsignedByte()
      val cmd = inp.readUnsignedByte()
      inp.readUnsignedByte() // RSV
      val atyp = inp.readUnsignedByte()
      if (reqVer != 0x05) return
      if (cmd != 0x01) {
        reply(out, 0x07) // Command not supported
        return
      }

      val targetAddr: InetAddress? = when (atyp) {
        0x01 -> {
          val b = ByteArray(4)
          inp.readFully(b)
          InetAddress.getByAddress(b)
        }
        0x03 -> {
          val len = inp.readUnsignedByte()
          val hb = ByteArray(len)
          inp.readFully(hb)
          val host = String(hb, Charsets.UTF_8).trim()
          if (host.isEmpty()) null else resolveOnPhysical(host)
        }
        0x04 -> {
          val b = ByteArray(16)
          inp.readFully(b)
          InetAddress.getByAddress(b)
        }
        else -> {
          reply(out, 0x08) // Address type not supported
          return
        }
      }
      val targetPort = inp.readUnsignedShort()
      if (targetAddr == null || targetPort !in 1..65535) {
        reply(out, 0x04) // Host unreachable
        return
      }
      if (!isPublicAddress(targetAddr)) {
        reply(out, 0x02) // Connection not allowed by ruleset
        return
      }

      if (closed.get()) return

      // 3. Прямое TCP-подключение через физическую сеть
      val sock = Socket()
      remote = sock
      activeSockets.add(sock)
      sock.tcpNoDelay = true
      physicalNet.bindSocket(sock)
      sock.connect(InetSocketAddress(targetAddr, targetPort), 6_000)

      reply(out, 0x00)
      client.soTimeout = 60_000
      sock.soTimeout = 60_000

      // 4. Двунаправленный TCP-поток
      val cIn = client.getInputStream()
      val cOut = out
      val rIn = sock.getInputStream()
      val rOut = sock.getOutputStream()

      val up = try {
        executor.submit {
          pump(cIn, rOut)
          try { sock.shutdownOutput() } catch (_: Exception) {}
        }
      } catch (_: Exception) {
        null
      }

      pump(rIn, cOut)
      try { client.shutdownOutput() } catch (_: Exception) {}
      try { up?.get() } catch (_: Exception) {}
    } catch (_: IOException) {
      // Нормальное завершение/таймаут соединения
    } catch (_: Exception) {
      // Ошибка протокола/доступа к сети
    } finally {
      activeSockets.remove(client)
      closeQuiet(client)
      if (remote != null) {
        activeSockets.remove(remote)
        closeQuiet(remote)
      }
    }
  }

  private fun pump(inp: InputStream, out: OutputStream) {
    val buf = ByteArray(16384)
    try {
      while (!closed.get()) {
        val n = inp.read(buf)
        if (n < 0) break
        out.write(buf, 0, n)
        out.flush()
      }
    } catch (_: Exception) {}
  }

  private fun closeQuiet(s: Socket?) {
    if (s == null) return
    try { s.close() } catch (_: Exception) {}
  }

  override fun close() {
    if (!closed.compareAndSet(false, true)) return
    try { server.close() } catch (_: Exception) {}
    for (s in activeSockets) {
      closeQuiet(s)
    }
    activeSockets.clear()
    try { executor.shutdownNow() } catch (_: Exception) {}
  }
}
