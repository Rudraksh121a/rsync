import type { DiscoveryBeacon } from '../../shared/protocol';

export interface DiscoveredPeer extends DiscoveryBeacon {
  address: string;
  lastSeenAt: number;
  source: 'mdns' | 'udp';
}

export interface DiscoveryPort {
  startAdvertising(beacon: DiscoveryBeacon): Promise<void>;
  stopAdvertising(): Promise<void>;
  startScanning(onPeer: (peer: DiscoveredPeer) => void): Promise<void>;
  stopScanning(): Promise<void>;
}
