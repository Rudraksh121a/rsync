import { describe, expect, it } from 'bun:test';
import { ConnectionService, NetworkRequiredError } from '../../services/connection';
import { FakeLocalServerPort } from '../helpers/fakes';

describe('services/connection', () => {
  it('starts sharing, builds QR URL, selects interfaces, and stops cleanly', async () => {
    const server = new FakeLocalServerPort();
    server.interfaces = [
      { name: 'eth0', address: '10.0.0.5', kind: 'ethernet' },
      { name: 'ap0', address: '192.168.43.1', kind: 'hotspot' },
    ];
    const svc = new ConnectionService(server, { deviceName: 'Pixel 8', defaultPort: 8080 });

    const seenStates: string[] = [];
    const unsub = svc.subscribe((snap) => {
      seenStates.push(snap.state);
    });

    expect(svc.getSnapshot().state).toBe('stopped');
    const snapshot = await svc.startSharing();

    expect(snapshot.state).toBe('running');
    expect(snapshot.port).toBe(8080);
    expect(snapshot.primaryAddress).toBe('192.168.43.1');
    expect(snapshot.localUrl).toBe('http://localhost:8080');
    expect(snapshot.lanUrl).toBe('http://192.168.43.1:8080');
    expect(snapshot.shareUrl).toBe('http://192.168.43.1:8080');
    expect(snapshot.interfaces).toHaveLength(2);
    expect(seenStates).toContain('starting');
    expect(seenStates).toContain('running');

    svc.selectInterface('10.0.0.5');
    expect(svc.getSnapshot().primaryAddress).toBe('10.0.0.5');
    expect(svc.getSnapshot().lanUrl).toBe('http://10.0.0.5:8080');
    expect(svc.getSnapshot().qrUrl).toBe('http://10.0.0.5:8080');

    svc.selectInterface('127.0.0.99'); // ignored unknown address
    expect(svc.getSnapshot().primaryAddress).toBe('10.0.0.5');

    await svc.stopSharing();
    expect(svc.getSnapshot().state).toBe('stopped');
    expect(svc.getSnapshot().shareUrl).toBeNull();
    expect(server.stoppedCount).toBe(1);
    unsub();
  });

  it('maps Android emulator 10.0.2.x NAT address to localhost URL', async () => {
    const server = new FakeLocalServerPort();
    server.interfaces = [{ name: 'wlan0', address: '10.0.2.16', kind: 'wifi' }];
    const svc = new ConnectionService(server, { deviceName: 'Emulator', defaultPort: 8080 });

    const snap = await svc.startSharing();
    expect(snap.primaryAddress).toBe('10.0.2.16');
    expect(snap.shareUrl).toBe('http://localhost:8080');
    expect(snap.qrUrl).toBe('http://localhost:8080');
    svc.dispose();
  });

  it('keeps shareUrl short even when qrSecret is present and updates trusted devices', async () => {
    const server = new FakeLocalServerPort();
    server.interfaces = [{ name: 'wlan0', address: '192.168.1.50', kind: 'wifi' }];
    const origStart = server.startServer.bind(server);
    server.startServer = async (opts) => {
      const base = await origStart(opts);
      return { ...base, pin: '123456', qrSecret: 'abcd1234' };
    };

    const svc = new ConnectionService(server, { deviceName: 'Pixel', defaultPort: 8080 });
    const snap = await svc.startSharing();
    expect(snap.shareUrl).toBe('http://192.168.1.50:8080');
    expect(snap.lanUrl).toBe('http://192.168.1.50:8080');
    expect(snap.qrUrl).toBe('http://192.168.1.50:8080/?secret=abcd1234');

    server.emit({
      type: 'clients.updated',
      clients: [
        {
          ip: '192.168.1.99',
          label: 'Chrome on Linux',
          lastSeenAt: 1000,
          trusted: false,
          activeWs: true,
        },
      ],
    });
    expect(svc.getSnapshot().connectedDevices).toHaveLength(1);
    const updated = await svc.setDeviceTrusted('192.168.1.99', true);
    expect(updated[0]?.trusted).toBe(true);
    svc.dispose();
  });

  it('tracks connected clients and live network changes', async () => {
    const server = new FakeLocalServerPort();
    const svc = new ConnectionService(server, { deviceName: 'Pixel 8', defaultPort: 8080 });
    await svc.startSharing();

    server.emit({ type: 'client.connected', clientCount: 2 });
    expect(svc.getSnapshot().connectedClients).toBe(2);

    server.emit({ type: 'client.disconnected', clientCount: 1 });
    expect(svc.getSnapshot().connectedClients).toBe(1);

    server.emit({
      type: 'network.changed',
      interfaces: [{ name: 'wlan0', address: '192.168.0.105', kind: 'wifi' }],
      primaryAddress: '192.168.0.105',
    });
    expect(svc.getSnapshot().shareUrl).toBe('http://192.168.0.105:8080');
    expect(svc.getSnapshot().lanUrl).toBe('http://192.168.0.105:8080');

    server.emit({
      type: 'network.changed',
      interfaces: [],
      primaryAddress: null,
    });
    expect(svc.getSnapshot().state).toBe('waiting_network');
    expect(svc.getSnapshot().lanUrl).toBeNull();
    expect(svc.getSnapshot().qrUrl).toBeNull();

    await svc.stopSharing();
    server.emit({
      type: 'network.changed',
      interfaces: [{ name: 'wlan0', address: '192.168.0.105', kind: 'wifi' }],
      primaryAddress: '192.168.0.105',
    });
    expect(svc.getSnapshot().state).toBe('stopped');

    svc.dispose();
  });

  it('transitions to error state if server fails to bind', async () => {
    const server = new FakeLocalServerPort();
    server.failNextStartWith = new Error('EADDRINUSE');
    const svc = new ConnectionService(server, { deviceName: 'Pixel 8', defaultPort: 8080 });

    await expect(svc.startSharing()).rejects.toThrow('EADDRINUSE');
    expect(svc.getSnapshot().state).toBe('error');
    expect(svc.getSnapshot().error).toBe('EADDRINUSE');
  });

  it('refuses to start sharing when neither Wi-Fi nor Hotspot is active', async () => {
    const server = new FakeLocalServerPort();
    server.interfaces = [];
    const svc = new ConnectionService(server, { deviceName: 'Pixel 8', defaultPort: 8080 });

    await expect(svc.startSharing()).rejects.toBeInstanceOf(NetworkRequiredError);
    expect(svc.getSnapshot().state).toBe('stopped');
    expect(server.startedWith).toBeNull();
    svc.dispose();
  });
});
