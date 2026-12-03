import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  buildWsUrl,
  fetchServerInfo,
  fetchSessionTexts,
  fetchSharedFiles,
  postText,
  subscribeWebSocket,
  uploadBrowserFile,
} from '../../services/webClient';
import {
  API_PATHS,
  formatContentRange,
  parseRangeHeader,
  type ServerInfo,
  type SharedFileMeta,
  type TextItem,
} from '../../shared/protocol';

describe('integration/http-and-webclient-protocol', () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  const samplePayload = new Uint8Array(256 * 1024);
  for (let i = 0; i < samplePayload.length; i += 1) {
    samplePayload[i] = i % 251;
  }

  const sharedFiles: SharedFileMeta[] = [
    {
      id: 'sample-1',
      name: 'sample.bin',
      size: samplePayload.byteLength,
      mimeType: 'application/octet-stream',
      addedAt: 1000,
    },
  ];
  const texts: TextItem[] = [];
  const uploadedChunks = new Map<string, Uint8Array>();

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);

        if (req.method === 'GET' && url.pathname === API_PATHS.INFO) {
          const info: ServerInfo = {
            protocol: 'rdrop',
            version: 1,
            deviceId: 'mock-android',
            deviceName: 'Pixel Mock',
            platform: 'mock',
            port: Number(url.port),
            authRequired: false,
            capabilities: ['stream', 'range', 'text'],
          };
          return Response.json(info);
        }

        if (req.method === 'GET' && url.pathname === API_PATHS.FILES) {
          return Response.json({ items: sharedFiles });
        }

        if (
          req.method === 'GET' &&
          url.pathname === API_PATHS.fileDownload('sample-1')
        ) {
          const rangeHeader = req.headers.get('range');
          if (rangeHeader) {
            const parsed = parseRangeHeader(rangeHeader, samplePayload.byteLength);
            if (!parsed) {
              return new Response(null, { status: 416 });
            }
            const slice = samplePayload.slice(parsed.start, parsed.end + 1);
            return new Response(slice, {
              status: 206,
              headers: {
                'Content-Range': formatContentRange(parsed, samplePayload.byteLength),
                'Accept-Ranges': 'bytes',
              },
            });
          }
          return new Response(samplePayload, {
            status: 200,
            headers: { 'Accept-Ranges': 'bytes' },
          });
        }

        if (req.method === 'GET' && url.pathname === API_PATHS.TEXT) {
          return Response.json({ messages: texts });
        }

        if (req.method === 'POST' && url.pathname === API_PATHS.TEXT) {
          const body = (await req.json()) as {
            content: string;
            kind: 'text' | 'link' | 'code';
            sender: string;
          };
          const item: TextItem = {
            id: `txt-${texts.length + 1}`,
            content: body.content,
            kind: body.kind,
            sender: body.sender,
            createdAt: Date.now(),
          };
          texts.unshift(item);
          return Response.json(item, { status: 201 });
        }

        if (req.method === 'POST' && url.pathname === API_PATHS.TRANSFERS_INIT) {
          const body = (await req.json()) as {
            files: Array<{ clientId: string; name: string; size: number }>;
          };
          return Response.json({
            batchId: 'batch-1',
            status: 'approved',
            files: body.files.map((f, idx) => ({
              clientId: f.clientId,
              transferId: `up-${idx + 1}`,
              offset: 0,
            })),
          });
        }

        if (req.method === 'PUT' && url.pathname.endsWith('/upload')) {
          const id = url.pathname.split('/')[4] ?? 'unknown';
          const bytes = new Uint8Array(await req.arrayBuffer());
          uploadedChunks.set(id, bytes);
          return Response.json({
            transferId: id,
            receivedBytes: bytes.byteLength,
            status: 'completed',
          });
        }

        return new Response('Not found', { status: 404 });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  it('builds WebSocket URLs cleanly', () => {
    expect(buildWsUrl('http://192.168.43.1:8080')).toBe('ws://192.168.43.1:8080/ws/v1');
    expect(buildWsUrl('https://192.168.43.1:8443/foo')).toBe('wss://192.168.43.1:8443/ws/v1');
  });

  it('completes info, file list, Range download, text roundtrip, and browser upload', async () => {
    const info = await fetchServerInfo(baseUrl);
    expect(info.deviceName).toBe('Pixel Mock');

    const files = await fetchSharedFiles(baseUrl);
    expect(files).toHaveLength(1);
    expect(files[0]?.name).toBe('sample.bin');

    const rangeRes = await fetch(`${baseUrl}${API_PATHS.fileDownload('sample-1')}`, {
      headers: { Range: 'bytes=100-199' },
    });
    expect(rangeRes.status).toBe(206);
    const slice = new Uint8Array(await rangeRes.arrayBuffer());
    expect(slice.byteLength).toBe(100);
    expect(slice[0]).toBe(samplePayload[100]);

    const posted = await postText(baseUrl, 'https://getunidrop.app', 'PC Test');
    expect(posted.kind).toBe('link');
    const fetchedTexts = await fetchSessionTexts(baseUrl);
    expect(fetchedTexts[0]?.content).toBe('https://getunidrop.app');

    const fileToUpload = new File([samplePayload], 'upload.bin', {
      type: 'application/octet-stream',
    });
    let lastProgress = 0;
    const uploadResult = await uploadBrowserFile(baseUrl, fileToUpload, (loaded) => {
      lastProgress = loaded;
    });
    expect(uploadResult.receivedBytes).toBe(samplePayload.byteLength);
    expect(lastProgress).toBe(samplePayload.byteLength);
    expect(uploadedChunks.get(uploadResult.transferId)).toEqual(samplePayload);
  });

  it('automatically reconnects WebSocket after transient drop', async () => {
    let connections = 0;
    const wsServer = Bun.serve({
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req)) return;
        return new Response('ok');
      },
      websocket: {
        open(ws) {
          connections += 1;
          ws.send(
            JSON.stringify({
              type: 'server.hello',
              sessionId: 'ws-sess-1',
              deviceName: 'Host',
              protocolVersion: 1,
            })
          );
          if (connections === 1) {
            setTimeout(() => ws.close(1011, 'transient drop'), 20);
          }
        },
        message() {},
      },
    });

    try {
      const wsBaseUrl = `http://127.0.0.1:${wsServer.port}`;
      const statuses: boolean[] = [];
      let helloCount = 0;
      const unsub = subscribeWebSocket(
        wsBaseUrl,
        (ev) => {
          if (ev.type === 'server.hello') helloCount += 1;
        },
        (connected) => {
          statuses.push(connected);
        }
      );

      await new Promise((r) => setTimeout(r, 1400));
      unsub();

      expect(connections).toBeGreaterThanOrEqual(2);
      expect(helloCount).toBeGreaterThanOrEqual(2);
      expect(statuses).toContain(true);
      expect(statuses).toContain(false);
    } finally {
      wsServer.stop(true);
    }
  });
});
