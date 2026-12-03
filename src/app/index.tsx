import * as Device from 'expo-device';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Keyboard, Linking, Platform, Pressable, Text, TextInput, View } from 'react-native';
import {
  isNativeLocalServerAvailable,
  openHotspotSettings,
  openLocalFile,
  openWifiSettings,
  saveToUserStorage,
} from '../../modules/local-server';
import { buildChatTimeline, type ChatTimelineEntry } from '../../services/chatTimeline';
import { NetworkRequiredError } from '../../services/connection';
import {
  checkMissingPermissions,
  requestMissingPermissions,
  type RequiredPermissionInfo,
} from '../../services/permissions';
import { getRDropRuntime } from '../../services/rdropRuntime';
import { ApprovalModal } from '@/components/ApprovalModal';
import { ChatShareFeed } from '@/components/ChatShareFeed';
import { ConnectionDropdown } from '@/components/ConnectionDropdown';
import { MediaPreviewModal, type PreviewTarget } from '@/components/MediaPreviewModal';
import { NetworkRequiredModal } from '@/components/NetworkRequiredModal';
import { PermissionPromptModal } from '@/components/PermissionPromptModal';
import { QrScannerModal } from '@/components/QrScannerModal';
import { WebAccessPromptModal } from '@/components/WebAccessPromptModal';
import type { ConnectedDeviceInfo } from '../../shared/protocol';
import { themeColors } from '../../shared/theme';

export default function ShareHubScreen() {
  const defaultName = Device.modelName ?? Device.deviceName ?? 'Android Device';
  const runtime = useMemo(() => getRDropRuntime(defaultName), [defaultName]);

  const [settings, setSettings] = useState(() => runtime.settings.get());
  const [conn, setConn] = useState(() => runtime.connection.getSnapshot());
  const [transferState, setTransferState] = useState(() => runtime.fileTransfer.getState());
  const [remoteState, setRemoteState] = useState(() => runtime.remoteSession.getState());
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerConnecting, setScannerConnecting] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);
  const [remotePinInput, setRemotePinInput] = useState('');
  const [remotePinBusy, setRemotePinBusy] = useState(false);
  const [remotePinError, setRemotePinError] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [savedSharedIds, setSavedSharedIds] = useState<Set<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const [missingPermissions, setMissingPermissions] = useState<RequiredPermissionInfo[]>([]);
  const [permissionModalOpen, setPermissionModalOpen] = useState(false);
  const [permissionPermanentlyDenied, setPermissionPermanentlyDenied] = useState(false);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [expandConnectionTrigger, setExpandConnectionTrigger] = useState(0);
  const [collapseConnectionTrigger, setCollapseConnectionTrigger] = useState(0);
  const [networkReady, setNetworkReady] = useState(true);
  const [networkModalOpen, setNetworkModalOpen] = useState(false);
  const [pendingStartOnNetwork, setPendingStartOnNetwork] = useState(false);
  const [pendingWebDevice, setPendingWebDevice] = useState<ConnectedDeviceInfo | null>(null);
  const [webAccessBusy, setWebAccessBusy] = useState(false);
  const promptedWebIpsRef = useRef<Set<string>>(new Set());
  const prevTrustedCountRef = useRef(0);
  const promptedPermissionsRef = useRef(false);
  const promptedNetworkOnStartRef = useRef(false);
  const pendingAutoStartRef = useRef(false);
  const startingLockRef = useRef(false);
  const rootRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const keyboardScreenYRef = useRef<number | null>(null);
  const [keyboardPad, setKeyboardPad] = useState(0);
  const nativeReady = isNativeLocalServerAvailable();

  const refreshPermissions = useCallback(async (showIfMissing: boolean) => {
    if (Platform.OS !== 'android') return;
    const missing = await checkMissingPermissions();
    setMissingPermissions(missing);
    if (missing.length === 0) {
      setPermissionModalOpen(false);
      setPermissionPermanentlyDenied(false);
    } else if (showIfMissing && !promptedPermissionsRef.current) {
      promptedPermissionsRef.current = true;
      setPermissionModalOpen(true);
    }
  }, []);

  const refreshNetworkAvailability = useCallback(
    async (showModalIfOffline: boolean): Promise<boolean> => {
      if (!nativeReady) return true;
      const interfaces = await runtime.connection.getInterfaces();
      const hasNet = interfaces.length > 0;
      setNetworkReady(hasNet);
      if (hasNet) {
        setNetworkModalOpen(false);
        if (pendingAutoStartRef.current && !startingLockRef.current) {
          pendingAutoStartRef.current = false;
          setPendingStartOnNetwork(false);
          startingLockRef.current = true;
          setServerBusy(true);
          try {
            setSavedSharedIds(new Set());
            await runtime.connection.startSharing();
            setExpandConnectionTrigger((c) => c + 1);
          } catch {
            // Ignored if start fails after network becomes available
          } finally {
            startingLockRef.current = false;
            setServerBusy(false);
          }
        }
      } else if (showModalIfOffline && !promptedNetworkOnStartRef.current) {
        promptedNetworkOnStartRef.current = true;
        setPendingStartOnNetwork(false);
        setNetworkModalOpen(true);
      }
      return hasNet;
    },
    [nativeReady, runtime]
  );

  useEffect(() => {
    void refreshPermissions(true);
    void refreshNetworkAvailability(true);
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refreshPermissions(false);
        void refreshNetworkAvailability(false);
      }
    });
    const unsubSettings = runtime.settings.subscribe((next) => {
      setSettings(next);
      runtime.connection.updateOptions({
        deviceName: next.deviceName,
        requirePin: next.requirePin,
        requireApproval: next.requireApproval,
      });
    });
    const unsubConn = runtime.connection.subscribe(setConn);
    const unsubTx = runtime.fileTransfer.subscribe(setTransferState);
    const unsubRemote = runtime.remoteSession.subscribe(setRemoteState);
    return () => {
      appStateSub.remove();
      unsubSettings();
      unsubConn();
      unsubTx();
      unsubRemote();
    };
  }, [runtime, refreshPermissions, refreshNetworkAvailability]);

  useEffect(() => {
    if (!networkModalOpen) return;
    const timer = setInterval(() => {
      void refreshNetworkAvailability(false);
    }, 1200);
    return () => clearInterval(timer);
  }, [networkModalOpen, refreshNetworkAvailability]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 2600);
  };

  const handleAllowPermissions = async () => {
    if (permissionBusy) return;
    setPermissionBusy(true);
    try {
      const outcome = await requestMissingPermissions(missingPermissions);
      setMissingPermissions(outcome.stillMissing);
      setPermissionPermanentlyDenied(outcome.permanentlyDenied);
      if (outcome.allGranted) {
        setPermissionModalOpen(false);
        showNotice('All permissions granted');
      }
    } finally {
      setPermissionBusy(false);
    }
  };

  const isRunning = conn.state === 'running' || conn.state === 'waiting_network';

  useEffect(() => {
    if (!isRunning) {
      promptedWebIpsRef.current.clear();
      prevTrustedCountRef.current = 0;
      setPendingWebDevice(null);
      return;
    }
    const trustedCount = conn.connectedDevices.filter((d) => d.trusted).length;
    if (trustedCount > prevTrustedCountRef.current) {
      setCollapseConnectionTrigger((c) => c + 1);
    }
    prevTrustedCountRef.current = trustedCount;

    if (pendingWebDevice) {
      const stillPending = conn.connectedDevices.find(
        (d) => d.ip === pendingWebDevice.ip && !d.trusted
      );
      if (!stillPending) {
        setPendingWebDevice(null);
      }
      return;
    }
    const nextVisitor = conn.connectedDevices.find(
      (d) => !d.trusted && !promptedWebIpsRef.current.has(d.ip)
    );
    if (nextVisitor) {
      promptedWebIpsRef.current.add(nextVisitor.ip);
      setPendingWebDevice(nextVisitor);
    }
  }, [isRunning, conn.connectedDevices, pendingWebDevice]);

  const handleAllowWebDevice = async (device: ConnectedDeviceInfo) => {
    if (webAccessBusy) return;
    setWebAccessBusy(true);
    try {
      await runtime.connection.setDeviceTrusted(device.ip, true);
      setPendingWebDevice(null);
      setCollapseConnectionTrigger((c) => c + 1);
      showNotice(`Allowed ${device.label} to share without PIN`);
    } catch {
      showNotice('Unable to allow device access');
    } finally {
      setWebAccessBusy(false);
    }
  };

  const handleDenyWebDevice = (device: ConnectedDeviceInfo) => {
    promptedWebIpsRef.current.add(device.ip);
    setPendingWebDevice(null);
  };

  const handleToggleServer = async () => {
    if (serverBusy || startingLockRef.current) return;
    startingLockRef.current = true;
    setServerBusy(true);
    try {
      if (isRunning) {
        pendingAutoStartRef.current = false;
        await runtime.connection.stopSharing();
        await runtime.fileTransfer.endSession();
        setPreviewTarget(null);
        setSavedSharedIds(new Set());
        showNotice('Session closed — unsaved items cleared');
      } else {
        setSavedSharedIds(new Set());
        await runtime.connection.startSharing();
        setNetworkReady(true);
        setNetworkModalOpen(false);
        pendingAutoStartRef.current = false;
        setPendingStartOnNetwork(false);
        setExpandConnectionTrigger((c) => c + 1);
      }
    } catch (err) {
      if (err instanceof NetworkRequiredError) {
        setNetworkReady(false);
        pendingAutoStartRef.current = true;
        setPendingStartOnNetwork(true);
        setNetworkModalOpen(true);
        showNotice('Connect Wi-Fi or turn on Hotspot first');
      } else {
        showNotice(err instanceof Error ? err.message : 'Unable to toggle sharing server');
      }
    } finally {
      startingLockRef.current = false;
      setServerBusy(false);
    }
  };

  const handleOpenScannerGuarded = async () => {
    const hasNet = await refreshNetworkAvailability(false);
    if (!hasNet) {
      pendingAutoStartRef.current = false;
      setPendingStartOnNetwork(false);
      setNetworkModalOpen(true);
      showNotice('Connect Wi-Fi or turn on Hotspot first');
      return;
    }
    setScannerError(null);
    setScannerOpen(true);
  };

  const handleScanConnect = async (rawValue: string) => {
    if (scannerConnecting) return;
    setScannerConnecting(true);
    setScannerError(null);
    setRemotePinInput('');
    setRemotePinError(null);
    try {
      if (isRunning) {
        await runtime.connection.stopSharing();
        await runtime.fileTransfer.endSession();
        setSavedSharedIds(new Set());
      }
      const next = await runtime.remoteSession.connectFromQr(rawValue);
      setScannerOpen(false);
      if (next.status === 'connected') {
        showNotice(`Connected to ${next.serverInfo?.deviceName ?? 'host'}`);
      } else if (next.status === 'locked') {
        showNotice(`Enter PIN shown on ${next.serverInfo?.deviceName ?? 'host'}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to connect to host';
      setScannerError(msg);
      throw err;
    } finally {
      setScannerConnecting(false);
    }
  };

  const handleRemotePinSubmit = async () => {
    const trimmed = remotePinInput.trim();
    if (!trimmed || remotePinBusy) return;
    setRemotePinBusy(true);
    setRemotePinError(null);
    try {
      await runtime.remoteSession.unlockWithPin(trimmed);
      setRemotePinInput('');
      showNotice(`Connected to ${remoteState.serverInfo?.deviceName ?? 'host'}`);
    } catch (err) {
      setRemotePinError(err instanceof Error ? err.message : 'Invalid PIN');
    } finally {
      setRemotePinBusy(false);
    }
  };

  const handleDisconnectRemote = async () => {
    setPreviewTarget(null);
    setRemotePinInput('');
    setRemotePinError(null);
    await runtime.remoteSession.disconnect();
    showNotice('Disconnected from host');
  };

  const handleViewRemoteEntry = async (entry: ChatTimelineEntry) => {
    if (entry.kind === 'shared_file') {
      if (entry.category === 'IMG') {
        const uri = runtime.remoteSession.getInlineFileUrl(entry.file.id);
        if (!uri) return;
        setPreviewTarget({
          title: entry.file.name,
          size: entry.file.size,
          mimeType: entry.file.mimeType,
          category: entry.category,
          uri,
          saveUri: uri,
          entryId: entry.id,
        });
        return;
      }
      try {
        const localUri = await runtime.remoteSession.ensureSharedFileDownloaded(entry.file);
        await openLocalFile(localUri, entry.file.mimeType).catch(() => {
          setPreviewTarget({
            title: entry.file.name,
            size: entry.file.size,
            mimeType: entry.file.mimeType,
            category: entry.category,
            uri: localUri,
            saveUri: localUri,
            entryId: entry.id,
          });
        });
      } catch (err) {
        showNotice(err instanceof Error ? err.message : 'Unable to open file');
      }
      return;
    }
    if (entry.kind === 'transfer' && entry.transfer.localUri) {
      try {
        await openLocalFile(entry.transfer.localUri, entry.transfer.mimeType);
      } catch {
        setPreviewTarget({
          title: entry.transfer.fileName,
          size: entry.transfer.totalBytes,
          mimeType: entry.transfer.mimeType,
          category: entry.category,
          uri: entry.transfer.localUri,
          saveUri: entry.transfer.localUri,
          entryId: entry.id,
        });
      }
    }
  };

  const handleSaveRemoteEntry = async (entry: ChatTimelineEntry) => {
    if (entry.kind === 'shared_file') {
      try {
        const localUri = await runtime.remoteSession.ensureSharedFileDownloaded(entry.file);
        const saved = await saveToUserStorage(
          localUri,
          entry.file.name,
          entry.file.mimeType,
          settings.saveFolderUri
        );
        if (saved === 'cancelled') return;
        runtime.remoteSession.markFileSaved(entry.file.id);
        showNotice(`Saved ${entry.file.name} to ${settings.saveFolderLabel}`);
      } catch (err) {
        showNotice(err instanceof Error ? err.message : 'Unable to save file');
      }
      return;
    }
    if (entry.kind === 'transfer' && entry.transfer.localUri) {
      try {
        const saved = await saveToUserStorage(
          entry.transfer.localUri,
          entry.transfer.fileName,
          entry.transfer.mimeType,
          settings.saveFolderUri
        );
        if (saved !== 'cancelled') {
          showNotice(`Saved ${entry.transfer.fileName} to ${settings.saveFolderLabel}`);
        }
      } catch (err) {
        showNotice(err instanceof Error ? err.message : 'Unable to save file');
      }
    }
  };

  const resolveEntryFile = (
    entry: ChatTimelineEntry
  ): { uri: string; name: string; mimeType: string; size: number } | null => {
    if (entry.kind === 'shared_file') {
      const uri = runtime.fileTransfer.getSharedFileUri(entry.file.id);
      if (!uri) return null;
      return {
        uri,
        name: entry.file.name,
        mimeType: entry.file.mimeType,
        size: entry.file.size,
      };
    }
    if (entry.kind === 'transfer' && entry.transfer.localUri) {
      return {
        uri: entry.transfer.localUri,
        name: entry.transfer.fileName,
        mimeType: entry.transfer.mimeType,
        size: entry.transfer.totalBytes,
      };
    }
    return null;
  };

  const handleViewEntry = async (entry: ChatTimelineEntry) => {
    if (entry.kind === 'text') return;
    const resolved = resolveEntryFile(entry);
    if (!resolved) {
      showNotice('File preview unavailable in this session');
      return;
    }

    if (entry.category === 'IMG') {
      setPreviewTarget({
        title: resolved.name,
        size: resolved.size,
        mimeType: resolved.mimeType,
        category: entry.category,
        uri: resolved.uri,
        saveUri: resolved.uri,
        entryId: entry.id,
      });
      return;
    }

    try {
      await openLocalFile(resolved.uri, resolved.mimeType);
    } catch {
      setPreviewTarget({
        title: resolved.name,
        size: resolved.size,
        mimeType: resolved.mimeType,
        category: entry.category,
        uri: resolved.uri,
        saveUri: resolved.uri,
        entryId: entry.id,
      });
    }
  };

  const markSavedForEntryId = (entryId: string | undefined, savedPath: string) => {
    if (!entryId) return;
    if (entryId.startsWith('tx-')) {
      runtime.fileTransfer.markTransferSaved(entryId.slice(3), savedPath);
    } else if (entryId.startsWith('shared-')) {
      const fileId = entryId.slice(7);
      setSavedSharedIds((prev) => new Set(prev).add(fileId));
    }
  };

  const handleSaveEntry = async (entry: ChatTimelineEntry) => {
    if (entry.kind === 'text') return;
    const resolved = resolveEntryFile(entry);
    if (!resolved) {
      showNotice('File unavailable in current session');
      return;
    }
    try {
      const saved = await saveToUserStorage(
        resolved.uri,
        resolved.name,
        resolved.mimeType,
        settings.saveFolderUri
      );
      if (saved === 'cancelled') return;
      markSavedForEntryId(entry.id, saved);
      showNotice(`Saved ${resolved.name} to ${settings.saveFolderLabel}`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Unable to save file');
    }
  };

  const unsavedIncomingTransfers = useMemo(
    () =>
      transferState.transfers.filter(
        (tx) =>
          tx.direction === 'pc_to_android' &&
          tx.status === 'completed' &&
          Boolean(tx.localUri) &&
          !tx.savedPath
      ),
    [transferState.transfers]
  );

  const handleSaveAllUnsaved = async () => {
    if (unsavedIncomingTransfers.length === 0) return;
    let savedCount = 0;
    for (const tx of unsavedIncomingTransfers) {
      if (!tx.localUri) continue;
      try {
        const saved = await saveToUserStorage(
          tx.localUri,
          tx.fileName,
          tx.mimeType,
          settings.saveFolderUri
        );
        if (saved !== 'cancelled') {
          runtime.fileTransfer.markTransferSaved(tx.id, saved);
          savedCount += 1;
        }
      } catch {
        // Continue saving remaining files
      }
    }
    if (savedCount > 0) {
      showNotice(
        `Saved ${savedCount} file${savedCount === 1 ? '' : 's'} to ${settings.saveFolderLabel}`
      );
    } else {
      showNotice(`Unable to save files to ${settings.saveFolderLabel}`);
    }
  };

  const savedEntryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of savedSharedIds) {
      ids.add(`shared-${id}`);
    }
    for (const tx of transferState.transfers) {
      if (tx.savedPath) {
        ids.add(`tx-${tx.id}`);
      }
    }
    return ids;
  }, [savedSharedIds, transferState.transfers]);

  const timelineEntries = useMemo(
    () =>
      buildChatTimeline({
        texts: transferState.texts,
        sharedFiles: transferState.sharedFiles,
        transfers: transferState.transfers,
        localSenderName: settings.deviceName,
        perspective: 'android',
      }),
    [transferState.texts, transferState.sharedFiles, transferState.transfers, settings.deviceName]
  );

  const remoteTimelineEntries = useMemo(
    () =>
      buildChatTimeline({
        texts: remoteState.texts,
        sharedFiles: remoteState.sharedFiles,
        transfers: remoteState.uploads,
        localSenderName: remoteState.serverInfo?.deviceName ?? 'Android',
        perspective: 'web',
      }),
    [
      remoteState.texts,
      remoteState.sharedFiles,
      remoteState.uploads,
      remoteState.serverInfo?.deviceName,
    ]
  );

  const remoteSavedEntryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const fileId of remoteState.savedFileIds) {
      ids.add(`shared-${fileId}`);
    }
    return ids;
  }, [remoteState.savedFileIds]);

  const isRemoteMode = remoteState.status !== 'disconnected';

  const syncKeyboardOverlap = useCallback((screenY: number) => {
    requestAnimationFrame(() => {
      rootRef.current?.measureInWindow((_x, y, _w, h) => {
        const overlap = Math.max(0, Math.round(y + h - screenY));
        setKeyboardPad((prev) => (Math.abs(prev - overlap) <= 1 ? prev : overlap));
      });
    });
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, (e) => {
      keyboardScreenYRef.current = e.endCoordinates.screenY;
      syncKeyboardOverlap(e.endCoordinates.screenY);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      keyboardScreenYRef.current = null;
      setKeyboardPad(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [syncKeyboardOverlap]);

  const activeApproval = transferState.pendingApprovals[0] ?? null;

  return (
    <View
      ref={rootRef}
      onLayout={() => {
        if (keyboardScreenYRef.current !== null) {
          syncKeyboardOverlap(keyboardScreenYRef.current);
        }
      }}
      className="flex-1 bg-background"
      style={keyboardPad > 0 ? { paddingBottom: keyboardPad } : undefined}>
      <PermissionPromptModal
        visible={permissionModalOpen}
        missingPermissions={missingPermissions}
        permanentlyDenied={permissionPermanentlyDenied}
        busy={permissionBusy}
        onAllow={() => void handleAllowPermissions()}
        onOpenSettings={() => {
          void Linking.openSettings();
        }}
        onDismiss={() => setPermissionModalOpen(false)}
      />

      <NetworkRequiredModal
        visible={networkModalOpen}
        pendingStart={pendingStartOnNetwork}
        onOpenWifi={() => {
          void openWifiSettings();
        }}
        onOpenHotspot={() => {
          void openHotspotSettings();
        }}
        onRecheck={() => {
          void refreshNetworkAvailability(false).then((ok) => {
            if (!ok) {
              showNotice('Still offline — connect Wi-Fi or turn on Hotspot');
            }
          });
        }}
        onDismiss={() => {
          pendingAutoStartRef.current = false;
          setPendingStartOnNetwork(false);
          setNetworkModalOpen(false);
        }}
      />

      <ApprovalModal
        batch={activeApproval}
        onApprove={(batchId) => void runtime.fileTransfer.approveBatch(batchId)}
        onReject={(batchId) => void runtime.fileTransfer.rejectBatch(batchId)}
      />

      <WebAccessPromptModal
        device={pendingWebDevice}
        busy={webAccessBusy}
        onAllow={(dev) => void handleAllowWebDevice(dev)}
        onDeny={handleDenyWebDevice}
      />

      <QrScannerModal
        visible={scannerOpen}
        connecting={scannerConnecting}
        error={scannerError}
        onScanValue={handleScanConnect}
        onClose={() => {
          setScannerOpen(false);
          setScannerError(null);
          if (remoteState.status === 'error' && !remoteState.serverInfo) {
            void runtime.remoteSession.disconnect();
          }
        }}
      />

      <MediaPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
        onOpenExternal={(t) => {
          void openLocalFile(t.uri, t.mimeType).catch(() => {
            showNotice('No viewer app found on this phone');
          });
        }}
        onSave={(t) => {
          const saveAsync = async () => {
            let sourceUri = t.saveUri ?? t.uri;
            if (isRemoteMode && t.entryId?.startsWith('shared-') && /^https?:\/\//i.test(sourceUri)) {
              const fileId = t.entryId.slice(7);
              const match = remoteState.sharedFiles.find((f) => f.id === fileId);
              if (match) {
                sourceUri = await runtime.remoteSession.ensureSharedFileDownloaded(match);
              }
            }
            const res = await saveToUserStorage(
              sourceUri,
              t.title,
              t.mimeType,
              settings.saveFolderUri
            );
            if (res !== 'cancelled') {
              if (isRemoteMode && t.entryId?.startsWith('shared-')) {
                runtime.remoteSession.markFileSaved(t.entryId.slice(7));
              } else {
                markSavedForEntryId(t.entryId, res);
              }
              showNotice(`Saved ${t.title} to ${settings.saveFolderLabel}`);
            }
          };
          void saveAsync().catch(() => {
            showNotice(`Unable to save file to ${settings.saveFolderLabel}`);
          });
        }}
      />

      {isRemoteMode ? (
        <View
          className="mx-3 mt-2.5 flex-row items-center justify-between gap-2 rounded-2xl bg-white px-3.5 py-2.5"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <View className="flex-1 flex-row items-center gap-2.5">
            <View
              className="h-2.5 w-2.5 rounded-full"
              style={{
                backgroundColor:
                  remoteState.status === 'connected' && remoteState.wsConnected
                    ? '#2E7D32'
                    : remoteState.status === 'error' || remoteState.status === 'closed'
                      ? '#D84315'
                      : '#757575',
              }}
            />
            <View className="flex-1">
              <Text className="text-sm font-bold text-black" numberOfLines={1}>
                {remoteState.serverInfo?.deviceName
                  ? `Connected to ${remoteState.serverInfo.deviceName}`
                  : remoteState.baseUrl ?? 'Connecting...'}
              </Text>
              <Text className="text-[11px] text-label" numberOfLines={1}>
                {remoteState.baseUrl} ·{' '}
                {remoteState.status === 'connected'
                  ? remoteState.wsConnected
                    ? 'Live direct link'
                    : 'Syncing...'
                  : remoteState.status === 'locked'
                    ? 'PIN required'
                    : remoteState.status === 'closed'
                      ? 'Session closed'
                      : remoteState.status === 'connecting'
                        ? 'Connecting...'
                        : 'Connection error'}
              </Text>
            </View>
          </View>
          <Pressable
            onPress={() => void handleDisconnectRemote()}
            className="min-h-[36px] items-center justify-center rounded-xl bg-black px-3.5 py-2">
            <Text className="text-xs font-bold text-white">Disconnect</Text>
          </Pressable>
        </View>
      ) : (
        /* Docked top localhost:8080 / LAN QR / Start-Stop dropdown bar */
        <ConnectionDropdown
          deviceName={settings.deviceName}
          conn={conn}
          networkReady={networkReady}
          busy={serverBusy}
          expandTrigger={expandConnectionTrigger}
          collapseTrigger={collapseConnectionTrigger}
          onToggleServer={() => void handleToggleServer()}
          onSelectInterface={(addr) => runtime.connection.selectInterface(addr)}
          onOpenScanner={() => void handleOpenScannerGuarded()}
        />
      )}

      {notice ? (
        <View
          className="mx-3 mt-2 rounded-xl bg-primary px-3.5 py-2">
          <Text className="text-center text-xs font-semibold text-white">{notice}</Text>
        </View>
      ) : null}

      {!nativeReady && !isRemoteMode ? (
        <View
          className="mx-3 mt-2 rounded-2xl bg-white p-3.5"
          style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
          <Text className="text-xs font-bold text-black">Development Build Required</Text>
          <Text className="mt-0.5 text-[11px] text-label">
            Run <Text className="font-semibold text-primary">bun run android</Text> to run the
            embedded Kotlin local server module.
          </Text>
        </View>
      ) : null}

      {isRemoteMode ? (
        remoteState.status === 'locked' ? (
          <View className="flex-1 justify-center px-4">
            <View
              className="rounded-2xl bg-white p-5"
              style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
              <Text className="text-base font-bold text-black">Enter Pairing PIN</Text>
              <Text className="mt-1 text-xs leading-4 text-label">
                Enter the 6-digit PIN shown on {remoteState.serverInfo?.deviceName ?? 'the host'},
                or ask the host to tap Grant Access in Connected Devices.
              </Text>
              <TextInput
                value={remotePinInput}
                onChangeText={setRemotePinInput}
                placeholder="6-digit PIN"
                placeholderTextColor={themeColors.label}
                keyboardType="number-pad"
                maxLength={6}
                className="mt-4 rounded-xl bg-background px-4 py-3 text-lg font-bold tracking-widest text-black"
              />
              {remotePinError ? (
                <Text className="mt-2 text-xs font-semibold text-black">{remotePinError}</Text>
              ) : null}
              <Pressable
                disabled={remotePinBusy || remotePinInput.trim().length < 6}
                onPress={() => void handleRemotePinSubmit()}
                className={`mt-4 items-center rounded-xl py-3 ${
                  remotePinBusy || remotePinInput.trim().length < 6
                    ? 'bg-label opacity-50'
                    : 'bg-primary'
                }`}>
                <Text className="text-sm font-semibold text-white">
                  {remotePinBusy ? 'Pairing...' : 'Unlock Session'}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : remoteState.status === 'closed' || remoteState.status === 'error' ? (
          <View className="flex-1 justify-center px-4">
            <View
              className="items-center rounded-2xl bg-white p-5"
              style={{ borderWidth: 1, borderColor: '#CFD6DA' }}>
              <Text className="text-base font-bold text-black">
                {remoteState.status === 'closed' ? 'Session Closed' : 'Connection Lost'}
              </Text>
              <Text className="mt-1.5 text-center text-xs leading-5 text-label">
                {remoteState.status === 'closed'
                  ? `${remoteState.serverInfo?.deviceName ?? 'The host'} stopped the RSync server.`
                  : remoteState.error ?? 'Could not reach the RSync host.'}
              </Text>
              <View className="mt-4 flex-row gap-2.5">
                <Pressable
                  onPress={() => void runtime.remoteSession.reconnect().catch(() => {})}
                  className="rounded-xl bg-primary px-4 py-2.5">
                  <Text className="text-xs font-bold text-white">Reconnect</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setScannerError(null);
                    setScannerOpen(true);
                  }}
                  className="rounded-xl bg-background px-4 py-2.5">
                  <Text className="text-xs font-bold text-primary">Scan QR</Text>
                </Pressable>
              </View>
            </View>
          </View>
        ) : (
          <ChatShareFeed
            entries={remoteTimelineEntries}
            disabled={remoteState.status !== 'connected'}
            starting={remoteState.status === 'connecting'}
            fillHeight
            savedEntryIds={remoteSavedEntryIds}
            sharedFileProgress={remoteState.receivedFiles}
            saveFolderLabel={settings.saveFolderLabel}
            emptyTitle={`Connected to ${remoteState.serverInfo?.deviceName ?? 'Host'}`}
            emptySubtitle="Send a message below or tap + to share files directly with this device."
            onSendText={async (content) => {
              await runtime.remoteSession.sendText(content);
            }}
            onAndroidFilesPicked={(files) => {
              void runtime.remoteSession.uploadFiles(files);
            }}
            onViewEntry={(entry) => void handleViewRemoteEntry(entry)}
            onSaveEntry={(entry) => void handleSaveRemoteEntry(entry)}
            onCancelTransfer={(transferId) => {
              void runtime.remoteSession.cancelUpload(transferId);
            }}
            onRetryTransfer={(transferId) => {
              void runtime.remoteSession.retryUpload(transferId);
            }}
          />
        )
      ) : (
        /* Full-height scrollable chat timeline + pinned bottom composer */
        <ChatShareFeed
          entries={timelineEntries}
          disabled={!isRunning}
          starting={serverBusy || conn.state === 'starting'}
          fillHeight
          savedEntryIds={savedEntryIds}
          unsavedCount={unsavedIncomingTransfers.length}
          saveFolderLabel={settings.saveFolderLabel}
          onStartSharing={() => void handleToggleServer()}
          onScanQr={() => void handleOpenScannerGuarded()}
          onShowConnection={() => setExpandConnectionTrigger((c) => c + 1)}
          onSaveAll={() => void handleSaveAllUnsaved()}
          onDisabledInteract={() => showNotice('Tap Start above first to share files & messages')}
          onSendText={async (content) => {
            await runtime.fileTransfer.sendText(content);
          }}
          onAndroidFilesPicked={(files) => {
            void runtime.fileTransfer.addSharedFiles(files);
          }}
          onViewEntry={(entry) => void handleViewEntry(entry)}
          onSaveEntry={(entry) => void handleSaveEntry(entry)}
          onRemoveSharedFile={(fileId) => {
            void runtime.fileTransfer.removeSharedFile(fileId);
          }}
          onCancelTransfer={(transferId) => {
            void runtime.fileTransfer.cancelTransfer(transferId);
          }}
          onRetryTransfer={(transferId) => {
            void runtime.fileTransfer.retryTransfer(transferId);
          }}
          onClearHistory={() => {
            void runtime.fileTransfer.endSession().then(() => {
              setSavedSharedIds(new Set());
            });
          }}
        />
      )}
    </View>
  );
}
