import { describe, expect, it } from 'bun:test';
import { DiscoveryService, parseDiscoveryBeacon } from '../../services/discovery';
import type { DiscoveredPeer, DiscoveryPort } from '../../services/ports/discoveryPort';
import type { DiscoveryBeacon } from '../../shared/protocol';

class FakeDiscoveryPort implements DiscoveryPort {
  public advertisedBeacon: DiscoveryBeacon | null = null;
  public scanning = false;
  private onPeerCallback: ((peer: DiscoveredPeer) => void) | null = null;

  async startAdvertising(beacon: DiscoveryBeacon): Promise<void> {
    this.advertisedBeacon = beacon;
  }

  async stopAdvertising(): Promise<void> {
    this.advertisedBeacon = null;
  }

  async startScanning(onPeer: (peer: DiscoveredPeer) => void): Promise<void> {
    this.scanning = true;
    this.onPeerCallback = onPeer;
  }

  async stopScanning(): Promise<void> {
    this.scanning = false;
    this.onPeerCallback = null;
  }

  emitPeer(peer: DiscoveredPeer): void {
    this.onPeerCallback?.(peer);
  }
}

describe('services/discovery', () => {
  it('validates and parses UDP discovery beacons safely', () => {
    const valid = parseDiscoveryBeacon(
      JSON.stringify({
        protocol: 'rdrop',
        version: 1,
        deviceId: 'dev-a',
        deviceName: 'Pixel 8',
        platform: 'android',
        port: 8080,
        authRequired: false,
        capabilities: ['stream', 'text'],
      })
    );
    expect(valid?.deviceId).toBe('dev-a');

    expect(parseDiscoveryBeacon('not json')).toBeNull();
    expect(parseDiscoveryBeacon(JSON.stringify({ protocol: 'other', version: 1 }))).toBeNull();
    expect(
      parseDiscoveryBeacon(
        JSON.stringify({
          protocol: 'rdrop',
          version: 99,
          deviceId: 'dev-a',
          deviceName: 'Pixel',
          platform: 'android',
          port: 8080,
          authRequired: false,
          capabilities: [],
        })
      )
    ).toBeNull();
  });

  it('merges mDNS and UDP records for same deviceId and ignores self', async () => {
    let now = 10_000;
    const port = new FakeDiscoveryPort();
    const svc = new DiscoveryService(port, {
      selfDeviceId: 'self-1',
      peerTtlMs: 15_000,
      now: () => now,
    });

    await svc.startScanning();

    // Self beacon ignored
    port.emitPeer({
      protocol: 'rdrop',
      version: 1,
      deviceId: 'self-1',
      deviceName: 'My Phone',
      platform: 'android',
      port: 8080,
      authRequired: false,
      capabilities: ['stream'],
      address: '192.168.1.10',
      lastSeenAt: now,
      source: 'udp',
    });
    expect(svc.getState().peers).toHaveLength(0);

    // UDP discovery arrives first
    port.emitPeer({
      protocol: 'rdrop',
      version: 1,
      deviceId: 'peer-2',
      deviceName: 'Galaxy S24',
      platform: 'android',
      port: 8080,
      authRequired: false,
      capabilities: ['stream'],
      address: '192.168.1.25',
      lastSeenAt: now,
      source: 'udp',
    });
    expect(svc.getState().peers).toHaveLength(1);
    expect(svc.getState().peers[0]?.sources).toEqual(['udp']);

    // mDNS arrives for the same deviceId -> merges without duplicate
    now = 11_000;
    port.emitPeer({
      protocol: 'rdrop',
      version: 1,
      deviceId: 'peer-2',
      deviceName: 'Galaxy S24',
      platform: 'android',
      port: 8080,
      authRequired: false,
      capabilities: ['stream', 'range'],
      address: '192.168.1.25',
      lastSeenAt: now,
      source: 'mdns',
    });
    expect(svc.getState().peers).toHaveLength(1);
    expect(svc.getState().peers[0]?.sources).toEqual(['udp', 'mdns']);
    expect(svc.getState().peers[0]?.capabilities).toContain('range');

    await svc.stopScanning();
    svc.dispose();
  });

  it('expires stale peers after TTL and diagnoses client isolation', async () => {
    let now = 1000;
    const port = new FakeDiscoveryPort();
    const svc = new DiscoveryService(port, {
      selfDeviceId: 'self-1',
      peerTtlMs: 10_000,
      now: () => now,
    });

    await svc.startScanning();
    port.emitPeer({
      protocol: 'rdrop',
      version: 1,
      deviceId: 'peer-stale',
      deviceName: 'Old Peer',
      platform: 'android',
      port: 8080,
      authRequired: false,
      capabilities: ['stream'],
      address: '192.168.1.50',
      lastSeenAt: now,
      source: 'mdns',
    });
    expect(svc.getState().peers).toHaveLength(1);

    now = 12_000;
    svc.pruneStalePeers();
    expect(svc.getState().peers).toHaveLength(0);

    // Client isolation diagnostic when scanning finds peers or Wi-Fi is active but handshake fails
    const isolated = svc.diagnoseIsolation({
      hasWifiInterface: true,
      hasHotspotInterface: false,
      reachable: false,
    });
    expect(isolated.likelyIsolated).toBe(true);
    expect(isolated.recommendation).toContain('Hotspot');

    const ok = svc.diagnoseIsolation({
      hasWifiInterface: true,
      hasHotspotInterface: false,
      reachable: true,
    });
    expect(ok.likelyIsolated).toBe(false);

    const noWifi = svc.diagnoseIsolation({
      hasWifiInterface: false,
      hasHotspotInterface: false,
      reachable: false,
    });
    expect(noWifi.likelyIsolated).toBe(false);
    expect(noWifi.recommendation).toContain('Connect both devices');

    let latestAdvertising = false;
    const unsub = svc.subscribe((s) => {
      latestAdvertising = s.advertising;
    });
    await svc.startAdvertising({
      protocol: 'rdrop',
      version: 1,
      deviceId: 'self-1',
      deviceName: 'Pixel 8',
      platform: 'android',
      port: 8080,
      authRequired: false,
      capabilities: ['stream'],
    });
    expect(latestAdvertising).toBe(true);
    expect(port.advertisedBeacon?.port).toBe(8080);
    await svc.stopAdvertising();
    expect(latestAdvertising).toBe(false);
    unsub();

    svc.dispose();
  });
});
