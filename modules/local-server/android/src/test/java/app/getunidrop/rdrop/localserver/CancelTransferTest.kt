package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Path

class CancelTransferTest {
  @Test
  fun cleansUpStagingFileWhenUploadIsCancelled(@TempDir tempDir: Path) {
    val observedStates = mutableListOf<String>()
    val listener = object : ServerEngineListener {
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
      ) {
        observedStates.add(status)
      }
    }

    val emptyAssets = object : WebAssetProvider {
      override fun open(relativePath: String) = null
    }
    val engine = HttpServerEngine("dev-1", "Pixel", emptyAssets, DirectoryReceiveProvider(tempDir.toFile()), listener)
    val port = engine.start(0)

    try {
      engine.cancelTransfer("tx-abort")
      val payload = ByteArray(1024) { 1 }
      val conn = URI("http://127.0.0.1:$port/api/v1/transfers/tx-abort/upload").toURL().openConnection() as HttpURLConnection
      conn.requestMethod = "PUT"
      conn.doOutput = true
      conn.setRequestProperty("Content-Length", payload.size.toString())
      conn.setRequestProperty("X-File-Name", "aborted.bin")
      conn.outputStream.use { it.write(payload) }

      assertEquals(499, conn.responseCode)
      assertTrue(observedStates.contains("cancelled"))
      val files = File(tempDir.toUri()).listFiles().orEmpty()
      assertEquals(0, files.size, "Expected zero leftover partial/final files after cancel")
    } finally {
      engine.stop()
    }
  }
}
