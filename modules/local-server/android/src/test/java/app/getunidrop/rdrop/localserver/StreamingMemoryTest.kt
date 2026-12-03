package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Path

class StreamingMemoryTest {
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
  fun streams250MbPayloadWithinBoundedHeap(@TempDir tempDir: Path) {
    val totalBytes = 250L * 1024L * 1024L
    val emptyAssets = object : WebAssetProvider {
      override fun open(relativePath: String) = null
    }
    val engine = HttpServerEngine("dev-1", "Pixel", emptyAssets, DirectoryReceiveProvider(tempDir.toFile()), noopListener)
    val port = engine.start(0)

    try {
      engine.setSharedFiles(
        listOf(
          SharedFileEntry(
            id = "big-1",
            name = "big.bin",
            size = totalBytes,
            mimeType = "application/octet-stream",
            addedAt = 1L,
            openStream = {
              object : InputStream() {
                private var remaining = totalBytes
                override fun read(): Int = if (remaining-- > 0) 0x5A else -1
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                  if (remaining <= 0) return -1
                  val count = minOf(len.toLong(), remaining).toInt()
                  b.fill(0x5A, off, off + count)
                  remaining -= count
                  return count
                }
              }
            }
          )
        )
      )

      System.gc()
      val runtime = Runtime.getRuntime()
      val heapBefore = runtime.totalMemory() - runtime.freeMemory()

      val conn = URI("http://127.0.0.1:$port/api/v1/files/big-1/download").toURL().openConnection() as HttpURLConnection
      assertEquals(200, conn.responseCode)
      val buf = ByteArray(65_536)
      var totalRead = 0L
      conn.inputStream.use { input ->
        while (true) {
          val n = input.read(buf)
          if (n == -1) break
          totalRead += n
        }
      }

      System.gc()
      val heapAfter = runtime.totalMemory() - runtime.freeMemory()
      val deltaMb = (heapAfter - heapBefore) / (1024.0 * 1024.0)

      assertEquals(totalBytes, totalRead)
      assertTrue(deltaMb < 32.0, "Expected bounded heap delta < 32 MB, got $deltaMb MB")
    } finally {
      engine.stop()
    }
  }
}
