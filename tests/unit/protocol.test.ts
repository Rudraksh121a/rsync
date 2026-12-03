import { describe, expect, it } from 'bun:test';
import {
  API_PATHS,
  detectTextKind,
  formatContentRange,
  isServerInfo,
  isSharedFileMeta,
  isTextItem,
  parseRangeHeader,
  PROTOCOL_VERSION,
} from '../../shared/protocol';
import { themeColors } from '../../shared/theme';

describe('shared/theme', () => {
  it('exposes exact RDrop design tokens', () => {
    expect(themeColors).toEqual({
      primary: '#37474F',
      background: '#DEE4E7',
      white: '#FFFFFF',
      black: '#222222',
      label: '#757575',
    });
  });
});

describe('shared/protocol', () => {
  it('defines stable v1 constants and encoded API paths', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(API_PATHS.fileDownload('a/b c')).toBe('/api/v1/files/a%2Fb%20c/download');
    expect(API_PATHS.transferUpload('tx 1')).toBe('/api/v1/transfers/tx%201/upload');
    expect(API_PATHS.transferCancel('tx 1')).toBe('/api/v1/transfers/tx%201/cancel');
  });

  it('validates ServerInfo payloads strictly', () => {
    expect(
      isServerInfo({
        protocol: 'rdrop',
        version: 1,
        deviceId: 'dev-1',
        deviceName: 'Pixel 8',
        platform: 'android',
        port: 8080,
        authRequired: false,
        capabilities: ['stream', 'text'],
      })
    ).toBe(true);

    expect(isServerInfo({ protocol: 'other', version: 1 })).toBe(false);
    expect(
      isServerInfo({
        protocol: 'rdrop',
        version: 1,
        deviceId: 'dev-1',
        deviceName: 'Pixel 8',
        platform: 'android',
        port: 99999,
        authRequired: false,
        capabilities: [],
      })
    ).toBe(false);
  });

  it('validates SharedFileMeta and TextItem payloads', () => {
    expect(
      isSharedFileMeta({
        id: '1',
        name: 'notes.pdf',
        size: 1024,
        mimeType: 'application/pdf',
        addedAt: 1000,
      })
    ).toBe(true);
    expect(isSharedFileMeta({ id: '1', name: '', size: -1 })).toBe(false);

    expect(
      isTextItem({
        id: 't1',
        content: 'hello',
        kind: 'text',
        sender: 'PC Browser',
        createdAt: 1000,
      })
    ).toBe(true);
    expect(isTextItem({ id: 't1', content: '', kind: 'text' })).toBe(false);
  });

  it('detects text, link, and code snippets accurately', () => {
    expect(detectTextKind('https://getunidrop.app/docs')).toBe('link');
    expect(detectTextKind('http://192.168.1.10:8080')).toBe('link');
    expect(detectTextKind('const port = 8080;\nconsole.log(port);')).toBe('code');
    expect(detectTextKind('Meet me at 5pm')).toBe('text');
  });

  it('parses HTTP Range headers and formats Content-Range', () => {
    expect(parseRangeHeader('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRangeHeader('bytes=500-', 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRangeHeader('bytes=-200', 1000)).toEqual({ start: 800, end: 999 });
    expect(parseRangeHeader('bytes=1500-2000', 1000)).toBeNull();
    expect(parseRangeHeader('bytes=200-100', 1000)).toBeNull();
    expect(parseRangeHeader('items=0-10', 1000)).toBeNull();
    expect(formatContentRange({ start: 0, end: 99 }, 1000)).toBe('bytes 0-99/1000');
  });
});
