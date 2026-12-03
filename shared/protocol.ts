/**
 * RDrop Shared Wire Protocol & Domain Contracts (v1).
 * Single source of truth consumed by TypeScript services, Expo UI, Expo Web client,
 * Bun test harnesses, and cross-language JSON contract fixtures.
 */

export const PROTOCOL_VERSION = 1 as const;
export const DEFAULT_HTTP_PORT = 8080 as const;
export const DISCOVERY_UDP_PORT = 53317 as const;
export const MDNS_SERVICE_TYPE = '_rdrop._tcp.local.' as const;
export const STREAM_CHUNK_BYTES = 262_144 as const; // 256 KiB streaming buffer

export const API_PATHS = {
  INFO: '/api/v1/info',
  AUTH_PAIR: '/api/v1/auth/pair',
  FILES: '/api/v1/files',
  FILES_ARCHIVE: '/api/v1/files/archive',
  fileDownload: (fileId: string) => `/api/v1/files/${encodeURIComponent(fileId)}/download`,
  TRANSFERS_INIT: '/api/v1/transfers/init',
  transferBatchStatus: (batchId: string) =>
    `/api/v1/transfers/batches/${encodeURIComponent(batchId)}`,
  transferUpload: (transferId: string) => `/api/v1/transfers/${encodeURIComponent(transferId)}/upload`,
  transferCancel: (transferId: string) => `/api/v1/transfers/${encodeURIComponent(transferId)}/cancel`,
  TEXT: '/api/v1/text',
  WS: '/ws/v1',
} as const;

export type ServerState = 'stopped' | 'starting' | 'running' | 'waiting_network' | 'error';

export type InterfaceKind = 'wifi' | 'hotspot' | 'ethernet' | 'other';

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  kind: InterfaceKind;
}

export interface ConnectedDeviceInfo {
  ip: string;
  label: string;
  lastSeenAt: number;
  trusted: boolean;
  activeWs: boolean;
}

export interface NetworkHostInfo {
  ip: string;
  name: string;
  kind: 'wifi' | 'hotspot' | 'rdrop';
  port?: number;
  trusted: boolean;
}

export interface ServerInfo {
  protocol: 'rdrop';
  version: number;
  deviceId: string;
  sessionId?: string;
  deviceName: string;
  platform: 'android' | 'web' | 'mock';
  port: number;
  authRequired: boolean;
  capabilities: readonly string[];
}

export interface SharedFileMeta {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  addedAt: number;
}

export type TextKind = 'text' | 'link' | 'code';

export interface TextItem {
  id: string;
  content: string;
  kind: TextKind;
  sender: string;
  createdAt: number;
}

export type TransferDirection = 'android_to_pc' | 'pc_to_android';

export type TransferStatus =
  | 'queued'
  | 'pending_approval'
  | 'active'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'rejected';

export interface TransferItem {
  id: string;
  fileName: string;
  relativePath?: string;
  mimeType: string;
  totalBytes: number;
  bytesTransferred: number;
  speedBps: number;
  direction: TransferDirection;
  status: TransferStatus;
  peerName: string;
  createdAt: number;
  updatedAt: number;
  localUri?: string;
  savedPath?: string;
  error?: string;
}

export interface TransferInitFileRequest {
  clientId: string;
  name: string;
  relativePath?: string;
  size: number;
  mimeType: string;
  sha256?: string;
}

export interface TransferInitResponse {
  batchId: string;
  status: 'approved' | 'pending_approval';
  files: Array<{
    clientId: string;
    transferId: string;
    offset: number;
  }>;
}

export type WsServerEvent =
  | {
      type: 'server.hello';
      sessionId: string;
      deviceName: string;
      protocolVersion: number;
    }
  | {
      type: 'files.updated';
      items: SharedFileMeta[];
    }
  | {
      type: 'text.received';
      item: TextItem;
    }
  | {
      type: 'transfer.progress';
      transferId: string;
      direction: TransferDirection;
      bytesTransferred: number;
      totalBytes: number;
      speedBps: number;
      status: TransferStatus;
    }
  | {
      type: 'transfer.state';
      transferId: string;
      status: TransferStatus;
      error?: string;
    }
  | {
      type: 'session.closed';
      sessionId?: string;
    }
  | {
      type: 'pong';
      ts: number;
    };

export type WsClientEvent =
  | {
      type: 'ping';
      ts: number;
    }
  | {
      type: 'text.send';
      content: string;
      kind: TextKind;
      sender?: string;
    }
  | {
      type: 'transfer.cancel';
      transferId: string;
    };

export interface DiscoveryBeacon {
  protocol: 'rdrop';
  version: number;
  deviceId: string;
  deviceName: string;
  platform: 'android';
  port: number;
  authRequired: boolean;
  capabilities: string[];
}

export interface ByteRange {
  start: number;
  end: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function isServerInfo(value: unknown): value is ServerInfo {
  if (!isRecord(value)) return false;
  return (
    value.protocol === 'rdrop' &&
    typeof value.version === 'number' &&
    Number.isInteger(value.version) &&
    value.version >= 1 &&
    isNonEmptyString(value.deviceId) &&
    isNonEmptyString(value.deviceName) &&
    (value.platform === 'android' || value.platform === 'web' || value.platform === 'mock') &&
    typeof value.port === 'number' &&
    Number.isInteger(value.port) &&
    value.port > 0 &&
    value.port <= 65535 &&
    typeof value.authRequired === 'boolean' &&
    Array.isArray(value.capabilities) &&
    value.capabilities.every((cap) => typeof cap === 'string')
  );
}

export function isSharedFileMeta(value: unknown): value is SharedFileMeta {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.name) &&
    isNonNegativeNumber(value.size) &&
    isNonEmptyString(value.mimeType) &&
    isNonNegativeNumber(value.addedAt)
  );
}

export function isTextKind(value: unknown): value is TextKind {
  return value === 'text' || value === 'link' || value === 'code';
}

export function isTextItem(value: unknown): value is TextItem {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.id) &&
    typeof value.content === 'string' &&
    value.content.length > 0 &&
    isTextKind(value.kind) &&
    isNonEmptyString(value.sender) &&
    isNonNegativeNumber(value.createdAt)
  );
}

export function detectTextKind(content: string): TextKind {
  const trimmed = content.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return 'link';
  }
  if (
    trimmed.includes('\n') &&
    /[{};()=>]|^(import |export |const |let |function |class |def |fun |package )/m.test(trimmed)
  ) {
    return 'code';
  }
  return 'text';
}

/**
 * Parses an HTTP `Range: bytes=start-end` header against a known total file size.
 * Returns null if the header is malformed or unsatisfiable.
 */
export function parseRangeHeader(header: string, totalBytes: number): ByteRange | null {
  if (!Number.isInteger(totalBytes) || totalBytes <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;

  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (rawStart === '' && rawEnd === '') return null;

  if (rawStart === '') {
    // Suffix byte-range: bytes=-N
    const suffixLength = Number(rawEnd);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return null;
    const start = Math.max(0, totalBytes - suffixLength);
    return { start, end: totalBytes - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isInteger(start) || start < 0 || start >= totalBytes) return null;

  if (rawEnd === '') {
    return { start, end: totalBytes - 1 };
  }

  const end = Number(rawEnd);
  if (!Number.isInteger(end) || end < start) return null;

  return { start, end: Math.min(end, totalBytes - 1) };
}

export function formatContentRange(range: ByteRange, totalBytes: number): string {
  return `bytes ${range.start}-${range.end}/${totalBytes}`;
}
