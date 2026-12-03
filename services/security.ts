/**
 * Security, path sanitization, pairing authentication, CSRF checks, and formatting utilities.
 */

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export function sanitizeFilename(rawName: string): string | null {
  const withoutNulls = rawName.replaceAll('\0', '');
  const normalized = withoutNulls.replaceAll('\\', '/');
  const segments = normalized.split('/').filter((segment) => segment.length > 0);
  const lastSegment = segments[segments.length - 1];
  if (!lastSegment) return null;

  const cleaned = lastSegment
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .trim();

  if (cleaned === '' || cleaned === '.' || cleaned === '..') {
    return null;
  }

  const baseUpper = cleaned.split('.')[0]?.toUpperCase() ?? '';
  if (WINDOWS_RESERVED_NAMES.has(baseUpper)) {
    return `_${cleaned}`;
  }

  return cleaned;
}

export function sanitizeRelativePath(rawPath: string): string | null {
  const withoutNulls = rawPath.replaceAll('\0', '').trim();
  if (withoutNulls === '' || withoutNulls.startsWith('/') || withoutNulls.startsWith('\\')) {
    return null;
  }
  if (/^[A-Za-z]:/.test(withoutNulls)) {
    return null;
  }

  const normalized = withoutNulls.replaceAll('\\', '/');
  const rawSegments = normalized.split('/').filter((segment) => segment.length > 0);
  if (rawSegments.length === 0) return null;

  const safeSegments: string[] = [];
  for (const segment of rawSegments) {
    if (segment === '.' || segment === '..') {
      return null;
    }
    const clean = sanitizeFilename(segment);
    if (!clean) return null;
    safeSegments.push(clean);
  }

  return safeSegments.join('/');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex] ?? 'TB'}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

export function estimateEtaSeconds(
  bytesTransferred: number,
  totalBytes: number,
  speedBps: number
): number | null {
  if (!Number.isFinite(speedBps) || speedBps <= 0) return null;
  if (bytesTransferred >= totalBytes) return 0;
  const remaining = Math.max(0, totalBytes - bytesTransferred);
  return Math.ceil(remaining / speedBps);
}

export function formatEta(etaSeconds: number | null): string {
  if (etaSeconds === null || !Number.isFinite(etaSeconds) || etaSeconds < 0) return '--';
  if (etaSeconds < 60) return `${Math.round(etaSeconds)}s left`;
  const totalMinutes = Math.floor(etaSeconds / 60);
  const seconds = Math.round(etaSeconds % 60);
  if (totalMinutes < 60) {
    return seconds > 0 ? `${totalMinutes}m ${seconds}s left` : `${totalMinutes}m left`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m left` : `${hours}h left`;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i += 1) {
    const codeA = i < a.length ? a.charCodeAt(i) : 0;
    const codeB = i < b.length ? b.charCodeAt(i) : 0;
    diff |= codeA ^ codeB;
  }
  return diff === 0;
}

/**
 * Mitigates cross-site CSRF / DNS rebinding by ensuring browser Origin headers match the
 * local Host header. Native/non-browser clients without an Origin header are permitted.
 */
export function isAllowedLocalOrigin(
  originHeader: string | null | undefined,
  hostHeader: string | null | undefined
): boolean {
  if (!originHeader || originHeader.trim() === '') return true;
  if (!hostHeader || hostHeader.trim() === '') return false;
  try {
    const parsedOrigin = new URL(originHeader);
    return parsedOrigin.host.toLowerCase() === hostHeader.trim().toLowerCase();
  } catch {
    return false;
  }
}

export interface PairingAuthOptions {
  pin?: string;
  qrSecret?: string;
  tokenTtlMs?: number;
  maxFailures?: number;
  baseLockoutMs?: number;
  now?: () => number;
}

export interface PairAttemptResult {
  ok: boolean;
  status: 200 | 401 | 429;
  token?: string;
  expiresAt?: number;
  retryAfterMs?: number;
  error?: string;
}

interface FailureRecord {
  failures: number;
  lockedUntil: number;
}

function randomDigits(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => String(b % 10)).join('');
}

function randomSecretHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class PairingAuthManager {
  public readonly pin: string;
  public readonly qrSecret: string;
  private readonly tokenTtlMs: number;
  private readonly maxFailures: number;
  private readonly baseLockoutMs: number;
  private readonly now: () => number;
  private tokens = new Map<string, number>(); // token -> expiresAt
  private failuresByClient = new Map<string, FailureRecord>();

  constructor(options: PairingAuthOptions = {}) {
    this.pin = options.pin ?? randomDigits(6);
    this.qrSecret = options.qrSecret ?? randomSecretHex(16);
    this.tokenTtlMs = options.tokenTtlMs ?? 6 * 60 * 60 * 1000;
    this.maxFailures = options.maxFailures ?? 5;
    this.baseLockoutMs = options.baseLockoutMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  pairWithPin(candidatePin: string, clientKey: string): PairAttemptResult {
    const now = this.now();
    const record = this.failuresByClient.get(clientKey);
    if (record && record.lockedUntil > now) {
      return {
        ok: false,
        status: 429,
        retryAfterMs: record.lockedUntil - now,
        error: 'Too many invalid PIN attempts. Try again later.',
      };
    }

    if (constantTimeEqual(candidatePin.trim(), this.pin)) {
      this.failuresByClient.delete(clientKey);
      return this.issueToken();
    }

    const nextFailures = (record?.failures ?? 0) + 1;
    if (nextFailures >= this.maxFailures) {
      const exponent = Math.min(4, nextFailures - this.maxFailures);
      const lockoutMs = this.baseLockoutMs * 2 ** exponent;
      this.failuresByClient.set(clientKey, {
        failures: nextFailures,
        lockedUntil: now + lockoutMs,
      });
      return {
        ok: false,
        status: 429,
        retryAfterMs: lockoutMs,
        error: 'Too many invalid PIN attempts. Locked temporarily.',
      };
    }

    this.failuresByClient.set(clientKey, {
      failures: nextFailures,
      lockedUntil: 0,
    });
    return {
      ok: false,
      status: 401,
      error: 'Invalid pairing PIN',
    };
  }

  pairWithSecret(candidateSecret: string): PairAttemptResult {
    if (!constantTimeEqual(candidateSecret.trim(), this.qrSecret)) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid QR session secret',
      };
    }
    return this.issueToken();
  }

  verifyToken(token: string | null | undefined): boolean {
    if (!token) return false;
    const expiresAt = this.tokens.get(token);
    if (!expiresAt) return false;
    if (expiresAt <= this.now()) {
      this.tokens.delete(token);
      return false;
    }
    return true;
  }

  private issueToken(): PairAttemptResult {
    const token = randomSecretHex(24);
    const expiresAt = this.now() + this.tokenTtlMs;
    this.tokens.set(token, expiresAt);
    return {
      ok: true,
      status: 200,
      token,
      expiresAt,
    };
  }
}
