import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { RemoteSessionService, type RemoteTransferDriver } from '../../services/remoteSession';
import { PairingAuthManager } from '../../services/security';
import { API_PATHS, type ServerInfo, type SharedFileMeta, type TextItem } from '../../shared/protocol';

describe('integration/remoteSession (QR direct connect)', () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  const auth = new PairingAuthManager({ pin: '112233', qrSecret: 'qr-secret-42' });
  const sharedFiles: SharedFileMeta[] = [
    {
      id: 'f-1',
      name: 'photo.jpg',
      size: 1024,
      mimeType: 'image/jpeg',
      addedAt: 1000,
    },
  ];
  const texts: TextItem[] = [];
  const uploadedPayloads = new Map<string, string>();

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === 'GET' && url.pathname === API_PATHS.INFO) {
          const info: ServerInfo = {
            protocol: 'rdrop',
            version: 1,
            deviceId: 'host-1',
            sessionId: 'sess-1',
            deviceName: 'Host Pixel',
            platform: 'android',
            port: Number(url.port),
            authRequired: true,
            capabilities: ['stream', 'range', 'text', 'auth'],
          };
          return Response.json(info);
        }

        if (req.method === 'POST' && url.pathname === API_PATHS.AUTH_PAIR) {
          const body = (await req.json()) as { pin?: string; secret?: string };
          const result = body.secret
            ? auth.pairWithSecret(body.secret)
            : auth.pairWithPin(body.pin ?? '', '127.0.0.1');
          if (!result.ok) {
            return Response.json({ error: result.error }, { status: result.status });
          }
          return Response.json({ token: result.token, expiresAt: result.expiresAt });
        }

        const headerToken = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
        const queryToken = url.searchParams.get('token') ?? '';
        if (!auth.verifyToken(headerToken || queryToken)) {
          return Response.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (req.method === 'GET' && url.pathname === API_PATHS.FILES) {
          return Response.json({ items: sharedFiles });
        }

        if (req.method === 'GET' && url.pathname === API_PATHS.TEXT) {
          return Response.json({ messages: texts });
        }

        if (req.method === 'POST' && url.pathname === API_PATHS.TEXT) {
          const body = (await req.json()) as { content: string; kind: 'text' | 'link' | 'code'; sender: string };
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
          const body = (await req.json()) as { files: Array<{ clientId: string; name: string }> };
          return Response.json({
            batchId: 'b-1',
            status: 'approved',
            files: body.files.map((f, idx) => ({
              clientId: f.clientId,
              transferId: `tx-${idx + 1}`,
              offset: 0,
            })),
          });
        }

        if (req.method === 'PUT' && url.pathname.endsWith('/upload')) {
          const id = url.pathname.split('/')[4] ?? 'unknown';
          const text = await req.text();
          uploadedPayloads.set(id, text);
          return Response.json({ transferId: id, receivedBytes: text.length, status: 'completed' });
        }

        return new Response('Not found', { status: 404 });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  it('auto-pairs from a web QR URL with secret, exchanges text, and uploads/downloads files', async () => {
    const driver: RemoteTransferDriver = {
      async uploadFile({ uploadUrl, authToken, transferId, onProgress }) {
        const payload = 'hello-file-bytes';
        const res = await fetch(uploadUrl, {
          method: 'PUT',
          headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
          body: payload,
        });
        expect(res.ok).toBe(true);
        onProgress(payload.length, payload.length, 1024);
        return { transferId, receivedBytes: payload.length };
      },
      async downloadFile({ fileName, onProgress }) {
        onProgress(1024, 1024, 2048);
        return { uri: `file:///tmp/${fileName}`, totalBytes: 1024 };
      },
      async cancelTransfer() {},
      async clearCache() {},
    };

    const svc = new RemoteSessionService(() => 'Client Phone', driver);
    const qrUrl = `${baseUrl}/?secret=qr-secret-42`;
    const state = await svc.connectFromQr(qrUrl);

    expect(state.status).toBe('connected');
    expect(state.serverInfo?.deviceName).toBe('Host Pixel');
    expect(state.authToken).toBeTruthy();
    expect(state.sharedFiles).toHaveLength(1);
    expect(state.sharedFiles[0]?.name).toBe('photo.jpg');

    const sent = await svc.sendText('Hi from app scanner');
    expect(sent.sender).toBe('Client Phone');
    expect(svc.getState().texts[0]?.content).toBe('Hi from app scanner');

    await svc.uploadFiles([
      {
        id: 'local-1',
        name: 'note.txt',
        uri: 'content://mock/note.txt',
        size: 16,
        mimeType: 'text/plain',
      },
    ]);
    expect(svc.getState().uploads[0]?.status).toBe('completed');
    expect(uploadedPayloads.get('tx-1')).toBe('hello-file-bytes');

    const cachedUri = await svc.ensureSharedFileDownloaded(sharedFiles[0]!);
    expect(cachedUri).toBe('file:///tmp/photo.jpg');

    await svc.disconnect();
    expect(svc.getState().status).toBe('disconnected');
  });

  it('enters locked state when QR has no secret and unlocks with PIN', async () => {
    const svc = new RemoteSessionService(() => 'Client Phone');
    const locked = await svc.connectFromQr(baseUrl);
    expect(locked.status).toBe('locked');

    await svc.unlockWithPin('112233');
    expect(svc.getState().status).toBe('connected');
    await svc.disconnect();
  });
});
