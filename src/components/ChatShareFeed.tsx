import * as Clipboard from 'expo-clipboard';
import React, { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import type { ChatTimelineEntry, MediaCategory } from '../../services/chatTimeline';
import type { LocalFileToShare } from '../../services/ports/localServerPort';
import { formatBytes, formatSpeed } from '../../services/security';
import { themeColors } from '../../shared/theme';
import { FilePicker } from './FilePicker';

export interface SharedFileReceiveProgress {
  status: 'receiving' | 'ready' | 'failed';
  loaded: number;
  total: number;
  speedBps: number;
  blobUrl?: string;
  autoSavePending?: boolean;
}

interface ChatShareFeedProps {
  entries: ChatTimelineEntry[];
  disabled?: boolean;
  starting?: boolean;
  fillHeight?: boolean;
  savedEntryIds?: ReadonlySet<string>;
  sharedFileProgress?: Record<string, SharedFileReceiveProgress>;
  unsavedCount?: number;
  saveFolderLabel?: string;
  emptyTitle?: string;
  emptySubtitle?: string;
  onSendText: (content: string) => Promise<void>;
  onStartSharing?: () => void;
  onScanQr?: () => void;
  onShowConnection?: () => void;
  onAndroidFilesPicked?: (files: LocalFileToShare[]) => void;
  onWebFilesPicked?: (files: File[]) => void;
  onViewEntry?: (entry: ChatTimelineEntry) => void;
  onSaveEntry?: (entry: ChatTimelineEntry) => void;
  onSaveAll?: () => void;
  onRemoveSharedFile?: (fileId: string) => void;
  onDownloadSharedFile?: (fileId: string) => void;
  onCancelTransfer?: (transferId: string) => void;
  onRetryTransfer?: (transferId: string) => void;
  onClearHistory?: () => void;
  onDisabledInteract?: () => void;
}

function formatMessageTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function SendPaperPlaneIcon({ color }: { color: string }) {
  return (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Path
        d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function CategoryBadge({
  category,
  inverted,
}: {
  category: MediaCategory;
  inverted: boolean;
}) {
  return (
    <View
      className="h-9 w-9 items-center justify-center rounded-xl"
      style={{
        backgroundColor: inverted ? 'rgba(255,255,255,0.16)' : themeColors.background,
      }}>
      <Text
        className={`text-[10px] font-bold ${
          inverted ? 'text-white' : 'text-primary'
        }`}>
        {category}
      </Text>
    </View>
  );
}

export function ChatShareFeed({
  entries,
  disabled = false,
  starting = false,
  fillHeight = true,
  savedEntryIds,
  sharedFileProgress,
  unsavedCount = 0,
  saveFolderLabel = 'Downloads/RSync',
  emptyTitle,
  emptySubtitle,
  onSendText,
  onStartSharing,
  onScanQr,
  onShowConnection,
  onAndroidFilesPicked,
  onWebFilesPicked,
  onViewEntry,
  onSaveEntry,
  onSaveAll,
  onRemoveSharedFile,
  onDownloadSharedFile,
  onCancelTransfer,
  onRetryTransfer,
  onClearHistory,
  onDisabledInteract,
}: ChatShareFeedProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 60);
    return () => clearTimeout(timer);
  }, [entries.length]);

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending || disabled) return;
    setSending(true);
    try {
      await onSendText(trimmed);
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  const handlePasteFromClipboard = async () => {
    if (disabled) return;
    try {
      const clip = await Clipboard.getStringAsync();
      if (clip.trim()) {
        setDraft((prev) => (prev ? `${prev}\n${clip.trim()}` : clip.trim()));
        setAttachOpen(false);
      }
    } catch {
      // Clipboard may be restricted on plain HTTP web origins
    }
  };

  const handleCopy = async (id: string, value: string) => {
    try {
      await Clipboard.setStringAsync(value);
    } catch {
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const el = document.createElement('textarea');
        el.value = value;
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
    }
    setCopiedId(id);
    setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr));
    }, 1500);
  };

  const hasClearableHistory = entries.some(
    (entry) =>
      entry.kind === 'transfer' &&
      (entry.transfer.status === 'completed' ||
        entry.transfer.status === 'failed' ||
        entry.transfer.status === 'cancelled')
  );
  const canSend = !disabled && !sending && draft.trim().length > 0;

  return (
    <View
      className={
        fillHeight
          ? 'flex-1 min-h-0'
          : 'overflow-hidden rounded-2xl bg-background'
      }
      style={
        fillHeight
          ? Platform.OS === 'web'
            ? {
                borderWidth: 1,
                borderColor: '#CFD6DA',
                borderRadius: 16,
                overflow: 'hidden',
              }
            : undefined
          : {
              height: 540,
              borderWidth: 1,
              borderColor: '#CFD6DA',
            }
      }>
      {/* Scrollable full-height chat canvas */}
      <ScrollView
        ref={scrollRef}
        className="flex-1 min-h-0"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 14,
          paddingVertical: 14,
          gap: 10,
          flexGrow: 1,
          justifyContent: entries.length === 0 ? 'center' : 'flex-start',
        }}>
        {(entries.length > 0 && ((hasClearableHistory && onClearHistory) || (unsavedCount > 0 && onSaveAll))) ? (
          <View className="mb-1 flex-row items-center justify-center gap-2">
            {unsavedCount > 0 && onSaveAll ? (
              <Pressable
                onPress={onSaveAll}
                className="rounded-full bg-primary px-3.5 py-1">
                <Text className="text-[11px] font-semibold text-white">
                  Save All ({unsavedCount})
                </Text>
              </Pressable>
            ) : null}
            {hasClearableHistory && onClearHistory ? (
              <Pressable
                onPress={onClearHistory}
                className="rounded-full bg-white px-3 py-1"
                style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
                <Text className="text-[11px] font-semibold text-label">
                  Clear Session
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {entries.length === 0 ? (
          <View
            className="mx-3 items-center rounded-2xl bg-white px-5 py-6"
            style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
            <Text className="text-base font-bold text-black">
              {emptyTitle ?? (disabled ? 'Ready to Share' : 'Sharing Is Active')}
            </Text>
            <Text className="mt-1.5 text-center text-xs leading-5 text-label">
              {emptySubtitle ??
                (disabled
                  ? 'Tap Start Sharing below to get your IP link and QR code, or scan another device QR to connect directly.'
                  : 'Open the IP link or QR code on another phone or PC. Send a message below or tap + to share files.')}
            </Text>

            {disabled && onStartSharing ? (
              <>
                <Pressable
                  onPress={onStartSharing}
                  disabled={starting}
                  style={({ pressed }) => ({
                    opacity: starting ? 0.65 : pressed ? 0.85 : 1,
                  })}
                  className="mt-4 w-full max-w-[260px] items-center justify-center rounded-2xl bg-primary px-6 py-3.5">
                  <Text className="text-sm font-bold text-white">
                    {starting ? 'Starting Server...' : 'Start Sharing'}
                  </Text>
                </Pressable>
                {onScanQr ? (
                  <Pressable
                    onPress={onScanQr}
                    style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}
                    className="mt-2.5 w-full max-w-[260px] items-center justify-center rounded-2xl bg-background px-6 py-3">
                    <Text className="text-xs font-bold text-primary">Scan QR to Connect</Text>
                  </Pressable>
                ) : null}
              </>
            ) : !disabled && onShowConnection ? (
              <Pressable
                onPress={onShowConnection}
                style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
                className="mt-4 rounded-xl bg-background px-4 py-2.5">
                <Text className="text-xs font-bold text-primary">Show QR Code & Link</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          entries.map((entry) => {
            const alignClass = entry.isOutgoing ? 'items-end' : 'items-start';
            const bubbleBg = entry.isOutgoing ? 'bg-primary' : 'bg-white';
            const cornerClass = entry.isOutgoing ? 'rounded-br-sm' : 'rounded-bl-sm';
            const primaryText = entry.isOutgoing ? 'text-white' : 'text-black';
            const mutedText = entry.isOutgoing ? 'text-white opacity-75' : 'text-label';
            const bubbleBorder = entry.isOutgoing
              ? undefined
              : { borderWidth: 1, borderColor: '#CFD6DA' };
            const timeStr = formatMessageTime(entry.createdAt);

            if (entry.kind === 'text') {
              const isLink = entry.text.kind === 'link';
              return (
                <View key={entry.id} className={alignClass}>
                  <View
                    className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 ${cornerClass} ${bubbleBg}`}
                    style={bubbleBorder}>
                    {!entry.isOutgoing ? (
                      <Text className="mb-0.5 text-[11px] font-bold text-primary">
                        {entry.sender}
                      </Text>
                    ) : null}

                    <Text
                      selectable
                      className={`text-sm leading-5 ${primaryText} ${
                        isLink ? 'underline' : ''
                      }`}
                      style={
                        entry.text.kind === 'code' ? { fontFamily: 'monospace' } : undefined
                      }>
                      {entry.text.content}
                    </Text>

                    <View className="mt-1.5 flex-row items-center justify-end gap-2">
                      {isLink ? (
                        <Pressable
                          onPress={() => void Linking.openURL(entry.text.content)}
                          className="rounded-md px-1.5 py-0.5"
                          style={{
                            backgroundColor: entry.isOutgoing
                              ? 'rgba(255,255,255,0.16)'
                              : themeColors.background,
                          }}>
                          <Text
                            className={`text-[10px] font-semibold ${
                              entry.isOutgoing ? 'text-white' : 'text-primary'
                            }`}>
                            Open
                          </Text>
                        </Pressable>
                      ) : null}
                      <Pressable
                        onPress={() => void handleCopy(entry.id, entry.text.content)}
                        className="rounded-md px-1.5 py-0.5"
                        style={{
                          backgroundColor: entry.isOutgoing
                            ? 'rgba(255,255,255,0.16)'
                            : themeColors.background,
                        }}>
                        <Text
                          className={`text-[10px] font-semibold ${
                            entry.isOutgoing ? 'text-white' : 'text-primary'
                          }`}>
                          {copiedId === entry.id ? 'Copied' : 'Copy'}
                        </Text>
                      </Pressable>
                      <Text className={`text-[10px] ${mutedText}`}>{timeStr}</Text>
                    </View>
                  </View>
                </View>
              );
            }

            if (entry.kind === 'shared_file') {
              const isSaved = Boolean(savedEntryIds?.has(entry.id));
              const rx = sharedFileProgress?.[entry.file.id];
              const hostTx = entry.transfer;
              const isHostUploading = hostTx?.status === 'active';
              const hostPct =
                hostTx && hostTx.totalBytes > 0
                  ? Math.min(100, Math.round((hostTx.bytesTransferred / hostTx.totalBytes) * 100))
                  : 0;
              const isReceiving = rx?.status === 'receiving';
              const isReady = rx?.status === 'ready';
              const rxPct =
                rx && rx.total > 0
                  ? Math.min(100, Math.round((rx.loaded / rx.total) * 100))
                  : 0;
              const showProgress = isReceiving || isHostUploading;
              const activePct = isReceiving ? rxPct : hostPct;
              const activeSpeed = isReceiving ? rx.speedBps : (hostTx?.speedBps ?? 0);
              const statusLabel = isSaved
                ? 'Saved'
                : isReceiving
                  ? rx.autoSavePending
                    ? `Saving ${rxPct}%`
                    : `Receiving ${rxPct}%`
                  : isReady
                    ? 'Ready · Tap Save'
                    : isHostUploading
                      ? `Sending ${hostPct}%`
                      : hostTx?.status === 'completed'
                        ? 'Sent'
                        : hostTx?.status === 'cancelled'
                          ? 'Cancelled'
                          : hostTx?.status === 'failed'
                            ? 'Failed'
                            : 'Shared';
              return (
                <View key={entry.id} className={alignClass}>
                  <View
                    className={`w-[84%] max-w-[360px] rounded-2xl p-3 ${cornerClass} ${bubbleBg}`}
                    style={bubbleBorder}>
                    <View className="flex-row items-center gap-2.5">
                      <CategoryBadge category={entry.category} inverted={entry.isOutgoing} />
                      <View className="flex-1">
                        <Text
                          className={`text-sm font-semibold ${primaryText}`}
                          numberOfLines={2}>
                          {entry.file.name}
                        </Text>
                        <Text className={`mt-0.5 text-[11px] ${mutedText}`}>
                          {formatBytes(entry.file.size)} · {statusLabel}
                          {showProgress && activeSpeed > 0 ? ` · ${formatSpeed(activeSpeed)}` : ''} ·{' '}
                          {timeStr}
                        </Text>
                      </View>
                    </View>

                    {showProgress ? (
                      <View
                        className="mt-2 h-1.5 overflow-hidden rounded-full"
                        style={{
                          backgroundColor: entry.isOutgoing
                            ? 'rgba(255,255,255,0.2)'
                            : themeColors.background,
                        }}>
                        <View
                          className="h-full rounded-full"
                          style={{
                            width: `${activePct}%`,
                            backgroundColor: entry.isOutgoing
                              ? themeColors.white
                              : themeColors.primary,
                          }}
                        />
                      </View>
                    ) : null}

                    <View className="mt-2.5 flex-row flex-wrap items-center justify-end gap-1.5">
                      {isHostUploading && hostTx && onCancelTransfer ? (
                        <Pressable
                          onPress={() => onCancelTransfer(hostTx.id)}
                          className="rounded-lg bg-white px-2.5 py-1">
                          <Text className="text-[11px] font-semibold text-black">Cancel</Text>
                        </Pressable>
                      ) : null}
                      {onViewEntry ? (
                        <Pressable
                          onPress={() => onViewEntry(entry)}
                          className="rounded-lg px-3 py-1"
                          style={{
                            backgroundColor: entry.isOutgoing
                              ? 'rgba(255,255,255,0.18)'
                              : themeColors.background,
                          }}>
                          <Text
                            className={`text-xs font-semibold ${
                              entry.isOutgoing ? 'text-white' : 'text-primary'
                            }`}>
                            View
                          </Text>
                        </Pressable>
                      ) : null}

                      {onSaveEntry ? (
                        <Pressable
                          onPress={() => onSaveEntry(entry)}
                          className={`rounded-lg px-3 py-1 ${
                            entry.isOutgoing ? 'bg-white' : 'bg-primary'
                          }`}>
                          <Text
                            className={`text-xs font-semibold ${
                              entry.isOutgoing ? 'text-primary' : 'text-white'
                            }`}>
                            {isSaved
                              ? 'Saved ✓'
                              : rx?.autoSavePending
                                ? 'Saving...'
                                : 'Save'}
                          </Text>
                        </Pressable>
                      ) : onDownloadSharedFile ? (
                        <Pressable
                          onPress={() => onDownloadSharedFile(entry.file.id)}
                          className={`rounded-lg px-3 py-1 ${
                            entry.isOutgoing ? 'bg-white' : 'bg-primary'
                          }`}>
                          <Text
                            className={`text-xs font-semibold ${
                              entry.isOutgoing ? 'text-primary' : 'text-white'
                            }`}>
                            {isSaved ? 'Saved ✓' : 'Save'}
                          </Text>
                        </Pressable>
                      ) : null}

                      {onRemoveSharedFile ? (
                        <Pressable
                          onPress={() => onRemoveSharedFile(entry.file.id)}
                          className="rounded-lg px-2.5 py-1"
                          style={{
                            backgroundColor: entry.isOutgoing
                              ? 'rgba(255,255,255,0.14)'
                              : themeColors.background,
                          }}>
                          <Text
                            className={`text-[11px] font-semibold ${
                              entry.isOutgoing ? 'text-white opacity-90' : 'text-label'
                            }`}>
                            Remove
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                </View>
              );
            }

            const tx = entry.transfer;
            const isActive =
              tx.status === 'active' ||
              tx.status === 'pending_approval' ||
              tx.status === 'queued';
            const isFailed = tx.status === 'failed' || tx.status === 'cancelled';
            const isCompleted = tx.status === 'completed';
            const isSaved = Boolean(tx.savedPath || savedEntryIds?.has(entry.id));
            const pct =
              tx.totalBytes > 0
                ? Math.min(100, Math.round((tx.bytesTransferred / tx.totalBytes) * 100))
                : isCompleted
                  ? 100
                  : 0;
            const statusText = isCompleted
              ? entry.isOutgoing
                ? 'Sent'
                : isSaved
                  ? `Saved in ${saveFolderLabel}`
                  : 'Session only · Tap Save'
              : tx.status === 'pending_approval'
                ? 'Waiting approval'
                : tx.status === 'active'
                  ? `${pct}%`
                  : tx.status.toUpperCase();

            return (
              <View key={entry.id} className={alignClass}>
                <View
                  className={`w-[84%] max-w-[360px] rounded-2xl p-3 ${cornerClass} ${bubbleBg}`}
                  style={bubbleBorder}>
                  <View className="flex-row items-center gap-2.5">
                    <CategoryBadge category={entry.category} inverted={entry.isOutgoing} />
                    <View className="flex-1">
                      <Text
                        className={`text-sm font-semibold ${primaryText}`}
                        numberOfLines={2}>
                        {tx.relativePath ?? tx.fileName}
                      </Text>
                      <Text className={`mt-0.5 text-[11px] ${mutedText}`}>
                        {formatBytes(tx.totalBytes)} · {statusText} · {timeStr}
                      </Text>
                    </View>
                  </View>

                  {isCompleted && (onViewEntry || onSaveEntry) ? (
                    <View className="mt-2.5 flex-row flex-wrap items-center justify-end gap-1.5">
                      {onViewEntry ? (
                        <Pressable
                          onPress={() => onViewEntry(entry)}
                          className="rounded-lg px-3 py-1"
                          style={{
                            backgroundColor: entry.isOutgoing
                              ? 'rgba(255,255,255,0.18)'
                              : themeColors.background,
                          }}>
                          <Text
                            className={`text-xs font-semibold ${
                              entry.isOutgoing ? 'text-white' : 'text-primary'
                            }`}>
                            View
                          </Text>
                        </Pressable>
                      ) : null}
                      {onSaveEntry ? (
                        <Pressable
                          onPress={() => onSaveEntry(entry)}
                          className={`rounded-lg px-3 py-1 ${
                            entry.isOutgoing ? 'bg-white' : isSaved ? 'bg-background' : 'bg-primary'
                          }`}>
                          <Text
                            className={`text-xs font-semibold ${
                              entry.isOutgoing ? 'text-primary' : isSaved ? 'text-primary' : 'text-white'
                            }`}>
                            {isSaved ? 'Saved ✓' : 'Save'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}

                  {isActive ? (
                    <>
                      <View
                        className="mt-2.5 h-1.5 overflow-hidden rounded-full"
                        style={{
                          backgroundColor: entry.isOutgoing
                            ? 'rgba(255,255,255,0.2)'
                            : themeColors.background,
                        }}>
                        <View
                          className="h-full rounded-full"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: entry.isOutgoing
                              ? themeColors.white
                              : themeColors.primary,
                          }}
                        />
                      </View>
                      <View className="mt-1.5 flex-row items-center justify-between">
                        <Text className={`text-[11px] ${mutedText}`}>
                          {formatBytes(tx.bytesTransferred)} / {formatBytes(tx.totalBytes)}
                          {tx.status === 'active' && tx.speedBps > 0
                            ? ` · ${formatSpeed(tx.speedBps)}`
                            : ''}
                        </Text>
                        {onCancelTransfer ? (
                          <Pressable
                            onPress={() => onCancelTransfer(tx.id)}
                            className="rounded-md bg-white px-2.5 py-0.5">
                            <Text className="text-[11px] font-semibold text-black">
                              Cancel
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    </>
                  ) : null}

                  {isFailed ? (
                    <View className="mt-2 flex-row items-center justify-between gap-2">
                      <Text className={`flex-1 text-[11px] ${mutedText}`} numberOfLines={1}>
                        {tx.error ?? 'Transfer stopped'}
                      </Text>
                      {onRetryTransfer ? (
                        <Pressable
                          onPress={() => onRetryTransfer(tx.id)}
                          className={`rounded-lg px-2.5 py-1 ${
                            entry.isOutgoing ? 'bg-white' : 'bg-primary'
                          }`}>
                          <Text
                            className={`text-[11px] font-semibold ${
                              entry.isOutgoing ? 'text-primary' : 'text-white'
                            }`}>
                            Retry
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      {/* Upward attachment sheet */}
      {attachOpen ? (
        <View
          className="bg-white px-3.5 py-3"
          style={{ borderTopWidth: 1, borderTopColor: '#CFD6DA' }}>
          <View className="mb-2 flex-row items-center justify-between">
            <Text className="text-[11px] font-bold uppercase tracking-wider text-label">
              Attach & Quick Actions
            </Text>
            <Pressable
              onPress={() => void handlePasteFromClipboard()}
              disabled={disabled}
              className="rounded-lg bg-background px-2.5 py-1">
              <Text className="text-[11px] font-semibold text-primary">Paste Clipboard</Text>
            </Pressable>
          </View>
          <View className="flex-row flex-wrap gap-2">
            <FilePicker
              label="Single File"
              disabled={disabled}
              multiple={false}
              mimeTypes="*/*"
              onFilesPicked={(f) => {
                setAttachOpen(false);
                onAndroidFilesPicked?.(f);
              }}
              onWebFilesPicked={(f) => {
                setAttachOpen(false);
                onWebFilesPicked?.(f);
              }}
            />
            <FilePicker
              label="Multiple Files"
              disabled={disabled}
              multiple
              mimeTypes="*/*"
              variant="secondary"
              onFilesPicked={(f) => {
                setAttachOpen(false);
                onAndroidFilesPicked?.(f);
              }}
              onWebFilesPicked={(f) => {
                setAttachOpen(false);
                onWebFilesPicked?.(f);
              }}
            />
            <FilePicker
              label="Photo / Video"
              disabled={disabled}
              multiple
              mimeTypes={['image/*', 'video/*']}
              variant="secondary"
              onFilesPicked={(f) => {
                setAttachOpen(false);
                onAndroidFilesPicked?.(f);
              }}
              onWebFilesPicked={(f) => {
                setAttachOpen(false);
                onWebFilesPicked?.(f);
              }}
            />
            <FilePicker
              label="Document"
              disabled={disabled}
              multiple={false}
              mimeTypes={['application/pdf', 'text/*', 'application/*']}
              variant="secondary"
              onFilesPicked={(f) => {
                setAttachOpen(false);
                onAndroidFilesPicked?.(f);
              }}
              onWebFilesPicked={(f) => {
                setAttachOpen(false);
                onWebFilesPicked?.(f);
              }}
            />
            {Platform.OS === 'web' ? (
              <FilePicker
                label="Folder"
                disabled={disabled}
                directory
                variant="secondary"
                onWebFilesPicked={(f) => {
                  setAttachOpen(false);
                  onWebFilesPicked?.(f);
                }}
              />
            ) : null}
          </View>
        </View>
      ) : null}

      {/* Pinned WhatsApp-style bottom composer bar */}
      <View
        className="flex-row items-end gap-2 bg-white px-3 py-2.5"
        style={{ borderTopWidth: 1, borderTopColor: '#CFD6DA' }}>
        <Pressable
          onPress={() => {
            if (disabled) {
              setAttachOpen(false);
              onDisabledInteract?.();
              return;
            }
            setAttachOpen((prev) => !prev);
          }}
          hitSlop={6}
          accessibilityLabel="Attach files"
          className={`h-[42px] w-[42px] items-center justify-center rounded-full ${
            disabled ? 'bg-background opacity-50' : attachOpen ? 'bg-black' : 'bg-background'
          }`}>
          <Text
            className={`text-xl font-bold leading-6 ${
              attachOpen ? 'text-white' : 'text-primary'
            }`}>
            {attachOpen ? '×' : '+'}
          </Text>
        </Pressable>

        <TextInput
          value={draft}
          onChangeText={setDraft}
          onFocus={() => {
            setTimeout(() => {
              scrollRef.current?.scrollToEnd({ animated: true });
            }, 140);
          }}
          onKeyPress={
            Platform.OS === 'web'
              ? (e) => {
                  const native = e.nativeEvent as unknown as {
                    key?: string;
                    shiftKey?: boolean;
                  };
                  if (native.key === 'Enter' && native.shiftKey) {
                    e.preventDefault?.();
                    void handleSend();
                  }
                }
              : undefined
          }
          placeholder={
            disabled
              ? 'Tap Start above to chat & share...'
              : 'Message, link, or code...'
          }
          placeholderTextColor={themeColors.label}
          multiline
          editable={!disabled}
          className="max-h-28 min-h-[42px] flex-1 rounded-2xl bg-background px-3.5 py-2.5 text-sm text-black"
        />

        <Pressable
          disabled={!canSend}
          onPress={() => void handleSend()}
          accessibilityLabel="Send message"
          className={`h-[42px] w-[42px] items-center justify-center rounded-full ${
            canSend ? 'bg-primary' : 'bg-label opacity-45'
          }`}>
          <SendPaperPlaneIcon color={themeColors.white} />
        </Pressable>
      </View>
    </View>
  );
}
