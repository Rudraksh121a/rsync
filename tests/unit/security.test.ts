import { describe, expect, it } from 'bun:test';
import {
  constantTimeEqual,
  estimateEtaSeconds,
  formatBytes,
  formatEta,
  formatSpeed,
  isAllowedLocalOrigin,
  PairingAuthManager,
  sanitizeFilename,
  sanitizeRelativePath,
} from '../../services/security';

describe('services/security', () => {
  it('sanitizes dangerous filenames and prevents path traversal', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\Windows\\System32\\cmd.exe')).toBe('cmd.exe');
    expect(sanitizeFilename('hello\0world.txt')).toBe('helloworld.txt');
    expect(sanitizeFilename('   ')).toBeNull();
    expect(sanitizeFilename('..')).toBeNull();
    expect(sanitizeFilename('.')).toBeNull();
    expect(sanitizeFilename('my report (final).pdf')).toBe('my report (final).pdf');
  });

  it('sanitizes relative folder paths safely', () => {
    expect(sanitizeRelativePath('photos/2026/img.jpg')).toBe('photos/2026/img.jpg');
    expect(sanitizeRelativePath('/abs/path/file.txt')).toBeNull();
    expect(sanitizeRelativePath('a/../../secret.txt')).toBeNull();
    expect(sanitizeRelativePath('folder\\sub\\doc.pdf')).toBe('folder/sub/doc.pdf');
  });

  it('formats byte counts, speeds, and ETA cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024 * 2.5)).toBe('2.5 MB');
    expect(formatSpeed(1024 * 1024 * 12)).toBe('12.0 MB/s');

    expect(estimateEtaSeconds(0, 1000, 0)).toBeNull();
    expect(estimateEtaSeconds(1000, 1000, 500)).toBe(0);
    expect(estimateEtaSeconds(250, 1000, 250)).toBe(3);

    expect(formatEta(null)).toBe('--');
    expect(formatEta(0)).toBe('0s left');
    expect(formatEta(45)).toBe('45s left');
    expect(formatEta(192)).toBe('3m 12s left');
    expect(formatEta(3900)).toBe('1h 5m left');
  });

  it('compares strings in constant time and blocks external CSRF origins', () => {
    expect(constantTimeEqual('123456', '123456')).toBe(true);
    expect(constantTimeEqual('123456', '123457')).toBe(false);
    expect(constantTimeEqual('123456', '12345')).toBe(false);

    expect(isAllowedLocalOrigin(null, '192.168.43.1:8080')).toBe(true);
    expect(isAllowedLocalOrigin('http://192.168.43.1:8080', '192.168.43.1:8080')).toBe(true);
    expect(isAllowedLocalOrigin('https://evil.example.com', '192.168.43.1:8080')).toBe(false);
    expect(isAllowedLocalOrigin('http://127.0.0.1:9999', '192.168.43.1:8080')).toBe(false);
  });

  it('locks out brute-force PIN attempts after 5 failures and expires session tokens', () => {
    let now = 10_000;
    const auth = new PairingAuthManager({
      pin: '482910',
      qrSecret: 'qr-secret-xyz',
      tokenTtlMs: 60_000,
      now: () => now,
    });

    // 5 bad PIN attempts
    for (let i = 0; i < 5; i += 1) {
      const attempt = auth.pairWithPin('000000', '192.168.1.50');
      expect(attempt.ok).toBe(false);
      expect(attempt.status).toBe(i === 4 ? 429 : 401);
    }

    // 6th attempt even with right PIN is rate-limited until lockout expires
    const locked = auth.pairWithPin('482910', '192.168.1.50');
    expect(locked.ok).toBe(false);
    expect(locked.status).toBe(429);

    // Advance past lockout window -> valid PIN succeeds
    now += 120_000;
    const paired = auth.pairWithPin('482910', '192.168.1.50');
    expect(paired.ok).toBe(true);
    expect(paired.status).toBe(200);
    expect(auth.verifyToken(paired.token!)).toBe(true);

    // Token expires after TTL
    now += 61_000;
    expect(auth.verifyToken(paired.token!)).toBe(false);

    // QR secret pairing also works
    const qrPaired = auth.pairWithSecret('qr-secret-xyz');
    expect(qrPaired.ok).toBe(true);
    expect(auth.verifyToken(qrPaired.token!)).toBe(true);
  });
});
