package app.getunidrop.rdrop.localserver

import java.io.File
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class ResolvedInterface(
  val name: String,
  val address: String,
  val kind: String
)

data class SubnetNeighbor(
  val ip: String,
  val name: String
)

object NetworkAddressResolver {
  private val IGNORED_PREFIXES = listOf("lo", "rmnet", "ccmni", "tun", "tap", "ppp", "dummy")

  fun resolveActiveInterfaces(): List<ResolvedInterface> {
    val result = mutableListOf<ResolvedInterface>()
    val interfaces = try {
      NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
    } catch (_: Exception) {
      emptyList()
    }

    for (iface in interfaces) {
      val name = iface.name.orEmpty().lowercase()
      if (!iface.isUp || iface.isLoopback) continue
      if (IGNORED_PREFIXES.any { name.startsWith(it) }) continue

      val kind = classifyInterface(name)
      for (addr in iface.inetAddresses.toList()) {
        if (addr is Inet4Address && !addr.isLoopbackAddress && !addr.isLinkLocalAddress) {
          val hostAddress = addr.hostAddress ?: continue
          result.add(ResolvedInterface(name = iface.name, address = hostAddress, kind = kind))
        }
      }
    }

    return result.sortedWith(compareBy { priorityForKind(it.kind) })
  }

  fun classifyInterface(rawName: String): String {
    val name = rawName.lowercase()
    return when {
      name.startsWith("p2p") -> "wifi-direct"
      name.startsWith("ap") || name.startsWith("swlan") || name.startsWith("rndis") || name.startsWith("softap") -> "hotspot"
      name.startsWith("wlan") || name.startsWith("wl") -> "wifi"
      name.startsWith("eth") || name.startsWith("en") -> "ethernet"
      else -> "other"
    }
  }

  private fun priorityForKind(kind: String): Int = when (kind) {
    "hotspot" -> 0
    "wifi" -> 1
    "ethernet" -> 2
    "other" -> 3
    "wifi-direct" -> 4
    else -> 5
  }

  fun scanSubnetNeighbors(): List<SubnetNeighbor> {
    val active = resolveActiveInterfaces()
    val selfIps = active.map { it.address }.toSet()
    val found = ConcurrentHashMap<String, String>()

    // 1. Read ARP table when permitted (captures hotspot / Wi-Fi connected peers immediately)
    try {
      val arpFile = File("/proc/net/arp")
      if (arpFile.exists() && arpFile.canRead()) {
        arpFile.readLines().drop(1).forEach { line ->
          val cols = line.trim().split(Regex("\\s+"))
          if (cols.size >= 4) {
            val ip = cols[0]
            val flags = cols[2]
            if (ip.contains('.') && flags != "0x0" && !selfIps.contains(ip)) {
              found[ip] = "Network Device ($ip)"
            }
          }
        }
      }
    } catch (_: Exception) {
    }

    // 2. Fast parallel reachability sweep on active Wi-Fi / Hotspot /24 prefix
    val targetIface = active.firstOrNull { it.kind == "hotspot" || it.kind == "wifi" } ?: active.firstOrNull()
    if (targetIface != null && !targetIface.address.startsWith("10.0.2.")) {
      val prefix = targetIface.address.substringBeforeLast('.')
      val pool = Executors.newFixedThreadPool(32)
      for (host in 1..254) {
        val candidateIp = "$prefix.$host"
        if (selfIps.contains(candidateIp) || found.containsKey(candidateIp)) continue
        pool.submit {
          try {
            val addr = InetAddress.getByName(candidateIp)
            if (addr.isReachable(180)) {
              val hostName = addr.canonicalHostName
              val label = if (hostName != candidateIp) hostName else "Device on ${targetIface.kind.uppercase()}"
              found[candidateIp] = label
            }
          } catch (_: Exception) {
          }
        }
      }
      pool.shutdown()
      try {
        pool.awaitTermination(1500, TimeUnit.MILLISECONDS)
      } catch (_: InterruptedException) {
      }
    }

    return found.entries
      .map { SubnetNeighbor(ip = it.key, name = it.value) }
      .sortedBy { it.ip }
  }
}
