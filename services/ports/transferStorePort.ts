import type { TransferItem } from '../../shared/protocol';

export interface TransferStorePort {
  save(item: TransferItem): Promise<void>;
  list(): Promise<TransferItem[]>;
  clear(): Promise<void>;
}
