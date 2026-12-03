package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Path

class AuthFilterTest {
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
  fun enforcesAuth401Lockout429AndReceiverApproval403(@TempDir tempDir: Path) {
    val emptyAssets = object : WebAssetProvider {
      override fun open(relativePath: String) = null
    }
    val auth = AuthManager(customPin = "123456", customSecret = "sec-xyz")
    val engine = HttpServerEngine("dev-1", "Pixel", emptyAssets, DirectoryReceiveProvider(tempDir.toFile()), noopListener)
    val port = engine.start(0, requirePin = true, requireApproval = true, customAuthManager = auth)

    try {
      // Unauthenticated protected endpoints -> 401
      val filesConn = URI("http://127.0.0.1:$port/api/v1/files").toURL().openConnection() as HttpURLConnection
      assertEquals(401, filesConn.responseCode)

      val textConn = URI("http://127.0.0.1:$port/api/v1/text").toURL().openConnection() as HttpURLConnection
      assertEquals(401, textConn.responseCode)

      // 5 bad PIN attempts -> 401 x4 then 429
      for (i in 0 until 5) {
        val (status, _) = postJson("http://127.0.0.1:$port/api/v1/auth/pair", """{"pin":"000000"}""", null)
        assertEquals(if (i == 4) 429 else 401, status)
      }

      // QR secret pairing succeeds -> 200
      val (pairStatus, pairBody) = postJson("http://127.0.0.1:$port/api/v1/auth/pair", """{"secret":"sec-xyz"}""", null)
      assertEquals(200, pairStatus)
      val token = Regex("\"token\":\"([^\"]+)\"").find(pairBody)!!.groupValues[1]
      assertTrue(token.isNotEmpty())

      // Authenticated /api/v1/files -> 200
      val authedFiles = URI("http://127.0.0.1:$port/api/v1/files").toURL().openConnection() as HttpURLConnection
      authedFiles.setRequestProperty("Authorization", "Bearer $token")
      assertEquals(200, authedFiles.responseCode)

      // Init upload while approvalRequired -> pending_approval, upload blocked with 403
      val (initStatus, initBody) = postJson(
        "http://127.0.0.1:$port/api/v1/transfers/init",
        """{"files":[{"clientId":"c1","name":"doc.txt","size":5}]}""",
        token
      )
      assertEquals(200, initStatus)
      val batchId = Regex("\"batchId\":\"([^\"]+)\"").find(initBody)!!.groupValues[1]
      val txId = Regex("\"transferId\":\"([^\"]+)\"").find(initBody)!!.groupValues[1]

      val blockedUpload = putBytes("http://127.0.0.1:$port/api/v1/transfers/$txId/upload", "hello".toByteArray(), token)
      assertEquals(403, blockedUpload)

      // Approve batch -> upload succeeds with 200
      engine.approveBatch(batchId)
      val approvedUpload = putBytes("http://127.0.0.1:$port/api/v1/transfers/$txId/upload", "hello".toByteArray(), token)
      assertEquals(200, approvedUpload)

      // Grant trust to 127.0.0.1 -> bypasses BOTH 401 PIN auth AND 403 approval prompt
      engine.setTrustedIp("127.0.0.1", true)
      val untokenedFiles = URI("http://127.0.0.1:$port/api/v1/files").toURL().openConnection() as HttpURLConnection
      assertEquals(200, untokenedFiles.responseCode)

      val (trustedInitStatus, trustedInitBody) = postJson(
        "http://127.0.0.1:$port/api/v1/transfers/init",
        """{"files":[{"clientId":"c2","name":"trusted.txt","size":5}]}""",
        null
      )
      assertEquals(200, trustedInitStatus)
      assertTrue(trustedInitBody.contains("\"status\":\"approved\""))

      // Revoking trust restores 401 enforcement
      engine.setTrustedIp("127.0.0.1", false)
      val revokedFiles = URI("http://127.0.0.1:$port/api/v1/files").toURL().openConnection() as HttpURLConnection
      assertEquals(401, revokedFiles.responseCode)
    } finally {
      engine.stop()
    }
  }

  private fun postJson(url: String, json: String, token: String?): Pair<Int, String> {
    val conn = URI(url).toURL().openConnection() as HttpURLConnection
    conn.requestMethod = "POST"
    conn.doOutput = true
    conn.setRequestProperty("Content-Type", "application/json")
    if (token != null) conn.setRequestProperty("Authorization", "Bearer $token")
    val bytes = json.toByteArray()
    conn.setRequestProperty("Content-Length", bytes.size.toString())
    conn.outputStream.use { it.write(bytes) }
    val code = conn.responseCode
    val body = (if (code < 400) conn.inputStream else conn.errorStream)?.bufferedReader()?.readText().orEmpty()
    return code to body
  }

  private fun putBytes(url: String, payload: ByteArray, token: String): Int {
    val conn = URI(url).toURL().openConnection() as HttpURLConnection
    conn.requestMethod = "PUT"
    conn.doOutput = true
    conn.setRequestProperty("Authorization", "Bearer $token")
    conn.setRequestProperty("Content-Length", payload.size.toString())
    conn.outputStream.use { it.write(payload) }
    return conn.responseCode
  }
}
