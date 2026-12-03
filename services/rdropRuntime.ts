import { File as ExpoFile, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import {
  cancelRemoteFileTransfer,
  clearRemoteClientCache,
  downloadRemoteFile,
  ExpoDiscoveryAdapter,
  ExpoLocalServerAdapter,
  isNativeLocalServerAvailable,
  subscribeRemoteTransferEvent,
  uploadRemoteFile,
} from '../modules/local-server';
import { ConnectionService } from './connection';
import { DiscoveryService } from './discovery';
import { FileTransferService } from './fileTransfer';
import { RemoteSessionService, type RemoteTransferDriver } from './remoteSession';
import {
  createBrowserHistoryDriver,
  type HistoryStorageDriver,
  PersistentTransferStore,
} from './historyStore';
import {
  DEFAULT_SAVE_FOLDER_LABEL,
  SettingsStore,
  type SettingsStorageDriver,
} from './settingsStore';

function createNativeSettingsDriver(): SettingsStorageDriver {
  if (Platform.OS === 'web') {
    return {
      async readText() {
        if (typeof localStorage === 'undefined') return null;
        return localStorage.getItem('rdrop.settings.v1');
      },
      async writeText(content: string) {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem('rdrop.settings.v1', content);
      },
    };
  }
  return {
    async readText() {
      try {
        const file = new ExpoFile(Paths.document, 'rdrop-settings.json');
        return file.exists ? await file.text() : null;
      } catch {
        return null;
      }
    },
    async writeText(content: string) {
      try {
        const file = new ExpoFile(Paths.document, 'rdrop-settings.json');
        file.write(content);
      } catch {
        // Ignore storage write errors cleanly
      }
    },
  };
}

function createNativeHistoryDriver(): HistoryStorageDriver {
  if (Platform.OS === 'web') {
    return createBrowserHistoryDriver();
  }
  return {
    async readText() {
      try {
        const file = new ExpoFile(Paths.document, 'rdrop-history.json');
        return file.exists ? await file.text() : null;
      } catch {
        return null;
      }
    },
    async writeText(content: string) {
      try {
        const file = new ExpoFile(Paths.document, 'rdrop-history.json');
        file.write(content);
      } catch {
        // Ignore storage write errors cleanly
      }
    },
  };
}

export interface RDropRuntime {
  deviceId: string;
  settings: SettingsStore;
  connection: ConnectionService;
  fileTransfer: FileTransferService;
  discovery: DiscoveryService;
  remoteSession: RemoteSessionService;
}

function createNativeRemoteTransferDriver(): RemoteTransferDriver {
  const progressListeners = new Map<
    string,
    (loaded: number, total: number, speedBps: number) => void
  >();
  let unsub: (() => void) | null = null;
  const ensureSub = () => {
    if (unsub) return;
    unsub = subscribeRemoteTransferEvent((ev) => {
      progressListeners.get(ev.transferId)?.(ev.loaded, ev.total, ev.speedBps);
    });
  };

  return {
    async uploadFile(params) {
      if (!isNativeLocalServerAvailable()) {
        throw new Error('Native file streaming requires an Android development build');
      }
      ensureSub();
      progressListeners.set(params.transferId, params.onProgress);
      try {
        return await uploadRemoteFile(
          params.uploadUrl,
          params.fileUri,
          params.fileName,
          params.mimeType,
          params.totalBytes,
          params.resumeOffset,
          params.authToken,
          params.transferId
        );
      } finally {
        progressListeners.delete(params.transferId);
      }
    },
    async downloadFile(params) {
      if (!isNativeLocalServerAvailable()) {
        throw new Error('Native file download requires an Android development build');
      }
      ensureSub();
      progressListeners.set(params.transferId, params.onProgress);
      try {
        return await downloadRemoteFile(
          params.downloadUrl,
          params.fileName,
          params.authToken,
          params.transferId
        );
      } finally {
        progressListeners.delete(params.transferId);
      }
    },
    async cancelTransfer(transferId) {
      await cancelRemoteFileTransfer(transferId);
    },
    async clearCache() {
      await clearRemoteClientCache();
    },
  };
}

let singleton: RDropRuntime | null = null;

export function getRDropRuntime(deviceName = 'Android Device'): RDropRuntime {
  if (!singleton) {
    const deviceId = `rdrop-${Math.random().toString(36).slice(2, 10)}`;
    const settings = new SettingsStore(
      {
        deviceName,
        requirePin: true,
        requireApproval: false,
        saveFolderUri: null,
        saveFolderLabel: DEFAULT_SAVE_FOLDER_LABEL,
      },
      createNativeSettingsDriver()
    );
    void settings.load();
    const serverPort = new ExpoLocalServerAdapter();
    const discoveryPort = new ExpoDiscoveryAdapter();
    const store = new PersistentTransferStore(createNativeHistoryDriver());
    void store.clear();
    const connection = new ConnectionService(serverPort, {
      deviceName,
      requirePin: true,
      requireApproval: false,
    });
    const fileTransfer = new FileTransferService(serverPort, store, deviceName);
    const discovery = new DiscoveryService(discoveryPort, { selfDeviceId: deviceId });
    const remoteSession = new RemoteSessionService(
      () => settings.get().deviceName,
      createNativeRemoteTransferDriver()
    );
    singleton = { deviceId, settings, connection, fileTransfer, discovery, remoteSession };
  }
  return singleton;
}
