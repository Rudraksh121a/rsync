import {
  API_PATHS,
  detectTextKind,
  type ServerInfo,
  type SharedFileMeta,
  type TextItem,
  type TransferInitResponse,
  type WsServerEvent,
} from '../shared/protocol';
import { estimateEtaSeconds } from './security';

export interface UploadProgressSnapshot {
  transferId: string;
  loaded: number;
  total: number;
  speedBps: number;
  etaSeconds: number | null;
}

export interface UploadOptions {
  relativePath?: string;
  authToken?: string | null;
  signal?: AbortSignal;
  approvalPollIntervalMs?: number;
  onAllocated?: (transferId: string) => void;
  onAwaitingApproval?: (batchId: string) => void;
  onProgress?: (progress: UploadProgressSnapshot) => void;
}

export interface PairSuccessResponse {
  token: string;
  expiresAt: number;
}

function authHeaders(token?: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function appendTokenQuery(url: string, token?: string | null): string {
  if (!token) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}

export function buildWsUrl(baseHttpUrl: string, token?: string | null): string {
  const url = new URL(baseHttpUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = API_PATHS.WS;
  url.search = token ? `?token=${encodeURIComponent(token)}` : '';
  return url.toString();
}

export async function pairWithPin(baseUrl: string, pin: string): Promise<PairSuccessResponse> {
  const res = await fetch(`${baseUrl}${API_PATHS.AUTH_PAIR}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `Pairing failed (${res.status})`);
  }
  return (await res.json()) as PairSuccessResponse;
}

export async function pairWithSecret(
  baseUrl: string,
  secret: string
): Promise<PairSuccessResponse> {
  const res = await fetch(`${baseUrl}${API_PATHS.AUTH_PAIR}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `QR pairing failed (${res.status})`);
  }
  return (await res.json()) as PairSuccessResponse;
}

export async function fetchServerInfo(baseUrl: string): Promise<ServerInfo> {
  const res = await fetch(`${baseUrl}${API_PATHS.INFO}`);
  if (!res.ok) throw new Error(`Failed to fetch server info (${res.status})`);
  return (await res.json()) as ServerInfo;
}

export async function fetchSharedFiles(
  baseUrl: string,
  authToken?: string | null
): Promise<SharedFileMeta[]> {
  const res = await fetch(`${baseUrl}${API_PATHS.FILES}`, {
    headers: authHeaders(authToken),
  });
  if (!res.ok) throw new Error(`Failed to fetch shared files (${res.status})`);
  const data = (await res.json()) as { items: SharedFileMeta[] };
  return data.items;
}

export async function fetchSessionTexts(
  baseUrl: string,
  authToken?: string | null
): Promise<TextItem[]> {
  const res = await fetch(`${baseUrl}${API_PATHS.TEXT}`, {
    headers: authHeaders(authToken),
  });
  if (!res.ok) throw new Error(`Failed to fetch texts (${res.status})`);
  const data = (await res.json()) as { messages: TextItem[] };
  return data.messages;
}

export async function postText(
  baseUrl: string,
  content: string,
  sender = 'PC Browser',
  authToken?: string | null
): Promise<TextItem> {
  const trimmed = content.trim();
  if (!trimmed) throw new Error('Text content cannot be empty');
  const res = await fetch(`${baseUrl}${API_PATHS.TEXT}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(authToken),
    },
    body: JSON.stringify({
      content: trimmed,
      kind: detectTextKind(trimmed),
      sender,
    }),
  });
  if (!res.ok) throw new Error(`Failed to send text (${res.status})`);
  return (await res.json()) as TextItem;
}

export async function cancelRemoteTransfer(
  baseUrl: string,
  transferId: string,
  authToken?: string | null
): Promise<void> {
  await fetch(`${baseUrl}${API_PATHS.transferCancel(transferId)}`, {
    method: 'POST',
    headers: authHeaders(authToken),
  }).catch(() => {});
}

export async function uploadBrowserFile(
  baseUrl: string,
  file: File,
  onProgressOrOptions?:
    | ((loaded: number, total: number) => void)
    | UploadOptions
): Promise<{ transferId: string; receivedBytes: number }> {
  const options: UploadOptions =
    typeof onProgressOrOptions === 'function'
      ? {
          onProgress: (p) => onProgressOrOptions(p.loaded, p.total),
        }
      : (onProgressOrOptions ?? {});

  const relativePath =
    options.relativePath ??
    ((file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined);

  const initRes = await fetch(`${baseUrl}${API_PATHS.TRANSFERS_INIT}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(options.authToken),
    },
    signal: options.signal,
    body: JSON.stringify({
      files: [
        {
          clientId: `${relativePath ?? file.name}-${file.size}`,
          name: file.name,
          relativePath,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
        },
      ],
    }),
  });

  if (!initRes.ok) {
    throw new Error(`Upload init failed (${initRes.status})`);
  }

  const initData = (await initRes.json()) as TransferInitResponse;
  const entry = initData.files[0];
  if (!entry) {
    throw new Error('Server did not allocate transferId');
  }

  options.onAllocated?.(entry.transferId);

  if (initData.status === 'pending_approval') {
    options.onAwaitingApproval?.(initData.batchId);
    await waitForBatchApproval(
      baseUrl,
      initData.batchId,
      options.authToken,
      options.signal,
      options.approvalPollIntervalMs
    );
  }

  const resumeOffset = Math.max(0, Math.min(entry.offset ?? 0, file.size));
  const payload: Blob = resumeOffset > 0 ? file.slice(resumeOffset) : file;
  const uploadUrl = `${baseUrl}${API_PATHS.transferUpload(entry.transferId)}`;
  const startedAt = Date.now();

  if (resumeOffset === file.size && file.size > 0) {
    options.onProgress?.({
      transferId: entry.transferId,
      loaded: file.size,
      total: file.size,
      speedBps: 0,
      etaSeconds: 0,
    });
    return { transferId: entry.transferId, receivedBytes: file.size };
  }

  if (typeof XMLHttpRequest !== 'undefined') {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const abortHandler = () => {
        xhr.abort();
        void cancelRemoteTransfer(baseUrl, entry.transferId, options.authToken);
      };

      if (options.signal) {
        if (options.signal.aborted) {
          void cancelRemoteTransfer(baseUrl, entry.transferId, options.authToken);
          reject(new Error('Transfer cancelled'));
          return;
        }
        options.signal.addEventListener('abort', abortHandler, { once: true });
      }

      xhr.open('PUT', uploadUrl, true);
      if (options.authToken) {
        xhr.setRequestHeader('Authorization', `Bearer ${options.authToken}`);
      }
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      xhr.setRequestHeader('X-Transfer-Offset', String(resumeOffset));
      if (relativePath) {
        xhr.setRequestHeader('X-Relative-Path', encodeURIComponent(relativePath));
      }

      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable || !options.onProgress) return;
        const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
        const speedBps = Math.round(ev.loaded / elapsedSec);
        const totalLoaded = resumeOffset + ev.loaded;
        options.onProgress({
          transferId: entry.transferId,
          loaded: totalLoaded,
          total: file.size,
          speedBps,
          etaSeconds: estimateEtaSeconds(totalLoaded, file.size, speedBps),
        });
      };

      xhr.onload = () => {
        options.signal?.removeEventListener('abort', abortHandler);
        if (xhr.status >= 200 && xhr.status < 300) {
          options.onProgress?.({
            transferId: entry.transferId,
            loaded: file.size,
            total: file.size,
            speedBps: 0,
            etaSeconds: 0,
          });
          resolve({ transferId: entry.transferId, receivedBytes: file.size });
        } else {
          reject(new Error(`Upload failed (${xhr.status})`));
        }
      };

      xhr.onabort = () => {
        options.signal?.removeEventListener('abort', abortHandler);
        reject(new Error('Transfer cancelled'));
      };

      xhr.onerror = () => {
        options.signal?.removeEventListener('abort', abortHandler);
        reject(new Error('Network error during upload'));
      };

      xhr.send(payload);
    });
  }

  const headers: Record<string, string> = {
    'Content-Type': file.type || 'application/octet-stream',
    'X-File-Name': encodeURIComponent(file.name),
    'X-Transfer-Offset': String(resumeOffset),
    ...authHeaders(options.authToken),
  };
  if (relativePath) {
    headers['X-Relative-Path'] = encodeURIComponent(relativePath);
  }

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    signal: options.signal,
    headers,
    body: payload,
  });

  if (!putRes.ok) {
    throw new Error(`Upload failed (${putRes.status})`);
  }
  options.onProgress?.({
    transferId: entry.transferId,
    loaded: file.size,
    total: file.size,
    speedBps: 0,
    etaSeconds: 0,
  });
  return { transferId: entry.transferId, receivedBytes: file.size };
}

async function waitForBatchApproval(
  baseUrl: string,
  batchId: string,
  authToken?: string | null,
  signal?: AbortSignal,
  pollIntervalMs = 400
): Promise<void> {
  const statusUrl = `${baseUrl}${API_PATHS.transferBatchStatus(batchId)}`;
  while (true) {
    if (signal?.aborted) {
      throw new Error('Transfer cancelled');
    }
    const res = await fetch(statusUrl, {
      headers: authHeaders(authToken),
      signal,
    });
    if (!res.ok) {
      throw new Error(`Approval check failed (${res.status})`);
    }
    const data = (await res.json()) as { status: 'pending_approval' | 'approved' | 'rejected' };
    if (data.status === 'approved') {
      return;
    }
    if (data.status === 'rejected') {
      throw new Error('Transfer rejected by receiver (403)');
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, pollIntervalMs);
      if (signal) {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('Transfer cancelled'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}

export function subscribeWebSocket(
  baseUrl: string,
  onEvent: (event: WsServerEvent) => void,
  onStatusChange?: (connected: boolean) => void,
  authToken?: string | null
): () => void {
  if (typeof WebSocket === 'undefined') {
    return () => {};
  }

  let disposed = false;
  let sessionClosedByServer = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let attempt = 0;

  const clearTimers = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (disposed || sessionClosedByServer || reconnectTimer) return;
    const delayMs = Math.min(5000, 1000 * (attempt + 1));
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delayMs);
  };

  const connect = () => {
    if (disposed || sessionClosedByServer) return;
    clearTimers();
    const socket = new WebSocket(buildWsUrl(baseUrl, authToken));
    ws = socket;

    socket.onopen = () => {
      if (disposed || ws !== socket) {
        socket.close();
        return;
      }
      attempt = 0;
      onStatusChange?.(true);
      heartbeatTimer = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          } catch {
            // Ignore transient send errors; onclose will trigger reconnect
          }
        }
      }, 15_000);
    };

    socket.onclose = () => {
      if (ws !== socket) return;
      clearTimers();
      onStatusChange?.(false);
      scheduleReconnect();
    };

    socket.onerror = () => {
      if (ws !== socket) return;
      onStatusChange?.(false);
    };

    socket.onmessage = (message) => {
      try {
        const parsed = JSON.parse(String(message.data)) as WsServerEvent;
        if (parsed.type === 'session.closed') {
          sessionClosedByServer = true;
        }
        onEvent(parsed);
      } catch {
        // Ignore malformed non-JSON messages
      }
    };
  };

  connect();

  return () => {
    disposed = true;
    clearTimers();
    if (ws) {
      const active = ws;
      ws = null;
      active.close();
    }
  };
}
