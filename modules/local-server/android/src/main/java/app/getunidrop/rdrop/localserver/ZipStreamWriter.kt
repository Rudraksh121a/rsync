package app.getunidrop.rdrop.localserver

import java.io.BufferedOutputStream
import java.io.OutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Streams shared files into a single ZIP archive directly onto the HTTP output stream
 * without materializing a temporary ZIP file on disk.
 */
object ZipStreamWriter {
  private const val BUFFER_SIZE = 262_144

  fun streamArchive(entries: List<SharedFileEntry>, output: OutputStream) {
    val usedNames = HashSet<String>()
    val zip = ZipOutputStream(BufferedOutputStream(output, BUFFER_SIZE))
    zip.setLevel(0) // Store mode for maximum LAN throughput and minimal CPU overhead

    val buffer = ByteArray(BUFFER_SIZE)
    for (entry in entries) {
      val safeName = deduplicateName(
        PathSanitizer.sanitizeFilename(entry.name) ?: "file_${entry.id}",
        usedNames
      )
      val input = entry.openStream() ?: continue
      input.use { stream ->
        zip.putNextEntry(ZipEntry(safeName))
        while (true) {
          val read = stream.read(buffer)
          if (read == -1) break
          zip.write(buffer, 0, read)
        }
        zip.closeEntry()
      }
    }
    zip.finish()
    zip.flush()
  }

  private fun deduplicateName(name: String, used: MutableSet<String>): String {
    if (used.add(name)) return name
    val dot = name.lastIndexOf('.')
    val stem = if (dot > 0) name.substring(0, dot) else name
    val ext = if (dot > 0) name.substring(dot) else ""
    var counter = 2
    while (true) {
      val candidate = "${stem}_$counter$ext"
      if (used.add(candidate)) return candidate
      counter += 1
    }
  }
}
