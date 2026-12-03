package app.getunidrop.rdrop.localserver

import java.net.URI
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap

class AuthManager(
  customPin: String? = null,
  customSecret: String? = null,
  private val tokenTtlMs: Long = 6L * 60L * 60L * 1000L,
  private val maxFailures: Int = 5,
  private val baseLockoutMs: Long = 60_000L
) {
  private data class FailureRecord(val failures: Int, val lockedUntil: Long)
  data class PairResult(
    val ok: Boolean,
    val status: Int,
    val token: String? = null,
    val expiresAt: Long? = null,
    val retryAfterSeconds: Long? = null,
    val error: String? = null
  )

  private val random = SecureRandom()
  val pin: String = customPin ?: generatePin()
  val qrSecret: String = customSecret ?: generateHex(4)

  private val tokens = ConcurrentHashMap<String, Long>()
  private val failuresByClient = ConcurrentHashMap<String, FailureRecord>()
  private val trustedIps = ConcurrentHashMap.newKeySet<String>()

  fun trustIp(ip: String) {
    trustedIps.add(ip)
  }

  fun revokeIp(ip: String) {
    trustedIps.remove(ip)
  }

  fun isTrusted(ip: String?): Boolean {
    if (ip.isNullOrBlank()) return false
    return trustedIps.contains(ip)
  }

  fun pairWithPin(candidatePin: String, clientIp: String): PairResult {
    val now = System.currentTimeMillis()
    val existing = failuresByClient[clientIp]
    if (existing != null && existing.lockedUntil > now) {
      val retrySec = ((existing.lockedUntil - now) / 1000L).coerceAtLeast(1L)
      return PairResult(
        ok = false,
        status = 429,
        retryAfterSeconds = retrySec,
        error = "Too many invalid PIN attempts. Try again later."
      )
    }

    if (constantTimeEquals(candidatePin.trim(), pin)) {
      failuresByClient.remove(clientIp)
      return issueToken(now)
    }

    val nextFailures = (existing?.failures ?: 0) + 1
    if (nextFailures >= maxFailures) {
      val exp = (nextFailures - maxFailures).coerceAtMost(4)
      val lockoutMs = baseLockoutMs shl exp
      failuresByClient[clientIp] = FailureRecord(nextFailures, now + lockoutMs)
      return PairResult(
        ok = false,
        status = 429,
        retryAfterSeconds = (lockoutMs / 1000L).coerceAtLeast(1L),
        error = "Too many invalid PIN attempts. Locked temporarily."
      )
    }

    failuresByClient[clientIp] = FailureRecord(nextFailures, 0L)
    return PairResult(ok = false, status = 401, error = "Invalid pairing PIN")
  }

  fun pairWithSecret(candidateSecret: String): PairResult {
    if (!constantTimeEquals(candidateSecret.trim(), qrSecret)) {
      return PairResult(ok = false, status = 401, error = "Invalid QR session secret")
    }
    return issueToken(System.currentTimeMillis())
  }

  fun verifyToken(token: String?): Boolean {
    if (token.isNullOrBlank()) return false
    val expiresAt = tokens[token] ?: return false
    if (expiresAt <= System.currentTimeMillis()) {
      tokens.remove(token)
      return false
    }
    return true
  }

  fun isAllowedOrigin(originHeader: String?, hostHeader: String?): Boolean {
    if (originHeader.isNullOrBlank()) return true
    if (hostHeader.isNullOrBlank()) return false
    return try {
      val parsed = URI(originHeader)
      val originHost = parsed.host ?: return false
      val defaultPort = if (parsed.scheme.equals("https", ignoreCase = true)) 443 else 80
      val originPort = if (parsed.port != -1) parsed.port else defaultPort
      val normalizedOrigin = "$originHost:$originPort"

      val trimmedHost = hostHeader.trim()
      val normalizedHost = if (trimmedHost.contains(':') && !trimmedHost.endsWith("]")) {
        trimmedHost
      } else {
        "$trimmedHost:$defaultPort"
      }
      normalizedOrigin.equals(normalizedHost, ignoreCase = true)
    } catch (_: Exception) {
      false
    }
  }

  private fun issueToken(now: Long): PairResult {
    val token = generateHex(24)
    val expiresAt = now + tokenTtlMs
    tokens[token] = expiresAt
    return PairResult(ok = true, status = 200, token = token, expiresAt = expiresAt)
  }

  private fun constantTimeEquals(a: String, b: String): Boolean =
    MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))

  private fun generatePin(): String {
    val value = random.nextInt(1_000_000)
    return String.format("%06d", value)
  }

  private fun generateHex(byteLen: Int): String {
    val bytes = ByteArray(byteLen)
    random.nextBytes(bytes)
    return bytes.joinToString("") { "%02x".format(it) }
  }
}
