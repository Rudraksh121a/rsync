package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayInputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Path

class HttpServerEngineTest {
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
  fun servesInfoFilesRangeDownloadTextAndStreamingUpload(@TempDir tempDir: Path) {
    val webProvider = object : WebAssetProvider {
      override fun open(relativePath: String) =
        if (relativePath == "index.html") {
          ByteArrayInputStream("<html><body>RDrop</body></html>".toByteArray()) to "text/html"
        } else {
          null
        }
    }

    val engine = HttpServerEngine(
      deviceId = "test-dev",
      deviceName = "Pixel Test",
      assetProvider = webProvider,
      receiveProvider = DirectoryReceiveProvider(tempDir.toFile()),
      listener = noopListener
    )

    val port = engine.start(0)
    try {
      val sampleBytes = "0123456789ABCDEF".toByteArray()
      engine.setSharedFiles(
        listOf(
          SharedFileEntry(
            id = "f1",
            name = "sample.txt",
            size = sampleBytes.size.toLong(),
            mimeType = "text/plain",
            addedAt = 1000L,
            openStream = { ByteArrayInputStream(sampleBytes) }
          )
        )
      )

      // 1. Info endpoint
      val infoConn = URI("http://127.0.0.1:$port/api/v1/info").toURL().openConnection() as HttpURLConnection
      assertEquals(200, infoConn.responseCode)
      val infoBody = infoConn.inputStream.bufferedReader().readText()
      assertTrue(infoBody.contains("\"protocol\":\"rdrop\""))

      // 1b. Missing JS asset must return 404, never HTML fallback
      val missingJs = URI("http://127.0.0.1:$port/_expo/static/js/web/missing.js").toURL().openConnection() as HttpURLConnection
      assertEquals(404, missingJs.responseCode)

      // 2. Partial Range download
      val dlConn = URI("http://127.0.0.1:$port/api/v1/files/f1/download").toURL().openConnection() as HttpURLConnection
      dlConn.setRequestProperty("Range", "bytes=4-9")
      assertEquals(206, dlConn.responseCode)
      assertArrayEquals("456789".toByteArray(), dlConn.inputStream.readAllBytes())

      // 3. Streaming Upload
      val payload = ByteArray(200_000) { (it % 251).toByte() }
      val upConn = URI("http://127.0.0.1:$port/api/v1/transfers/tx1/upload").toURL().openConnection() as HttpURLConnection
      upConn.requestMethod = "PUT"
      upConn.doOutput = true
      upConn.setRequestProperty("Content-Length", payload.size.toString())
      upConn.setRequestProperty("X-File-Name", "../escape/received.bin")
      upConn.setFixedLengthStreamingMode(payload.size)
      upConn.outputStream.use { it.write(payload) }
      assertEquals(200, upConn.responseCode)

      val saved = File(tempDir.toFile(), "received.bin")
      assertTrue(saved.exists())
      assertArrayEquals(payload, saved.readBytes())
    } finally {
      engine.stop()
    }
  }

  @Test
  fun clearsSessionContentAndRotatesSessionIdOnStopAndRestart(@TempDir tempDir: Path) {
    val emptyAssets = object : WebAssetProvider {
      override fun open(relativePath: String) = null
    }
    val engine = HttpServerEngine(
      deviceId = "test-dev",
      deviceName = "Pixel Test",
      assetProvider = emptyAssets,
      receiveProvider = DirectoryReceiveProvider(tempDir.toFile()),
      listener = noopListener
    )

    val port1 = engine.start(0)
    val firstSessionId = engine.sessionId
    engine.addLocalText("secret message", "text", "Android")
    engine.setSharedFiles(
      listOf(
        SharedFileEntry(
          id = "f1",
          name = "doc.txt",
          size = 4,
          mimeType = "text/plain",
          addedAt = 1000L,
          openStream = { ByteArrayInputStream("test".toByteArray()) }
        )
      )
    )

    val infoConn1 = URI("http://127.0.0.1:$port1/api/v1/info").toURL().openConnection() as HttpURLConnection
    val infoBody1 = infoConn1.inputStream.bufferedReader().readText()
    assertTrue(infoBody1.contains("\"sessionId\":\"$firstSessionId\""))

    engine.stop()

    // Restarting starts a fresh session with empty files/texts and a new sessionId
    val port2 = engine.start(0)
    try {
      val secondSessionId = engine.sessionId
      assertTrue(secondSessionId.isNotEmpty() && secondSessionId != firstSessionId)

      val filesBody = URI("http://127.0.0.1:$port2/api/v1/files").toURL().openConnection()
        .let { (it as HttpURLConnection).inputStream.bufferedReader().readText() }
      assertEquals("""{"items":[]}""", filesBody)

      val textsBody = URI("http://127.0.0.1:$port2/api/v1/text").toURL().openConnection()
        .let { (it as HttpURLConnection).inputStream.bufferedReader().readText() }
      assertEquals("""{"messages":[]}""", textsBody)
    } finally {
      engine.stop()
    }
  }

  @Test
  fun prioritizesWifiAndHotspotOverWifiDirectAndNormalizesOriginPort() {
    assertEquals("hotspot", NetworkAddressResolver.classifyInterface("softap0"))
    assertEquals("wifi", NetworkAddressResolver.classifyInterface("wlan0"))
    assertEquals("wifi-direct", NetworkAddressResolver.classifyInterface("p2p-wlan0-0"))

    val auth = AuthManager()
    assertTrue(auth.isAllowedOrigin("http://192.168.1.42:80", "192.168.1.42"))
    assertTrue(auth.isAllowedOrigin("http://192.168.1.42:8080", "192.168.1.42:8080"))
  }
}
