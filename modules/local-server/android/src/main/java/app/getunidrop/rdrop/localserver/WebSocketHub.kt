package app.getunidrop.rdrop.localserver

import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CopyOnWriteArraySet

/**
 * Pure RFC 6455 WebSocket hub supporting text frames, ping/pong, and clean broadcast.
 */
class WebSocketHub(
  private val onClientCountChanged: (Int) -> Unit = {},
  private val onClientMessage: (String) -> Unit = {}
) {
  companion object {
    private const val WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

    fun computeAcceptKey(clientKey: String): String {
      val digest = MessageDigest.getInstance("SHA-1")
        .digest((clientKey.trim() + WS_MAGIC_GUID).toByteArray(Charsets.UTF_8))
      return Base64.getEncoder().encodeToString(digest)
    }
  }

  private class ClientSession(
    val socket: Socket,
    private val output: OutputStream
  ) {
    private val writeLock = Any()

    fun sendFrame(opcode: Int, payload: ByteArray) {
      synchronized(writeLock) {
        output.write(0x80 or (opcode and 0x0F))
        when {
          payload.size <= 125 -> output.write(payload.size)
          payload.size <= 65535 -> {
            output.write(126)
            output.write((payload.size ushr 8) and 0xFF)
            output.write(payload.size and 0xFF)
          }
          else -> {
            output.write(127)
            val len = payload.size.toLong()
            for (shift in 56 downTo 0 step 8) {
              output.write(((len ushr shift) and 0xFF).toInt())
            }
          }
        }
        output.write(payload)
        output.flush()
      }
    }

    fun sendText(text: String) {
      sendFrame(0x1, text.toByteArray(Charsets.UTF_8))
    }

    fun close() {
      try {
        socket.close()
      } catch (_: Exception) {
      }
    }
  }

  private val clients = CopyOnWriteArraySet<ClientSession>()

  fun clientCount(): Int = clients.size

  fun broadcast(jsonPayload: String) {
    for (client in clients) {
      try {
        client.sendText(jsonPayload)
      } catch (_: Exception) {
        clients.remove(client)
        client.close()
        onClientCountChanged(clients.size)
      }
    }
  }

  fun handleUpgrade(
    socket: Socket,
    input: InputStream,
    output: OutputStream,
    secWebSocketKey: String,
    initialHelloJson: String? = null
  ) {
    val accept = computeAcceptKey(secWebSocketKey)
    val handshake = buildString {
      append("HTTP/1.1 101 Switching Protocols\r\n")
      append("Upgrade: websocket\r\n")
      append("Connection: Upgrade\r\n")
      append("Sec-WebSocket-Accept: $accept\r\n\r\n")
    }
    output.write(handshake.toByteArray(Charsets.US_ASCII))
    output.flush()

    val session = ClientSession(socket, output)
    clients.add(session)
    onClientCountChanged(clients.size)

    try {
      if (initialHelloJson != null) {
        session.sendText(initialHelloJson)
      }
      readLoop(input, session)
    } catch (_: Exception) {
      // Connection closed or reset
    } finally {
      clients.remove(session)
      session.close()
      onClientCountChanged(clients.size)
    }
  }

  fun closeAll() {
    for (client in clients) {
      client.close()
    }
    clients.clear()
    onClientCountChanged(0)
  }

  private fun readLoop(input: InputStream, session: ClientSession) {
    while (true) {
      val b0 = input.read()
      if (b0 == -1) return
      val b1 = input.read()
      if (b1 == -1) return

      val opcode = b0 and 0x0F
      val masked = (b1 and 0x80) != 0
      var length = (b1 and 0x7F).toLong()

      if (length == 126L) {
        val hi = input.read()
        val lo = input.read()
        if (hi == -1 || lo == -1) return
        length = ((hi shl 8) or lo).toLong()
      } else if (length == 127L) {
        var acc = 0L
        for (i in 0 until 8) {
          val next = input.read()
          if (next == -1) return
          acc = (acc shl 8) or next.toLong()
        }
        length = acc
      }

      if (length > 1_048_576L) {
        // Reject oversized control/text frames (> 1 MiB)
        return
      }

      val mask = if (masked) readExact(input, 4) else null
      val payload = readExact(input, length.toInt())
      if (mask != null) {
        for (i in payload.indices) {
          payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
        }
      }

      when (opcode) {
        0x8 -> { // Close
          session.sendFrame(0x8, ByteArray(0))
          return
        }
        0x9 -> { // Ping -> Pong
          session.sendFrame(0xA, payload)
        }
        0x1 -> { // Text frame
          onClientMessage(payload.toString(Charsets.UTF_8))
        }
      }
    }
  }

  private fun readExact(input: InputStream, count: Int): ByteArray {
    val buffer = ByteArray(count)
    var offset = 0
    while (offset < count) {
      val read = input.read(buffer, offset, count - offset)
      if (read == -1) throw EOFException("Unexpected end of WebSocket frame")
      offset += read
    }
    return buffer
  }
}
