import type { SharedFileMeta, TextItem, TransferItem } from '../shared/protocol';

export type MediaCategory = 'IMG' | 'VID' | 'DOC' | 'FILE';

export type ChatTimelineEntry =
  | {
      kind: 'text';
      id: string;
      createdAt: number;
      isOutgoing: boolean;
      sender: string;
      text: TextItem;
    }
  | {
      kind: 'shared_file';
      id: string;
      createdAt: number;
      isOutgoing: boolean;
      sender: string;
      category: MediaCategory;
      file: SharedFileMeta;
      transfer?: TransferItem;
    }
  | {
      kind: 'transfer';
      id: string;
      createdAt: number;
      isOutgoing: boolean;
      sender: string;
      category: MediaCategory;
      transfer: TransferItem;
    };

export function classifyMimeCategory(mimeType: string, fileName: string): MediaCategory {
  const mime = mimeType.toLowerCase();
  const lower = fileName.toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|heic|svg)$/.test(lower)) {
    return 'IMG';
  }
  if (mime.startsWith('video/') || /\.(mp4|mkv|mov|webm|avi|3gp)$/.test(lower)) {
    return 'VID';
  }
  if (
    mime === 'application/pdf' ||
    mime.includes('word') ||
    mime.includes('excel') ||
    mime.includes('powerpoint') ||
    mime.startsWith('text/') ||
    /\.(pdf|docx?|xlsx?|pptx?|txt|md|csv|json)$/.test(lower)
  ) {
    return 'DOC';
  }
  return 'FILE';
}

export function buildChatTimeline(params: {
  texts: readonly TextItem[];
  sharedFiles: readonly SharedFileMeta[];
  transfers: readonly TransferItem[];
  localSenderName: string;
  perspective: 'android' | 'web';
}): ChatTimelineEntry[] {
  const entries: ChatTimelineEntry[] = [];

  for (const text of params.texts) {
    const isAndroidSender = text.sender === params.localSenderName;
    const isOutgoing = params.perspective === 'android' ? isAndroidSender : !isAndroidSender;
    entries.push({
      kind: 'text',
      id: `text-${text.id}`,
      createdAt: text.createdAt,
      isOutgoing,
      sender: text.sender,
      text,
    });
  }

  const sharedFileIds = new Set(params.sharedFiles.map((file) => file.id));
  const mergedTransferByFileId = new Map<string, TransferItem>();
  for (const tx of params.transfers) {
    if (tx.direction === 'android_to_pc' && tx.id.startsWith('share-')) {
      const fileId = tx.id.slice('share-'.length);
      if (sharedFileIds.has(fileId)) {
        const prev = mergedTransferByFileId.get(fileId);
        if (!prev || tx.updatedAt >= prev.updatedAt) {
          mergedTransferByFileId.set(fileId, tx);
        }
      }
    }
  }

  for (const file of params.sharedFiles) {
    entries.push({
      kind: 'shared_file',
      id: `shared-${file.id}`,
      createdAt: file.addedAt,
      isOutgoing: params.perspective === 'android',
      sender: params.perspective === 'android' ? params.localSenderName : 'Android',
      category: classifyMimeCategory(file.mimeType, file.name),
      file,
      transfer: mergedTransferByFileId.get(file.id),
    });
  }

  for (const tx of params.transfers) {
    if (
      tx.direction === 'android_to_pc' &&
      tx.id.startsWith('share-') &&
      sharedFileIds.has(tx.id.slice('share-'.length))
    ) {
      continue;
    }
    const isOutgoing =
      params.perspective === 'android'
        ? tx.direction === 'android_to_pc'
        : tx.direction === 'pc_to_android';
    entries.push({
      kind: 'transfer',
      id: `tx-${tx.id}`,
      createdAt: tx.createdAt,
      isOutgoing,
      sender: isOutgoing ? 'You' : tx.peerName,
      category: classifyMimeCategory(tx.mimeType, tx.fileName),
      transfer: tx,
    });
  }

  // Chronological oldest-to-newest like WhatsApp
  return entries.sort((a, b) => a.createdAt - b.createdAt);
}
