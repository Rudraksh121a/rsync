import type {
  ConnectedDeviceInfo,
  NetworkInterfaceInfo,
  SharedFileMeta,
  TextItem,
  TextKind,
  TransferDirection,
  TransferStatus,
} from '../../shared/protocol';

export interface StartServerOptions {
  port: number;
  deviceName: string;
  receiveDirUri?: string;
  requirePin?: boolean;
  requireApproval?: boolean;
}

export interface StartServerResult {
  port: number;
  interfaces: NetworkInterfaceInfo[];
  primaryAddress: string;
  pin?: string;
  qrSecret?: string;
}

export interface LocalFileToShare {
  id: string;
  name: string;
  uri: string;
  size: number;
  mimeType: string;
}

export interface PendingApprovalBatch {
  batchId: string;
  peerName: string;
  files: Array<{ name: string; size: number }>;
  createdAt: number;
}

export type LocalServerEvent =
  | { type: 'client.connected'; clientCount: number }
  | { type: 'client.disconnected'; clientCount: number }
  | { type: 'clients.updated'; clients: ConnectedDeviceInfo[] }
  | { type: 'text.received'; item: TextItem }
  | {
      type: 'pairing.approval_required';
      batchId: string;
      peerName: string;
      files: Array<{ name: string; size: number }>;
    }
  | {
      type: 'transfer.progress';
      transferId: string;
      fileName: string;
      direction: TransferDirection;
      bytesTransferred: number;
      totalBytes: number;
      speedBps: number;
      status: TransferStatus;
      peerName: string;
    }
  | {
      type: 'transfer.state';
      transferId: string;
      fileName: string;
      direction: TransferDirection;
      totalBytes: number;
      status: TransferStatus;
      peerName: string;
      localUri?: string;
      error?: string;
    }
  | { type: 'network.changed'; interfaces: NetworkInterfaceInfo[]; primaryAddress: string | null }
  | { type: 'session.closed' };

export interface LocalServerPort {
  startServer(options: StartServerOptions): Promise<StartServerResult>;
  stopServer(): Promise<void>;
  getInterfaces(): Promise<NetworkInterfaceInfo[]>;
  getConnectedDevices?(): Promise<ConnectedDeviceInfo[]>;
  setTrustedIp?(ip: string, trusted: boolean): Promise<ConnectedDeviceInfo[]>;
  scanNetworkDevices?(): Promise<Array<{ ip: string; name: string }>>;
  setSharedFiles(files: LocalFileToShare[]): Promise<SharedFileMeta[]>;
  sendText(content: string, kind: TextKind, sender: string): Promise<TextItem>;
  cancelTransfer(transferId: string): Promise<void>;
  approveBatch?(batchId: string): Promise<void>;
  rejectBatch?(batchId: string): Promise<void>;
  subscribe(listener: (event: LocalServerEvent) => void): () => void;
}
