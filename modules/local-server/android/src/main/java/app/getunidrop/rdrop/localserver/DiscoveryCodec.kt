package app.getunidrop.rdrop.localserver

data class DiscoveryBeaconPayload(
  val protocol: String = "rdrop",
  val version: Int = 1,
  val deviceId: String,
  val deviceName: String,
  val platform: String = "android",
  val port: Int,
  val authRequired: Boolean = false,
  val capabilities: List<String> = listOf("stream", "range", "text")
)

object DiscoveryCodec {
  const val PROTOCOL_VERSION = 1
  const val UDP_PORT = 53317
  const val MDNS_SERVICE_TYPE = "_rdrop._tcp."

  fun encode(beacon: DiscoveryBeaconPayload): String {
    val caps = beacon.capabilities.joinToString(",") { "\"${escapeJson(it)}\"" }
    return """{"protocol":"${escapeJson(beacon.protocol)}","version":${beacon.version},"deviceId":"${escapeJson(beacon.deviceId)}","deviceName":"${escapeJson(beacon.deviceName)}","platform":"${escapeJson(beacon.platform)}","port":${beacon.port},"authRequired":${beacon.authRequired},"capabilities":[$caps]}"""
  }

  fun decode(rawJson: String): DiscoveryBeaconPayload? {
    val protocol = extractString(rawJson, "protocol") ?: return null
    val version = extractInt(rawJson, "version") ?: return null
    val deviceId = extractString(rawJson, "deviceId") ?: return null
    val deviceName = extractString(rawJson, "deviceName") ?: return null
    val platform = extractString(rawJson, "platform") ?: return null
    val port = extractInt(rawJson, "port") ?: return null
    val authRequired = extractBoolean(rawJson, "authRequired") ?: false

    if (protocol != "rdrop" || version != PROTOCOL_VERSION) return null
    if (deviceId.isBlank() || deviceName.isBlank() || port <= 0 || port > 65535) return null
    if (platform != "android") return null

    val capabilities = extractStringArray(rawJson, "capabilities")
    return DiscoveryBeaconPayload(
      protocol = protocol,
      version = version,
      deviceId = deviceId,
      deviceName = deviceName,
      platform = platform,
      port = port,
      authRequired = authRequired,
      capabilities = capabilities
    )
  }

  private fun escapeJson(value: String): String =
    value.replace("\\", "\\\\").replace("\"", "\\\"")

  private fun extractString(json: String, key: String): String? {
    val pattern = Regex("\"${Regex.escape(key)}\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"")
    return pattern.find(json)?.groupValues?.get(1)
      ?.replace("\\\"", "\"")
      ?.replace("\\\\", "\\")
  }

  private fun extractInt(json: String, key: String): Int? {
    val pattern = Regex("\"${Regex.escape(key)}\"\\s*:\\s*(\\d+)")
    return pattern.find(json)?.groupValues?.get(1)?.toIntOrNull()
  }

  private fun extractBoolean(json: String, key: String): Boolean? {
    val pattern = Regex("\"${Regex.escape(key)}\"\\s*:\\s*(true|false)")
    return pattern.find(json)?.groupValues?.get(1)?.toBooleanStrictOrNull()
  }

  private fun extractStringArray(json: String, key: String): List<String> {
    val pattern = Regex("\"${Regex.escape(key)}\"\\s*:\\s*\\[([^\\]]*)\\]")
    val rawInside = pattern.find(json)?.groupValues?.get(1) ?: return emptyList()
    return Regex("\"((?:\\\\.|[^\"\\\\])*)\"").findAll(rawInside)
      .map { it.groupValues[1] }
      .toList()
  }
}
