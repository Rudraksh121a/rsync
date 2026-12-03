package app.getunidrop.rdrop.localserver

object PathSanitizer {
  private val WINDOWS_RESERVED = setOf(
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
  )

  private val FORBIDDEN_CHARS = Regex("[\\u0000-\\u001F\\u007F<>:\"|?*]")

  fun sanitizeFilename(rawName: String): String? {
    val withoutNulls = rawName.replace("\u0000", "")
    val normalized = withoutNulls.replace('\\', '/')
    val segments = normalized.split('/').filter { it.isNotEmpty() }
    val last = segments.lastOrNull() ?: return null

    val cleaned = last.replace(FORBIDDEN_CHARS, "").trim()
    if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") {
      return null
    }

    val baseUpper = cleaned.substringBefore('.').uppercase()
    return if (WINDOWS_RESERVED.contains(baseUpper)) "_$cleaned" else cleaned
  }

  fun sanitizeRelativePath(rawPath: String): String? {
    val trimmed = rawPath.replace("\u0000", "").trim()
    if (trimmed.isEmpty() || trimmed.startsWith("/") || trimmed.startsWith("\\")) {
      return null
    }
    if (trimmed.length >= 2 && trimmed[1] == ':' && trimmed[0].isLetter()) {
      return null
    }

    val segments = trimmed.replace('\\', '/').split('/').filter { it.isNotEmpty() }
    if (segments.isEmpty()) return null

    val cleanSegments = mutableListOf<String>()
    for (segment in segments) {
      if (segment == "." || segment == "..") return null
      val safe = sanitizeFilename(segment) ?: return null
      cleanSegments.add(safe)
    }
    return cleanSegments.joinToString("/")
  }
}
