import {
  detectTextKind,
  type SharedFileMeta,
  type TextItem,
  type TextKind,
  type TransferItem,
} from '../shared/protocol';
import type {
  LocalFileToShare,
  LocalServerEvent,
  LocalServerPort,
  PendingApprovalBatch,
} from './ports/localServerPort';
import type { TransferStorePort } from './ports/transferStorePort';

export interface FileTransferState {
  sharedFiles: SharedFileMeta[];
  texts: TextItem[];
  transfers: TransferItem[];
  pendingApprovals: PendingApprovalBatch[];
}

export interface FileTransferOptions {
  now?: () => number;
  progressThrottleMs?: number;
  onRetryRequested?: (item: TransferItem) => Promise<void>;
}

interface ProgressCheckpoint {
  emittedAt: number;
  percent: number;
}

export class FileTransferService {
  private sharedSources: LocalFileToShare[] = [];
  private state: FileTransferState = {
    sharedFiles: [],
    texts: [],
    transfers: [],
    pendingApprovals: [],
  };
  private listeners = new Set<(state: FileTransferState) => void>();
  private progressCheckpoints = new Map<string, ProgressCheckpoint>();
  private unsubscribeServer: () => void;
  private readonly now: () => number;
  private readonly progressThrottleMs: number;
  private readonly onRetryRequested?: (item: TransferItem) => Promise<void>;

  constructor(
    private readonly serverPort: LocalServerPort,
    private readonly transferStore: TransferStorePort,
    private readonly deviceName: string,
    options: FileTransferOptions = {}
  ) {
    this.now = options.now ?? (() => Date.now());
    this.progressThrottleMs = options.progressThrottleMs ?? 150;
    this.onRetryRequested = options.onRetryRequested;
    this.unsubscribeServer = this.serverPort.subscribe((event) => {
      this.handleServerEvent(event);
    });
  }

  getState(): FileTransferState {
    return this.state;
  }

  getSharedFileUri(fileId: string): string | undefined {
    return this.sharedSources.find((item) => item.id === fileId)?.uri;
  }

  subscribe(listener: (state: FileTransferState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async loadHistory(): Promise<TransferItem[]> {
    const history = await this.transferStore.list();
    this.updateState({
      ...this.state,
      transfers: history,
    });
    return history;
  }

  async addSharedFiles(files: LocalFileToShare[]): Promise<SharedFileMeta[]> {
    const existingById = new Map(this.sharedSources.map((item) => [item.id, item]));
    for (const file of files) {
      existingById.set(file.id, file);
    }
    this.sharedSources = [...existingById.values()];
    const meta = await this.serverPort.setSharedFiles(this.sharedSources);
    this.updateState({
      ...this.state,
      sharedFiles: meta,
    });
    return meta;
  }

  async removeSharedFile(fileId: string): Promise<SharedFileMeta[]> {
    this.sharedSources = this.sharedSources.filter((item) => item.id !== fileId);
    const meta = await this.serverPort.setSharedFiles(this.sharedSources);
    this.updateState({
      ...this.state,
      sharedFiles: meta,
    });
    return meta;
  }

  async sendText(content: string, kindOverride?: TextKind): Promise<TextItem> {
    const trimmed = content.trim();
    if (!trimmed) {
      throw new Error('Cannot send empty text');
    }
    const kind = kindOverride ?? detectTextKind(trimmed);
    const item = await this.serverPort.sendText(trimmed, kind, this.deviceName);
    this.prependText(item);
    return item;
  }

  async cancelTransfer(transferId: string): Promise<void> {
    await this.serverPort.cancelTransfer(transferId);
  }

  async approveBatch(batchId: string): Promise<void> {
    await this.serverPort.approveBatch?.(batchId);
    this.updateState({
      ...this.state,
      pendingApprovals: this.state.pendingApprovals.filter((b) => b.batchId !== batchId),
    });
  }

  async rejectBatch(batchId: string): Promise<void> {
    await this.serverPort.rejectBatch?.(batchId);
    this.updateState({
      ...this.state,
      pendingApprovals: this.state.pendingApprovals.filter((b) => b.batchId !== batchId),
    });
  }

  async retryTransfer(transferId: string): Promise<void> {
    const target = this.state.transfers.find((tx) => tx.id === transferId);
    if (!target) {
      throw new Error(`Unknown transfer: ${transferId}`);
    }
    if (this.onRetryRequested) {
      await this.onRetryRequested(target);
    }
  }

  async clearHistory(): Promise<void> {
    await this.transferStore.clear();
    this.updateState({
      ...this.state,
      transfers: this.state.transfers.filter(
        (tx) => tx.status === 'active' || tx.status === 'queued' || tx.status === 'pending_approval'
      ),
    });
  }

  /** Mark a session transfer as explicitly saved to user storage (e.g. Downloads/RSync). */
  markTransferSaved(transferId: string, savedPath: string): void {
    const existing = this.state.transfers.find((tx) => tx.id === transferId);
    if (!existing) return;
    const updated: TransferItem = {
      ...existing,
      savedPath,
      updatedAt: this.now(),
    };
    this.updateState({
      ...this.state,
      transfers: this.state.transfers.map((tx) => (tx.id === transferId ? updated : tx)),
    });
  }

  /** Clear all ephemeral session content (texts, shared files, transfers, approvals) when server stops. */
  async endSession(): Promise<void> {
    const hadShared = this.sharedSources.length > 0;
    this.sharedSources = [];
    this.progressCheckpoints.clear();
    if (hadShared) {
      await this.serverPort.setSharedFiles([]).catch(() => {});
    }
    await this.transferStore.clear();
    this.updateState({
      sharedFiles: [],
      texts: [],
      transfers: [],
      pendingApprovals: [],
    });
  }

  dispose(): void {
    this.unsubscribeServer();
    this.listeners.clear();
    this.progressCheckpoints.clear();
  }

  private handleServerEvent(event: LocalServerEvent): void {
    if (event.type === 'session.closed') {
      void this.endSession();
      return;
    }

    if (event.type === 'text.received') {
      this.prependText(event.item);
      return;
    }

    if (event.type === 'pairing.approval_required') {
      if (!this.state.pendingApprovals.some((b) => b.batchId === event.batchId)) {
        this.updateState({
          ...this.state,
          pendingApprovals: [
            {
              batchId: event.batchId,
              peerName: event.peerName,
              files: event.files,
              createdAt: this.now(),
            },
            ...this.state.pendingApprovals,
          ],
        });
      }
      return;
    }

    if (event.type === 'transfer.progress') {
      const now = this.now();
      const existing = this.state.transfers.find((item) => item.id === event.transferId);
      const updated: TransferItem = {
        id: event.transferId,
        fileName: event.fileName,
        mimeType: existing?.mimeType ?? 'application/octet-stream',
        totalBytes: event.totalBytes,
        bytesTransferred: event.bytesTransferred,
        speedBps: event.speedBps,
        direction: event.direction,
        status: event.status,
        peerName: event.peerName,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        localUri: existing?.localUri,
        savedPath: existing?.savedPath,
      };

      const percent =
        event.totalBytes > 0 ? Math.floor((event.bytesTransferred / event.totalBytes) * 100) : 100;
      const prev = this.progressCheckpoints.get(event.transferId);
      const shouldEmit =
        !prev ||
        now - prev.emittedAt >= this.progressThrottleMs ||
        percent - prev.percent >= 1 ||
        event.bytesTransferred >= event.totalBytes;

      if (!shouldEmit) {
        // Keep internal snapshot fresh without triggering UI re-render storm
        this.state = {
          ...this.state,
          transfers: [updated, ...this.state.transfers.filter((tx) => tx.id !== updated.id)],
        };
        return;
      }

      this.progressCheckpoints.set(event.transferId, { emittedAt: now, percent });
      this.upsertTransfer(updated);
      return;
    }

    if (event.type === 'transfer.state') {
      const now = this.now();
      const existing = this.state.transfers.find((item) => item.id === event.transferId);
      const completedBytes =
        event.status === 'completed'
          ? event.totalBytes
          : (existing?.bytesTransferred ?? 0);

      this.progressCheckpoints.delete(event.transferId);

      const updated: TransferItem = {
        id: event.transferId,
        fileName: event.fileName,
        mimeType: existing?.mimeType ?? 'application/octet-stream',
        totalBytes: event.totalBytes,
        bytesTransferred: completedBytes,
        speedBps: 0,
        direction: event.direction,
        status: event.status,
        peerName: event.peerName,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        localUri: event.localUri ?? existing?.localUri,
        savedPath: existing?.savedPath,
        error: event.error,
      };
      this.upsertTransfer(updated);
      if (
        event.status === 'completed' ||
        event.status === 'failed' ||
        event.status === 'cancelled'
      ) {
        void this.transferStore.save(updated);
      }
    }
  }

  private prependText(item: TextItem): void {
    if (this.state.texts.some((existing) => existing.id === item.id)) {
      return;
    }
    this.updateState({
      ...this.state,
      texts: [item, ...this.state.texts],
    });
  }

  private upsertTransfer(item: TransferItem): void {
    const others = this.state.transfers.filter((tx) => tx.id !== item.id);
    this.updateState({
      ...this.state,
      transfers: [item, ...others],
    });
  }

  private updateState(next: FileTransferState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}
