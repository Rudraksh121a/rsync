import type { LocalFileToShare } from './ports/localServerPort';
import {
  API_PATHS,
  isServerInfo,
  type ServerInfo,
  type SharedFileMeta,
  type TextItem,
  type TransferInitResponse,
  type TransferItem,
} from '../shared/protocol';
import { BatchQueueScheduler } from './batchQueue';
import { parseQrConnectionUrl } from './qrConnect';
import {
  appendTokenQuery,
  cancelRemoteTransfer,
  fetchServerInfo,
  fetchSessionTexts,
  fetchSharedFiles,
  pairWithPin,
  pairWithSecret,
  postText,
  subscribeWebSocket,
} from './webClient';

export type RemoteConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'locked'
  | 'connected'
  | 'closed'
  | 'error';

export interface RemoteFileReceiveState {
  status: 'receiving' | 'ready' | 'failed';
  loaded: number;
  total: number;
  speedBps: number;
  localUri?: string;
}

export interface RemoteSessionState {
  status: RemoteConnectionStatus;
  baseUrl: string | null;
  serverInfo: ServerInfo | null;
  authToken: string | null;
  wsConnected: boolean;
  sharedFiles: SharedFileMeta[];
  texts: TextItem[];
  uploads: TransferItem[];
  receivedFiles: Record<string, RemoteFileReceiveState>;
  savedFileIds: string[];
  error: string | null;
}

export interface RemoteTransferDriver {
  uploadFile(params: {
    uploadUrl: string;
    fileUri: string;
    fileName: string;
    mimeType: string;
    totalBytes: number;
    resumeOffset: number;
    authToken: string | null;
    transferId: string;
    onProgress: (loaded: number, total: number, speedBps: number) => void;
  }): Promise<{ transferId: string; receivedBytes: number }>;
  downloadFile(params: {
    downloadUrl: string;
    fileName: string;
    authToken: string | null;
    transferId: string;
    onProgress: (loaded: number, total: number, speedBps: number) => void;
  }): Promise<{ uri: string; totalBytes: number }>;
  cancelTransfer(transferId: string): Promise<void>;
  clearCache(): Promise<void>;
}

function createNoopRemoteTransferDriver(): RemoteTransferDriver {
  return {
    async uploadFile() {
      throw new Error('Remote transfer driver is not configured');
    },
    async downloadFile() {
      throw new Error('Remote transfer driver is not configured');
    },
    async cancelTransfer() {},
    async clearCache() {},
  };
}

function authHeaders(token: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function fetchServerInfoWithTimeout(baseUrl: string, timeoutMs = 6000): Promise<ServerInfo> {
  const attemptFetch = async (): Promise<ServerInfo> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}${API_PATHS.INFO}`, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Host returned HTTP ${res.status}`);
      }
      const data: unknown = await res.json();
      if (!isServerInfo(data)) {
        throw new Error('Scanned host is not an RSync server');
      }
      return data;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(
          `Could not reach ${baseUrl}. Make sure both devices are on the same Wi-Fi or Hotspot.`
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await attemptFetch();
  } catch (firstErr) {
    // Do not retry if the host responded with a non-RSync payload
    if (firstErr instanceof Error && firstErr.message === 'Scanned host is not an RSync server') {
      throw firstErr;
    }
    await new Promise((r) => setTimeout(r, 350));
    return attemptFetch();
  }
}

export class RemoteSessionService {
  private state: RemoteSessionState = {
    status: 'disconnected',
    baseUrl: null,
    serverInfo: null,
    authToken: null,
    wsConnected: false,
    sharedFiles: [],
    texts: [],
    uploads: [],
    receivedFiles: {},
    savedFileIds: [],
    error: null,
  };
  private listeners = new Set<(state: RemoteSessionState) => void>();
  private unsubWs: (() => void) | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private unlockPollTimer: ReturnType<typeof setInterval> | null = null;
  private lastSecret: string | null = null;
  private sessionId: string | null = null;
  private syncFailureCount = 0;
  private cancelledUploadIds = new Set<string>();
  private remoteTransferIds = new Map<string, string>();
  private uploadLocalUris = new Map<string, string>();
  private readonly driver: RemoteTransferDriver;

  constructor(
    private getDeviceName: () => string,
    driver?: RemoteTransferDriver
  ) {
    this.driver = driver ?? createNoopRemoteTransferDriver();
  }

  getState(): RemoteSessionState {
    return this.state;
  }

  subscribe(listener: (state: RemoteSessionState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async connectFromQr(rawQr: string): Promise<RemoteSessionState> {
    const parsed = parseQrConnectionUrl(rawQr);
    this.teardownLiveTransport();
    this.lastSecret = parsed.secret;
    this.cancelledUploadIds.clear();
    this.remoteTransferIds.clear();
    this.uploadLocalUris.clear();

    this.updateState({
      status: 'connecting',
      baseUrl: parsed.baseUrl,
      serverInfo: null,
      authToken: parsed.token,
      wsConnected: false,
      sharedFiles: [],
      texts: [],
      uploads: [],
      receivedFiles: {},
      savedFileIds: [],
      error: null,
    });

    try {
      const info = await fetchServerInfoWithTimeout(parsed.baseUrl);
      this.sessionId = info.sessionId ?? null;

      let token: string | null = parsed.token;
      if (info.authRequired) {
        if (parsed.secret) {
          const paired = await pairWithSecret(parsed.baseUrl, parsed.secret);
          token = paired.token;
        } else if (!token) {
          this.updateState({
            ...this.state,
            status: 'locked',
            serverInfo: info,
            authToken: null,
            error: null,
          });
          this.startUnlockPolling(parsed.baseUrl);
          return this.state;
        }
      }

      await this.activateConnectedSession(parsed.baseUrl, info, token);
      return this.state;
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Unable to connect to ${parsed.baseUrl}`;
      this.updateState({
        ...this.state,
        status: 'error',
        error: msg,
      });
      throw err;
    }
  }

  async unlockWithPin(pin: string): Promise<void> {
    const { baseUrl, serverInfo } = this.state;
    if (!baseUrl || !serverInfo) {
      throw new Error('No active host selected');
    }
    const paired = await pairWithPin(baseUrl, pin.trim());
    this.stopUnlockPolling();
    await this.activateConnectedSession(baseUrl, serverInfo, paired.token);
  }

  async reconnect(): Promise<void> {
    if (!this.state.baseUrl) return;
    const raw = this.lastSecret
      ? `${this.state.baseUrl}/?secret=${encodeURIComponent(this.lastSecret)}`
      : this.state.baseUrl;
    await this.connectFromQr(raw);
  }

  async disconnect(): Promise<void> {
    for (const id of this.remoteTransferIds.keys()) {
      this.cancelledUploadIds.add(id);
      void this.driver.cancelTransfer(id).catch(() => {});
    }
    this.teardownLiveTransport();
    this.lastSecret = null;
    this.sessionId = null;
    this.cancelledUploadIds.clear();
    this.remoteTransferIds.clear();
    this.uploadLocalUris.clear();
    await this.driver.clearCache().catch(() => {});
    this.updateState({
      status: 'disconnected',
      baseUrl: null,
      serverInfo: null,
      authToken: null,
      wsConnected: false,
      sharedFiles: [],
      texts: [],
      uploads: [],
      receivedFiles: {},
      savedFileIds: [],
      error: null,
    });
  }

  async sendText(content: string): Promise<TextItem> {
    const { baseUrl, authToken, serverInfo } = this.state;
    if (!baseUrl || this.state.status !== 'connected') {
      throw new Error('Not connected to a host');
    }
    const rawName = this.getDeviceName();
    const senderName =
      serverInfo?.deviceName && rawName === serverInfo.deviceName
        ? `${rawName} (App)`
        : rawName;
    const item = await postText(baseUrl, content, senderName, authToken);
    if (!this.state.texts.some((t) => t.id === item.id)) {
      this.updateState({
        ...this.state,
        texts: [item, ...this.state.texts],
      });
    }
    return item;
  }

  async uploadFiles(files: LocalFileToShare[]): Promise<void> {
    const { baseUrl, authToken } = this.state;
    if (!baseUrl || this.state.status !== 'connected' || files.length === 0) return;

    const now = Date.now();
    const queueItems: Array<{ id: string; name: string; size: number; transferId: string; local: LocalFileToShare }> =
      files.map((file, idx) => {
        const transferId = `remote-up-${now}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
        this.uploadLocalUris.set(transferId, file.uri);
        return {
          id: transferId,
          name: file.name,
          size: file.size,
          transferId,
          local: file,
        };
      });

    const newTransfers: TransferItem[] = queueItems.map(({ transferId, local }, idx) => ({
      id: transferId,
      fileName: local.name,
      mimeType: local.mimeType,
      totalBytes: local.size,
      bytesTransferred: 0,
      speedBps: 0,
      direction: 'pc_to_android',
      status: 'queued',
      peerName: 'You',
      createdAt: now + idx,
      updatedAt: now + idx,
      localUri: local.uri,
    }));

    this.updateState({
      ...this.state,
      uploads: [...newTransfers, ...this.state.uploads],
    });

    const scheduler = new BatchQueueScheduler<{
      id: string;
      name: string;
      size: number;
      transferId: string;
      local: LocalFileToShare;
    }>({
      maxConcurrent: 2,
      runItem: async (item) => {
        await this.executeSingleUpload(item.transferId, item.local, baseUrl, authToken);
      },
    });
    await scheduler.runBatch(queueItems);
  }

  async retryUpload(transferId: string): Promise<void> {
    const { baseUrl, authToken } = this.state;
    const match = this.state.uploads.find((u) => u.id === transferId);
    const localUri = match?.localUri ?? this.uploadLocalUris.get(transferId);
    if (!baseUrl || !match || !localUri || this.state.status !== 'connected') return;

    this.cancelledUploadIds.delete(transferId);
    await this.executeSingleUpload(
      transferId,
      {
        id: transferId,
        name: match.fileName,
        uri: localUri,
        size: match.totalBytes,
        mimeType: match.mimeType,
      },
      baseUrl,
      authToken
    ).catch(() => {});
  }

  async cancelUpload(transferId: string): Promise<void> {
    this.cancelledUploadIds.add(transferId);
    const remoteId = this.remoteTransferIds.get(transferId);
    await this.driver.cancelTransfer(transferId).catch(() => {});
    if (this.state.baseUrl && remoteId) {
      await cancelRemoteTransfer(this.state.baseUrl, remoteId, this.state.authToken);
    }
    this.updateUpload(transferId, {
      status: 'cancelled',
      speedBps: 0,
      updatedAt: Date.now(),
    });
  }

  async ensureSharedFileDownloaded(file: SharedFileMeta): Promise<string> {
    const existing = this.state.receivedFiles[file.id];
    if (existing?.status === 'ready' && existing.localUri) {
      return existing.localUri;
    }
    const { baseUrl, authToken } = this.state;
    if (!baseUrl || this.state.status !== 'connected') {
      throw new Error('Not connected to host');
    }

    const downloadUrl = `${baseUrl}${API_PATHS.fileDownload(file.id)}`;
    this.setReceivedFileState(file.id, {
      status: 'receiving',
      loaded: 0,
      total: file.size,
      speedBps: 0,
    });

    try {
      const result = await this.driver.downloadFile({
        downloadUrl,
        fileName: file.name,
        authToken,
        transferId: `remote-dl-${file.id}`,
        onProgress: (loaded, total, speedBps) => {
          this.setReceivedFileState(file.id, {
            status: 'receiving',
            loaded,
            total: total || file.size,
            speedBps,
          });
        },
      });
      this.setReceivedFileState(file.id, {
        status: 'ready',
        loaded: result.totalBytes || file.size,
        total: result.totalBytes || file.size,
        speedBps: 0,
        localUri: result.uri,
      });
      return result.uri;
    } catch (err) {
      this.setReceivedFileState(file.id, {
        status: 'failed',
        loaded: 0,
        total: file.size,
        speedBps: 0,
      });
      throw err;
    }
  }

  getInlineFileUrl(fileId: string): string | null {
    const { baseUrl, authToken, receivedFiles } = this.state;
    const cached = receivedFiles[fileId];
    if (cached?.status === 'ready' && cached.localUri) {
      return cached.localUri;
    }
    if (!baseUrl) return null;
    return appendTokenQuery(`${baseUrl}${API_PATHS.fileDownload(fileId)}?inline=1`, authToken);
  }

  markFileSaved(fileId: string): void {
    if (this.state.savedFileIds.includes(fileId)) return;
    this.updateState({
      ...this.state,
      savedFileIds: [...this.state.savedFileIds, fileId],
    });
  }

  private async activateConnectedSession(
    baseUrl: string,
    info: ServerInfo,
    token: string | null
  ): Promise<void> {
    const [files, texts] = await Promise.all([
      fetchSharedFiles(baseUrl, token),
      fetchSessionTexts(baseUrl, token),
    ]);

    this.updateState({
      ...this.state,
      status: 'connected',
      baseUrl,
      serverInfo: info,
      authToken: token,
      sharedFiles: files,
      texts,
      error: null,
    });

    this.unsubWs = subscribeWebSocket(
      baseUrl,
      (event) => {
        if (event.type === 'server.hello') {
          if (this.sessionId && event.sessionId && this.sessionId !== event.sessionId) {
            this.sessionId = event.sessionId;
            void this.syncData(baseUrl, token);
          } else {
            this.sessionId = event.sessionId;
          }
        } else if (event.type === 'session.closed') {
          this.teardownLiveTransport();
          this.updateState({
            ...this.state,
            status: 'closed',
            wsConnected: false,
            sharedFiles: [],
            texts: [],
          });
        } else if (event.type === 'files.updated') {
          this.updateState({
            ...this.state,
            sharedFiles: event.items,
          });
        } else if (event.type === 'text.received') {
          if (!this.state.texts.some((t) => t.id === event.item.id)) {
            this.updateState({
              ...this.state,
              texts: [event.item, ...this.state.texts],
            });
          }
        }
      },
      (wsConnected) => {
        if (this.state.status === 'connected') {
          if (wsConnected) this.syncFailureCount = 0;
          this.updateState({ ...this.state, wsConnected });
        }
      },
      token
    );

    this.syncFailureCount = 0;
    this.syncTimer = setInterval(() => {
      if (this.state.status === 'connected') {
        void this.syncData(baseUrl, token).catch(() => {
          this.syncFailureCount += 1;
          if (this.syncFailureCount >= 3 && !this.state.wsConnected && this.state.status === 'connected') {
            this.teardownLiveTransport();
            this.updateState({
              ...this.state,
              status: 'error',
              wsConnected: false,
              error: `Lost connection to ${this.state.serverInfo?.deviceName ?? baseUrl}`,
            });
          }
        });
      }
    }, 4000);
  }

  private async syncData(baseUrl: string, token: string | null): Promise<void> {
    const [files, texts] = await Promise.all([
      fetchSharedFiles(baseUrl, token),
      fetchSessionTexts(baseUrl, token),
    ]);
    if (this.state.status !== 'connected' || this.state.baseUrl !== baseUrl) return;
    this.syncFailureCount = 0;
    this.updateState({
      ...this.state,
      sharedFiles: files,
      texts,
    });
  }

  private startUnlockPolling(baseUrl: string): void {
    this.stopUnlockPolling();
    this.unlockPollTimer = setInterval(() => {
      void fetchServerInfo(baseUrl)
        .then((latest) => {
          if (this.state.status !== 'locked' || this.state.baseUrl !== baseUrl) return;
          if (!latest.authRequired) {
            this.stopUnlockPolling();
            void this.activateConnectedSession(baseUrl, latest, null);
          }
        })
        .catch(() => {});
    }, 2000);
  }

  private stopUnlockPolling(): void {
    if (this.unlockPollTimer) {
      clearInterval(this.unlockPollTimer);
      this.unlockPollTimer = null;
    }
  }

  private teardownLiveTransport(): void {
    this.stopUnlockPolling();
    if (this.unsubWs) {
      this.unsubWs();
      this.unsubWs = null;
    }
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
  }

  private async executeSingleUpload(
    localTransferId: string,
    local: LocalFileToShare,
    baseUrl: string,
    authToken: string | null
  ): Promise<void> {
    if (this.cancelledUploadIds.has(localTransferId)) {
      this.updateUpload(localTransferId, { status: 'cancelled', speedBps: 0 });
      return;
    }

    this.updateUpload(localTransferId, {
      status: 'active',
      speedBps: 0,
      error: undefined,
    });

    try {
      const initRes = await fetch(`${baseUrl}${API_PATHS.TRANSFERS_INIT}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(authToken),
        },
        body: JSON.stringify({
          files: [
            {
              clientId: localTransferId,
              name: local.name,
              size: local.size,
              mimeType: local.mimeType,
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
      this.remoteTransferIds.set(localTransferId, entry.transferId);

      if (initData.status === 'pending_approval') {
        this.updateUpload(localTransferId, { status: 'pending_approval' });
        await this.waitForApproval(baseUrl, initData.batchId, authToken, localTransferId);
      }

      if (this.cancelledUploadIds.has(localTransferId)) {
        throw new Error('Transfer cancelled');
      }

      const resumeOffset = Math.max(0, Math.min(entry.offset ?? 0, local.size));
      this.updateUpload(localTransferId, {
        status: 'active',
        bytesTransferred: resumeOffset,
      });

      if (!(resumeOffset === local.size && local.size > 0)) {
        await this.driver.uploadFile({
          uploadUrl: `${baseUrl}${API_PATHS.transferUpload(entry.transferId)}`,
          fileUri: local.uri,
          fileName: local.name,
          mimeType: local.mimeType,
          totalBytes: local.size,
          resumeOffset,
          authToken,
          transferId: localTransferId,
          onProgress: (loaded, total, speedBps) => {
            this.updateUpload(localTransferId, {
              status: 'active',
              bytesTransferred: loaded,
              totalBytes: total || local.size,
              speedBps,
            });
          },
        });
      }

      this.updateUpload(localTransferId, {
        status: 'completed',
        bytesTransferred: local.size,
        speedBps: 0,
        updatedAt: Date.now(),
      });
    } catch (err) {
      const cancelled = this.cancelledUploadIds.has(localTransferId);
      this.updateUpload(localTransferId, {
        status: cancelled ? 'cancelled' : 'failed',
        speedBps: 0,
        updatedAt: Date.now(),
        error: cancelled ? undefined : err instanceof Error ? err.message : 'Upload failed',
      });
      if (!cancelled) throw err;
    } finally {
      this.remoteTransferIds.delete(localTransferId);
    }
  }

  private async waitForApproval(
    baseUrl: string,
    batchId: string,
    authToken: string | null,
    localTransferId: string
  ): Promise<void> {
    const url = `${baseUrl}${API_PATHS.transferBatchStatus(batchId)}`;
    while (true) {
      if (this.cancelledUploadIds.has(localTransferId) || this.state.status !== 'connected') {
        throw new Error('Transfer cancelled');
      }
      const res = await fetch(url, { headers: authHeaders(authToken) });
      if (!res.ok) {
        throw new Error(`Approval check failed (${res.status})`);
      }
      const data = (await res.json()) as { status: 'pending_approval' | 'approved' | 'rejected' };
      if (data.status === 'approved') return;
      if (data.status === 'rejected') {
        throw new Error('Transfer rejected by host');
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  private updateUpload(transferId: string, patch: Partial<TransferItem>): void {
    this.updateState({
      ...this.state,
      uploads: this.state.uploads.map((u) => (u.id === transferId ? { ...u, ...patch } : u)),
    });
  }

  private setReceivedFileState(fileId: string, next: RemoteFileReceiveState): void {
    this.updateState({
      ...this.state,
      receivedFiles: {
        ...this.state.receivedFiles,
        [fileId]: next,
      },
    });
  }

  private updateState(next: RemoteSessionState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}
