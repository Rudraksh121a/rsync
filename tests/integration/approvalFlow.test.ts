import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { PairingAuthManager } from '../../services/security';
import { pairWithPin, uploadBrowserFile } from '../../services/webClient';
import { API_PATHS } from '../../shared/protocol';

describe('integration/auth-and-receiver-approval (FR-051, FR-052)', () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  const auth = new PairingAuthManager({ pin: '654321', qrSecret: 'qr-abc' });
  const batchDecisions = new Map<string, 'pending_approval' | 'approved' | 'rejected'>();

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);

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

        const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
        if (!auth.verifyToken(token)) {
          return Response.json({ error: 'Unauthorized' }, { status: 401 });
        }

        if (req.method === 'POST' && url.pathname === API_PATHS.TRANSFERS_INIT) {
          const body = (await req.json()) as {
            files: Array<{ clientId: string; name: string; size: number }>;
          };
          const batchId = `batch-${batchDecisions.size + 1}`;
          batchDecisions.set(batchId, 'pending_approval');
          return Response.json({
            batchId,
            status: 'pending_approval',
            files: body.files.map((f, idx) => ({
              clientId: f.clientId,
              transferId: `${batchId}:f${idx}`,
              offset: 0,
            })),
          });
        }

        if (req.method === 'GET' && url.pathname.startsWith('/api/v1/transfers/batches/')) {
          const batchId = decodeURIComponent(url.pathname.split('/')[5] ?? '');
          const status = batchDecisions.get(batchId);
          if (!status) return Response.json({ error: 'Not found' }, { status: 404 });
          return Response.json({ batchId, status });
        }

        if (req.method === 'PUT' && url.pathname.endsWith('/upload')) {
          const txId = decodeURIComponent(url.pathname.split('/')[4] ?? '');
          const batchId = txId.split(':')[0] ?? '';
          const state = batchDecisions.get(batchId);
          if (state !== 'approved') {
            return Response.json({ error: 'Transfer not approved' }, { status: 403 });
          }
          const bytes = await req.arrayBuffer();
          return Response.json({
            transferId: txId,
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

  it('rejects unauthenticated requests, waits for receiver approval, and handles rejection', async () => {
    const file = new File([new Uint8Array(1024)], 'secret.pdf', { type: 'application/pdf' });

    await expect(uploadBrowserFile(baseUrl, file)).rejects.toThrow('401');

    const paired = await pairWithPin(baseUrl, '654321');
    expect(paired.token.length).toBeGreaterThan(8);

    // Rejection flow: batch-1 rejected by Android user while browser is waiting
    await expect(
      uploadBrowserFile(baseUrl, file, {
        authToken: paired.token,
        approvalPollIntervalMs: 10,
        onAwaitingApproval: (batchId) => {
          setTimeout(() => {
            batchDecisions.set(batchId, 'rejected');
          }, 15);
        },
      })
    ).rejects.toThrow('rejected');

    // Approval flow: batch-2 approved by Android user -> upload proceeds and succeeds
    const res = await uploadBrowserFile(baseUrl, file, {
      authToken: paired.token,
      approvalPollIntervalMs: 10,
      onAwaitingApproval: (batchId) => {
        setTimeout(() => {
          batchDecisions.set(batchId, 'approved');
        }, 15);
      },
    });
    expect(res.receivedBytes).toBe(1024);
  });
});
