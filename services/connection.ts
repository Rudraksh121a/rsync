import {
  type ConnectedDeviceInfo,
  DEFAULT_HTTP_PORT,
  type NetworkInterfaceInfo,
  type ServerState,
} from '../shared/protocol';
import type { LocalServerEvent, LocalServerPort } from './ports/localServerPort';

export class NetworkRequiredError extends Error {
  constructor(message = 'Turn on Wi-Fi or Mobile Hotspot before starting sharing.') {
    super(message);
    this.name = 'NetworkRequiredError';
  }
}

export interface ConnectionOptions {
  deviceName: string;
  defaultPort?: number;
  receiveDirUri?: string;
  requirePin?: boolean;
  requireApproval?: boolean;
}

export interface ConnectionSnapshot {
  state: ServerState;
  port: number;
  primaryAddress: string | null;
  localUrl: string | null;
  lanUrl: string | null;
  shareUrl: string | null;
  qrUrl: string | null;
  interfaces: NetworkInterfaceInfo[];
  connectedClients: number;
  connectedDevices: ConnectedDeviceInfo[];
  pin: string | null;
  qrSecret: string | null;
  error: string | null;
}

function pickPrimaryAddress(interfaces: NetworkInterfaceInfo[]): string | null {
  const preferred =
    interfaces.find((iface) => iface.kind === 'hotspot') ??
    interfaces.find((iface) => iface.kind === 'wifi') ??
    interfaces[0];
  return preferred?.address ?? null;
}

function resolvePublicHost(address: string): string {
  return address.startsWith('10.0.2.') ? 'localhost' : address;
}

function buildLocalUrl(port: number): string {
  return `http://localhost:${port}`;
}

function buildLanUrl(address: string | null, port: number): string | null {
  if (!address) return null;
  const host = resolvePublicHost(address);
  if (host === 'localhost') return null;
  return `http://${host}:${port}`;
}

function buildQrUrl(
  address: string | null,
  port: number,
  qrSecret: string | null
): string | null {
  const base = buildLanUrl(address, port) ?? buildLocalUrl(port);
  return qrSecret ? `${base}/?secret=${encodeURIComponent(qrSecret)}` : base;
}

function buildShareUrl(
  address: string | null,
  lanUrl: string | null,
  localUrl: string
): string | null {
  if (lanUrl) return lanUrl;
  return address?.startsWith('10.0.2.') ? localUrl : null;
}

export class ConnectionService {
  private snapshot: ConnectionSnapshot;
  private listeners = new Set<(snapshot: ConnectionSnapshot) => void>();
  private unsubscribeServer: () => void;

  constructor(
    private readonly serverPort: LocalServerPort,
    private options: ConnectionOptions
  ) {
    this.snapshot = {
      state: 'stopped',
      port: options.defaultPort ?? DEFAULT_HTTP_PORT,
      primaryAddress: null,
      localUrl: null,
      lanUrl: null,
      shareUrl: null,
      qrUrl: null,
      interfaces: [],
      connectedClients: 0,
      connectedDevices: [],
      pin: null,
      qrSecret: null,
      error: null,
    };

    this.unsubscribeServer = this.serverPort.subscribe((event) => {
      this.handleServerEvent(event);
    });
  }

  getSnapshot(): ConnectionSnapshot {
    return this.snapshot;
  }

  updateOptions(next: Partial<ConnectionOptions>): void {
    this.options = { ...this.options, ...next };
  }

  subscribe(listener: (snapshot: ConnectionSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async getInterfaces(): Promise<NetworkInterfaceInfo[]> {
    return this.serverPort.getInterfaces();
  }

  async startSharing(): Promise<ConnectionSnapshot> {
    const activeInterfaces = await this.serverPort.getInterfaces();
    if (activeInterfaces.length === 0) {
      const err = new NetworkRequiredError(
        'Turn on Wi-Fi or Mobile Hotspot first so other devices can connect.'
      );
      this.updateSnapshot({
        ...this.snapshot,
        state: 'stopped',
        interfaces: [],
        error: err.message,
      });
      throw err;
    }

    const requestedPort = this.options.defaultPort ?? DEFAULT_HTTP_PORT;
    this.updateSnapshot({
      ...this.snapshot,
      state: 'starting',
      error: null,
    });

    try {
      const result = await this.serverPort.startServer({
        port: requestedPort,
        deviceName: this.options.deviceName,
        receiveDirUri: this.options.receiveDirUri,
        requirePin: this.options.requirePin ?? true,
        requireApproval: this.options.requireApproval ?? true,
      });
      const primary = result.primaryAddress || pickPrimaryAddress(result.interfaces);
      const nextState: ServerState = primary ? 'running' : 'waiting_network';
      const qrSecret = result.qrSecret ?? null;
      const localUrl = buildLocalUrl(result.port);
      const lanUrl = buildLanUrl(primary, result.port);
      const shareUrl = buildShareUrl(primary, lanUrl, localUrl);
      this.updateSnapshot({
        state: nextState,
        port: result.port,
        primaryAddress: primary,
        localUrl,
        lanUrl,
        shareUrl,
        qrUrl: primary ? buildQrUrl(primary, result.port, qrSecret) : null,
        interfaces: result.interfaces,
        connectedClients: 0,
        connectedDevices: [],
        pin: result.pin ?? null,
        qrSecret,
        error: null,
      });
      return this.snapshot;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start local server';
      this.updateSnapshot({
        ...this.snapshot,
        state: 'error',
        primaryAddress: null,
        localUrl: null,
        lanUrl: null,
        shareUrl: null,
        qrUrl: null,
        pin: null,
        qrSecret: null,
        error: message,
      });
      throw err;
    }
  }

  async stopSharing(): Promise<ConnectionSnapshot> {
    await this.serverPort.stopServer();
    this.updateSnapshot({
      ...this.snapshot,
      state: 'stopped',
      primaryAddress: null,
      localUrl: null,
      lanUrl: null,
      shareUrl: null,
      qrUrl: null,
      interfaces: [],
      connectedClients: 0,
      connectedDevices: [],
      pin: null,
      qrSecret: null,
      error: null,
    });
    return this.snapshot;
  }

  async refreshConnectedDevices(): Promise<ConnectedDeviceInfo[]> {
    if (!this.serverPort.getConnectedDevices) return this.snapshot.connectedDevices;
    const devices = await this.serverPort.getConnectedDevices();
    this.updateSnapshot({
      ...this.snapshot,
      connectedDevices: devices,
      connectedClients: devices.filter((d) => d.activeWs).length,
    });
    return devices;
  }

  async setDeviceTrusted(ip: string, trusted: boolean): Promise<ConnectedDeviceInfo[]> {
    if (!this.serverPort.setTrustedIp) {
      const updated = this.snapshot.connectedDevices.map((d) =>
        d.ip === ip ? { ...d, trusted } : d
      );
      this.updateSnapshot({ ...this.snapshot, connectedDevices: updated });
      return updated;
    }
    const devices = await this.serverPort.setTrustedIp(ip, trusted);
    this.updateSnapshot({
      ...this.snapshot,
      connectedDevices: devices,
    });
    return devices;
  }

  async scanNetworkDevices(): Promise<Array<{ ip: string; name: string }>> {
    if (!this.serverPort.scanNetworkDevices) return [];
    return this.serverPort.scanNetworkDevices();
  }

  selectInterface(address: string): void {
    const match = this.snapshot.interfaces.find((iface) => iface.address === address);
    if (!match) return;
    const localUrl = this.snapshot.localUrl ?? buildLocalUrl(this.snapshot.port);
    const lanUrl = buildLanUrl(match.address, this.snapshot.port);
    this.updateSnapshot({
      ...this.snapshot,
      primaryAddress: match.address,
      lanUrl,
      shareUrl: buildShareUrl(match.address, lanUrl, localUrl),
      qrUrl: buildQrUrl(match.address, this.snapshot.port, this.snapshot.qrSecret),
    });
  }

  dispose(): void {
    this.unsubscribeServer();
    this.listeners.clear();
  }

  private handleServerEvent(event: LocalServerEvent): void {
    switch (event.type) {
      case 'client.connected':
      case 'client.disconnected':
        this.updateSnapshot({
          ...this.snapshot,
          connectedClients: event.clientCount,
        });
        break;
      case 'clients.updated':
        this.updateSnapshot({
          ...this.snapshot,
          connectedDevices: event.clients,
          connectedClients: event.clients.filter((c) => c.activeWs).length,
        });
        break;
      case 'network.changed': {
        if (this.snapshot.state === 'stopped') return;
        const primary = event.primaryAddress || pickPrimaryAddress(event.interfaces);
        const localUrl = this.snapshot.localUrl ?? buildLocalUrl(this.snapshot.port);
        const lanUrl = buildLanUrl(primary, this.snapshot.port);
        this.updateSnapshot({
          ...this.snapshot,
          state: primary ? 'running' : 'waiting_network',
          interfaces: event.interfaces,
          primaryAddress: primary,
          localUrl,
          lanUrl,
          shareUrl: buildShareUrl(primary, lanUrl, localUrl),
          qrUrl: primary ? buildQrUrl(primary, this.snapshot.port, this.snapshot.qrSecret) : null,
        });
        break;
      }
      default:
        break;
    }
  }

  private updateSnapshot(next: ConnectionSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }
}
