import * as Clipboard from 'expo-clipboard';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { BatchQueueScheduler, type BatchRunSummary } from '../../services/batchQueue';
import { buildChatTimeline, classifyMimeCategory, type ChatTimelineEntry } from '../../services/chatTimeline';
import {
  formatBytes,
  formatEta,
  formatSpeed,
} from '../../services/security';
import {
  appendTokenQuery,
  fetchServerInfo,
  fetchSessionTexts,
  fetchSharedFiles,
  pairWithPin,
  pairWithSecret,
  postText,
  subscribeWebSocket,
  uploadBrowserFile,
} from '../../services/webClient';
import {
  API_PATHS,
  type ServerInfo,
  type SharedFileMeta,
  type TextItem,
  type TransferItem,
} from '../../shared/protocol';
import { themeColors } from '../../shared/theme';
import { ChatShareFeed, type SharedFileReceiveProgress } from '@/components/ChatShareFeed';
import { FilePicker } from '@/components/FilePicker';
import { MediaPreviewModal, type PreviewTarget } from '@/components/MediaPreviewModal';
import { QrCodeBox } from '@/components/QrCodeBox';
import { WelcomeGuideModal } from '@/components/WelcomeGuideModal';

const MAX_AUTO_PREFETCH_BYTES = 1024 * 1024 * 1024;

interface WebUploadItem {
  id: string;
  file: File;
  name: string;
  relativePath?: string;
  size: number;
  loaded: number;
  speedBps: number;
  etaSeconds: number | null;
  status: 'queued' | 'awaiting_approval' | 'uploading' | 'completed' | 'failed' | 'cancelled';
  createdAt: number;
  error?: string;
}

export default function WebWorkspaceScreen() {
  const baseUrl =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://127.0.0.1:8080';

  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);

  const [activeTab, setActiveTab] = useState<'chat' | 'files'>('chat');
  const [wsConnected, setWsConnected] = useState(false);
  const [sessionClosed, setSessionClosed] = useState(false);
  const [files, setFiles] = useState<SharedFileMeta[]>([]);
  const [texts, setTexts] = useState<TextItem[]>([]);
  const [uploads, setUploads] = useState<WebUploadItem[]>([]);
  const [batchSummary, setBatchSummary] = useState<BatchRunSummary | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrSecretParam, setQrSecretParam] = useState<string | null>(null);
  const [copiedQrLink, setCopiedQrLink] = useState(false);
  const [receivedFiles, setReceivedFiles] = useState<Record<string, SharedFileReceiveProgress>>({});
  const [savedFileIds, setSavedFileIds] = useState<Set<string>>(() => new Set());
  const [prefetchTick, setPrefetchTick] = useState(0);
  const abortControllers = useRef(new Map<string, AbortController>());
  const receiveXhrsRef = useRef(new Map<string, XMLHttpRequest>());
  const receivedFilesRef = useRef<Record<string, SharedFileReceiveProgress>>({});
  const pendingAutoSaveIdsRef = useRef(new Set<string>());
  const sessionIdRef = useRef<string | null>(null);
  const wasConnectedRef = useRef(false);

  const clearReceivedBlobs = useCallback(() => {
    for (const xhr of receiveXhrsRef.current.values()) {
      xhr.abort();
    }
    receiveXhrsRef.current.clear();
    pendingAutoSaveIdsRef.current.clear();
    if (typeof URL !== 'undefined') {
      for (const entry of Object.values(receivedFilesRef.current)) {
        if (entry.blobUrl) {
          URL.revokeObjectURL(entry.blobUrl);
        }
      }
    }
    receivedFilesRef.current = {};
    setReceivedFiles({});
    setSavedFileIds(new Set());
  }, []);

  const clearWebSession = useCallback((closed: boolean) => {
    for (const controller of abortControllers.current.values()) {
      controller.abort();
    }
    abortControllers.current.clear();
    clearReceivedBlobs();
    setFiles([]);
    setTexts([]);
    setUploads([]);
    setBatchSummary(null);
    setPreviewTarget(null);
    setAuthToken(null);
    setPinInput('');
    setPairingError(null);
    setSessionClosed(closed);
  }, [clearReceivedBlobs]);

  const loadWorkspaceData = useCallback(
    async (token: string | null) => {
      const [fileList, textList] = await Promise.all([
        fetchSharedFiles(baseUrl, token),
        fetchSessionTexts(baseUrl, token),
      ]);
      setFiles(fileList);
      setTexts(textList);
    },
    [baseUrl]
  );

  const bootstrap = useCallback(async () => {
    try {
      setError(null);
      const info = await fetchServerInfo(baseUrl);
      if (sessionIdRef.current && info.sessionId && sessionIdRef.current !== info.sessionId) {
        clearWebSession(false);
      }
      sessionIdRef.current = info.sessionId ?? null;
      setSessionClosed(false);
      setServerInfo(info);

      if (!info.authRequired) {
        await loadWorkspaceData(null);
        return;
      }

      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        const qrSecret = params.get('secret');
        if (qrSecret) {
          setQrSecretParam(qrSecret);
          const paired = await pairWithSecret(baseUrl, qrSecret);
          setAuthToken(paired.token);
          await loadWorkspaceData(paired.token);
          return;
        }
        const qrToken = params.get('token');
        if (qrToken) {
          try {
            await loadWorkspaceData(qrToken);
            setAuthToken(qrToken);
            return;
          } catch {
            // Token expired or invalid — fall back to PIN entry
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach RSync server');
    }
  }, [baseUrl, clearWebSession, loadWorkspaceData]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (!serverInfo?.authRequired || authToken) return;
    const timer = setInterval(async () => {
      try {
        const latest = await fetchServerInfo(baseUrl);
        if (!latest.authRequired) {
          setServerInfo(latest);
          await loadWorkspaceData(null);
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [serverInfo, authToken, baseUrl, loadWorkspaceData]);

  useEffect(() => {
    if (!serverInfo) return;
    if (serverInfo.authRequired && !authToken) return;

    const unsub = subscribeWebSocket(
      baseUrl,
      (event) => {
        if (event.type === 'server.hello') {
          if (sessionIdRef.current && event.sessionId && sessionIdRef.current !== event.sessionId) {
            clearWebSession(false);
            void loadWorkspaceData(authToken);
          }
          sessionIdRef.current = event.sessionId;
          setSessionClosed(false);
        } else if (event.type === 'session.closed') {
          wasConnectedRef.current = false;
          clearWebSession(true);
        } else if (event.type === 'files.updated') {
          setFiles(event.items);
        } else if (event.type === 'text.received') {
          setTexts((prev) =>
            prev.some((t) => t.id === event.item.id) ? prev : [event.item, ...prev]
          );
        }
      },
      (connected) => {
        setWsConnected(connected);
        if (connected) {
          wasConnectedRef.current = true;
          setSessionClosed(false);
        }
      },
      authToken
    );
    return () => {
      unsub();
      for (const controller of abortControllers.current.values()) {
        controller.abort();
      }
      abortControllers.current.clear();
    };
  }, [baseUrl, serverInfo, authToken, clearWebSession, loadWorkspaceData]);

  useEffect(() => {
    if (!serverInfo || sessionClosed) return;
    if (serverInfo.authRequired && !authToken) return;
    const syncWorkspace = () => {
      void loadWorkspaceData(authToken).catch(() => {});
    };
    const timer = setInterval(syncWorkspace, 4000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        syncWorkspace();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [serverInfo, authToken, sessionClosed, loadWorkspaceData]);

  useEffect(() => {
    if (wsConnected || !wasConnectedRef.current || sessionClosed) return;
    let cancelled = false;
    let consecutiveFailures = 0;

    const verifyHostAlive = () => {
      void fetchServerInfo(baseUrl)
        .then((info) => {
          if (cancelled) return;
          consecutiveFailures = 0;
          if (sessionIdRef.current && info.sessionId && sessionIdRef.current !== info.sessionId) {
            wasConnectedRef.current = false;
            clearWebSession(false);
            void bootstrap();
          }
        })
        .catch(() => {
          if (cancelled) return;
          consecutiveFailures += 1;
          if (consecutiveFailures >= 3) {
            wasConnectedRef.current = false;
            clearWebSession(true);
          }
        });
    };

    verifyHostAlive();
    const timer = setInterval(verifyHostAlive, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [wsConnected, sessionClosed, baseUrl, clearWebSession, bootstrap]);

  const handlePinSubmit = async () => {
    const trimmed = pinInput.trim();
    if (!trimmed || pairingBusy) return;
    setPairingBusy(true);
    setPairingError(null);
    try {
      const paired = await pairWithPin(baseUrl, trimmed);
      setAuthToken(paired.token);
      await loadWorkspaceData(paired.token);
    } catch (err) {
      setPairingError(err instanceof Error ? err.message : 'Invalid PIN');
    } finally {
      setPairingBusy(false);
    }
  };

  const executeUpload = async (item: WebUploadItem) => {
    const controller = new AbortController();
    abortControllers.current.set(item.id, controller);

    setUploads((prev) =>
      prev.map((u) =>
        u.id === item.id
          ? { ...u, status: 'uploading', speedBps: 0, etaSeconds: null, error: undefined }
          : u
      )
    );

    try {
      let lastProgressAt = 0;
      let lastPercent = -1;
      await uploadBrowserFile(baseUrl, item.file, {
        relativePath: item.relativePath,
        authToken,
        signal: controller.signal,
        onAwaitingApproval: () => {
          setUploads((prev) =>
            prev.map((u) => (u.id === item.id ? { ...u, status: 'awaiting_approval' } : u))
          );
        },
        onProgress: (progress) => {
          const now = Date.now();
          const percent =
            progress.total > 0 ? Math.floor((progress.loaded / progress.total) * 100) : 100;
          if (
            now - lastProgressAt < 150 &&
            percent - lastPercent < 1 &&
            progress.loaded < progress.total
          ) {
            return;
          }
          lastProgressAt = now;
          lastPercent = percent;
          setUploads((prev) =>
            prev.map((u) =>
              u.id === item.id
                ? {
                    ...u,
                    status: 'uploading',
                    loaded: progress.loaded,
                    speedBps: progress.speedBps,
                    etaSeconds: progress.etaSeconds,
                  }
                : u
            )
          );
        },
      });
      setUploads((prev) =>
        prev.map((u) =>
          u.id === item.id
            ? {
                ...u,
                loaded: item.size,
                speedBps: 0,
                etaSeconds: 0,
                status: 'completed',
              }
            : u
        )
      );
    } catch (err) {
      const cancelled = controller.signal.aborted;
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setUploads((prev) =>
        prev.map((u) =>
          u.id === item.id
            ? {
                ...u,
                speedBps: 0,
                etaSeconds: null,
                status: cancelled ? 'cancelled' : 'failed',
                error: cancelled ? undefined : msg,
              }
            : u
        )
      );
      if (!cancelled) throw err;
    } finally {
      abortControllers.current.delete(item.id);
    }
  };

  const handleUploadFiles = async (picked: File[]) => {
    const now = Date.now();
    const queuedItems: WebUploadItem[] = picked.map((file, idx) => {
      const rel =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined;
      return {
        id: `${now}-${idx}-${Math.random().toString(36).slice(2, 6)}-${file.name}`,
        file,
        name: file.name,
        relativePath: rel,
        size: file.size,
        loaded: 0,
        speedBps: 0,
        etaSeconds: null,
        status: 'queued',
        createdAt: now + idx,
      };
    });

    setUploads((prev) => [...queuedItems, ...prev]);

    const scheduler = new BatchQueueScheduler<WebUploadItem>({
      maxConcurrent: 3,
      runItem: async (task) => {
        await executeUpload(task);
      },
      onProgress: (summary) => setBatchSummary(summary),
    });
    const finalSummary = await scheduler.runBatch(queuedItems);
    setBatchSummary(finalSummary);
  };

  const handleCancelUpload = (id: string) => {
    abortControllers.current.get(id)?.abort();
  };

  const buildInlineUrl = useCallback(
    (fileId: string) =>
      appendTokenQuery(`${baseUrl}${API_PATHS.fileDownload(fileId)}?inline=1`, authToken),
    [baseUrl, authToken]
  );

  const buildDownloadUrl = useCallback(
    (fileId: string) =>
      appendTokenQuery(`${baseUrl}${API_PATHS.fileDownload(fileId)}`, authToken),
    [baseUrl, authToken]
  );

  const triggerBrowserSave = useCallback((url: string, fileName: string) => {
    if (typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } else {
      void Linking.openURL(url);
    }
  }, []);

  const handleSaveSharedFile = useCallback(
    (file: SharedFileMeta) => {
      const rx = receivedFilesRef.current[file.id];
      if (rx?.status === 'ready' && rx.blobUrl) {
        triggerBrowserSave(rx.blobUrl, file.name);
        setSavedFileIds((prev) => new Set(prev).add(file.id));
        return;
      }
      if (rx?.status === 'receiving') {
        pendingAutoSaveIdsRef.current.add(file.id);
        receivedFilesRef.current = {
          ...receivedFilesRef.current,
          [file.id]: { ...rx, autoSavePending: true },
        };
        setReceivedFiles({ ...receivedFilesRef.current });
        return;
      }
      triggerBrowserSave(buildDownloadUrl(file.id), file.name);
      setSavedFileIds((prev) => new Set(prev).add(file.id));
    },
    [buildDownloadUrl, triggerBrowserSave]
  );

  useEffect(() => {
    const lockedSession = Boolean(serverInfo?.authRequired && !authToken);
    if (!serverInfo || sessionClosed || lockedSession) {
      for (const xhr of receiveXhrsRef.current.values()) {
        xhr.abort();
      }
      receiveXhrsRef.current.clear();
      return;
    }

    const activeIds = new Set(files.map((f) => f.id));
    for (const [id, xhr] of receiveXhrsRef.current.entries()) {
      if (!activeIds.has(id)) {
        xhr.abort();
        receiveXhrsRef.current.delete(id);
      }
    }

    let pruned = false;
    const nextMap = { ...receivedFilesRef.current };
    for (const [id, entry] of Object.entries(nextMap)) {
      if (!activeIds.has(id)) {
        if (entry.blobUrl && typeof URL !== 'undefined') {
          URL.revokeObjectURL(entry.blobUrl);
        }
        delete nextMap[id];
        pruned = true;
      }
    }
    if (pruned) {
      receivedFilesRef.current = nextMap;
      setReceivedFiles(nextMap);
    }

    if (typeof XMLHttpRequest === 'undefined' || typeof URL === 'undefined') return;

    const pendingToReceive = files.filter(
      (f) =>
        f.size <= MAX_AUTO_PREFETCH_BYTES &&
        !receivedFilesRef.current[f.id] &&
        !receiveXhrsRef.current.has(f.id)
    );
    const availableSlots = Math.max(0, 2 - receiveXhrsRef.current.size);
    for (const file of pendingToReceive.slice(0, availableSlots)) {
      const xhr = new XMLHttpRequest();
      receiveXhrsRef.current.set(file.id, xhr);
      receivedFilesRef.current = {
        ...receivedFilesRef.current,
        [file.id]: {
          status: 'receiving',
          loaded: 0,
          total: file.size,
          speedBps: 0,
          autoSavePending: pendingAutoSaveIdsRef.current.has(file.id),
        },
      };
      setReceivedFiles({ ...receivedFilesRef.current });

      const startedAt = Date.now();
      let lastUiUpdate = 0;
      let lastPercent = -1;

      xhr.open('GET', buildDownloadUrl(file.id), true);
      xhr.responseType = 'blob';
      xhr.onprogress = (ev) => {
        const total = file.size || ev.total || 0;
        const now = Date.now();
        const percent = total > 0 ? Math.floor((ev.loaded / total) * 100) : 0;
        if (now - lastUiUpdate < 150 && percent - lastPercent < 1) return;
        lastUiUpdate = now;
        lastPercent = percent;
        const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
        const speedBps = Math.round(ev.loaded / elapsedSec);
        receivedFilesRef.current = {
          ...receivedFilesRef.current,
          [file.id]: {
            status: 'receiving',
            loaded: ev.loaded,
            total,
            speedBps,
            autoSavePending: pendingAutoSaveIdsRef.current.has(file.id),
          },
        };
        setReceivedFiles({ ...receivedFilesRef.current });
      };
      xhr.onload = () => {
        receiveXhrsRef.current.delete(file.id);
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response instanceof Blob) {
          const blobUrl = URL.createObjectURL(xhr.response);
          receivedFilesRef.current = {
            ...receivedFilesRef.current,
            [file.id]: {
              status: 'ready',
              loaded: file.size,
              total: file.size,
              speedBps: 0,
              blobUrl,
              autoSavePending: false,
            },
          };
          setReceivedFiles({ ...receivedFilesRef.current });
          if (pendingAutoSaveIdsRef.current.has(file.id)) {
            pendingAutoSaveIdsRef.current.delete(file.id);
            triggerBrowserSave(blobUrl, file.name);
            setSavedFileIds((prev) => new Set(prev).add(file.id));
          }
        } else {
          receivedFilesRef.current = {
            ...receivedFilesRef.current,
            [file.id]: { status: 'failed', loaded: 0, total: file.size, speedBps: 0 },
          };
          setReceivedFiles({ ...receivedFilesRef.current });
          if (pendingAutoSaveIdsRef.current.has(file.id)) {
            pendingAutoSaveIdsRef.current.delete(file.id);
            triggerBrowserSave(buildDownloadUrl(file.id), file.name);
            setSavedFileIds((prev) => new Set(prev).add(file.id));
          }
        }
        setPrefetchTick((n) => n + 1);
      };
      xhr.onerror = () => {
        receiveXhrsRef.current.delete(file.id);
        receivedFilesRef.current = {
          ...receivedFilesRef.current,
          [file.id]: { status: 'failed', loaded: 0, total: file.size, speedBps: 0 },
        };
        setReceivedFiles({ ...receivedFilesRef.current });
        if (pendingAutoSaveIdsRef.current.has(file.id)) {
          pendingAutoSaveIdsRef.current.delete(file.id);
          triggerBrowserSave(buildDownloadUrl(file.id), file.name);
          setSavedFileIds((prev) => new Set(prev).add(file.id));
        }
        setPrefetchTick((n) => n + 1);
      };
      xhr.send();
    }
  }, [files, serverInfo, authToken, sessionClosed, buildDownloadUrl, triggerBrowserSave, prefetchTick]);

  useEffect(() => {
    return () => {
      for (const xhr of receiveXhrsRef.current.values()) {
        xhr.abort();
      }
      receiveXhrsRef.current.clear();
      if (typeof URL !== 'undefined') {
        for (const entry of Object.values(receivedFilesRef.current)) {
          if (entry.blobUrl) {
            URL.revokeObjectURL(entry.blobUrl);
          }
        }
      }
    };
  }, []);

  const handleViewWebEntry = (entry: ChatTimelineEntry) => {
    if (entry.kind === 'shared_file') {
      const rx = receivedFilesRef.current[entry.file.id];
      const readyUrl = rx?.status === 'ready' ? rx.blobUrl : undefined;
      setPreviewTarget({
        title: entry.file.name,
        size: entry.file.size,
        mimeType: entry.file.mimeType,
        category: entry.category,
        uri: readyUrl ?? buildInlineUrl(entry.file.id),
        saveUri: readyUrl ?? buildDownloadUrl(entry.file.id),
      });
      return;
    }
    if (entry.kind === 'transfer') {
      const match = uploads.find((u) => u.id === entry.transfer.id);
      if (match && typeof URL !== 'undefined') {
        const blobUrl = URL.createObjectURL(match.file);
        setPreviewTarget({
          title: match.relativePath ?? match.name,
          size: match.size,
          mimeType: match.file.type || 'application/octet-stream',
          category: entry.category,
          uri: blobUrl,
          saveUri: blobUrl,
        });
      }
    }
  };

  const handleSaveWebEntry = (entry: ChatTimelineEntry) => {
    if (entry.kind === 'shared_file') {
      handleSaveSharedFile(entry.file);
      return;
    }
    if (entry.kind === 'transfer') {
      const match = uploads.find((u) => u.id === entry.transfer.id);
      if (match && typeof URL !== 'undefined') {
        const blobUrl = URL.createObjectURL(match.file);
        triggerBrowserSave(blobUrl, match.name);
      }
    }
  };

  const savedEntryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of savedFileIds) {
      ids.add(`shared-${id}`);
    }
    return ids;
  }, [savedFileIds]);

  const uploadTransfers: TransferItem[] = useMemo(
    () =>
      uploads.map((u) => ({
        id: u.id,
        fileName: u.name,
        relativePath: u.relativePath,
        mimeType: u.file.type || 'application/octet-stream',
        totalBytes: u.size,
        bytesTransferred: u.loaded,
        speedBps: u.speedBps,
        direction: 'pc_to_android',
        status:
          u.status === 'uploading'
            ? 'active'
            : u.status === 'awaiting_approval'
              ? 'pending_approval'
              : u.status,
        peerName: 'You',
        createdAt: u.createdAt,
        updatedAt: u.createdAt,
        error: u.error,
      })),
    [uploads]
  );

  const timelineEntries = useMemo(
    () =>
      buildChatTimeline({
        texts,
        sharedFiles: files,
        transfers: uploadTransfers,
        localSenderName: serverInfo?.deviceName ?? 'Android',
        perspective: 'web',
      }),
    [texts, files, uploadTransfers, serverInfo?.deviceName]
  );

  const locked = Boolean(serverInfo?.authRequired && !authToken);
  const webShareQrUrl = useMemo(() => {
    if (qrSecretParam) {
      return `${baseUrl}/?secret=${encodeURIComponent(qrSecretParam)}`;
    }
    if (authToken) {
      return `${baseUrl}/?token=${encodeURIComponent(authToken)}`;
    }
    return baseUrl;
  }, [baseUrl, qrSecretParam, authToken]);

  const handleCopyQrLink = async () => {
    try {
      await Clipboard.setStringAsync(webShareQrUrl);
    } catch {
      if (typeof document !== 'undefined') {
        const el = document.createElement('textarea');
        el.value = webShareQrUrl;
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        document.body.removeChild(el);
      }
    }
    setCopiedQrLink(true);
    setTimeout(() => setCopiedQrLink(false), 1500);
  };

  return (
    <View
      className="flex-1 bg-background"
      style={
        Platform.OS === 'web'
          ? ({ height: '100dvh', minHeight: '100vh', width: '100%' } as never)
          : undefined
      }>
      <View
        className="flex-1 min-h-0"
        style={{
          padding: 12,
          maxWidth: 940,
          width: '100%',
          alignSelf: 'center',
          gap: 10,
        }}>
      <WelcomeGuideModal visible={guideOpen} onDismiss={() => setGuideOpen(false)} />
      <Modal visible={qrModalOpen} transparent animationType="fade" onRequestClose={() => setQrModalOpen(false)}>
        <View
          className="flex-1 items-center justify-center px-4"
          style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}>
          <View
            className="w-full max-w-sm rounded-2xl bg-white p-5"
            style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
            <View className="flex-row items-center justify-between">
              <Text className="text-base font-bold text-black">Connect Another Device</Text>
              <Pressable
                onPress={() => setQrModalOpen(false)}
                className="rounded-lg bg-background px-2.5 py-1">
                <Text className="text-xs font-bold text-primary">Close</Text>
              </Pressable>
            </View>
            <Text className="mt-1 text-xs leading-4 text-label">
              Scan this QR code with the RSync app scanner or another phone camera to join{' '}
              {serverInfo?.deviceName ?? 'this session'} directly.
            </Text>

            <View className="mt-4 items-center">
              <QrCodeBox value={webShareQrUrl} size={196} />
            </View>

            <View className="mt-3 flex-row items-center justify-between gap-2 rounded-xl bg-background px-3 py-2">
              <Text className="flex-1 text-xs font-semibold text-black" numberOfLines={1} selectable>
                {webShareQrUrl}
              </Text>
              <Pressable
                onPress={() => void handleCopyQrLink()}
                className="rounded-lg bg-primary px-3 py-1.5">
                <Text className="text-xs font-semibold text-white">
                  {copiedQrLink ? 'Copied' : 'Copy'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <MediaPreviewModal
        target={previewTarget}
        onClose={() => {
          if (
            previewTarget?.uri.startsWith('blob:') &&
            typeof URL !== 'undefined' &&
            !Object.values(receivedFilesRef.current).some((rx) => rx.blobUrl === previewTarget.uri)
          ) {
            URL.revokeObjectURL(previewTarget.uri);
          }
          setPreviewTarget(null);
        }}
        onSave={(t) => {
          triggerBrowserSave(t.saveUri ?? t.uri, t.title);
        }}
      />
      {/* Sleek Responsive Workspace Header */}
      <View className="flex-row flex-wrap items-center justify-between gap-2 rounded-2xl bg-primary px-4 py-3">
        <View className="min-w-[160px] flex-1 pr-2">
          <Text className="text-lg font-bold text-white">RSync</Text>
          <Text className="mt-0.5 text-xs text-white opacity-85" numberOfLines={1}>
            {sessionClosed
              ? 'Session ended — unsaved items cleared'
              : serverInfo
                ? `Connected to ${serverInfo.deviceName}`
                : 'Connecting to host...'}
          </Text>
        </View>
        <View className="flex-row items-center gap-2">
          {serverInfo && !sessionClosed ? (
            <Pressable
              onPress={() => setQrModalOpen(true)}
              className="rounded-full px-3 py-1"
              style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}>
              <Text className="text-xs font-bold text-white">QR Code</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => setGuideOpen(true)}
            className="rounded-full px-3 py-1"
            style={{ backgroundColor: 'rgba(255,255,255,0.16)' }}>
            <Text className="text-xs font-bold text-white">Guide</Text>
          </Pressable>
          <View className="flex-row items-center gap-1.5 rounded-full bg-white px-3 py-1">
            <View
              className="h-2 w-2 rounded-full"
              style={{
                backgroundColor:
                  sessionClosed || locked ? '#757575' : wsConnected ? '#2E7D32' : '#757575',
              }}
            />
            <Text className="text-xs font-bold text-primary">
              {sessionClosed ? 'CLOSED' : locked ? 'LOCKED' : wsConnected ? 'LIVE' : 'OFFLINE'}
            </Text>
          </View>
        </View>
      </View>

      {error ? (
        <View
          className="flex-row items-center justify-between rounded-2xl bg-white p-4"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <Text className="flex-1 pr-3 text-sm text-black">{error}</Text>
          <Pressable onPress={() => void bootstrap()} className="rounded-xl bg-primary px-3.5 py-2">
            <Text className="text-xs font-semibold text-white">Retry</Text>
          </Pressable>
        </View>
      ) : null}

      {sessionClosed ? (
        <View
          className="mx-auto w-full max-w-md items-center rounded-2xl bg-white p-6"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <Text className="text-lg font-bold text-black">Session Closed</Text>
          <Text className="mt-1.5 text-center text-xs leading-5 text-label">
            The host stopped the RSync server. All session messages and unsaved shared items have
            been cleared. Files you saved remain in your Downloads folder.
          </Text>
          <Pressable
            onPress={() => void bootstrap()}
            className="mt-4 items-center rounded-xl bg-primary px-5 py-2.5">
            <Text className="text-xs font-semibold text-white">Reconnect to New Session</Text>
          </Pressable>
        </View>
      ) : locked ? (
        <View
          className="mx-auto w-full max-w-md rounded-2xl bg-white p-6"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <Text className="text-lg font-bold text-black">Enter Pairing PIN</Text>
          <Text className="mt-1 text-xs leading-4 text-label">
            Enter the 6-digit PIN shown on {serverInfo?.deviceName ?? 'Android'}, scan the QR code,
            or ask the phone owner to tap Grant Access in Connected Devices.
          </Text>
          <TextInput
            value={pinInput}
            onChangeText={setPinInput}
            placeholder="6-digit PIN"
            placeholderTextColor={themeColors.label}
            keyboardType="number-pad"
            maxLength={6}
            className="mt-4 rounded-xl bg-background px-4 py-3 text-lg font-bold tracking-widest text-black"
          />
          {pairingError ? (
            <Text className="mt-2 text-xs font-semibold text-black">{pairingError}</Text>
          ) : null}
          <Pressable
            disabled={pairingBusy || pinInput.trim().length < 6}
            onPress={() => void handlePinSubmit()}
            className={`mt-4 items-center rounded-xl py-3 ${
              pairingBusy || pinInput.trim().length < 6 ? 'bg-label opacity-50' : 'bg-primary'
            }`}>
            <Text className="text-sm font-semibold text-white">
              {pairingBusy ? 'Pairing...' : 'Unlock Session'}
            </Text>
          </Pressable>
        </View>
      ) : (
        <>
          {/* Two top sub-tabs on Web: Chat and Files */}
          <View
            className="flex-row rounded-2xl bg-white p-1"
            style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
            <Pressable
              onPress={() => setActiveTab('chat')}
              className={`flex-1 items-center rounded-xl py-2.5 ${
                activeTab === 'chat' ? 'bg-primary' : 'bg-transparent'
              }`}>
              <Text
                className={`text-xs font-bold ${
                  activeTab === 'chat' ? 'text-white' : 'text-label'
                }`}>
                Chat ({timelineEntries.length})
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setActiveTab('files')}
              className={`flex-1 items-center rounded-xl py-2.5 ${
                activeTab === 'files' ? 'bg-primary' : 'bg-transparent'
              }`}>
              <Text
                className={`text-xs font-bold ${
                  activeTab === 'files' ? 'text-white' : 'text-label'
                }`}>
                Files ({files.length + uploads.length})
              </Text>
            </Pressable>
          </View>

          {activeTab === 'chat' ? (
            <ChatShareFeed
              entries={timelineEntries}
              fillHeight
              savedEntryIds={savedEntryIds}
              sharedFileProgress={receivedFiles}
              onSendText={async (content) => {
                const item = await postText(baseUrl, content, 'Web Browser', authToken);
                setTexts((prev) =>
                  prev.some((t) => t.id === item.id) ? prev : [item, ...prev]
                );
              }}
              onWebFilesPicked={(picked) => {
                void handleUploadFiles(picked);
              }}
              onViewEntry={handleViewWebEntry}
              onSaveEntry={handleSaveWebEntry}
              onDownloadSharedFile={(fileId) => {
                void Linking.openURL(buildDownloadUrl(fileId));
              }}
              onCancelTransfer={handleCancelUpload}
              onRetryTransfer={(id) => {
                const match = uploads.find((u) => u.id === id);
                if (match) void executeUpload(match).catch(() => {});
              }}
            />
          ) : (
            <ScrollView
              className="flex-1 min-h-0"
              contentContainerStyle={{ gap: 12, paddingBottom: 16 }}>
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  const dropped = Array.from(e.dataTransfer?.files ?? []);
                  if (dropped.length > 0) {
                    void handleUploadFiles(dropped);
                  }
                }}>
                <View
                  className="rounded-2xl bg-white p-5"
                  style={{
                    borderWidth: dragging ? 2 : 1,
                    borderColor: dragging ? '#37474F' : '#CFD6DA',
                    borderStyle: dragging ? 'dashed' : 'solid',
                  }}>
                  <Text className="text-base font-bold text-black">
                    Send Files or Folders
                  </Text>
                  <Text className="mt-0.5 text-xs text-label">
                    Share directly back to {serverInfo?.deviceName ?? 'the host'} — pick files, a
                    folder, or drag and drop
                  </Text>

                  <View className="mt-3 flex-row flex-wrap gap-2">
                    <View className="min-w-[115px] flex-1">
                      <FilePicker
                        label={dragging ? 'Drop Files to Upload' : 'Single File'}
                        multiple={false}
                        onWebFilesPicked={(picked) => {
                          void handleUploadFiles(picked);
                        }}
                      />
                    </View>
                    <View className="min-w-[115px] flex-1">
                      <FilePicker
                        label="Multiple Files"
                        multiple
                        variant="secondary"
                        onWebFilesPicked={(picked) => {
                          void handleUploadFiles(picked);
                        }}
                      />
                    </View>
                    <View className="min-w-[115px] flex-1">
                      <FilePicker
                        label="Choose Folder"
                        directory
                        variant="secondary"
                        onWebFilesPicked={(picked) => {
                          void handleUploadFiles(picked);
                        }}
                      />
                    </View>
                  </View>

                  {batchSummary ? (
                    <View className="mt-3 rounded-xl bg-background px-3 py-2">
                      <Text className="text-xs font-semibold text-primary">
                        Batch: {batchSummary.completedCount} / {batchSummary.total} processed ·{' '}
                        {batchSummary.succeeded} completed
                        {batchSummary.failed > 0 ? ` · ${batchSummary.failed} failed` : ''}
                      </Text>
                    </View>
                  ) : null}

                  {uploads.length > 0 ? (
                    <View className="mt-4 gap-2">
                      {uploads.map((u) => {
                        const pct = u.size > 0 ? Math.round((u.loaded / u.size) * 100) : 100;
                        const isActive =
                          u.status === 'uploading' ||
                          u.status === 'awaiting_approval' ||
                          u.status === 'queued';
                        return (
                          <View
                            key={u.id}
                            className="rounded-xl bg-background px-3.5 py-2.5">
                            <View className="flex-row items-center justify-between gap-2">
                              <Text
                                className="flex-1 text-sm font-semibold text-black"
                                numberOfLines={1}>
                                {u.relativePath ?? u.name}
                              </Text>
                              <Text className="text-xs font-bold text-primary">
                                {u.status === 'completed'
                                  ? 'Sent'
                                  : u.status === 'awaiting_approval'
                                    ? 'Approve on Phone'
                                    : u.status === 'uploading'
                                      ? `${pct}%`
                                      : u.status.toUpperCase()}
                              </Text>
                            </View>

                            {isActive ? (
                              <View className="mt-2 h-1.5 overflow-hidden rounded-full bg-white">
                                <View
                                  className="h-full bg-primary"
                                  style={{ width: `${pct}%` }}
                                />
                              </View>
                            ) : null}

                            <View className="mt-1 flex-row items-center justify-between">
                              <Text className="text-xs text-label">
                                {formatBytes(u.loaded)} / {formatBytes(u.size)}
                                {u.status === 'uploading' && u.speedBps > 0
                                  ? ` · ${formatSpeed(u.speedBps)} · ${formatEta(u.etaSeconds)}`
                                  : ''}
                                {u.error ? ` · ${u.error}` : ''}
                              </Text>
                              <View className="flex-row gap-2">
                                {u.status === 'uploading' || u.status === 'awaiting_approval' ? (
                                  <Pressable
                                    onPress={() => handleCancelUpload(u.id)}
                                    className="rounded-md bg-white px-2.5 py-1">
                                    <Text className="text-xs font-semibold text-black">
                                      Cancel
                                    </Text>
                                  </Pressable>
                                ) : null}
                                {u.status === 'failed' || u.status === 'cancelled' ? (
                                  <Pressable
                                    onPress={() => void executeUpload(u).catch(() => {})}
                                    className="rounded-md bg-primary px-2.5 py-1">
                                    <Text className="text-xs font-semibold text-white">
                                      Retry
                                    </Text>
                                  </Pressable>
                                ) : null}
                              </View>
                            </View>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              </div>

              <View
                className="rounded-2xl bg-white p-4"
                style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
                <View className="flex-row flex-wrap items-center justify-between gap-2">
                  <View className="min-w-[160px] flex-1">
                    <Text className="text-base font-bold text-black">Shared Files</Text>
                    <Text className="mt-0.5 text-xs text-label">
                      Files shared by {serverInfo?.deviceName ?? 'host'} appear here
                    </Text>
                  </View>
                  {files.length > 1 ? (
                    <Pressable
                      onPress={() => {
                        void Linking.openURL(
                          appendTokenQuery(`${baseUrl}${API_PATHS.FILES_ARCHIVE}`, authToken)
                        );
                      }}
                      className="rounded-xl bg-primary px-3.5 py-2">
                      <Text className="text-xs font-semibold text-white">Download All (ZIP)</Text>
                    </Pressable>
                  ) : null}
                </View>

                {files.length > 0 ? (
                  <View className="mt-3 gap-2">
                    {files.map((file) => {
                      const cat = classifyMimeCategory(file.mimeType, file.name);
                      const rx = receivedFiles[file.id];
                      const isReceiving = rx?.status === 'receiving';
                      const isReady = rx?.status === 'ready';
                      const isSaved = savedFileIds.has(file.id);
                      const rxPct =
                        rx && rx.total > 0
                          ? Math.min(100, Math.round((rx.loaded / rx.total) * 100))
                          : 0;
                      const readyUrl = isReady ? rx.blobUrl : undefined;
                      return (
                        <View
                          key={file.id}
                          className="gap-2 rounded-xl bg-background px-3 py-2.5">
                          <View className="flex-row flex-wrap items-center justify-between gap-2.5">
                            <View className="min-w-[160px] flex-1 flex-row items-center gap-2.5">
                              <View className="h-9 w-9 items-center justify-center rounded-lg bg-white">
                                <Text className="text-[10px] font-bold text-primary">{cat}</Text>
                              </View>
                              <View className="min-w-0 flex-1">
                                <Text className="text-sm font-semibold text-black" numberOfLines={1}>
                                  {file.name}
                                </Text>
                                <Text className="text-xs text-label" numberOfLines={1}>
                                  {formatBytes(file.size)} ·{' '}
                                  {isSaved
                                    ? 'Saved'
                                    : isReceiving
                                      ? `Receiving ${rxPct}%`
                                      : isReady
                                        ? 'Ready · Tap Save'
                                        : file.mimeType}
                                </Text>
                              </View>
                            </View>
                            <View className="flex-row items-center gap-1.5">
                              <Pressable
                                onPress={() => {
                                  setPreviewTarget({
                                    title: file.name,
                                    size: file.size,
                                    mimeType: file.mimeType,
                                    category: cat,
                                    uri: readyUrl ?? buildInlineUrl(file.id),
                                    saveUri: readyUrl ?? buildDownloadUrl(file.id),
                                  });
                                }}
                                className="rounded-xl bg-white px-3 py-2"
                                style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
                                <Text className="text-xs font-semibold text-primary">View</Text>
                              </Pressable>
                              <Pressable
                                onPress={() => handleSaveSharedFile(file)}
                                className="rounded-xl bg-primary px-3.5 py-2">
                                <Text className="text-xs font-semibold text-white">
                                  {isSaved
                                    ? 'Saved ✓'
                                    : rx?.autoSavePending
                                      ? 'Saving...'
                                      : 'Save'}
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                          {isReceiving ? (
                            <View className="h-1.5 overflow-hidden rounded-full bg-white">
                              <View
                                className="h-full bg-primary"
                                style={{ width: `${rxPct}%` }}
                              />
                            </View>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                ) : (
                  <Text className="mt-4 text-center text-xs text-label">
                    Waiting for {serverInfo?.deviceName ?? 'host'} to share files...
                  </Text>
                )}
              </View>
            </ScrollView>
          )}
        </>
      )}
      </View>
    </View>
  );
}
