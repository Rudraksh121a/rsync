package app.getunidrop.rdrop.localserver

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class PathSanitizerTest {
  @Test
  fun rejectsTraversalAndStripsDirectories() {
    assertEquals("passwd", PathSanitizer.sanitizeFilename("../../etc/passwd"))
    assertEquals("cmd.exe", PathSanitizer.sanitizeFilename("..\\..\\Windows\\System32\\cmd.exe"))
    assertEquals("helloworld.txt", PathSanitizer.sanitizeFilename("hello\u0000world.txt"))
    assertNull(PathSanitizer.sanitizeFilename(".."))
    assertNull(PathSanitizer.sanitizeFilename("."))
    assertNull(PathSanitizer.sanitizeFilename("   "))
    assertEquals("_CON.txt", PathSanitizer.sanitizeFilename("CON.txt"))
  }

  @Test
  fun validatesRelativeFolderPaths() {
    assertEquals("photos/2026/img.jpg", PathSanitizer.sanitizeRelativePath("photos/2026/img.jpg"))
    assertEquals("folder/sub/doc.pdf", PathSanitizer.sanitizeRelativePath("folder\\sub\\doc.pdf"))
    assertNull(PathSanitizer.sanitizeRelativePath("/abs/path/file.txt"))
    assertNull(PathSanitizer.sanitizeRelativePath("C:\\secret.txt"))
    assertNull(PathSanitizer.sanitizeRelativePath("a/../../secret.txt"))
  }
}
