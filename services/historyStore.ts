import type { TransferItem } from '../shared/protocol';
import type { TransferStorePort } from './ports/transferStorePort';

export interface HistoryStorageDriver {
  readText(): Promise<string | null>;
  writeText(content: string): Promise<void>;
}

export class PersistentTransferStore implements TransferStorePort {
  private cache: Map<string, TransferItem> | null = null;

  constructor(private readonly driver: HistoryStorageDriver) {}

  async save(item: TransferItem): Promise<void> {
    const map = await this.ensureLoaded();
    map.set(item.id, item);
    await this.flush(map);
  }

  async list(): Promise<TransferItem[]> {
    const map = await this.ensureLoaded();
    return [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async clear(): Promise<void> {
    const map = await this.ensureLoaded();
    map.clear();
    await this.flush(map);
  }

  private async ensureLoaded(): Promise<Map<string, TransferItem>> {
    if (this.cache) return this.cache;
    const map = new Map<string, TransferItem>();
    try {
      const raw = await this.driver.readText();
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (entry && typeof entry === 'object' && typeof (entry as TransferItem).id === 'string') {
              const item = entry as TransferItem;
              map.set(item.id, item);
            }
          }
        }
      }
    } catch {
      // Corrupt or unreadable history file resets cleanly
    }
    this.cache = map;
    return map;
  }

  private async flush(map: Map<string, TransferItem>): Promise<void> {
    const sorted = [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 200);
    await this.driver.writeText(JSON.stringify(sorted));
  }
}

export function createBrowserHistoryDriver(storageKey = 'rdrop.transferHistory.v1'): HistoryStorageDriver {
  return {
    async readText() {
      if (typeof localStorage === 'undefined') return null;
      return localStorage.getItem(storageKey);
    },
    async writeText(content: string) {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(storageKey, content);
    },
  };
}
