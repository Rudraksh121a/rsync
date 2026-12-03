package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Path
import java.util.zip.ZipInputStream

class ZipStreamFolderTest {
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
  fun streamsMultipleSharedFilesAsOnTheFlyZipArchive(@TempDir tempDir: Path) {
    val emptyAssets = object : WebAssetProvider {
      override fun open(relativePath: String) = null
    }
    val engine = HttpServerEngine("dev-1", "Pixel", emptyAssets, DirectoryReceiveProvider(tempDir.toFile()), noopListener)
    val port = engine.start(0)

    try {
      val aBytes = "Alpha file content".toByteArray()
      val bBytes = "Beta file content".toByteArray()
      engine.setSharedFiles(
        listOf(
          SharedFileEntry("1", "a.txt", aBytes.size.toLong(), "text/plain", 1L) {
            ByteArrayInputStream(aBytes)
          },
          SharedFileEntry("2", "b.txt", bBytes.size.toLong(), "text/plain", 2L) {
            ByteArrayInputStream(bBytes)
          }
        )
      )

      val conn = URI("http://127.0.0.1:$port/api/v1/files/archive").toURL().openConnection() as HttpURLConnection
      assertEquals(200, conn.responseCode)
      assertEquals("application/zip", conn.getHeaderField("Content-Type"))

      val extracted = mutableMapOf<String, ByteArray>()
      ZipInputStream(conn.inputStream).use { zis ->
        while (true) {
          val entry = zis.nextEntry ?: break
          extracted[entry.name] = zis.readAllBytes()
          zis.closeEntry()
        }
      }

      assertArrayEquals(aBytes, extracted["a.txt"])
      assertArrayEquals(bBytes, extracted["b.txt"])
    } finally {
      engine.stop()
    }
  }
}
