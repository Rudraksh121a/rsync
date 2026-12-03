package app.getunidrop.rdrop.localserver

import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class LocalServerModule : Module(), ServerEngineListener {
  companion object {
    private const val PICK_SAVE_FOLDER_REQUEST_CODE = 42082
  }

  private var engine: HttpServerEngine? = null
  private var discoveryManager: DiscoveryManager? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var cachedSharedFiles: List<SharedFileEntry> = emptyList()
  private val deviceId = UUID.randomUUID().toString().take(8)
  private val saveExecutor = Executors.newCachedThreadPool()
  private val cancelledRemoteTransfers = ConcurrentHashMap.newKeySet<String>()
  private var pendingFolderPromise: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("RDropLocalServer")

    Events("onServerEvent", "onPeerDiscovered", "onRemoteTransferEvent")

    OnDestroy {
      appContext.reactContext?.let {
        try {
          TransferForegroundService.stop(it)
        } catch (_: Exception) {
        }
        AndroidSessionCacheReceiveProvider(it).clearSessionFiles()
        File(it.cacheDir, "rdrop_client").deleteRecursively()
      }
      cancelledRemoteTransfers.clear()
      unregisterNetworkCallback()
      discoveryManager?.shutdown()
      discoveryManager = null
      saveExecutor.shutdownNow()
      cachedSharedFiles = emptyList()
      engine?.stop()
      engine = null
    }

    AsyncFunction("startServer") { port: Int, deviceName: String, _: String?, requirePin: Boolean, requireApproval: Boolean ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")

      unregisterNetworkCallback()
      engine?.stop()
      engine = null

      val assetProvider = AndroidWebAssetProvider(context)
      val receiveProvider = AndroidSessionCacheReceiveProvider(context).also {
        it.clearSessionFiles()
      }
      val instance = HttpServerEngine(
        deviceId = deviceId,
        deviceName = deviceName,
        assetProvider = assetProvider,
        receiveProvider = receiveProvider,
        listener = this@LocalServerModule
      )
      val boundPort = instance.start(
        requestedPort = port,
        requirePin = requirePin,
        requireApproval = requireApproval
      )
      cachedSharedFiles = emptyList()
      engine = instance
      registerNetworkCallback(context)

      val interfaces = NetworkAddressResolver.resolveActiveInterfaces()
      val primary = interfaces.firstOrNull()?.address
      val displayHost = if (primary != null && primary.startsWith("10.0.2.")) "localhost" else primary
      try {
        TransferForegroundService.start(
          context,
          "RSync Sharing Active",
          if (displayHost == null || displayHost == "localhost") "Connect to Wi-Fi or Hotspot to share" else "Open http://$displayHost:$boundPort"
        )
      } catch (_: Exception) {
        // Keep server running even if background/foreground notification start is restricted
      }
      val result = mutableMapOf<String, Any?>(
        "port" to boundPort,
        "primaryAddress" to (primary ?: ""),
        "interfaces" to interfaces.map {
          mapOf("name" to it.name, "address" to it.address, "kind" to it.kind)
        }
      )
      if (requirePin) {
        result["pin"] = instance.authManager.pin
        result["qrSecret"] = instance.authManager.qrSecret
      }
      result
    }

    AsyncFunction("approveBatch") { batchId: String ->
      engine?.approveBatch(batchId)
    }

    AsyncFunction("rejectBatch") { batchId: String ->
      engine?.rejectBatch(batchId)
    }

    AsyncFunction("getConnectedDevices") {
      engine?.getConnectedClients()?.map {
        mapOf(
          "ip" to it.ip,
          "label" to it.label,
          "lastSeenAt" to it.lastSeenAt,
          "trusted" to it.trusted,
          "activeWs" to it.activeWs
        )
      } ?: emptyList<Map<String, Any?>>()
    }

    AsyncFunction("setTrustedIp") { ip: String, trusted: Boolean ->
      engine?.setTrustedIp(ip, trusted)?.map {
        mapOf(
          "ip" to it.ip,
          "label" to it.label,
          "lastSeenAt" to it.lastSeenAt,
          "trusted" to it.trusted,
          "activeWs" to it.activeWs
        )
      } ?: emptyList<Map<String, Any?>>()
    }

    AsyncFunction("scanNetworkDevices") {
      NetworkAddressResolver.scanSubnetNeighbors().map {
        mapOf("ip" to it.ip, "name" to it.name)
      }
    }

    AsyncFunction("stopServer") {
      unregisterNetworkCallback()
      engine?.stop()
      engine = null
      cachedSharedFiles = emptyList()
      appContext.reactContext?.let {
        try {
          TransferForegroundService.stop(it)
        } catch (_: Exception) {
        }
        AndroidSessionCacheReceiveProvider(it).clearSessionFiles()
      }
      sendEvent("onServerEvent", mapOf("type" to "session.closed"))
    }

    AsyncFunction("startDiscoveryAdvertising") { beacon: Map<String, Any?> ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      val manager = getOrCreateDiscoveryManager(context)
      val payload = DiscoveryBeaconPayload(
        deviceId = beacon["deviceId"] as? String ?: deviceId,
        deviceName = beacon["deviceName"] as? String ?: "Android Device",
        port = (beacon["port"] as? Number)?.toInt() ?: 8080,
        authRequired = beacon["authRequired"] as? Boolean ?: false,
        capabilities = (beacon["capabilities"] as? List<*>)?.mapNotNull { it as? String }
          ?: listOf("stream", "range", "text")
      )
      manager.startAdvertising(payload)
    }

    AsyncFunction("stopDiscoveryAdvertising") {
      discoveryManager?.stopAdvertising()
    }

    AsyncFunction("startDiscoveryScanning") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      getOrCreateDiscoveryManager(context).startScanning()
    }

    AsyncFunction("stopDiscoveryScanning") {
      discoveryManager?.stopScanning()
    }

    AsyncFunction("getInterfaces") {
      NetworkAddressResolver.resolveActiveInterfaces().map {
        mapOf("name" to it.name, "address" to it.address, "kind" to it.kind)
      }
    }

    AsyncFunction("openWifiSettings") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
        try {
          val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
          @Suppress("DEPRECATION")
          if (wm != null && !wm.isWifiEnabled) {
            wm.isWifiEnabled = true
          }
        } catch (_: Exception) {
        }
      }
      val activity = appContext.currentActivity
      val candidates = buildList {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          add(Intent(Settings.Panel.ACTION_WIFI))
        }
        add(Intent(Settings.ACTION_WIFI_SETTINGS))
        add(Intent(Settings.ACTION_WIRELESS_SETTINGS))
      }
      for (intent in candidates) {
        try {
          if (activity != null) {
            activity.startActivity(intent)
          } else {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
          }
          return@AsyncFunction true
        } catch (_: Exception) {
        }
      }
      false
    }

    AsyncFunction("openHotspotSettings") {
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      val activity = appContext.currentActivity
      val candidates = listOf(
        Intent("android.settings.TETHER_SETTINGS"),
        Intent().setClassName("com.android.settings", "com.android.settings.TetherSettings"),
        Intent(Settings.ACTION_WIRELESS_SETTINGS),
        Intent(Settings.ACTION_SETTINGS)
      )
      for (intent in candidates) {
        try {
          if (activity != null) {
            activity.startActivity(intent)
          } else {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
          }
          return@AsyncFunction true
        } catch (_: Exception) {
        }
      }
      false
    }

    AsyncFunction("setSharedFiles") { files: List<Map<String, Any?>> ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      val now = System.currentTimeMillis()
      val entries = files.mapIndexed { idx, raw ->
        val id = raw["id"] as? String ?: "file-$idx"
        val name = raw["name"] as? String ?: "shared-$idx.bin"
        val uriString = raw["uri"] as? String ?: ""
        val size = (raw["size"] as? Number)?.toLong() ?: 0L
        val mimeType = raw["mimeType"] as? String ?: "application/octet-stream"
        SharedFileEntry(
          id = id,
          name = name,
          size = size,
          mimeType = mimeType,
          addedAt = now + idx,
          openStream = {
            try {
              val parsed = Uri.parse(uriString)
              val raw = try {
                context.contentResolver.openAssetFileDescriptor(parsed, "r")?.createInputStream()
              } catch (_: Exception) {
                null
              } ?: context.contentResolver.openInputStream(parsed)
              raw?.let { BufferedInputStream(it, HttpServerEngine.STREAM_BUFFER_SIZE) }
            } catch (_: Exception) {
              null
            }
          }
        )
      }
      cachedSharedFiles = entries
      engine?.setSharedFiles(entries)
      entries.map {
        mapOf(
          "id" to it.id,
          "name" to it.name,
          "size" to it.size,
          "mimeType" to it.mimeType,
          "addedAt" to it.addedAt
        )
      }
    }

    AsyncFunction("sendText") { content: String, kind: String, sender: String ->
      val activeEngine = engine ?: throw IllegalStateException("Server is not running")
      val item = activeEngine.addLocalText(content, kind, sender)
      mapOf(
        "id" to item.id,
        "content" to item.content,
        "kind" to item.kind,
        "sender" to item.sender,
        "createdAt" to item.createdAt
      )
    }

    AsyncFunction("cancelTransfer") { transferId: String ->
      engine?.cancelTransfer(transferId)
    }

    AsyncFunction("openLocalFile") { uriString: String, mimeType: String? ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context unavailable")
      val parsedUri = Uri.parse(uriString)
      val shareableUri = if (parsedUri.scheme == "file" && parsedUri.path != null) {
        FileProvider.getUriForFile(
          context,
          "${context.packageName}.rdrop.fileprovider",
          File(parsedUri.path!!)
        )
      } else {
        parsedUri
      }
      val detectedMime = mimeType?.takeIf { it.isNotBlank() && it != "application/octet-stream" }
        ?: context.contentResolver.getType(shareableUri)
        ?: guessMimeFromUri(uriString)
      val viewIntent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(shareableUri, detectedMime)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      val chooser = Intent.createChooser(viewIntent, "Open with").apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      context.startActivity(chooser)
      true
    }

    AsyncFunction("pickSaveFolder") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("E_ACTIVITY", "Active screen unavailable", null)
        return@AsyncFunction
      }
      if (pendingFolderPromise != null) {
        promise.reject("E_BUSY", "Folder picker is already open", null)
        return@AsyncFunction
      }
      pendingFolderPromise = promise
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
        addFlags(
          Intent.FLAG_GRANT_READ_URI_PERMISSION or
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          putExtra(
            DocumentsContract.EXTRA_INITIAL_URI,
            Uri.parse("content://com.android.externalstorage.documents/document/primary%3ADownload")
          )
        }
      }
      activity.startActivityForResult(intent, PICK_SAVE_FOLDER_REQUEST_CODE)
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != PICK_SAVE_FOLDER_REQUEST_CODE) return@OnActivityResult
      val promise = pendingFolderPromise ?: return@OnActivityResult
      pendingFolderPromise = null

      val treeUri = payload.data?.data
      if (payload.resultCode != Activity.RESULT_OK || treeUri == null) {
        promise.resolve(null)
        return@OnActivityResult
      }

      val context = appContext.reactContext
      if (context == null) {
        promise.reject("E_CONTEXT", "React context unavailable", null)
        return@OnActivityResult
      }

      try {
        val rawFlags = payload.data?.flags ?: 0
        val modeFlags = (rawFlags and
          (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION))
          .let { if (it != 0) it else (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
        context.contentResolver.takePersistableUriPermission(treeUri, modeFlags)
      } catch (_: Exception) {
        // Some document providers only grant temporary URI permissions
      }

      val label = formatTreeFolderLabel(treeUri)
      promise.resolve(mapOf("uri" to treeUri.toString(), "label" to label))
    }

    AsyncFunction("saveToUserStorage") { uriString: String, fileName: String, mimeType: String, targetTreeUri: String?, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("E_CONTEXT", "React context unavailable", null)
        return@AsyncFunction
      }
      val safeName = PathSanitizer.sanitizeFilename(fileName) ?: "rsync_file.bin"
      val effectiveMime = mimeType.takeIf { it.isNotBlank() && it != "application/octet-stream" }
        ?: guessMimeFromUri(safeName)
      saveExecutor.submit {
        var sink: ReceiveFileSink? = null
        try {
          val parsedUri = Uri.parse(uriString)
          val sourceStream = if (parsedUri.scheme == "file" && parsedUri.path != null) {
            File(parsedUri.path!!).inputStream()
          } else {
            context.contentResolver.openInputStream(parsedUri)
          } ?: throw IllegalStateException("Cannot read source file")

          if (!targetTreeUri.isNullOrBlank()) {
            val treeUri = Uri.parse(targetTreeUri)
            val treeDocId = DocumentsContract.getTreeDocumentId(treeUri)
            val parentDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId)
            val destDocUri = DocumentsContract.createDocument(
              context.contentResolver,
              parentDocUri,
              effectiveMime,
              safeName
            ) ?: throw IllegalStateException("Cannot save into selected folder. Please re-select it in Settings.")

            sourceStream.use { src ->
              context.contentResolver.openOutputStream(destDocUri)?.use { dst ->
                src.copyTo(dst, bufferSize = HttpServerEngine.STREAM_BUFFER_SIZE)
                dst.flush()
              } ?: throw IllegalStateException("Cannot open selected folder for writing")
            }
            promise.resolve(formatTreeFolderLabel(treeUri) + "/$safeName")
            return@submit
          }

          sink = AndroidDownloadsReceiveProvider(context).createSink(safeName, effectiveMime)
          sourceStream.use { src ->
            sink.outputStream.use { dst ->
              src.copyTo(dst, bufferSize = HttpServerEngine.STREAM_BUFFER_SIZE)
              dst.flush()
            }
          }
          sink.commit()
          promise.resolve("Downloads/RSync/$safeName")
        } catch (err: Exception) {
          sink?.abort()
          promise.reject("E_SAVE_FAILED", err.message ?: "Failed to save file to Downloads/RSync", err)
        }
      }
    }

    AsyncFunction("uploadRemoteFile") { params: Map<String, Any?>, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("E_CONTEXT", "React context unavailable", null)
        return@AsyncFunction
      }
      val uploadUrl = params["uploadUrl"] as? String ?: ""
      val fileUri = params["fileUri"] as? String ?: ""
      val fileName = params["fileName"] as? String ?: "upload.bin"
      val mimeType = params["mimeType"] as? String ?: "application/octet-stream"
      val totalBytes = (params["totalBytes"] as? Number)?.toLong() ?: 0L
      val resumeOffset = (params["resumeOffset"] as? Number)?.toLong() ?: 0L
      val authToken = params["authToken"] as? String
      val transferId = params["transferId"] as? String ?: UUID.randomUUID().toString()
      cancelledRemoteTransfers.remove(transferId)
      saveExecutor.submit {
        var conn: HttpURLConnection? = null
        try {
          val parsedUri = Uri.parse(fileUri)
          val sourceStream = if (parsedUri.scheme == "file" && parsedUri.path != null) {
            File(parsedUri.path!!).inputStream()
          } else {
            context.contentResolver.openAssetFileDescriptor(parsedUri, "r")?.createInputStream()
              ?: context.contentResolver.openInputStream(parsedUri)
          } ?: throw IllegalStateException("Cannot read selected file")

          conn = (URI(uploadUrl).toURL().openConnection() as HttpURLConnection).apply {
            requestMethod = "PUT"
            doOutput = true
            connectTimeout = 10_000
            readTimeout = 30_000
            setRequestProperty("User-Agent", "RSync-Android-Client")
            setRequestProperty("Content-Type", mimeType.ifBlank { "application/octet-stream" })
            setRequestProperty("X-File-Name", URLEncoder.encode(fileName, "UTF-8"))
            setRequestProperty("X-Transfer-Offset", resumeOffset.toString())
            if (!authToken.isNullOrBlank()) {
              setRequestProperty("Authorization", "Bearer $authToken")
            }
            val remainingToSend = (totalBytes - resumeOffset).coerceAtLeast(0L)
            if (totalBytes > 0L) {
              setFixedLengthStreamingMode(remainingToSend)
            } else {
              setChunkedStreamingMode(65_536)
            }
          }

          sourceStream.use { rawIn ->
            val bufferedIn = BufferedInputStream(rawIn, HttpServerEngine.STREAM_BUFFER_SIZE)
            var skipped = 0L
            while (skipped < resumeOffset) {
              val s = bufferedIn.skip(resumeOffset - skipped)
              if (s > 0) {
                skipped += s
              } else {
                if (bufferedIn.read() == -1) break
                skipped += 1
              }
            }
            val out = BufferedOutputStream(conn.outputStream, HttpServerEngine.STREAM_BUFFER_SIZE)
            val buffer = ByteArray(HttpServerEngine.STREAM_BUFFER_SIZE)
            var sent = resumeOffset
            val startedAt = System.currentTimeMillis()
            var lastEmit = 0L
            while (true) {
              if (cancelledRemoteTransfers.contains(transferId)) {
                throw InterruptedException("Transfer cancelled")
              }
              val read = bufferedIn.read(buffer)
              if (read == -1) break
              out.write(buffer, 0, read)
              sent += read
              val now = System.currentTimeMillis()
              if (now - lastEmit >= 150L) {
                lastEmit = now
                val elapsedSec = ((now - startedAt).coerceAtLeast(1L)) / 1000.0
                val speed = ((sent - resumeOffset).coerceAtLeast(0L) / elapsedSec).toLong()
                sendEvent(
                  "onRemoteTransferEvent",
                  mapOf(
                    "kind" to "upload",
                    "transferId" to transferId,
                    "loaded" to sent,
                    "total" to maxOf(totalBytes, sent),
                    "speedBps" to speed
                  )
                )
              }
            }
            out.flush()
          }

          val code = conn.responseCode
          if (code !in 200..299) {
            val errBody = conn.errorStream?.bufferedReader()?.readText().orEmpty()
            throw IllegalStateException(errBody.ifBlank { "Upload failed ($code)" })
          }
          promise.resolve(mapOf("transferId" to transferId, "receivedBytes" to totalBytes))
        } catch (err: Exception) {
          val cancelled = cancelledRemoteTransfers.contains(transferId) || err is InterruptedException
          promise.reject(
            if (cancelled) "E_CANCELLED" else "E_UPLOAD_FAILED",
            if (cancelled) "Transfer cancelled" else (err.message ?: "Upload failed"),
            err
          )
        } finally {
          cancelledRemoteTransfers.remove(transferId)
          try {
            conn?.disconnect()
          } catch (_: Exception) {
          }
        }
      }
    }

    AsyncFunction("downloadRemoteFile") { downloadUrl: String, fileName: String, authToken: String?, transferId: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("E_CONTEXT", "React context unavailable", null)
        return@AsyncFunction
      }
      cancelledRemoteTransfers.remove(transferId)
      saveExecutor.submit {
        var conn: HttpURLConnection? = null
        var destFile: File? = null
        try {
          conn = (URI(downloadUrl).toURL().openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 30_000
            setRequestProperty("User-Agent", "RSync-Android-Client")
            if (!authToken.isNullOrBlank()) {
              setRequestProperty("Authorization", "Bearer $authToken")
            }
          }
          val code = conn.responseCode
          if (code !in 200..299) {
            throw IllegalStateException("Download failed ($code)")
          }
          val totalBytes = conn.contentLengthLong.coerceAtLeast(0L)
          val clientDir = File(context.cacheDir, "rdrop_client").apply { mkdirs() }
          val safeName = PathSanitizer.sanitizeFilename(fileName) ?: "rsync_download.bin"
          val target = File(clientDir, "${UUID.randomUUID()}_$safeName")
          destFile = target

          conn.inputStream.use { rawIn ->
            val input = BufferedInputStream(rawIn, HttpServerEngine.STREAM_BUFFER_SIZE)
            BufferedOutputStream(FileOutputStream(target), HttpServerEngine.STREAM_BUFFER_SIZE).use { out ->
              val buffer = ByteArray(HttpServerEngine.STREAM_BUFFER_SIZE)
              var received = 0L
              val startedAt = System.currentTimeMillis()
              var lastEmit = 0L
              while (true) {
                if (cancelledRemoteTransfers.contains(transferId)) {
                  throw InterruptedException("Download cancelled")
                }
                val read = input.read(buffer)
                if (read == -1) break
                out.write(buffer, 0, read)
                received += read
                val now = System.currentTimeMillis()
                if (now - lastEmit >= 150L) {
                  lastEmit = now
                  val elapsedSec = ((now - startedAt).coerceAtLeast(1L)) / 1000.0
                  val speed = (received / elapsedSec).toLong()
                  sendEvent(
                    "onRemoteTransferEvent",
                    mapOf(
                      "kind" to "download",
                      "transferId" to transferId,
                      "loaded" to received,
                      "total" to maxOf(totalBytes, received),
                      "speedBps" to speed
                    )
                  )
                }
              }
              out.flush()
              promise.resolve(mapOf("uri" to target.toURI().toString(), "totalBytes" to received))
            }
          }
        } catch (err: Exception) {
          destFile?.delete()
          val cancelled = cancelledRemoteTransfers.contains(transferId) || err is InterruptedException
          promise.reject(
            if (cancelled) "E_CANCELLED" else "E_DOWNLOAD_FAILED",
            if (cancelled) "Download cancelled" else (err.message ?: "Download failed"),
            err
          )
        } finally {
          cancelledRemoteTransfers.remove(transferId)
          try {
            conn?.disconnect()
          } catch (_: Exception) {
          }
        }
      }
    }

    AsyncFunction("cancelRemoteTransfer") { transferId: String ->
      cancelledRemoteTransfers.add(transferId)
    }

    AsyncFunction("clearRemoteClientCache") {
      appContext.reactContext?.let {
        File(it.cacheDir, "rdrop_client").deleteRecursively()
      }
    }

  }

  private fun guessMimeFromUri(uriOrName: String): String {
    val ext = MimeTypeMap.getFileExtensionFromUrl(uriOrName)
      ?: uriOrName.substringAfterLast('.', "").lowercase()
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
  }

  private fun formatTreeFolderLabel(treeUri: Uri): String {
    return try {
      val docId = DocumentsContract.getTreeDocumentId(treeUri)
      when {
        docId.startsWith("primary:") -> {
          val rel = docId.removePrefix("primary:").trim('/')
          if (rel.isEmpty()) "Internal Storage" else rel
        }
        docId.contains(':') -> {
          val rel = docId.substringAfter(':').trim('/')
          if (rel.isEmpty()) docId.substringBefore(':') else rel
        }
        else -> docId.ifBlank { "Selected Folder" }
      }
    } catch (_: Exception) {
      treeUri.lastPathSegment ?: "Selected Folder"
    }
  }

  override fun onClientCountChanged(count: Int) {
    sendEvent("onServerEvent", mapOf("type" to "client.connected", "clientCount" to count))
  }

  override fun onClientsUpdated(clients: List<ConnectedClientSnapshot>) {
    sendEvent(
      "onServerEvent",
      mapOf(
        "type" to "clients.updated",
        "clients" to clients.map {
          mapOf(
            "ip" to it.ip,
            "label" to it.label,
            "lastSeenAt" to it.lastSeenAt,
            "trusted" to it.trusted,
            "activeWs" to it.activeWs
          )
        }
      )
    )
  }

  override fun onTextReceived(item: StoredTextItem) {
    sendEvent(
      "onServerEvent",
      mapOf(
        "type" to "text.received",
        "item" to mapOf(
          "id" to item.id,
          "content" to item.content,
          "kind" to item.kind,
          "sender" to item.sender,
          "createdAt" to item.createdAt
        )
      )
    )
  }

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
    sendEvent(
      "onServerEvent",
      mapOf(
        "type" to "transfer.progress",
        "transferId" to transferId,
        "fileName" to fileName,
        "direction" to direction,
        "bytesTransferred" to bytesTransferred,
        "totalBytes" to totalBytes,
        "speedBps" to speedBps,
        "status" to status,
        "peerName" to peerName
      )
    )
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
    val payload = mutableMapOf<String, Any?>(
      "type" to "transfer.state",
      "transferId" to transferId,
      "fileName" to fileName,
      "direction" to direction,
      "totalBytes" to totalBytes,
      "status" to status,
      "peerName" to peerName
    )
    if (localUri != null) payload["localUri"] = localUri
    if (error != null) payload["error"] = error
    sendEvent("onServerEvent", payload)
  }

  override fun onApprovalRequired(
    batchId: String,
    peerName: String,
    files: List<Pair<String, Long>>
  ) {
    sendEvent(
      "onServerEvent",
      mapOf(
        "type" to "pairing.approval_required",
        "batchId" to batchId,
        "peerName" to peerName,
        "files" to files.map { (name, size) -> mapOf("name" to name, "size" to size) }
      )
    )
  }

  private fun getOrCreateDiscoveryManager(context: Context): DiscoveryManager {
    val existing = discoveryManager
    if (existing != null) return existing
    return DiscoveryManager(context) { peer ->
      sendEvent("onPeerDiscovered", peer)
    }.also { discoveryManager = it }
  }

  private fun registerNetworkCallback(context: Context) {
    unregisterNetworkCallback()
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) = pushNetworkChange()
      override fun onLost(network: Network) = pushNetworkChange()
      override fun onLinkPropertiesChanged(
        network: Network,
        linkProperties: android.net.LinkProperties
      ) = pushNetworkChange()
    }
    val request = NetworkRequest.Builder()
      .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
      .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
      .build()
    try {
      cm.registerNetworkCallback(request, callback)
      networkCallback = callback
    } catch (_: Exception) {
    }
  }

  private fun unregisterNetworkCallback() {
    val context = appContext.reactContext ?: return
    val cb = networkCallback ?: return
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    try {
      cm.unregisterNetworkCallback(cb)
    } catch (_: Exception) {
    } finally {
      networkCallback = null
    }
  }

  private fun pushNetworkChange() {
    val interfaces = NetworkAddressResolver.resolveActiveInterfaces()
    val primary = interfaces.firstOrNull()?.address
    sendEvent(
      "onServerEvent",
      mapOf(
        "type" to "network.changed",
        "primaryAddress" to primary,
        "interfaces" to interfaces.map {
          mapOf("name" to it.name, "address" to it.address, "kind" to it.kind)
        }
      )
    )
  }
}

private class AndroidWebAssetProvider(private val context: Context) : WebAssetProvider {
  private val manifest: Map<String, String> by lazy { loadManifest() }

  private fun loadManifest(): Map<String, String> {
    return try {
      val json = context.assets.open("web/manifest.json").bufferedReader().use { it.readText() }
      val parsed = mutableMapOf<String, String>()
      val pairRegex = Regex("\"((?:\\\\.|[^\"\\\\])*)\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"")
      for (match in pairRegex.findAll(json)) {
        val webPath = match.groupValues[1].replace("\\/", "/")
        val blobPath = match.groupValues[2].replace("\\/", "/")
        parsed[webPath] = blobPath
      }
      parsed
    } catch (_: Exception) {
      emptyMap()
    }
  }

  override fun open(relativePath: String): Pair<InputStream, String>? {
    val clean = relativePath.trimStart('/').ifEmpty { "index.html" }
    val mappedBlob = manifest[clean]
    val assetPath = if (mappedBlob != null) "web/$mappedBlob" else "web/$clean"
    return try {
      val stream = context.assets.open(assetPath)
      stream to guessMimeType(clean)
    } catch (_: Exception) {
      null
    }
  }

  private fun guessMimeType(path: String): String = when {
    path.endsWith(".html") -> "text/html; charset=utf-8"
    path.endsWith(".js") || path.endsWith(".mjs") -> "application/javascript; charset=utf-8"
    path.endsWith(".css") -> "text/css; charset=utf-8"
    path.endsWith(".json") || path.endsWith(".map") -> "application/json; charset=utf-8"
    path.endsWith(".svg") -> "image/svg+xml"
    path.endsWith(".png") -> "image/png"
    path.endsWith(".jpg") || path.endsWith(".jpeg") -> "image/jpeg"
    path.endsWith(".webp") -> "image/webp"
    path.endsWith(".woff2") -> "font/woff2"
    path.endsWith(".woff") -> "font/woff"
    path.endsWith(".ttf") -> "font/ttf"
    path.endsWith(".ico") -> "image/x-icon"
    else -> "application/octet-stream"
  }
}

/**
 * Stages incoming session uploads in app cache so unsaved files are deleted when the server stops.
 * Explicitly saved files are exported to Downloads/RSync via [AndroidDownloadsReceiveProvider].
 */
private class AndroidSessionCacheReceiveProvider(context: Context) : ReceiveTargetProvider {
  private val sessionDir = File(context.cacheDir, "rdrop_session")
  private val legacyStagingDir = File(context.cacheDir, "rdrop_staging")
  private val delegate = DirectoryReceiveProvider(sessionDir)

  fun clearSessionFiles() {
    if (sessionDir.exists()) {
      sessionDir.deleteRecursively()
    }
    if (legacyStagingDir.exists()) {
      legacyStagingDir.deleteRecursively()
    }
  }

  override fun getResumeOffset(fingerprint: String): Long = delegate.getResumeOffset(fingerprint)

  override fun createSink(safeFileName: String, mimeType: String): ReceiveFileSink =
    delegate.createSink(safeFileName, mimeType)

  override fun createResumableSink(
    fingerprint: String,
    safePath: String,
    mimeType: String,
    appendFromOffset: Long
  ): ReceiveFileSink = delegate.createResumableSink(fingerprint, safePath, mimeType, appendFromOffset)
}

private class AndroidDownloadsReceiveProvider(private val context: Context) : ReceiveTargetProvider {
  private val stagingDir = File(context.cacheDir, "rdrop_staging")

  fun cleanupStaleStagingFiles(maxAgeMs: Long = 86_400_000L) {
    if (!stagingDir.exists()) return
    val cutoff = System.currentTimeMillis() - maxAgeMs
    stagingDir.listFiles()?.forEach { file ->
      if (file.isFile && file.lastModified() < cutoff) {
        file.delete()
      }
    }
  }

  private fun stagingFile(fingerprint: String): File {
    if (!stagingDir.exists()) stagingDir.mkdirs()
    val safeKey = fingerprint.replace(Regex("[^A-Za-z0-9._-]"), "_").take(80)
    return File(stagingDir, ".resume_$safeKey.part")
  }

  override fun getResumeOffset(fingerprint: String): Long {
    val file = stagingFile(fingerprint)
    return if (file.exists() && file.isFile) file.length() else 0L
  }

  override fun createResumableSink(
    fingerprint: String,
    safePath: String,
    mimeType: String,
    appendFromOffset: Long
  ): ReceiveFileSink {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val staging = stagingFile(fingerprint)
      val append = appendFromOffset > 0L && staging.exists() && staging.length() == appendFromOffset
      val out = BufferedOutputStream(
        java.io.FileOutputStream(staging, append),
        HttpServerEngine.STREAM_BUFFER_SIZE
      )
      val cleanRel = PathSanitizer.sanitizeRelativePath(safePath)
      val displayName = PathSanitizer.sanitizeFilename(safePath) ?: "upload.bin"
      val subDir = cleanRel?.substringBeforeLast('/', "")?.takeIf { it.isNotEmpty() }
      val relFolder = if (subDir != null) "${Environment.DIRECTORY_DOWNLOADS}/RSync/$subDir" else "${Environment.DIRECTORY_DOWNLOADS}/RSync"

      return object : ReceiveFileSink {
        override var uri: String = staging.toURI().toString()
        override val outputStream: OutputStream = out

        override fun commit() {
          out.flush()
          out.close()
          val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, displayName)
            put(MediaStore.Downloads.MIME_TYPE, mimeType)
            put(MediaStore.Downloads.RELATIVE_PATH, relFolder)
            put(MediaStore.Downloads.IS_PENDING, 1)
          }
          val resolver = context.contentResolver
          val mediaUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("Failed to create MediaStore download entry")
          resolver.openOutputStream(mediaUri)?.use { mediaOut ->
            staging.inputStream().use { stagingIn ->
              stagingIn.copyTo(mediaOut, bufferSize = HttpServerEngine.STREAM_BUFFER_SIZE)
            }
          }
          val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
          resolver.update(mediaUri, done, null, null)
          staging.delete()
          uri = mediaUri.toString()
        }

        override fun abort() {
          try {
            out.close()
          } catch (_: Exception) {
          }
          staging.delete()
        }
      }
    }

    @Suppress("DEPRECATION")
    val legacyDir = File(
      Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
      "RSync"
    )
    return DirectoryReceiveProvider(legacyDir).createResumableSink(
      fingerprint,
      safePath,
      mimeType,
      appendFromOffset
    )
  }

  override fun createSink(safeFileName: String, mimeType: String): ReceiveFileSink {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val values = ContentValues().apply {
        put(MediaStore.Downloads.DISPLAY_NAME, safeFileName)
        put(MediaStore.Downloads.MIME_TYPE, mimeType)
        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/RSync")
        put(MediaStore.Downloads.IS_PENDING, 1)
      }
      val resolver = context.contentResolver
      val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
        ?: throw IllegalStateException("Failed to create MediaStore download entry")
      val out = resolver.openOutputStream(uri)
        ?: throw IllegalStateException("Failed to open MediaStore output stream")
      return object : ReceiveFileSink {
        override val uri: String = uri.toString()
        override val outputStream: OutputStream = out

        override fun commit() {
          out.flush()
          out.close()
          val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
          resolver.update(uri, done, null, null)
        }

        override fun abort() {
          try {
            out.close()
          } catch (_: Exception) {
          }
          resolver.delete(uri, null, null)
        }
      }
    }

    @Suppress("DEPRECATION")
    val legacyDir = File(
      Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
      "RSync"
    )
    return DirectoryReceiveProvider(legacyDir).createSink(safeFileName, mimeType)
  }
}
