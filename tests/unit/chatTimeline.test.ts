import { describe, expect, it } from 'bun:test';
import { buildChatTimeline, classifyMimeCategory } from '../../services/chatTimeline';

describe('services/chatTimeline', () => {
  it('classifies images, videos, documents, and generic files accurately', () => {
    expect(classifyMimeCategory('image/jpeg', 'pic.jpg')).toBe('IMG');
    expect(classifyMimeCategory('video/mp4', 'clip.mp4')).toBe('VID');
    expect(classifyMimeCategory('application/pdf', 'notes.pdf')).toBe('DOC');
    expect(classifyMimeCategory('application/octet-stream', 'archive.bin')).toBe('FILE');
    expect(classifyMimeCategory('application/octet-stream', 'movie.mkv')).toBe('VID');
  });

  it('builds a chronological WhatsApp-style timeline with incoming/outgoing perspective', () => {
    const timeline = buildChatTimeline({
      localSenderName: 'Pixel 8',
      perspective: 'android',
      texts: [
        { id: 't1', content: 'Hello from PC', kind: 'text', sender: 'PC Browser', createdAt: 200 },
        { id: 't2', content: 'Hello from Phone', kind: 'text', sender: 'Pixel 8', createdAt: 100 },
      ],
      sharedFiles: [
        { id: 'f1', name: 'photo.png', size: 1024, mimeType: 'image/png', addedAt: 300 },
      ],
      transfers: [
        {
          id: 'tx1',
          fileName: 'report.pdf',
          mimeType: 'application/pdf',
          totalBytes: 4096,
          bytesTransferred: 4096,
          speedBps: 0,
          direction: 'pc_to_android',
          status: 'completed',
          peerName: 'Chrome',
          createdAt: 400,
          updatedAt: 400,
        },
      ],
    });

    expect(timeline.map((e) => e.id)).toEqual(['text-t2', 'text-t1', 'shared-f1', 'tx-tx1']);
    expect(timeline[0]?.isOutgoing).toBe(true);
    expect(timeline[1]?.isOutgoing).toBe(false);
    expect(timeline[2]?.isOutgoing).toBe(true);
    expect(timeline[3]?.isOutgoing).toBe(false);
  });

  it('merges android_to_pc share transfer into its shared_file bubble without duplicating chat entries', () => {
    const timeline = buildChatTimeline({
      localSenderName: 'Pixel 8',
      perspective: 'android',
      texts: [],
      sharedFiles: [
        { id: 'vid1', name: 'video.mp4', size: 10_000_000, mimeType: 'video/mp4', addedAt: 500 },
      ],
      transfers: [
        {
          id: 'share-vid1',
          fileName: 'video.mp4',
          mimeType: 'video/mp4',
          totalBytes: 10_000_000,
          bytesTransferred: 5_000_000,
          speedBps: 2_000_000,
          direction: 'android_to_pc',
          status: 'active',
          peerName: 'Web Browser',
          createdAt: 501,
          updatedAt: 502,
        },
      ],
    });

    expect(timeline).toHaveLength(1);
    expect(timeline[0]?.kind).toBe('shared_file');
    if (timeline[0]?.kind === 'shared_file') {
      expect(timeline[0].transfer?.status).toBe('active');
      expect(timeline[0].transfer?.bytesTransferred).toBe(5_000_000);
    }
  });
});
