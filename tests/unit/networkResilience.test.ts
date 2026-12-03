import { describe, expect, it } from 'bun:test';
import { ConnectionService } from '../../services/connection';
import { FakeLocalServerPort } from '../helpers/fakes';

describe('services/connection network resilience (FR-005)', () => {
  it('regenerates QR shareUrl on Wi-Fi IP change and recovers after temporary drop', async () => {
    const server = new FakeLocalServerPort();
    server.interfaces = [{ name: 'wlan0', address: '192.168.1.10', kind: 'wifi' }];
    const svc = new ConnectionService(server, { deviceName: 'Pixel 8', defaultPort: 8080 });

    await svc.startSharing();
    expect(svc.getSnapshot().state).toBe('running');
    expect(svc.getSnapshot().shareUrl).toBe('http://192.168.1.10:8080');
    expect(svc.getSnapshot().lanUrl).toBe('http://192.168.1.10:8080');
    expect(svc.getSnapshot().qrUrl).toBe('http://192.168.1.10:8080');

    // Wi-Fi drops completely -> transitions cleanly to waiting_network
    server.emit({
      type: 'network.changed',
      interfaces: [],
      primaryAddress: null,
    });
    expect(svc.getSnapshot().state).toBe('waiting_network');
    expect(svc.getSnapshot().lanUrl).toBeNull();
    expect(svc.getSnapshot().qrUrl).toBeNull();

    // Hotspot turned on -> transitions back to running with new hotspot IP
    server.emit({
      type: 'network.changed',
      interfaces: [{ name: 'ap0', address: '192.168.43.1', kind: 'hotspot' }],
      primaryAddress: '192.168.43.1',
    });
    expect(svc.getSnapshot().state).toBe('running');
    expect(svc.getSnapshot().primaryAddress).toBe('192.168.43.1');
    expect(svc.getSnapshot().lanUrl).toBe('http://192.168.43.1:8080');
    expect(svc.getSnapshot().qrUrl).toBe('http://192.168.43.1:8080');

    svc.dispose();
  });
});
