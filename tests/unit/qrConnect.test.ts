import { describe, expect, it } from 'bun:test';
import { parseQrConnectionUrl } from '../../services/qrConnect';

describe('services/qrConnect', () => {
  it('parses standard RSync web QR URLs with secret', () => {
    const parsed = parseQrConnectionUrl('http://192.168.1.42:8080/?secret=ab12cd34');
    expect(parsed.baseUrl).toBe('http://192.168.1.42:8080');
    expect(parsed.host).toBe('192.168.1.42');
    expect(parsed.port).toBe(8080);
    expect(parsed.secret).toBe('ab12cd34');
    expect(parsed.token).toBeNull();
  });

  it('parses URLs without secret or with token, and normalizes trailing slashes', () => {
    const plain = parseQrConnectionUrl('  http://192.168.43.1:9090/  ');
    expect(plain.baseUrl).toBe('http://192.168.43.1:9090');
    expect(plain.secret).toBeNull();

    const withToken = parseQrConnectionUrl('http://192.168.43.1:8080/?token=tok-999');
    expect(withToken.baseUrl).toBe('http://192.168.43.1:8080');
    expect(withToken.token).toBe('tok-999');
  });

  it('parses bare IP/host:port and rsync:// URLs', () => {
    const bareIp = parseQrConnectionUrl('192.168.1.55');
    expect(bareIp.baseUrl).toBe('http://192.168.1.55:8080');

    const bareHostPort = parseQrConnectionUrl('192.168.1.55:8081/?secret=sec1');
    expect(bareHostPort.baseUrl).toBe('http://192.168.1.55:8081');
    expect(bareHostPort.secret).toBe('sec1');

    const rsyncScheme = parseQrConnectionUrl('rsync://192.168.43.1:8080/?secret=xyz');
    expect(rsyncScheme.baseUrl).toBe('http://192.168.43.1:8080');
    expect(rsyncScheme.secret).toBe('xyz');
  });

  it('rejects non-RSync QR payloads cleanly', () => {
    expect(() => parseQrConnectionUrl('')).toThrow();
    expect(() => parseQrConnectionUrl('WIFI:S:Home;T:WPA;P:12345678;;')).toThrow();
    expect(() => parseQrConnectionUrl('mailto:user@example.com')).toThrow();
    expect(() => parseQrConnectionUrl('hello world')).toThrow();
  });
});
