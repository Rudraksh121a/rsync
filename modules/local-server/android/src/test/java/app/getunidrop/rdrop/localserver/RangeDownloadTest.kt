package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Path
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class RangeDownloadTest {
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
  fun handlesFullMiddleSuffixAndInvalidRanges(@TempDir tempDir: Path) {
    val payload = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".toByteArray()
    val emptyAssets = object : WebAssetProvider {
      override fun open(relativePath: String) = null
    }
    val engine = HttpServerEngine("dev-1", "Pixel", emptyAssets, DirectoryReceiveProvider(tempDir.toFile()), noopListener)
    val port = engine.start(0)

    try {
      engine.setSharedFiles(
        listOf(
          SharedFileEntry("alpha", "alpha.txt", payload.size.toLong(), "text/plain", 1L) {
            ByteArrayInputStream(payload)
          }
        )
      )

      // Full download
      val full = URI("http://127.0.0.1:$port/api/v1/files/alpha/download").toURL().openConnection() as HttpURLConnection
      assertEquals(200, full.responseCode)
      assertArrayEquals(payload, full.inputStream.readAllBytes())

      // Middle slice
      val mid = URI("http://127.0.0.1:$port/api/v1/files/alpha/download").toURL().openConnection() as HttpURLConnection
      mid.setRequestProperty("Range", "bytes=5-10")
      assertEquals(206, mid.responseCode)
      assertEquals("bytes 5-10/26", mid.getHeaderField("Content-Range"))
      assertArrayEquals("FGHIJK".toByteArray(), mid.inputStream.readAllBytes())

      // Suffix range
      val suffix = URI("http://127.0.0.1:$port/api/v1/files/alpha/download").toURL().openConnection() as HttpURLConnection
      suffix.setRequestProperty("Range", "bytes=-4")
      assertEquals(206, suffix.responseCode)
      assertArrayEquals("WXYZ".toByteArray(), suffix.inputStream.readAllBytes())

      // Invalid range -> 416
      val invalid = URI("http://127.0.0.1:$port/api/v1/files/alpha/download").toURL().openConnection() as HttpURLConnection
      invalid.setRequestProperty("Range", "bytes=999-1000")
      assertEquals(416, invalid.responseCode)
    } finally {
      engine.stop()
    }
  }

  @Test
  fun inlinePreviewAndContinuationRangesDoNotEmitRepeatedTransferEvents(@TempDir tempDir: Path) {
    val payload = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".toByteArray()
    val emptyAssets = object : WebAssetProvider {
      override fun open(relativePath: String) = null
    }
    val events = CopyOnWriteArrayList<String>()
    val completedLatch = CountDownLatch(1)
    val trackingListener = object : ServerEngineListener {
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
      ) {
        events.add("progress:$transferId")
      }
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
        events.add("state:$transferId:$status")
        if (status == "completed") {
          completedLatch.countDown()
        }
      }
    }
    val engine = HttpServerEngine("dev-1", "Pixel", emptyAssets, DirectoryReceiveProvider(tempDir.toFile()), trackingListener)
    val port = engine.start(0)

    try {
      engine.setSharedFiles(
        listOf(
          SharedFileEntry("vid", "clip.mp4", payload.size.toLong(), "video/mp4", 1L) {
            ByteArrayInputStream(payload)
          }
        )
      )

      // Inline video range requests (simulating <video> playback buffering/seeking)
      val inline0 = URI("http://127.0.0.1:$port/api/v1/files/vid/download?inline=1").toURL().openConnection() as HttpURLConnection
      inline0.setRequestProperty("Range", "bytes=0-9")
      assertEquals(206, inline0.responseCode)
      inline0.inputStream.readAllBytes()

      val inline1 = URI("http://127.0.0.1:$port/api/v1/files/vid/download?inline=1").toURL().openConnection() as HttpURLConnection
      inline1.setRequestProperty("Range", "bytes=10-19")
      assertEquals(206, inline1.responseCode)
      inline1.inputStream.readAllBytes()

      assertEquals(0, events.size)

      // Continuation range on attachment download (start > 0) also does not spawn duplicate cards
      val part2 = URI("http://127.0.0.1:$port/api/v1/files/vid/download").toURL().openConnection() as HttpURLConnection
      part2.setRequestProperty("Range", "bytes=10-19")
      assertEquals(206, part2.responseCode)
      part2.inputStream.readAllBytes()
      assertEquals(0, events.size)

      // Initial download (start == 0, not inline) emits one completed state
      val full = URI("http://127.0.0.1:$port/api/v1/files/vid/download").toURL().openConnection() as HttpURLConnection
      assertEquals(200, full.responseCode)
      full.inputStream.readAllBytes()
      assertTrue(completedLatch.await(2, TimeUnit.SECONDS))
      assertEquals(1, events.count { it.startsWith("state:") })
      assertTrue(events.any { it.endsWith(":completed") })
    } finally {
      engine.stop()
    }
  }
}
