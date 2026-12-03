import {
  PROTOCOL_VERSION,
  type DiscoveryBeacon,
} from '../shared/protocol';
import type { DiscoveredPeer, DiscoveryPort } from './ports/discoveryPort';

export interface MergedPeer {
  deviceId: string;
  deviceName: string;
  platform: 'android';
  address: string;
  port: number;
  url: string;
  authRequired: boolean;
  capabilities: string[];
  sources: Array<'mdns' | 'udp'>;
  lastSeenAt: number;
}

export interface DiscoveryState {
  scanning: boolean;
  advertising: boolean;
  peers: MergedPeer[];
}

export interface DiscoveryOptions {
  selfDeviceId?: string;
  peerTtlMs?: number;
  now?: () => number;
}

export interface IsolationDiagnosticInput {
  hasWifiInterface: boolean;
  hasHotspotInterface: boolean;
  reachable: boolean;
}

export interface IsolationDiagnosticResult {
  likelyIsolated: boolean;
  recommendation: string;
}

export function parseDiscoveryBeacon(rawJson: string): DiscoveryBeacon | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj.protocol !== 'rdrop' ||
    obj.version !== PROTOCOL_VERSION ||
    typeof obj.deviceId !== 'string' ||
    obj.deviceId.length === 0 ||
    typeof obj.deviceName !== 'string' ||
    obj.deviceName.length === 0 ||
    obj.platform !== 'android' ||
    typeof obj.port !== 'number' ||
    !Number.isInteger(obj.port) ||
    obj.port <= 0 ||
    obj.port > 65535 ||
    typeof obj.authRequired !== 'boolean' ||
    !Array.isArray(obj.capabilities) ||
    !obj.capabilities.every((c) => typeof c === 'string')
  ) {
    return null;
  }

  return {
    protocol: 'rdrop',
    version: PROTOCOL_VERSION,
    deviceId: obj.deviceId,
    deviceName: obj.deviceName,
    platform: 'android',
    port: obj.port,
    authRequired: obj.authRequired,
    capabilities: obj.capabilities as string[],
  };
}

export class DiscoveryService {
  private readonly selfDeviceId?: string;
  private readonly peerTtlMs: number;
  private readonly now: () => number;
  private peerMap = new Map<string, MergedPeer>();
  private state: DiscoveryState = {
    scanning: false,
    advertising: false,
    peers: [],
  };
  private listeners = new Set<(state: DiscoveryState) => void>();
  private pruneTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly port: DiscoveryPort,
    options: DiscoveryOptions = {}
  ) {
    this.selfDeviceId = options.selfDeviceId;
    this.peerTtlMs = options.peerTtlMs ?? 15_000;
    this.now = options.now ?? (() => Date.now());
  }

  getState(): DiscoveryState {
    return this.state;
  }

  subscribe(listener: (state: DiscoveryState) => void): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async startAdvertising(beacon: DiscoveryBeacon): Promise<void> {
    await this.port.startAdvertising(beacon);
    this.updateState({
      ...this.state,
      advertising: true,
    });
  }

  async stopAdvertising(): Promise<void> {
    await this.port.stopAdvertising();
    this.updateState({
      ...this.state,
      advertising: false,
    });
  }

  async startScanning(): Promise<void> {
    if (this.state.scanning) return;
    await this.port.startScanning((peer) => this.handlePeer(peer));
    this.pruneTimer = setInterval(() => this.pruneStalePeers(), Math.max(1000, this.peerTtlMs / 3));
    this.updateState({
      ...this.state,
      scanning: true,
    });
  }

  async stopScanning(): Promise<void> {
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    await this.port.stopScanning();
    this.updateState({
      ...this.state,
      scanning: false,
    });
  }

  pruneStalePeers(): void {
    const cutoff = this.now() - this.peerTtlMs;
    let changed = false;
    for (const [id, peer] of this.peerMap.entries()) {
      if (peer.lastSeenAt < cutoff) {
        this.peerMap.delete(id);
        changed = true;
      }
    }
    if (changed) {
      this.emitPeerList();
    }
  }

  diagnoseIsolation(input: IsolationDiagnosticInput): IsolationDiagnosticResult {
    if (input.reachable) {
      return {
        likelyIsolated: false,
        recommendation: 'Local peer connectivity is healthy.',
      };
    }
    if (input.hasWifiInterface && !input.hasHotspotInterface) {
      return {
        likelyIsolated: true,
        recommendation:
          'This Wi-Fi router may have AP/Client Isolation enabled. Enable your Android Mobile Hotspot and connect your PC to it.',
      };
    }
    return {
      likelyIsolated: false,
      recommendation:
        'Connect both devices to the same Wi-Fi network or your Android Mobile Hotspot, then retry.',
    };
  }

  dispose(): void {
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    this.listeners.clear();
    this.peerMap.clear();
  }

  private handlePeer(peer: DiscoveredPeer): void {
    if (this.selfDeviceId && peer.deviceId === this.selfDeviceId) {
      return;
    }
    const seenAt = peer.lastSeenAt || this.now();
    const existing = this.peerMap.get(peer.deviceId);
    const sources: Array<'mdns' | 'udp'> = existing ? [...existing.sources] : [];
    if (!sources.includes(peer.source)) {
      sources.push(peer.source);
    }

    const mergedCapabilities = Array.from(
      new Set([...(existing?.capabilities ?? []), ...peer.capabilities])
    );

    // Prefer mDNS address if already present and new packet is UDP, otherwise take latest address
    const useNewAddress =
      !existing || peer.source === 'mdns' || !existing.sources.includes('mdns');
    const address = useNewAddress ? peer.address : existing.address;
    const port = useNewAddress ? peer.port : existing.port;

    this.peerMap.set(peer.deviceId, {
      deviceId: peer.deviceId,
      deviceName: peer.deviceName,
      platform: peer.platform,
      address,
      port,
      url: `http://${address}:${port}`,
      authRequired: peer.authRequired,
      capabilities: mergedCapabilities,
      sources,
      lastSeenAt: Math.max(existing?.lastSeenAt ?? 0, seenAt),
    });
    this.emitPeerList();
  }

  private emitPeerList(): void {
    const peers = [...this.peerMap.values()].sort((a, b) =>
      a.deviceName.localeCompare(b.deviceName)
    );
    this.updateState({
      ...this.state,
      peers,
    });
  }

  private updateState(next: DiscoveryState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}
