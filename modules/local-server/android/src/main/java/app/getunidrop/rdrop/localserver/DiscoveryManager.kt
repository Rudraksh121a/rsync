package app.getunidrop.rdrop.localserver

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.util.concurrent.atomic.AtomicBoolean

class DiscoveryManager(
  private val context: Context,
  private val onPeerDiscovered: (Map<String, Any?>) -> Unit
) {
  private val nsdManager: NsdManager? =
    context.getSystemService(Context.NSD_SERVICE) as? NsdManager
  private val wifiManager: WifiManager? =
    context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager

  private var multicastLock: WifiManager.MulticastLock? = null
  private var registrationListener: NsdManager.RegistrationListener? = null
  private var discoveryListener: NsdManager.DiscoveryListener? = null

  private val advertising = AtomicBoolean(false)
  private val scanning = AtomicBoolean(false)
  private var udpBroadcastThread: Thread? = null
  private var udpListenThread: Thread? = null
  private var udpListenSocket: DatagramSocket? = null

  fun startAdvertising(beacon: DiscoveryBeaconPayload) {
    stopAdvertising()
    advertising.set(true)
    acquireMulticastLock()

    // 1. mDNS NsdManager registration
    val serviceInfo = NsdServiceInfo().apply {
      serviceName = "RSync-${beacon.deviceName.take(18)}-${beacon.deviceId.take(4)}"
      serviceType = DiscoveryCodec.MDNS_SERVICE_TYPE
      port = beacon.port
      setAttribute("v", beacon.version.toString())
      setAttribute("id", beacon.deviceId)
      setAttribute("name", beacon.deviceName)
      setAttribute("platform", beacon.platform)
      setAttribute("auth", if (beacon.authRequired) "required" else "none")
    }

    val regListener = object : NsdManager.RegistrationListener {
      override fun onServiceRegistered(info: NsdServiceInfo) {}
      override fun onRegistrationFailed(info: NsdServiceInfo, errorCode: Int) {}
      override fun onServiceUnregistered(info: NsdServiceInfo) {}
      override fun onUnregistrationFailed(info: NsdServiceInfo, errorCode: Int) {}
    }
    registrationListener = regListener
    try {
      nsdManager?.registerService(serviceInfo, NsdManager.PROTOCOL_DNS_SD, regListener)
    } catch (_: Exception) {
    }

    // 2. UDP broadcast heartbeat every 3 seconds
    val payloadBytes = DiscoveryCodec.encode(beacon).toByteArray(Charsets.UTF_8)
    udpBroadcastThread = Thread {
      DatagramSocket().use { socket ->
        socket.broadcast = true
        while (advertising.get()) {
          try {
            val packet = DatagramPacket(
              payloadBytes,
              payloadBytes.size,
              InetAddress.getByName("255.255.255.255"),
              DiscoveryCodec.UDP_PORT
            )
            socket.send(packet)
          } catch (_: Exception) {
          }
          try {
            Thread.sleep(3000)
          } catch (_: InterruptedException) {
            break
          }
        }
      }
    }.apply {
      name = "rdrop-udp-advertise"
      isDaemon = true
      start()
    }
  }

  fun stopAdvertising() {
    advertising.set(false)
    udpBroadcastThread?.interrupt()
    udpBroadcastThread = null
    registrationListener?.let { listener ->
      try {
        nsdManager?.unregisterService(listener)
      } catch (_: Exception) {
      }
    }
    registrationListener = null
    releaseMulticastLockIfIdle()
  }

  fun startScanning() {
    stopScanning()
    scanning.set(true)
    acquireMulticastLock()

    // 1. mDNS NsdManager discovery
    val listener = object : NsdManager.DiscoveryListener {
      override fun onDiscoveryStarted(regType: String) {}
      override fun onDiscoveryStopped(serviceType: String) {}
      override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
      override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}

      override fun onServiceFound(serviceInfo: NsdServiceInfo) {
        if (!serviceInfo.serviceType.contains("_rdrop")) return
        resolveMdnsService(serviceInfo)
      }

      override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
    }
    discoveryListener = listener
    try {
      nsdManager?.discoverServices(
        DiscoveryCodec.MDNS_SERVICE_TYPE,
        NsdManager.PROTOCOL_DNS_SD,
        listener
      )
    } catch (_: Exception) {
    }

    // 2. UDP fallback listener
    udpListenThread = Thread {
      try {
        val sock = DatagramSocket(null).apply {
          reuseAddress = true
          bind(InetSocketAddress(DiscoveryCodec.UDP_PORT))
        }
        udpListenSocket = sock
        val buf = ByteArray(4096)
        while (scanning.get()) {
          val packet = DatagramPacket(buf, buf.size)
          sock.receive(packet)
          val text = String(packet.data, 0, packet.length, Charsets.UTF_8)
          val decoded = DiscoveryCodec.decode(text) ?: continue
          val address = packet.address?.hostAddress ?: continue
          emitPeer(decoded, address, "udp")
        }
      } catch (_: Exception) {
      }
    }.apply {
      name = "rdrop-udp-listen"
      isDaemon = true
      start()
    }
  }

  fun stopScanning() {
    scanning.set(false)
    try {
      udpListenSocket?.close()
    } catch (_: Exception) {
    }
    udpListenSocket = null
    udpListenThread?.interrupt()
    udpListenThread = null

    discoveryListener?.let { listener ->
      try {
        nsdManager?.stopServiceDiscovery(listener)
      } catch (_: Exception) {
      }
    }
    discoveryListener = null
    releaseMulticastLockIfIdle()
  }

  fun shutdown() {
    stopAdvertising()
    stopScanning()
  }

  @Suppress("DEPRECATION")
  private fun resolveMdnsService(serviceInfo: NsdServiceInfo) {
    try {
      nsdManager?.resolveService(
        serviceInfo,
        object : NsdManager.ResolveListener {
          override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {}
          override fun onServiceResolved(resolved: NsdServiceInfo) {
            val host = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
              resolved.hostAddresses.firstOrNull()?.hostAddress
            } else {
              resolved.host?.hostAddress
            } ?: return
            val attrs = resolved.attributes
            val deviceId = attrs["id"]?.toString(Charsets.UTF_8) ?: resolved.serviceName
            val deviceName = attrs["name"]?.toString(Charsets.UTF_8) ?: resolved.serviceName
            val authRequired = attrs["auth"]?.toString(Charsets.UTF_8) == "required"

            emitPeer(
              DiscoveryBeaconPayload(
                deviceId = deviceId,
                deviceName = deviceName,
                port = resolved.port,
                authRequired = authRequired
              ),
              host,
              "mdns"
            )
          }
        }
      )
    } catch (_: Exception) {
    }
  }

  private fun emitPeer(beacon: DiscoveryBeaconPayload, address: String, source: String) {
    onPeerDiscovered(
      mapOf(
        "protocol" to beacon.protocol,
        "version" to beacon.version,
        "deviceId" to beacon.deviceId,
        "deviceName" to beacon.deviceName,
        "platform" to beacon.platform,
        "port" to beacon.port,
        "authRequired" to beacon.authRequired,
        "capabilities" to beacon.capabilities,
        "address" to address,
        "lastSeenAt" to System.currentTimeMillis(),
        "source" to source
      )
    )
  }

  private fun acquireMulticastLock() {
    if (multicastLock == null) {
      multicastLock = wifiManager?.createMulticastLock("rdrop-discovery")?.apply {
        setReferenceCounted(false)
      }
    }
    try {
      if (multicastLock?.isHeld == false) {
        multicastLock?.acquire()
      }
    } catch (_: Exception) {
    }
  }

  private fun releaseMulticastLockIfIdle() {
    if (!advertising.get() && !scanning.get()) {
      try {
        if (multicastLock?.isHeld == true) {
          multicastLock?.release()
        }
      } catch (_: Exception) {
      }
    }
  }
}
