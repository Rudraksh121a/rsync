package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class DiscoveryCodecTest {
  @Test
  fun roundTripsValidDiscoveryBeaconAndRejectsInvalidOnes() {
    val original = DiscoveryBeaconPayload(
      deviceId = "dev-99",
      deviceName = "Pixel 8",
      port = 8080,
      authRequired = false,
      capabilities = listOf("stream", "range", "text")
    )
    val encoded = DiscoveryCodec.encode(original)
    val decoded = DiscoveryCodec.decode(encoded)

    assertNotNull(decoded)
    assertEquals("dev-99", decoded?.deviceId)
    assertEquals("Pixel 8", decoded?.deviceName)
    assertEquals(8080, decoded?.port)
    assertEquals(listOf("stream", "range", "text"), decoded?.capabilities)

    assertNull(DiscoveryCodec.decode("invalid-json"))
    assertNull(DiscoveryCodec.decode("""{"protocol":"other","version":1,"deviceId":"1","deviceName":"a","platform":"android","port":8080}"""))
    assertNull(DiscoveryCodec.decode("""{"protocol":"rdrop","version":2,"deviceId":"1","deviceName":"a","platform":"android","port":8080}"""))
    assertNull(DiscoveryCodec.decode("""{"protocol":"rdrop","version":1,"deviceId":"1","deviceName":"a","platform":"android","port":99999}"""))
  }
}
