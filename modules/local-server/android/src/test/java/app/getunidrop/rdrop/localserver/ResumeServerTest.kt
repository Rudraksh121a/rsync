package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.net.HttpURLConnection
import java.net.Socket
import java.net.URI
import java.nio.file.Path

class ResumeServerTest {
  private val noopListener = object : ServerEngineListener {
    override fun onClientCountChanged(count: Int) {}
    override fun onTextReceived(item: StoredTextItem) {}
    override fun onTransferProgress(
      transferId: String,
      fileName: String,
      direction: String,
      bytesTransferred: Long,
      totalBytes: Long,
      speedBps: Long,
      status: String,
      peerName: String
    ) {}
    override fun onTransferState(
      transferId: String,
      fileName: String,
      direction: String,
      totalBytes: Long,
      status: String,
      peerName: String,
      localUri: String?,
      error: String?
    ) {}
  }

  @Test
  fun resumesInterruptedUploadFromCommittedStagingOffset(@TempDir tempDir: Path) {
    val emptyAssets = object : WebAssetProvider {
      override fun open(relativePath: String) = null
    }
    val engine = HttpServerEngine("dev-1", "Pixel", emptyAssets, DirectoryReceiveProvider(tempDir.toFile()), noopListener)
    val port = engine.start(0)

    try {
      val full = ByteArray(100_000) { (it % 239).toByte() }

      // 1. Seed a partial upload that drops after writing 40,000 bytes
      val firstInit = postJson(
        "http://127.0.0.1:$port/api/v1/transfers/init",
        """{"files":[{"clientId":"c1","name":"movie.bin","relativePath":"videos/movie.bin","size":${full.size}}]}"""
      )
      val firstId = Regex("\"transferId\":\"([^\"]+)\"").find(firstInit)!!.groupValues[1]

      Socket("127.0.0.1", port).use { rawSocket ->
        val out = rawSocket.getOutputStream()
        val reqHead = "PUT /api/v1/transfers/$firstId/upload HTTP/1.1\r\n" +
          "Host: 127.0.0.1:$port\r\n" +
          "Content-Length: ${full.size}\r\n\r\n"
        out.write(reqHead.toByteArray(Charsets.US_ASCII))
        out.write(full, 0, 40_000)
        out.flush()
      }

      Thread.sleep(100)

      // 2. Re-init -> server reports offset 40,000
      val secondInit = postJson(
        "http://127.0.0.1:$port/api/v1/transfers/init",
        """{"files":[{"clientId":"c1","name":"movie.bin","relativePath":"videos/movie.bin","size":${full.size}}]}"""
      )
      val secondId = Regex("\"transferId\":\"([^\"]+)\"").find(secondInit)!!.groupValues[1]
      val offset = Regex("\"offset\":(\\d+)").find(secondInit)!!.groupValues[1].toInt()
      assertEquals(40_000, offset)

      // 3. Upload remaining 60,000 bytes from offset
      val resumeConn = URI("http://127.0.0.1:$port/api/v1/transfers/$secondId/upload").toURL().openConnection() as HttpURLConnection
      resumeConn.requestMethod = "PUT"
      resumeConn.doOutput = true
      val remaining = full.size - offset
      resumeConn.setRequestProperty("Content-Length", remaining.toString())
      resumeConn.setRequestProperty("X-Transfer-Offset", offset.toString())
      resumeConn.outputStream.use { it.write(full, offset, remaining) }
      assertEquals(200, resumeConn.responseCode)

      val saved = File(tempDir.toFile(), "videos/movie.bin")
      assertTrue(saved.exists())
      assertArrayEquals(full, saved.readBytes())
    } finally {
      engine.stop()
    }
  }

  private fun postJson(url: String, json: String): String {
    val conn = URI(url).toURL().openConnection() as HttpURLConnection
    conn.requestMethod = "POST"
    conn.doOutput = true
    conn.setRequestProperty("Content-Type", "application/json")
    val bytes = json.toByteArray()
    conn.setRequestProperty("Content-Length", bytes.size.toString())
    conn.outputStream.use { it.write(bytes) }
    return conn.inputStream.bufferedReader().readText()
  }
}
