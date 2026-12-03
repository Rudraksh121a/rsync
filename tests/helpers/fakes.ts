import type {
  LocalFileToShare,
  LocalServerEvent,
  LocalServerPort,
  StartServerOptions,
  StartServerResult,
} from '../../services/ports/localServerPort';
import type { TransferStorePort } from '../../services/ports/transferStorePort';
import type {
  NetworkInterfaceInfo,
  SharedFileMeta,
  TextItem,
  TextKind,
  TransferItem,
} from '../../shared/protocol';

export class FakeLocalServerPort implements LocalServerPort {
  public startedWith: StartServerOptions | null = null;
  public stoppedCount = 0;
  public sharedFiles: SharedFileMeta[] = [];
  public sentTexts: TextItem[] = [];
  public cancelledTransferIds: string[] = [];
  public approvedBatchIds: string[] = [];
  public rejectedBatchIds: string[] = [];
  public interfaces: NetworkInterfaceInfo[] = [
    { name: 'wlan0', address: '192.168.1.42', kind: 'wifi' },
  ];
  public failNextStartWith: Error | null = null;

  private listeners = new Set<(event: LocalServerEvent) => void>();
  private nextTextId = 1;

  async startServer(options: StartServerOptions): Promise<StartServerResult> {
    if (this.failNextStartWith) {
      const err = this.failNextStartWith;
      this.failNextStartWith = null;
      throw err;
    }
    this.startedWith = options;
    const primary =
      this.interfaces.find((iface) => iface.kind === 'wifi' || iface.kind === 'hotspot')
        ?.address ??
      this.interfaces[0]?.address ??
      '127.0.0.1';
    return {
      port: options.port,
      interfaces: this.interfaces,
      primaryAddress: primary,
    };
  }

  async stopServer(): Promise<void> {
    this.stoppedCount += 1;
    this.startedWith = null;
  }

  async getInterfaces(): Promise<NetworkInterfaceInfo[]> {
    return this.interfaces;
  }

  async setSharedFiles(files: LocalFileToShare[]): Promise<SharedFileMeta[]> {
    this.sharedFiles = files.map((file, idx) => ({
      id: file.id,
      name: file.name,
      size: file.size,
      mimeType: file.mimeType,
      addedAt: 1000 + idx,
    }));
    return this.sharedFiles;
  }

  async sendText(content: string, kind: TextKind, sender: string): Promise<TextItem> {
    const item: TextItem = {
      id: `txt-${this.nextTextId++}`,
      content,
      kind,
      sender,
      createdAt: Date.now(),
    };
    this.sentTexts.push(item);
    return item;
  }

  async cancelTransfer(transferId: string): Promise<void> {
    this.cancelledTransferIds.push(transferId);
  }

  async approveBatch(batchId: string): Promise<void> {
    this.approvedBatchIds.push(batchId);
  }

  async rejectBatch(batchId: string): Promise<void> {
    this.rejectedBatchIds.push(batchId);
  }

  subscribe(listener: (event: LocalServerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: LocalServerEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

export class FakeTransferStorePort implements TransferStorePort {
  private items = new Map<string, TransferItem>();

  async save(item: TransferItem): Promise<void> {
    this.items.set(item.id, item);
  }

  async list(): Promise<TransferItem[]> {
    return [...this.items.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async clear(): Promise<void> {
    this.items.clear();
  }
}
