import { describe, expect, it } from 'bun:test';
import { FileTransferService } from '../../services/fileTransfer';
import { FakeLocalServerPort, FakeTransferStorePort } from '../helpers/fakes';

describe('services/fileTransfer', () => {
  it('shares/removes files, rejects empty text, and handles deduplicated text events', async () => {
    const server = new FakeLocalServerPort();
    const store = new FakeTransferStorePort();
    const svc = new FileTransferService(server, store, 'Pixel 8');

    let latestCount = 0;
    const unsub = svc.subscribe((s) => {
      latestCount = s.sharedFiles.length;
    });

    const shared = await svc.addSharedFiles([
      {
        id: 'f-1',
        name: 'slides.pdf',
        uri: 'content://docs/1',
        size: 4096,
        mimeType: 'application/pdf',
      },
      {
        id: 'f-2',
        name: 'photo.png',
        uri: 'content://docs/2',
        size: 2048,
        mimeType: 'image/png',
      },
    ]);
    expect(shared).toHaveLength(2);
    expect(latestCount).toBe(2);

    await svc.removeSharedFile('f-1');
    expect(svc.getState().sharedFiles).toHaveLength(1);
    expect(svc.getState().sharedFiles[0]?.id).toBe('f-2');

    await expect(svc.sendText('   ')).rejects.toThrow('Cannot send empty text');

    const sent = await svc.sendText('https://getunidrop.app');
    expect(sent.kind).toBe('link');
    expect(svc.getState().texts).toHaveLength(1);

    const remoteItem = {
      id: 'txt-remote-1',
      content: 'const x = 1;\nconsole.log(x);',
      kind: 'code' as const,
      sender: 'Chrome on Linux',
      createdAt: 2000,
    };
    server.emit({ type: 'text.received', item: remoteItem });
    server.emit({ type: 'text.received', item: remoteItem });
    expect(svc.getState().texts).toHaveLength(2);
    expect(svc.getState().texts[0]?.id).toBe('txt-remote-1');

    unsub();
    svc.dispose();
  });

  it('throttles rapid sub-1% progress bursts while emitting meaningful updates', async () => {
    let fakeNow = 1000;
    const server = new FakeLocalServerPort();
    const store = new FakeTransferStorePort();
    const svc = new FileTransferService(server, store, 'Pixel 8', {
      now: () => fakeNow,
      progressThrottleMs: 150,
    });

    let notifications = 0;
    const unsub = svc.subscribe(() => {
      notifications += 1;
    });
    notifications = 0; // ignore initial subscribe push

    // Initial progress event (0.1%) -> emitted immediately
    server.emit({
      type: 'transfer.progress',
      transferId: 'tx-burst',
      fileName: 'movie.mkv',
      direction: 'android_to_pc',
      bytesTransferred: 100,
      totalBytes: 100_000,
      speedBps: 50_000,
      status: 'active',
      peerName: 'Chrome',
    });
    expect(notifications).toBe(1);

    // 20ms later and only +0.2% delta -> throttled
    fakeNow = 1020;
    server.emit({
      type: 'transfer.progress',
      transferId: 'tx-burst',
      fileName: 'movie.mkv',
      direction: 'android_to_pc',
      bytesTransferred: 300,
      totalBytes: 100_000,
      speedBps: 50_000,
      status: 'active',
      peerName: 'Chrome',
    });
    expect(notifications).toBe(1);

    // +2% delta -> emitted immediately even before 150ms
    fakeNow = 1040;
    server.emit({
      type: 'transfer.progress',
      transferId: 'tx-burst',
      fileName: 'movie.mkv',
      direction: 'android_to_pc',
      bytesTransferred: 2500,
      totalBytes: 100_000,
      speedBps: 50_000,
      status: 'active',
      peerName: 'Chrome',
    });
    expect(notifications).toBe(2);

    // >= 150ms elapsed with small delta -> emitted
    fakeNow = 1200;
    server.emit({
      type: 'transfer.progress',
      transferId: 'tx-burst',
      fileName: 'movie.mkv',
      direction: 'android_to_pc',
      bytesTransferred: 2600,
      totalBytes: 100_000,
      speedBps: 50_000,
      status: 'active',
      peerName: 'Chrome',
    });
    expect(notifications).toBe(3);

    unsub();
    svc.dispose();
  });

  it('tracks completion, history loading, clearing, cancel, and retry callbacks', async () => {
    const server = new FakeLocalServerPort();
    const store = new FakeTransferStorePort();
    const retriedIds: string[] = [];
    const svc = new FileTransferService(server, store, 'Pixel 8', {
      onRetryRequested: async (item) => {
        retriedIds.push(item.id);
      },
    });

    server.emit({
      type: 'transfer.state',
      transferId: 'tx-fail',
      fileName: 'archive.zip',
      direction: 'pc_to_android',
      totalBytes: 5000,
      status: 'failed',
      peerName: 'Firefox',
      error: 'Socket reset',
    });

    await svc.retryTransfer('tx-fail');
    expect(retriedIds).toEqual(['tx-fail']);

    server.emit({
      type: 'transfer.state',
      transferId: 'tx-1',
      fileName: 'video.mp4',
      direction: 'pc_to_android',
      totalBytes: 1000,
      status: 'completed',
      peerName: 'Firefox',
      localUri: 'file:///sdcard/Download/RDrop/video.mp4',
    });

    const completed = svc.getState().transfers.find((t) => t.id === 'tx-1');
    expect(completed?.status).toBe('completed');
    expect(completed?.bytesTransferred).toBe(1000);

    const freshSvc = new FileTransferService(server, store, 'Pixel 8');
    const loaded = await freshSvc.loadHistory();
    expect(loaded).toHaveLength(2);

    await freshSvc.clearHistory();
    expect(freshSvc.getState().transfers).toHaveLength(0);
    expect(await store.list()).toHaveLength(0);

    await svc.cancelTransfer('tx-2');
    expect(server.cancelledTransferIds).toContain('tx-2');

    // Receiver approval flow (FR-052)
    server.emit({
      type: 'pairing.approval_required',
      batchId: 'batch-99',
      peerName: 'Chrome',
      files: [{ name: 'doc.pdf', size: 2048 }],
    });
    expect(svc.getState().pendingApprovals).toHaveLength(1);
    await svc.approveBatch('batch-99');
    expect(server.approvedBatchIds).toContain('batch-99');
    expect(svc.getState().pendingApprovals).toHaveLength(0);

    server.emit({
      type: 'pairing.approval_required',
      batchId: 'batch-100',
      peerName: 'Firefox',
      files: [{ name: 'unknown.exe', size: 4096 }],
    });
    await svc.rejectBatch('batch-100');
    expect(server.rejectedBatchIds).toContain('batch-100');
    expect(svc.getState().pendingApprovals).toHaveLength(0);

    freshSvc.dispose();
    svc.dispose();
  });

  it('tracks saved transfers and clears all session content on endSession or session.closed', async () => {
    const server = new FakeLocalServerPort();
    const store = new FakeTransferStorePort();
    const svc = new FileTransferService(server, store, 'Pixel 8');

    await svc.addSharedFiles([
      {
        id: 'sf-1',
        name: 'report.pdf',
        uri: 'content://docs/report.pdf',
        size: 1024,
        mimeType: 'application/pdf',
      },
    ]);
    await svc.sendText('hello session');
    server.emit({
      type: 'transfer.state',
      transferId: 'tx-rx-1',
      fileName: 'photo.jpg',
      direction: 'pc_to_android',
      totalBytes: 2048,
      status: 'completed',
      peerName: 'PC Browser',
      localUri: 'file:///cache/rdrop_session/photo.jpg',
    });

    svc.markTransferSaved('tx-rx-1', 'Downloads/RSync/photo.jpg');
    expect(svc.getState().transfers[0]?.savedPath).toBe('Downloads/RSync/photo.jpg');
    expect(svc.getState().texts).toHaveLength(1);
    expect(svc.getState().sharedFiles).toHaveLength(1);

    await svc.endSession();
    expect(svc.getState().texts).toHaveLength(0);
    expect(svc.getState().sharedFiles).toHaveLength(0);
    expect(svc.getState().transfers).toHaveLength(0);
    expect(svc.getState().pendingApprovals).toHaveLength(0);
    expect(server.sharedFiles).toHaveLength(0);
    expect(await store.list()).toHaveLength(0);

    // Also clears automatically when session.closed event arrives
    await svc.sendText('another note');
    expect(svc.getState().texts).toHaveLength(1);
    server.emit({ type: 'session.closed' });
    await new Promise((r) => setTimeout(r, 10));
    expect(svc.getState().texts).toHaveLength(0);

    svc.dispose();
  });
});
