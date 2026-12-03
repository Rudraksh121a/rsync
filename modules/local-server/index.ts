import { requireOptionalNativeModule } from 'expo-modules-core';
import type { DiscoveredPeer, DiscoveryPort } from '../../services/ports/discoveryPort';
import type {
  LocalFileToShare,
  LocalServerEvent,
  LocalServerPort,
  StartServerOptions,
  StartServerResult,
} from '../../services/ports/localServerPort';
import type {
  ConnectedDeviceInfo,
  DiscoveryBeacon,
  NetworkInterfaceInfo,
  SharedFileMeta,
  TextItem,
  TextKind,
} from '../../shared/protocol';

interface NativeLocalServerModule {
  startServer(
    port: number,
    deviceName: string,
    receiveDirUri: string | null,
    requirePin: boolean,
    requireApproval: boolean
  ): Promise<StartServerResult>;
  stopServer(): Promise<void>;
  getInterfaces(): Promise<NetworkInterfaceInfo[]>;
  openWifiSettings(): Promise<boolean>;
  openHotspotSettings(): Promise<boolean>;
  getConnectedDevices(): Promise<ConnectedDeviceInfo[]>;
  setTrustedIp(ip: string, trusted: boolean): Promise<ConnectedDeviceInfo[]>;
  scanNetworkDevices(): Promise<Array<{ ip: string; name: string }>>;
  setSharedFiles(files: LocalFileToShare[]): Promise<SharedFileMeta[]>;
  sendText(content: string, kind: TextKind, sender: string): Promise<TextItem>;
  cancelTransfer(transferId: string): Promise<void>;
  approveBatch(batchId: string): Promise<void>;
  rejectBatch(batchId: string): Promise<void>;
  startDiscoveryAdvertising(beacon: DiscoveryBeacon): Promise<void>;
  stopDiscoveryAdvertising(): Promise<void>;
  startDiscoveryScanning(): Promise<void>;
  stopDiscoveryScanning(): Promise<void>;
  openLocalFile(uri: string, mimeType: string | null): Promise<boolean>;
  pickSaveFolder(): Promise<{ uri: string; label: string } | null>;
  saveToUserStorage(
    uri: string,
    fileName: string,
    mimeType: string,
    targetTreeUri?: string | null
  ): Promise<string>;
  uploadRemoteFile(params: {
    uploadUrl: string;
    fileUri: string;
    fileName: string;
    mimeType: string;
    totalBytes: number;
    resumeOffset: number;
    authToken: string | null;
    transferId: string;
  }): Promise<{ transferId: string; receivedBytes: number }>;
  downloadRemoteFile(
    downloadUrl: string,
    fileName: string,
    authToken: string | null,
    transferId: string
  ): Promise<{ uri: string; totalBytes: number }>;
  cancelRemoteTransfer(transferId: string): Promise<void>;
  clearRemoteClientCache(): Promise<void>;
  addListener?(
    eventName: 'onServerEvent',
    listener: (event: LocalServerEvent) => void
  ): { remove: () => void };
  addListener?(
    eventName: 'onPeerDiscovered',
    listener: (peer: DiscoveredPeer) => void
  ): { remove: () => void };
  addListener?(
    eventName: 'onRemoteTransferEvent',
    listener: (event: RemoteTransferProgressEvent) => void
  ): { remove: () => void };
}

export interface RemoteTransferProgressEvent {
  kind: 'upload' | 'download';
  transferId: string;
  loaded: number;
  total: number;
  speedBps: number;
}

const nativeModule = requireOptionalNativeModule<NativeLocalServerModule>('RDropLocalServer');

export class ExpoLocalServerAdapter implements LocalServerPort {
  async startServer(options: StartServerOptions): Promise<StartServerResult> {
    if (!nativeModule) {
      throw new Error(
        'RDropLocalServer native module is unavailable. Run an Expo Android development build (`bun run android`) instead of Expo Go.'
      );
    }
    return nativeModule.startServer(
      options.port,
      options.deviceName,
      options.receiveDirUri ?? null,
      options.requirePin ?? true,
      options.requireApproval ?? true
    );
  }

  async stopServer(): Promise<void> {
    if (!nativeModule) return;
    return nativeModule.stopServer();
  }

  async getInterfaces(): Promise<NetworkInterfaceInfo[]> {
    if (!nativeModule) return [];
    return nativeModule.getInterfaces();
  }

  async getConnectedDevices(): Promise<ConnectedDeviceInfo[]> {
    if (!nativeModule) return [];
    return nativeModule.getConnectedDevices();
  }

  async setTrustedIp(ip: string, trusted: boolean): Promise<ConnectedDeviceInfo[]> {
    if (!nativeModule) return [];
    return nativeModule.setTrustedIp(ip, trusted);
  }

  async scanNetworkDevices(): Promise<Array<{ ip: string; name: string }>> {
    if (!nativeModule) return [];
    return nativeModule.scanNetworkDevices();
  }

  async setSharedFiles(files: LocalFileToShare[]): Promise<SharedFileMeta[]> {
    if (!nativeModule) return [];
    return nativeModule.setSharedFiles(files);
  }

  async sendText(content: string, kind: TextKind, sender: string): Promise<TextItem> {
    if (!nativeModule) {
      throw new Error('RDropLocalServer native module is unavailable.');
    }
    return nativeModule.sendText(content, kind, sender);
  }

  async cancelTransfer(transferId: string): Promise<void> {
    if (!nativeModule) return;
    return nativeModule.cancelTransfer(transferId);
  }

  async approveBatch(batchId: string): Promise<void> {
    if (!nativeModule) return;
    return nativeModule.approveBatch(batchId);
  }

  async rejectBatch(batchId: string): Promise<void> {
    if (!nativeModule) return;
    return nativeModule.rejectBatch(batchId);
  }

  subscribe(listener: (event: LocalServerEvent) => void): () => void {
    if (!nativeModule?.addListener) {
      return () => {};
    }
    const sub = nativeModule.addListener('onServerEvent', listener);
    return () => {
      sub.remove();
    };
  }
}

export class ExpoDiscoveryAdapter implements DiscoveryPort {
  private sub: { remove: () => void } | null = null;

  async startAdvertising(beacon: DiscoveryBeacon): Promise<void> {
    if (!nativeModule) return;
    await nativeModule.startDiscoveryAdvertising(beacon);
  }

  async stopAdvertising(): Promise<void> {
    if (!nativeModule) return;
    await nativeModule.stopDiscoveryAdvertising();
  }

  async startScanning(onPeer: (peer: DiscoveredPeer) => void): Promise<void> {
    if (!nativeModule) return;
    this.sub?.remove();
    if (nativeModule.addListener) {
      this.sub = nativeModule.addListener('onPeerDiscovered', onPeer);
    }
    await nativeModule.startDiscoveryScanning();
  }

  async stopScanning(): Promise<void> {
    this.sub?.remove();
    this.sub = null;
    if (!nativeModule) return;
    await nativeModule.stopDiscoveryScanning();
  }
}

export function isNativeLocalServerAvailable(): boolean {
  return nativeModule !== null;
}

export async function openWifiSettings(): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.openWifiSettings();
}

export async function openHotspotSettings(): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.openHotspotSettings();
}

export async function openLocalFile(uri: string, mimeType?: string): Promise<boolean> {
  if (!nativeModule) return false;
  return nativeModule.openLocalFile(uri, mimeType ?? null);
}

export async function pickSaveFolder(): Promise<{ uri: string; label: string } | null> {
  if (!nativeModule) return null;
  return nativeModule.pickSaveFolder();
}

export async function saveToUserStorage(
  uri: string,
  fileName: string,
  mimeType: string,
  targetTreeUri?: string | null
): Promise<string> {
  if (!nativeModule) {
    throw new Error('RDropLocalServer native module is unavailable.');
  }
  return nativeModule.saveToUserStorage(uri, fileName, mimeType, targetTreeUri ?? null);
}

export async function uploadRemoteFile(
  uploadUrl: string,
  fileUri: string,
  fileName: string,
  mimeType: string,
  totalBytes: number,
  resumeOffset: number,
  authToken: string | null,
  transferId: string
): Promise<{ transferId: string; receivedBytes: number }> {
  if (!nativeModule) {
    throw new Error('RDropLocalServer native module is unavailable.');
  }
  return nativeModule.uploadRemoteFile({
    uploadUrl,
    fileUri,
    fileName,
    mimeType,
    totalBytes,
    resumeOffset,
    authToken,
    transferId,
  });
}

export async function downloadRemoteFile(
  downloadUrl: string,
  fileName: string,
  authToken: string | null,
  transferId: string
): Promise<{ uri: string; totalBytes: number }> {
  if (!nativeModule) {
    throw new Error('RDropLocalServer native module is unavailable.');
  }
  return nativeModule.downloadRemoteFile(downloadUrl, fileName, authToken, transferId);
}

export async function cancelRemoteFileTransfer(transferId: string): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.cancelRemoteTransfer(transferId);
}

export async function clearRemoteClientCache(): Promise<void> {
  if (!nativeModule) return;
  return nativeModule.clearRemoteClientCache();
}

export function subscribeRemoteTransferEvent(
  listener: (event: RemoteTransferProgressEvent) => void
): () => void {
  if (!nativeModule?.addListener) {
    return () => {};
  }
  const sub = nativeModule.addListener('onRemoteTransferEvent', listener);
  return () => {
    sub.remove();
  };
}
