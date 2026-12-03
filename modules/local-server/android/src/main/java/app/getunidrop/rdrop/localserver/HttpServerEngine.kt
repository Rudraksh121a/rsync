package app.getunidrop.rdrop.localserver

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.EOFException
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.io.PushbackInputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

data class SharedFileEntry(
  val id: String,
  val name: String,
  val size: Long,
  val mimeType: String,
  val addedAt: Long,
  val openStream: () -> InputStream?
)

data class StoredTextItem(
  val id: String,
  val content: String,
  val kind: String,
  val sender: String,
  val createdAt: Long
)

interface WebAssetProvider {
  fun open(relativePath: String): Pair<InputStream, String>?
}

interface ReceiveFileSink {
  val uri: String
  val outputStream: OutputStream
  fun commit()
  fun abort()
}

interface ReceiveTargetProvider {
  fun createSink(safeFileName: String, mimeType: String): ReceiveFileSink
  fun getResumeOffset(fingerprint: String): Long = 0L
  fun createResumableSink(
    fingerprint: String,
    safePath: String,
    mimeType: String,
    appendFromOffset: Long
  ): ReceiveFileSink = createSink(PathSanitizer.sanitizeFilename(safePath) ?: "upload.bin", mimeType)
}

data class ConnectedClientSnapshot(
  val ip: String,
  val label: String,
  val lastSeenAt: Long,
  val trusted: Boolean,
  val activeWs: Boolean
)

interface ServerEngineListener {
  fun onClientCountChanged(count: Int)
  fun onClientsUpdated(clients: List<ConnectedClientSnapshot>) {}
  fun onTextReceived(item: StoredTextItem)
  fun onTransferProgress(
    transferId: String,
    fileName: String,
    direction: String,
    bytesTransferred: Long,
    totalBytes: Long,
    speedBps: Long,
    status: String,
    peerName: String
  )
  fun onTransferState(
    transferId: String,
    fileName: String,
    direction: String,
    totalBytes: Long,
    status: String,
    peerName: String,
    localUri: String?,
    error: String?
  )
  fun onApprovalRequired(
    batchId: String,
    peerName: String,
    files: List<Pair<String, Long>>
  ) {}
}

class DirectoryReceiveProvider(private val baseDir: File) : ReceiveTargetProvider {
  private fun resolveFinalTarget(safePath: String): File {
    val cleanRel = PathSanitizer.sanitizeRelativePath(safePath)
      ?: PathSanitizer.sanitizeFilename(safePath)
      ?: "upload_${System.currentTimeMillis()}.bin"
    var candidate = File(baseDir, cleanRel)
    candidate.parentFile?.mkdirs()
    if (candidate.exists()) {
      val name = candidate.name
      val dot = name.lastIndexOf('.')
      val stem = if (dot > 0) name.substring(0, dot) else name
      val ext = if (dot > 0) name.substring(dot) else ""
      candidate = File(candidate.parentFile, "${stem}_${System.currentTimeMillis()}$ext")
    }
    return candidate
  }

  private fun stagingFileFor(fingerprint: String): File {
    val safeKey = fingerprint.replace(Regex("[^A-Za-z0-9._-]"), "_").take(80)
    return File(baseDir, ".resume_$safeKey.part")
  }

  override fun getResumeOffset(fingerprint: String): Long {
    val file = stagingFileFor(fingerprint)
    return if (file.exists() && file.isFile) file.length() else 0L
  }

  override fun createSink(safeFileName: String, mimeType: String): ReceiveFileSink {
    if (!baseDir.exists()) {
      baseDir.mkdirs()
    }
    val candidate = resolveFinalTarget(safeFileName)
    val tempFile = File(baseDir, ".part_${UUID.randomUUID()}_${candidate.name}")
    val stream = FileOutputStream(tempFile)
    return buildFileSink(tempFile, candidate, stream)
  }

  override fun createResumableSink(
    fingerprint: String,
    safePath: String,
    mimeType: String,
    appendFromOffset: Long
  ): ReceiveFileSink {
    if (!baseDir.exists()) {
      baseDir.mkdirs()
    }
    val candidate = resolveFinalTarget(safePath)
    val staging = stagingFileFor(fingerprint)
    val append = appendFromOffset > 0L && staging.exists() && staging.length() == appendFromOffset
    val stream = FileOutputStream(staging, append)
    return buildFileSink(staging, candidate, stream)
  }

  private fun buildFileSink(tempFile: File, candidate: File, stream: FileOutputStream): ReceiveFileSink {
    val buffered = BufferedOutputStream(stream, HttpServerEngine.STREAM_BUFFER_SIZE)
    return object : ReceiveFileSink {
      override val uri: String = candidate.toURI().toString()
      override val outputStream: OutputStream = buffered

      override fun commit() {
        buffered.flush()
        buffered.close()
        if (!tempFile.renameTo(candidate)) {
          tempFile.copyTo(candidate, overwrite = true)
          tempFile.delete()
        }
      }

      override fun abort() {
        try {
          buffered.close()
        } catch (_: Exception) {
        }
        tempFile.delete()
      }
    }
  }
}

class HttpServerEngine(
  private val deviceId: String,
  private val deviceName: String,
  private val assetProvider: WebAssetProvider,
  private val receiveProvider: ReceiveTargetProvider,
  private val listener: ServerEngineListener
) {
  companion object {
    const val STREAM_BUFFER_SIZE = 1_048_576
    private const val PROGRESS_INTERVAL_MS = 150L
  }

  private val running = AtomicBoolean(false)
  private var serverSocket: ServerSocket? = null
  private var acceptThread: Thread? = null
  private var executor: ExecutorService? = null

  private data class PendingUploadMeta(
    val batchId: String,
    val safePath: String,
    val size: Long,
    val fingerprint: String,
    val expectedOffset: Long
  )

  private data class ClientRecord(
    val ip: String,
    var label: String,
    var lastSeenAt: Long,
    var activeWs: Boolean
  )

  private val sharedFiles = CopyOnWriteArrayList<SharedFileEntry>()
  private val textItems = CopyOnWriteArrayList<StoredTextItem>()
  private val cancelledTransfers = ConcurrentHashMap.newKeySet<String>()
  private val pendingTransfers = ConcurrentHashMap<String, PendingUploadMeta>()
  private val batchStatuses = ConcurrentHashMap<String, String>()
  private val clientsByIp = ConcurrentHashMap<String, ClientRecord>()
  private val textCounter = AtomicInteger(1)

  var authRequired: Boolean = false
    private set
  var approvalRequired: Boolean = false
    private set
  var authManager: AuthManager = AuthManager()
    private set

  private val wsHub = WebSocketHub(
    onClientCountChanged = { count -> listener.onClientCountChanged(count) },
    onClientMessage = { raw -> handleIncomingWsMessage(raw) }
  )

  var boundPort: Int = 0
    private set
  @Volatile
  var sessionId: String = UUID.randomUUID().toString()
    private set

  fun start(
    requestedPort: Int,
    requirePin: Boolean = false,
    requireApproval: Boolean = false,
    customAuthManager: AuthManager? = null
  ): Int {
    if (running.get()) return boundPort

    sessionId = UUID.randomUUID().toString()
    authRequired = requirePin
    approvalRequired = requireApproval
    authManager = customAuthManager ?: AuthManager()

    val socket = bindWithFallback(requestedPort)
    serverSocket = socket
    boundPort = socket.localPort
    running.set(true)
    executor = Executors.newCachedThreadPool()

    acceptThread = Thread {
      while (running.get()) {
        try {
          val client = socket.accept()
          executor?.submit { handleClient(client) }
        } catch (_: Exception) {
          if (!running.get()) break
        }
      }
    }.apply {
      name = "rdrop-http-accept"
      isDaemon = true
      start()
    }
    return boundPort
  }

  fun stop() {
    if (!running.getAndSet(false)) return
    wsHub.broadcast("""{"type":"session.closed","sessionId":"${escapeJson(sessionId)}"}""")
    wsHub.closeAll()
    sharedFiles.clear()
    textItems.clear()
    clientsByIp.clear()
    pendingTransfers.clear()
    cancelledTransfers.clear()
    batchStatuses.clear()
    try {
      serverSocket?.close()
    } catch (_: Exception) {
    }
    serverSocket = null
    acceptThread?.interrupt()
    try {
      acceptThread?.join(500)
    } catch (_: InterruptedException) {
    }
    acceptThread = null
    executor?.shutdownNow()
    executor = null
    boundPort = 0
  }

  fun setSharedFiles(entries: List<SharedFileEntry>) {
    sharedFiles.clear()
    sharedFiles.addAll(entries)
    wsHub.broadcast("""{"type":"files.updated","items":${serializeFilesJson()}}""")
  }

  fun addLocalText(content: String, kind: String, sender: String): StoredTextItem {
    val item = StoredTextItem(
      id = "txt-${textCounter.getAndIncrement()}",
      content = content,
      kind = kind,
      sender = sender,
      createdAt = System.currentTimeMillis()
    )
    textItems.add(0, item)
    wsHub.broadcast("""{"type":"text.received","item":${serializeTextJson(item)}}""")
    return item
  }

  fun cancelTransfer(transferId: String) {
    cancelledTransfers.add(transferId)
  }

  fun approveBatch(batchId: String) {
    batchStatuses[batchId] = "approved"
    wsHub.broadcast("""{"type":"pairing.approved","batchId":"${escapeJson(batchId)}"}""")
  }

  fun rejectBatch(batchId: String) {
    batchStatuses[batchId] = "rejected"
    wsHub.broadcast("""{"type":"pairing.rejected","batchId":"${escapeJson(batchId)}"}""")
  }

  fun setTrustedIp(ip: String, trusted: Boolean): List<ConnectedClientSnapshot> {
    if (trusted) {
      authManager.trustIp(ip)
    } else {
      authManager.revokeIp(ip)
    }
    clientsByIp.putIfAbsent(
      ip,
      ClientRecord(ip = ip, label = "Network Device", lastSeenAt = System.currentTimeMillis(), activeWs = false)
    )
    val list = getConnectedClients()
    listener.onClientsUpdated(list)
    return list
  }

  fun getConnectedClients(): List<ConnectedClientSnapshot> {
    return clientsByIp.values
      .map {
        ConnectedClientSnapshot(
          ip = it.ip,
          label = it.label,
          lastSeenAt = it.lastSeenAt,
          trusted = authManager.isTrusted(it.ip),
          activeWs = it.activeWs
        )
      }
      .sortedByDescending { it.lastSeenAt }
  }

  private fun bindWithFallback(requestedPort: Int): ServerSocket {
    val candidates = listOf(requestedPort, requestedPort + 1, requestedPort + 2, 0)
    for (candidate in candidates) {
      try {
        val sock = ServerSocket()
        sock.reuseAddress = true
        sock.receiveBufferSize = STREAM_BUFFER_SIZE
        sock.bind(InetSocketAddress("0.0.0.0", candidate))
        return sock
      } catch (_: Exception) {
      }
    }
    throw IllegalStateException("Unable to bind HTTP server socket")
  }

  private fun handleClient(socket: Socket) {
    try {
      socket.soTimeout = 30_000
      socket.tcpNoDelay = true
      socket.sendBufferSize = STREAM_BUFFER_SIZE
      socket.receiveBufferSize = STREAM_BUFFER_SIZE
      val input = BufferedInputStream(socket.getInputStream(), 16_384)
      val output = socket.getOutputStream()

      val requestLine = readLineAscii(input) ?: return
      val parts = requestLine.split(' ')
      if (parts.size < 2) {
        writeJsonError(output, 400, "Malformed HTTP request")
        return
      }

      val method = parts[0].uppercase()
      val rawTarget = parts[1]
      val pathOnly = rawTarget.substringBefore('?')
      val queryString = rawTarget.substringAfter('?', "")

      val headers = mutableMapOf<String, String>()
      while (true) {
        val line = readLineAscii(input) ?: break
        if (line.isEmpty()) break
        val idx = line.indexOf(':')
        if (idx > 0) {
          val key = line.substring(0, idx).trim().lowercase()
          val value = line.substring(idx + 1).trim()
          headers[key] = value
        }
      }

      val clientIp = socket.inetAddress?.hostAddress ?: "unknown"
      recordClientActivity(clientIp, headers["user-agent"], isWs = false)

      if (!authManager.isAllowedOrigin(headers["origin"], headers["host"])) {
        writeJsonError(output, 403, "Forbidden cross-origin request")
        return
      }

      if (pathOnly == "/ws/v1" && headers["upgrade"]?.equals("websocket", ignoreCase = true) == true) {
        if (authRequired && !isRequestAuthorized(clientIp, headers, queryString)) {
          writeJsonError(output, 401, "Unauthorized WebSocket upgrade")
          return
        }
        val wsKey = headers["sec-websocket-key"]
        if (wsKey.isNullOrBlank()) {
          writeJsonError(output, 400, "Missing Sec-WebSocket-Key")
          return
        }
        socket.soTimeout = 0
        recordClientActivity(clientIp, headers["user-agent"], isWs = true)
        val hello = """{"type":"server.hello","sessionId":"${escapeJson(sessionId)}","deviceName":"${escapeJson(deviceName)}","protocolVersion":1}"""
        try {
          wsHub.handleUpgrade(socket, input, output, wsKey, hello)
        } finally {
          clientsByIp[clientIp]?.let {
            it.activeWs = false
            it.lastSeenAt = System.currentTimeMillis()
            listener.onClientsUpdated(getConnectedClients())
          }
        }
        return
      }

      val isProtectedApi = pathOnly.startsWith("/api/v1/files") ||
        pathOnly.startsWith("/api/v1/transfers") ||
        pathOnly == "/api/v1/text"

      if (method != "OPTIONS" && authRequired && isProtectedApi && !isRequestAuthorized(clientIp, headers, queryString)) {
        writeJsonError(output, 401, "Unauthorized: pairing required")
        return
      }

      if (headers["expect"]?.equals("100-continue", ignoreCase = true) == true) {
        output.write("HTTP/1.1 100 Continue\r\n\r\n".toByteArray(Charsets.US_ASCII))
        output.flush()
      }

      when {
        method == "OPTIONS" -> writeEmpty(output, 204)
        method == "GET" && pathOnly == "/api/v1/info" -> handleInfo(clientIp, output)
        method == "POST" && pathOnly == "/api/v1/auth/pair" -> {
          handlePair(input, headers, clientIp, output)
        }
        method == "GET" && pathOnly == "/api/v1/files" -> handleListFiles(output)
        method == "GET" && pathOnly == "/api/v1/files/archive" -> handleDownloadArchive(output)
        method == "GET" && pathOnly.startsWith("/api/v1/files/") && pathOnly.endsWith("/download") -> {
          val encodedId = pathOnly.removePrefix("/api/v1/files/").removeSuffix("/download")
          val fileId = URLDecoder.decode(encodedId, "UTF-8")
          val inline = queryString.split('&').any { it == "inline=1" || it == "inline=true" }
          handleDownload(fileId, headers["range"], inline, output)
        }
        method == "POST" && pathOnly == "/api/v1/transfers/init" -> handleTransferInit(clientIp, input, headers, output)
        method == "GET" && pathOnly.startsWith("/api/v1/transfers/batches/") -> {
          val encodedId = pathOnly.removePrefix("/api/v1/transfers/batches/")
          val batchId = URLDecoder.decode(encodedId, "UTF-8")
          val status = batchStatuses[batchId]
          if (status == null) {
            writeJsonError(output, 404, "Batch not found")
          } else {
            writeJson(output, 200, """{"batchId":"${escapeJson(batchId)}","status":"$status"}""")
          }
        }
        (method == "PUT" || method == "POST") && pathOnly.startsWith("/api/v1/transfers/") && pathOnly.endsWith("/upload") -> {
          val encodedId = pathOnly.removePrefix("/api/v1/transfers/").removeSuffix("/upload")
          val transferId = URLDecoder.decode(encodedId, "UTF-8")
          handleUpload(transferId, headers, input, output)
        }
        method == "POST" && pathOnly.startsWith("/api/v1/transfers/") && pathOnly.endsWith("/cancel") -> {
          val encodedId = pathOnly.removePrefix("/api/v1/transfers/").removeSuffix("/cancel")
          val transferId = URLDecoder.decode(encodedId, "UTF-8")
          cancelledTransfers.add(transferId)
          writeJson(output, 200, """{"transferId":"${escapeJson(transferId)}","status":"cancelled"}""")
        }
        method == "GET" && pathOnly == "/api/v1/text" -> {
          val listJson = textItems.joinToString(",") { serializeTextJson(it) }
          writeJson(output, 200, """{"messages":[$listJson]}""")
        }
        method == "POST" && pathOnly == "/api/v1/text" -> handlePostText(input, headers, output)
        method == "GET" -> handleStaticAsset(pathOnly, output)
        else -> writeJsonError(output, 404, "Not Found")
      }
    } catch (_: Exception) {
    } finally {
      try {
        socket.close()
      } catch (_: Exception) {
      }
    }
  }

  private fun handleInfo(clientIp: String, output: OutputStream) {
    val needsAuth = authRequired && !authManager.isTrusted(clientIp)
    val json = """{"protocol":"rdrop","version":1,"deviceId":"${escapeJson(deviceId)}","sessionId":"${escapeJson(sessionId)}","deviceName":"${escapeJson(deviceName)}","platform":"android","port":$boundPort,"authRequired":$needsAuth,"capabilities":["stream","range","text","resume","archive","auth","approval"]}"""
    writeJson(output, 200, json)
  }

  private fun handlePair(
    input: InputStream,
    headers: Map<String, String>,
    clientIp: String,
    output: OutputStream
  ) {
    val len = headers["content-length"]?.toIntOrNull() ?: 0
    val body = readBodyLimited(input, len, 4096)
    val secret = extractJsonString(body, "secret")
    val pin = extractJsonString(body, "pin")
    val result = if (!secret.isNullOrBlank()) {
      authManager.pairWithSecret(secret)
    } else {
      authManager.pairWithPin(pin.orEmpty(), clientIp)
    }
    if (!result.ok) {
      writeJson(output, result.status, """{"error":"${escapeJson(result.error ?: "Pairing failed")}"}""")
      return
    }
    writeJson(output, 200, """{"token":"${result.token}","expiresAt":${result.expiresAt}}""")
  }

  private fun isRequestAuthorized(clientIp: String, headers: Map<String, String>, queryString: String): Boolean {
    if (authManager.isTrusted(clientIp)) return true
    val authHeader = headers["authorization"]
    if (authHeader != null && authHeader.startsWith("Bearer ", ignoreCase = true)) {
      val token = authHeader.substring(7).trim()
      if (authManager.verifyToken(token)) return true
    }
    if (queryString.isNotEmpty()) {
      for (pair in queryString.split('&')) {
        val k = pair.substringBefore('=')
        if (k == "token") {
          val v = URLDecoder.decode(pair.substringAfter('=', ""), "UTF-8")
          if (authManager.verifyToken(v)) return true
        }
      }
    }
    return false
  }

  private fun recordClientActivity(ip: String, userAgent: String?, isWs: Boolean) {
    val now = System.currentTimeMillis()
    val label = parseBrowserLabel(userAgent)
    val existing = clientsByIp[ip]
    if (existing == null) {
      clientsByIp[ip] = ClientRecord(ip = ip, label = label, lastSeenAt = now, activeWs = isWs)
      listener.onClientsUpdated(getConnectedClients())
    } else {
      val changed = (isWs && !existing.activeWs) || (label != "Browser Client" && existing.label == "Browser Client")
      existing.lastSeenAt = now
      if (isWs) existing.activeWs = true
      if (label != "Browser Client") existing.label = label
      if (changed) listener.onClientsUpdated(getConnectedClients())
    }
  }

  private fun parseBrowserLabel(ua: String?): String {
    if (ua.isNullOrBlank()) return "Browser Client"
    if (ua.contains("RSync-Android-Client")) return "RSync App on Android"
    val browser = when {
      ua.contains("Edg/") -> "Edge"
      ua.contains("Firefox/") -> "Firefox"
      ua.contains("Chrome/") -> "Chrome"
      ua.contains("Safari/") -> "Safari"
      else -> "Browser"
    }
    val os = when {
      ua.contains("iPhone") || ua.contains("iPad") -> "iOS"
      ua.contains("Android") -> "Android"
      ua.contains("Windows") -> "Windows"
      ua.contains("Macintosh") || ua.contains("Mac OS") -> "macOS"
      ua.contains("Linux") -> "Linux"
      else -> "Browser"
    }
    return "$browser on $os"
  }

  private fun handleListFiles(output: OutputStream) {
    writeJson(output, 200, """{"items":${serializeFilesJson()}}""")
  }

  private fun handleDownloadArchive(output: OutputStream) {
    val entries = sharedFiles.toList()
    if (entries.isEmpty()) {
      writeJsonError(output, 404, "No shared files available")
      return
    }
    val headers = buildString {
      append("HTTP/1.1 200 OK\r\n")
      append("Content-Type: application/zip\r\n")
      append("Content-Disposition: attachment; filename=\"rsync-shared-files.zip\"\r\n")
      append("Connection: close\r\n\r\n")
    }
    output.write(headers.toByteArray(Charsets.US_ASCII))
    ZipStreamWriter.streamArchive(entries, output)
  }

  private fun handleDownload(fileId: String, rangeHeader: String?, inline: Boolean, output: OutputStream) {
    val entry = sharedFiles.firstOrNull { it.id == fileId }
    if (entry == null) {
      writeJsonError(output, 404, "Shared file not found")
      return
    }

    val stream = entry.openStream()
    if (stream == null) {
      writeJsonError(output, 500, "Unable to open shared file stream")
      return
    }

    val transferId = "share-${entry.id}"
    val total = entry.size
    var start = 0L
    var end = (total - 1).coerceAtLeast(0L)
    var statusCode = 200
    var statusText = "OK"

    if (!rangeHeader.isNullOrBlank() && total > 0) {
      val parsed = parseRange(rangeHeader, total)
      if (parsed == null) {
        stream.close()
        val headers = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */$total\r\nConnection: close\r\n\r\n"
        output.write(headers.toByteArray(Charsets.US_ASCII))
        output.flush()
        return
      }
      start = parsed.first
      end = parsed.second
      statusCode = 206
      statusText = "Partial Content"
    }

    val contentLength = if (total == 0L) 0L else (end - start + 1)
    val trackTransfer = !inline && start == 0L
    val safeDisplayName = PathSanitizer.sanitizeFilename(entry.name) ?: "download.bin"

    val responseHeaders = buildString {
      append("HTTP/1.1 $statusCode $statusText\r\n")
      append("Content-Type: ${entry.mimeType}\r\n")
      append("Content-Length: $contentLength\r\n")
      append("Accept-Ranges: bytes\r\n")
      if (statusCode == 206) {
        append("Content-Range: bytes $start-$end/$total\r\n")
      }
      val disposition = if (inline) "inline" else "attachment"
      append("Content-Disposition: $disposition; filename=\"${safeDisplayName.replace("\"", "_")}\"\r\n")
      append("Connection: close\r\n\r\n")
    }
    output.write(responseHeaders.toByteArray(Charsets.US_ASCII))

    stream.use { input ->
      if (start > 0) {
        skipFully(input, start)
      }
      val bufferedOut = BufferedOutputStream(output, STREAM_BUFFER_SIZE)
      val buffer = ByteArray(STREAM_BUFFER_SIZE)
      var remaining = contentLength
      var transferred = 0L
      val startedAt = System.currentTimeMillis()
      var lastEmit = 0L

      while (remaining > 0) {
        if (cancelledTransfers.contains(transferId)) {
          if (trackTransfer) {
            listener.onTransferState(transferId, safeDisplayName, "android_to_pc", total, "cancelled", "Web Browser", null, null)
          }
          return
        }
        val toRead = minOf(buffer.size.toLong(), remaining).toInt()
        val read = input.read(buffer, 0, toRead)
        if (read == -1) break
        bufferedOut.write(buffer, 0, read)
        transferred += read
        remaining -= read

        if (trackTransfer) {
          val now = System.currentTimeMillis()
          if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
            lastEmit = now
            val elapsedSec = ((now - startedAt).coerceAtLeast(1L)) / 1000.0
            val speed = (transferred / elapsedSec).toLong()
            listener.onTransferProgress(transferId, safeDisplayName, "android_to_pc", transferred, total, speed, "active", "Web Browser")
          }
        }
      }
      bufferedOut.flush()
      if (trackTransfer) {
        listener.onTransferState(transferId, safeDisplayName, "android_to_pc", total, "completed", "Web Browser", null, null)
      }
    }
  }

  private fun handleTransferInit(clientIp: String, input: InputStream, headers: Map<String, String>, output: OutputStream) {
    val body = readBodyLimited(input, headers["content-length"]?.toIntOrNull() ?: 0, 262_144)
    val clientId = extractJsonString(body, "clientId") ?: UUID.randomUUID().toString()
    val rawName = extractJsonString(body, "name") ?: "upload.bin"
    val rawRelPath = extractJsonString(body, "relativePath")
    val safePath = if (!rawRelPath.isNullOrBlank()) {
      PathSanitizer.sanitizeRelativePath(rawRelPath)
    } else {
      PathSanitizer.sanitizeFilename(rawName)
    }
    if (safePath == null) {
      writeJsonError(output, 400, "Invalid filename or relativePath")
      return
    }
    val size = extractJsonLong(body, "size") ?: 0L
    val fingerprint = "${safePath}_$size"
    val existingOffset = receiveProvider.getResumeOffset(fingerprint).coerceIn(0L, size)
    val transferId = "up-${UUID.randomUUID()}"
    val batchId = "batch-${UUID.randomUUID()}"
    pendingTransfers[transferId] = PendingUploadMeta(batchId, safePath, size, fingerprint, existingOffset)

    val needsApproval = approvalRequired && !authManager.isTrusted(clientIp)
    val batchStatus = if (needsApproval) "pending_approval" else "approved"
    batchStatuses[batchId] = batchStatus
    if (needsApproval) {
      val displayName = PathSanitizer.sanitizeFilename(safePath) ?: rawName
      listener.onApprovalRequired(batchId, "PC Browser ($clientIp)", listOf(displayName to size))
      wsHub.broadcast("""{"type":"pairing.approval_required","batchId":"$batchId"}""")
    }

    val response = """{"batchId":"$batchId","status":"$batchStatus","files":[{"clientId":"${escapeJson(clientId)}","transferId":"$transferId","offset":$existingOffset}]}"""
    writeJson(output, 200, response)
  }

  private fun handleUpload(
    transferId: String,
    headers: Map<String, String>,
    input: InputStream,
    output: OutputStream
  ) {
    val boundary = MultipartStreamParser.extractBoundary(headers["content-type"])
    val isChunked = headers["transfer-encoding"]?.contains("chunked", ignoreCase = true) == true
    val bodyStream: InputStream = if (isChunked) ChunkedDecodingInputStream(input) else input

    if (boundary != null) {
      val pushback = PushbackInputStream(bodyStream, STREAM_BUFFER_SIZE + boundary.length + 16)
      val startedAt = System.currentTimeMillis()
      var lastEmit = 0L
      try {
        val parts = MultipartStreamParser.parseAndStreamFiles(
          input = pushback,
          boundary = boundary,
          receiveProvider = receiveProvider,
          isCancelled = { cancelledTransfers.contains(transferId) },
          onProgress = { fileName, written ->
            val now = System.currentTimeMillis()
            if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
              lastEmit = now
              val elapsedSec = ((now - startedAt).coerceAtLeast(1L)) / 1000.0
              val speed = (written / elapsedSec).toLong()
              listener.onTransferProgress(
                transferId,
                fileName,
                "pc_to_android",
                written,
                written,
                speed,
                "active",
                "PC Browser"
              )
            }
          }
        )
        val first = parts.firstOrNull()
        val total = parts.sumOf { it.bytesWritten }
        if (first != null) {
          listener.onTransferState(
            transferId,
            first.fileName,
            "pc_to_android",
            total,
            "completed",
            "PC Browser",
            first.uri,
            null
          )
        }
        writeJson(
          output,
          200,
          """{"transferId":"$transferId","receivedBytes":$total,"status":"completed"}"""
        )
      } catch (_: InterruptedException) {
        listener.onTransferState(
          transferId,
          "upload",
          "pc_to_android",
          0L,
          "cancelled",
          "PC Browser",
          null,
          null
        )
        writeJson(output, 499, """{"transferId":"$transferId","status":"cancelled"}""")
      } catch (ex: Exception) {
        listener.onTransferState(
          transferId,
          "upload",
          "pc_to_android",
          0L,
          "failed",
          "PC Browser",
          null,
          ex.message
        )
        writeJsonError(output, 400, ex.message ?: "Multipart upload failed")
      }
      return
    }

    val pending = pendingTransfers[transferId]
    if (approvalRequired) {
      val batchId = pending?.batchId
      val decision = if (batchId != null) batchStatuses[batchId] else null
      if (decision != "approved") {
        val msg = if (decision == "rejected") "Transfer rejected by receiver" else "Awaiting receiver approval"
        writeJsonError(output, 403, msg)
        return
      }
    }
    pendingTransfers.remove(transferId)
    val rawHeaderRel = headers["x-relative-path"]?.let { URLDecoder.decode(it, "UTF-8") }
    val rawHeaderName = headers["x-file-name"]?.let { URLDecoder.decode(it, "UTF-8") }
    val safePath = when {
      !rawHeaderRel.isNullOrBlank() -> PathSanitizer.sanitizeRelativePath(rawHeaderRel)
      pending != null -> pending.safePath
      else -> PathSanitizer.sanitizeFilename(rawHeaderName ?: "upload_${System.currentTimeMillis()}.bin")
    }
    if (safePath == null) {
      writeJsonError(output, 400, "Unsafe filename rejected")
      return
    }
    val safeName = PathSanitizer.sanitizeFilename(safePath) ?: "upload.bin"

    val contentLength = headers["content-length"]?.toLongOrNull() ?: -1L
    if (!isChunked && contentLength < 0L) {
      writeJsonError(output, 411, "Content-Length or Transfer-Encoding: chunked required")
      return
    }

    val mimeType = headers["content-type"] ?: "application/octet-stream"
    val resumeOffset = (headers["x-transfer-offset"]?.toLongOrNull() ?: pending?.expectedOffset ?: 0L).coerceAtLeast(0L)
    val totalBytes = if (contentLength >= 0L) {
      maxOf(pending?.size ?: 0L, resumeOffset + contentLength)
    } else {
      pending?.size ?: 0L
    }
    val fingerprint = pending?.fingerprint ?: "${safePath}_$totalBytes"
    val sink = receiveProvider.createResumableSink(fingerprint, safePath, mimeType, resumeOffset)

    val expectedSha256 = headers["x-file-sha256"]?.trim()?.lowercase()
    val shaDigest = if (!expectedSha256.isNullOrBlank()) MessageDigest.getInstance("SHA-256") else null
    val buffer = ByteArray(STREAM_BUFFER_SIZE)
    var remaining = if (isChunked) Long.MAX_VALUE else contentLength
    var received = resumeOffset
    val startedAt = System.currentTimeMillis()
    var lastEmit = 0L

    try {
      while (remaining > 0) {
        if (cancelledTransfers.contains(transferId)) {
          sink.abort()
          listener.onTransferState(transferId, safeName, "pc_to_android", totalBytes, "cancelled", "PC Browser", null, null)
          writeJson(output, 499, """{"transferId":"$transferId","status":"cancelled"}""")
          return
        }
        val toRead = minOf(buffer.size.toLong(), remaining).toInt()
        val read = bodyStream.read(buffer, 0, toRead)
        if (read == -1) {
          if (isChunked) break
          throw EOFException("Upload stream ended prematurely")
        }
        sink.outputStream.write(buffer, 0, read)
        shaDigest?.update(buffer, 0, read)
        received += read
        if (!isChunked) remaining -= read

        val now = System.currentTimeMillis()
        if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
          lastEmit = now
          val elapsedSec = ((now - startedAt).coerceAtLeast(1L)) / 1000.0
          val speed = ((received - resumeOffset).coerceAtLeast(0L) / elapsedSec).toLong()
          val reportedTotal = maxOf(totalBytes, received)
          listener.onTransferProgress(transferId, safeName, "pc_to_android", received, reportedTotal, speed, "active", "PC Browser")
          wsHub.broadcast("""{"type":"transfer.progress","transferId":"$transferId","direction":"pc_to_android","bytesTransferred":$received,"totalBytes":$reportedTotal,"speedBps":$speed,"status":"active"}""")
        }
      }
      if (shaDigest != null) {
        val actualHash = shaDigest.digest().joinToString("") { "%02x".format(it) }
        if (actualHash != expectedSha256) {
          sink.abort()
          listener.onTransferState(transferId, safeName, "pc_to_android", totalBytes, "failed", "PC Browser", null, "SHA-256 integrity mismatch")
          writeJsonError(output, 422, "SHA-256 integrity verification failed")
          return
        }
      }
      sink.commit()
      val finalTotal = maxOf(totalBytes, received)
      listener.onTransferState(transferId, safeName, "pc_to_android", finalTotal, "completed", "PC Browser", sink.uri, null)
      wsHub.broadcast("""{"type":"transfer.state","transferId":"$transferId","status":"completed"}""")
      writeJson(output, 200, """{"transferId":"$transferId","receivedBytes":$received,"status":"completed","fileName":"${escapeJson(safeName)}"}""")
    } catch (ex: Exception) {
      val cancelled = cancelledTransfers.contains(transferId)
      if (cancelled) {
        sink.abort()
      } else {
        // Keep partial staging bytes intact for offset-based resume on unexpected socket drop
        try {
          sink.outputStream.flush()
          sink.outputStream.close()
        } catch (_: Exception) {
        }
      }
      val status = if (cancelled) "cancelled" else "failed"
      listener.onTransferState(transferId, safeName, "pc_to_android", totalBytes, status, "PC Browser", null, ex.message)
      wsHub.broadcast("""{"type":"transfer.state","transferId":"$transferId","status":"$status","error":"${escapeJson(ex.message ?: "Upload failed")}"}""")
      writeJsonError(output, if (cancelled) 499 else 500, ex.message ?: "Upload failed")
    }
  }

  private fun handlePostText(input: InputStream, headers: Map<String, String>, output: OutputStream) {
    val len = headers["content-length"]?.toIntOrNull() ?: 0
    if (len <= 0 || len > 1_048_576) {
      writeJsonError(output, 400, "Invalid text payload length")
      return
    }
    val body = readBodyLimited(input, len, 1_048_576)
    val content = extractJsonString(body, "content")?.trim().orEmpty()
    if (content.isEmpty()) {
      writeJsonError(output, 400, "Text content cannot be empty")
      return
    }
    val kind = extractJsonString(body, "kind") ?: "text"
    val sender = extractJsonString(body, "sender") ?: "PC Browser"
    val item = addLocalText(content, kind, sender)
    listener.onTextReceived(item)
    writeJson(output, 201, serializeTextJson(item))
  }

  private fun handleStaticAsset(pathOnly: String, output: OutputStream) {
    val cleaned = pathOnly.trimStart('/')
    val candidatePath = if (cleaned.isEmpty()) "index.html" else cleaned
    if (candidatePath.contains("..")) {
      writeJsonError(output, 400, "Invalid asset path")
      return
    }
    val directAsset = assetProvider.open(candidatePath)
    val isAssetRequest = candidatePath.startsWith("_expo/") ||
      candidatePath.startsWith("assets/") ||
      candidatePath.substringAfterLast('/').contains('.')
    val asset = directAsset ?: if (!isAssetRequest) assetProvider.open("index.html") else null
    if (asset == null) {
      writeJsonError(output, 404, "Asset not found: $candidatePath")
      return
    }
    val servedPath = if (directAsset != null) candidatePath else "index.html"
    val (stream, mime) = asset
    stream.use { input ->
      val bytes = input.readBytes()
      val header = buildString {
        append("HTTP/1.1 200 OK\r\n")
        append("Content-Type: $mime\r\n")
        append("Content-Length: ${bytes.size}\r\n")
        if (servedPath == "index.html") {
          append("Cache-Control: no-store\r\n")
        }
        append("Connection: close\r\n\r\n")
      }
      output.write(header.toByteArray(Charsets.US_ASCII))
      output.write(bytes)
      output.flush()
    }
  }

  private fun handleIncomingWsMessage(raw: String) {
    val type = extractJsonString(raw, "type") ?: return
    when (type) {
      "ping" -> {
        val ts = extractJsonLong(raw, "ts") ?: System.currentTimeMillis()
        wsHub.broadcast("""{"type":"pong","ts":$ts}""")
      }
      "text.send" -> {
        val content = extractJsonString(raw, "content")?.trim().orEmpty()
        if (content.isNotEmpty()) {
          val kind = extractJsonString(raw, "kind") ?: "text"
          val sender = extractJsonString(raw, "sender") ?: "PC Browser"
          val item = addLocalText(content, kind, sender)
          listener.onTextReceived(item)
        }
      }
      "transfer.cancel" -> {
        val txId = extractJsonString(raw, "transferId")
        if (!txId.isNullOrBlank()) {
          cancelledTransfers.add(txId)
        }
      }
    }
  }

  private fun serializeFilesJson(): String {
    return "[" + sharedFiles.joinToString(",") { file ->
      """{"id":"${escapeJson(file.id)}","name":"${escapeJson(file.name)}","size":${file.size},"mimeType":"${escapeJson(file.mimeType)}","addedAt":${file.addedAt}}"""
    } + "]"
  }

  private fun serializeTextJson(item: StoredTextItem): String {
    return """{"id":"${escapeJson(item.id)}","content":"${escapeJson(item.content)}","kind":"${escapeJson(item.kind)}","sender":"${escapeJson(item.sender)}","createdAt":${item.createdAt}}"""
  }

  private fun parseRange(header: String, total: Long): Pair<Long, Long>? {
    val match = Regex("^bytes=(\\d*)-(\\d*)$", RegexOption.IGNORE_CASE).matchEntire(header.trim())
      ?: return null
    val rawStart = match.groupValues[1]
    val rawEnd = match.groupValues[2]
    if (rawStart.isEmpty() && rawEnd.isEmpty()) return null
    if (rawStart.isEmpty()) {
      val suffix = rawEnd.toLongOrNull() ?: return null
      if (suffix <= 0) return null
      val start = (total - suffix).coerceAtLeast(0L)
      return start to (total - 1)
    }
    val start = rawStart.toLongOrNull() ?: return null
    if (start < 0 || start >= total) return null
    if (rawEnd.isEmpty()) return start to (total - 1)
    val end = rawEnd.toLongOrNull() ?: return null
    if (end < start) return null
    return start to minOf(end, total - 1)
  }

  private fun skipFully(input: InputStream, bytesToSkip: Long) {
    var remaining = bytesToSkip
    while (remaining > 0) {
      val skipped = input.skip(remaining)
      if (skipped > 0) {
        remaining -= skipped
      } else {
        if (input.read() == -1) break
        remaining -= 1
      }
    }
  }

  private fun readLineAscii(input: InputStream): String? {
    val sb = StringBuilder()
    var prevWasCr = false
    while (true) {
      val b = input.read()
      if (b == -1) {
        return if (sb.isEmpty()) null else sb.toString()
      }
      if (b == '\n'.code) {
        if (prevWasCr && sb.isNotEmpty()) {
          sb.deleteCharAt(sb.length - 1)
        }
        return sb.toString()
      }
      prevWasCr = b == '\r'.code
      sb.append(b.toChar())
      if (sb.length > 8192) return sb.toString()
    }
  }

  private fun readBodyLimited(input: InputStream, contentLength: Int, maxBytes: Int): String {
    val size = contentLength.coerceIn(0, maxBytes)
    val buffer = ByteArray(size)
    var offset = 0
    while (offset < size) {
      val read = input.read(buffer, offset, size - offset)
      if (read == -1) break
      offset += read
    }
    return buffer.copyOf(offset).toString(Charsets.UTF_8)
  }

  private fun writeJson(output: OutputStream, status: Int, json: String) {
    val bytes = json.toByteArray(Charsets.UTF_8)
    val reason = when (status) {
      200 -> "OK"
      201 -> "Created"
      400 -> "Bad Request"
      401 -> "Unauthorized"
      403 -> "Forbidden"
      404 -> "Not Found"
      411 -> "Length Required"
      422 -> "Unprocessable Entity"
      429 -> "Too Many Requests"
      499 -> "Client Closed Request"
      else -> "Error"
    }
    val header = buildString {
      append("HTTP/1.1 $status $reason\r\n")
      append("Content-Type: application/json; charset=utf-8\r\n")
      append("Content-Length: ${bytes.size}\r\n")
      append("Access-Control-Allow-Origin: *\r\n")
      append("Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS\r\n")
      append("Access-Control-Allow-Headers: Content-Type, Authorization, X-File-Name, X-Relative-Path, X-Transfer-Offset, X-File-Sha256, Range\r\n")
      append("Connection: close\r\n\r\n")
    }
    output.write(header.toByteArray(Charsets.US_ASCII))
    output.write(bytes)
    output.flush()
  }

  private fun writeJsonError(output: OutputStream, status: Int, message: String) {
    writeJson(output, status, """{"error":"${escapeJson(message)}"}""")
  }

  private fun writeEmpty(output: OutputStream, status: Int) {
    val header = buildString {
      append("HTTP/1.1 $status No Content\r\n")
      append("Access-Control-Allow-Origin: *\r\n")
      append("Access-Control-Allow-Methods: GET, POST, PUT, OPTIONS\r\n")
      append("Access-Control-Allow-Headers: Content-Type, X-File-Name, Range\r\n")
      append("Connection: close\r\n\r\n")
    }
    output.write(header.toByteArray(Charsets.US_ASCII))
    output.flush()
  }

  private fun escapeJson(value: String): String {
    val sb = StringBuilder(value.length + 8)
    for (ch in value) {
      when (ch) {
        '"' -> sb.append("\\\"")
        '\\' -> sb.append("\\\\")
        '\n' -> sb.append("\\n")
        '\r' -> sb.append("\\r")
        '\t' -> sb.append("\\t")
        else -> if (ch.code < 0x20) sb.append(String.format("\\u%04x", ch.code)) else sb.append(ch)
      }
    }
    return sb.toString()
  }

  private fun extractJsonString(json: String, key: String): String? {
    val pattern = Regex("\"${Regex.escape(key)}\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"")
    val match = pattern.find(json) ?: return null
    return match.groupValues[1]
      .replace("\\\"", "\"")
      .replace("\\\\", "\\")
      .replace("\\n", "\n")
      .replace("\\r", "\r")
      .replace("\\t", "\t")
  }

  private fun extractJsonLong(json: String, key: String): Long? {
    val pattern = Regex("\"${Regex.escape(key)}\"\\s*:\\s*(\\d+)")
    return pattern.find(json)?.groupValues?.get(1)?.toLongOrNull()
  }
}

private class ChunkedDecodingInputStream(private val upstream: InputStream) : InputStream() {
  private var chunkRemaining = 0L
  private var finished = false

  override fun read(): Int {
    val one = ByteArray(1)
    val n = read(one, 0, 1)
    return if (n == -1) -1 else (one[0].toInt() and 0xFF)
  }

  override fun read(b: ByteArray, off: Int, len: Int): Int {
    if (finished || len == 0) return if (finished) -1 else 0
    if (chunkRemaining == 0L) {
      val sizeLine = readLine() ?: run {
        finished = true
        return -1
      }
      val hexPart = sizeLine.substringBefore(';').trim()
      val nextSize = hexPart.toLongOrNull(16)
        ?: throw EOFException("Malformed chunk size: $sizeLine")
      if (nextSize == 0L) {
        // Consume trailing headers until empty line
        while (true) {
          val trailer = readLine() ?: break
          if (trailer.isEmpty()) break
        }
        finished = true
        return -1
      }
      chunkRemaining = nextSize
    }
    val toRead = minOf(len.toLong(), chunkRemaining).toInt()
    val read = upstream.read(b, off, toRead)
    if (read == -1) throw EOFException("Unexpected EOF inside HTTP chunk")
    chunkRemaining -= read
    if (chunkRemaining == 0L) {
      // Consume CRLF after chunk payload
      val cr = upstream.read()
      if (cr == '\r'.code) upstream.read()
    }
    return read
  }

  private fun readLine(): String? {
    val sb = StringBuilder()
    while (true) {
      val c = upstream.read()
      if (c == -1) return if (sb.isEmpty()) null else sb.toString()
      if (c == '\n'.code) {
        if (sb.isNotEmpty() && sb.last() == '\r') sb.deleteCharAt(sb.length - 1)
        return sb.toString()
      }
      sb.append(c.toChar())
    }
  }
}
