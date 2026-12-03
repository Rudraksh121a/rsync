import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type HistoryStorageDriver, PersistentTransferStore } from '../../services/historyStore';
import type { TransferItem } from '../../shared/protocol';

function createNodeFileDriver(filePath: string): HistoryStorageDriver {
  return {
    async readText() {
      return existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
    },
    async writeText(content: string) {
      writeFileSync(filePath, content, 'utf8');
    },
  };
}

describe('services/historyStore', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'rdrop-history-'));
  });

  afterAll(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('persists, sorts newest-first, deduplicates by id, and clears transfer history', async () => {
    const filePath = join(tempDir, 'history.json');
    const store = new PersistentTransferStore(createNodeFileDriver(filePath));

    const tx1: TransferItem = {
      id: 'tx-1',
      fileName: 'photo.jpg',
      mimeType: 'image/jpeg',
      totalBytes: 2048,
      bytesTransferred: 2048,
      speedBps: 0,
      direction: 'android_to_pc',
      status: 'completed',
      peerName: 'Chrome',
      createdAt: 1000,
      updatedAt: 1000,
    };

    const tx2: TransferItem = {
      id: 'tx-2',
      fileName: 'notes.pdf',
      relativePath: 'docs/notes.pdf',
      mimeType: 'application/pdf',
      totalBytes: 4096,
      bytesTransferred: 1024,
      speedBps: 0,
      direction: 'pc_to_android',
      status: 'failed',
      peerName: 'Firefox',
      createdAt: 1500,
      updatedAt: 2000,
      error: 'Interrupted',
    };

    await store.save(tx1);
    await store.save(tx2);

    const reloaded = new PersistentTransferStore(createNodeFileDriver(filePath));
    const items = await reloaded.list();
    expect(items).toHaveLength(2);
    expect(items[0]?.id).toBe('tx-2');
    expect(items[1]?.id).toBe('tx-1');

    await reloaded.save({ ...tx2, status: 'completed', bytesTransferred: 4096, updatedAt: 3000 });
    const afterUpdate = await reloaded.list();
    expect(afterUpdate).toHaveLength(2);
    expect(afterUpdate[0]?.status).toBe('completed');

    await reloaded.clear();
    expect(await reloaded.list()).toHaveLength(0);
  });
});
