package app.getunidrop.rdrop.localserver

import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream

/**
 * Streaming multipart/form-data parser with bounded O(1) buffer memory.
 * Streams file part bytes directly to a ReceiveFileSink without buffering payloads in RAM.
 */
object MultipartStreamParser {
  private const val BUFFER_SIZE = 262_144

  data class PartResult(
    val fileName: String,
    val bytesWritten: Long,
    val uri: String
  )

  fun extractBoundary(contentType: String?): String? {
    if (contentType == null) return null
    if (!contentType.lowercase().contains("multipart/form-data")) return null
    val match = Regex("boundary=(\"([^\"]+)\"|([^;\\s]+))", RegexOption.IGNORE_CASE)
      .find(contentType) ?: return null
    return match.groupValues[2].ifEmpty { match.groupValues[3] }
  }

  fun parseAndStreamFiles(
    input: InputStream,
    boundary: String,
    receiveProvider: ReceiveTargetProvider,
    isCancelled: () -> Boolean,
    onProgress: (fileName: String, bytesWritten: Long) -> Unit
  ): List<PartResult> {
    val delimiter = "--$boundary".toByteArray(Charsets.US_ASCII)
    val results = mutableListOf<PartResult>()

    // Advance past preamble to first boundary
    val preambleFound = copyUntilBoundary(input, delimiter, null, isCancelled) {}
    if (!preambleFound) return results

    while (true) {
      val nextByte = input.read()
      if (nextByte == -1) break
      if (nextByte == '-'.code) {
        // Closing boundary "--"
        input.read()
        break
      }
      if (nextByte == '\r'.code) {
        input.read() // consume '\n'
      }

      val headers = readPartHeaders(input)
      val disposition = headers["content-disposition"].orEmpty()
      val rawFileName = extractParam(disposition, "filename")
      val contentType = headers["content-type"] ?: "application/octet-stream"

      if (rawFileName == null) {
        // Non-file form field: discard until next boundary
        copyUntilBoundary(input, delimiter, null, isCancelled) {}
        continue
      }

      val safeName = PathSanitizer.sanitizeFilename(rawFileName)
        ?: throw IllegalArgumentException("Unsafe multipart filename rejected")
      val sink = receiveProvider.createSink(safeName, contentType)
      var written = 0L
      try {
        val foundNext = copyUntilBoundary(input, delimiter, sink.outputStream, isCancelled) { delta ->
          written += delta
          onProgress(safeName, written)
        }
        sink.commit()
        results.add(PartResult(safeName, written, sink.uri))
        if (!foundNext) break
      } catch (ex: Exception) {
        sink.abort()
        throw ex
      }
    }

    return results
  }

  private fun readPartHeaders(input: InputStream): Map<String, String> {
    val headers = mutableMapOf<String, String>()
    while (true) {
      val line = readHeaderLine(input)
      if (line.isEmpty()) break
      val idx = line.indexOf(':')
      if (idx > 0) {
        headers[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
      }
    }
    return headers
  }

  private fun readHeaderLine(input: InputStream): String {
    val bytes = ByteArrayOutputStream(128)
    while (true) {
      val b = input.read()
      if (b == -1) throw EOFException("Unexpected EOF in multipart headers")
      if (b == '\n'.code) {
        val raw = bytes.toByteArray()
        val len = if (raw.isNotEmpty() && raw.last() == '\r'.code.toByte()) raw.size - 1 else raw.size
        return String(raw, 0, len, Charsets.UTF_8)
      }
      bytes.write(b)
      if (bytes.size() > 8192) throw IllegalStateException("Multipart header line too long")
    }
  }

  private fun extractParam(header: String, name: String): String? {
    val regex = Regex("$name=\"([^\"]*)\"", RegexOption.IGNORE_CASE)
    return regex.find(header)?.groupValues?.get(1)
  }

  /**
   * Streams bytes from `input` into `sink` until `\r\n<delimiter>` (or `<delimiter>` at stream start)
   * is encountered, keeping a bounded overlap tail equal to `delimiter.size + 2`.
   */
  private fun copyUntilBoundary(
    input: InputStream,
    delimiter: ByteArray,
    sink: OutputStream?,
    isCancelled: () -> Boolean,
    onChunkWritten: (Long) -> Unit
  ): Boolean {
    val crlfDelimiter = ByteArray(delimiter.size + 2).apply {
      this[0] = '\r'.code.toByte()
      this[1] = '\n'.code.toByte()
      System.arraycopy(delimiter, 0, this, 2, delimiter.size)
    }

    val window = ByteArray(BUFFER_SIZE + crlfDelimiter.size)
    var buffered = 0

    while (true) {
      if (isCancelled()) throw InterruptedException("Transfer cancelled")
      val space = window.size - buffered
      val read = input.read(window, buffered, space)
      if (read == -1) {
        if (buffered > 0 && sink != null) {
          sink.write(window, 0, buffered)
          onChunkWritten(buffered.toLong())
        }
        return false
      }
      buffered += read

      val matchAtStart = if (sink == null) indexOf(window, buffered, delimiter) else -1
      val matchCrlf = indexOf(window, buffered, crlfDelimiter)

      val matchIndex: Int
      val matchLength: Int
      if (matchCrlf >= 0 && (matchAtStart < 0 || matchCrlf <= matchAtStart)) {
        matchIndex = matchCrlf
        matchLength = crlfDelimiter.size
      } else if (matchAtStart >= 0) {
        matchIndex = matchAtStart
        matchLength = delimiter.size
      } else {
        matchIndex = -1
        matchLength = 0
      }

      if (matchIndex >= 0) {
        if (matchIndex > 0 && sink != null) {
          sink.write(window, 0, matchIndex)
          onChunkWritten(matchIndex.toLong())
        }
        val afterMatch = matchIndex + matchLength
        val remaining = buffered - afterMatch
        if (remaining > 0) {
          // Push unread tail back using a tiny wrapper? Instead, we wrap input in Pushback or avoid over-reading:
          // Here we only ever consume past the boundary if we unread; caller uses PushbackInputStream!
          if (input is java.io.PushbackInputStream) {
            input.unread(window, afterMatch, remaining)
          }
        }
        return true
      }

      // Flush safe prefix while preserving tail that might match boundary across read boundaries
      val safeFlush = buffered - crlfDelimiter.size
      if (safeFlush > 0) {
        if (sink != null) {
          sink.write(window, 0, safeFlush)
          onChunkWritten(safeFlush.toLong())
        }
        System.arraycopy(window, safeFlush, window, 0, buffered - safeFlush)
        buffered -= safeFlush
      }
    }
  }

  private fun indexOf(haystack: ByteArray, length: Int, needle: ByteArray): Int {
    if (needle.isEmpty() || length < needle.size) return -1
    outer@ for (i in 0..(length - needle.size)) {
      for (j in needle.indices) {
        if (haystack[i + j] != needle[j]) continue@outer
      }
      return i
    }
    return -1
  }
}
