import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { uploadBrowserFile } from '../../services/webClient';
import { API_PATHS } from '../../shared/protocol';

describe('integration/resumable-transfer (FR-033)', () => {
  const fullPayload = new Uint8Array(100_000);
  for (let i = 0; i < fullPayload.length; i += 1) {
    fullPayload[i] = (i * 7) % 251;
  }

  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  const staging = new Map<string, Uint8Array>();

  beforeAll(() => {
    // Seed a 40% pre-uploaded staging buffer to simulate an interrupted prior upload
    staging.set('resume.bin:100000', fullPayload.slice(0, 40_000));

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);

        if (req.method === 'POST' && url.pathname === API_PATHS.TRANSFERS_INIT) {
          const body = (await req.json()) as {
            files: Array<{ clientId: string; name: string; size: number }>;
          };
          const f = body.files[0]!;
          const key = `${f.name}:${f.size}`;
          const existing = staging.get(key);
          return Response.json({
            batchId: 'b-resume',
            status: 'approved',
            files: [
              {
                clientId: f.clientId,
                transferId: key,
                offset: existing ? existing.byteLength : 0,
              },
            ],
          });
        }

        if (req.method === 'PUT' && url.pathname.endsWith('/upload')) {
          const transferId = decodeURIComponent(url.pathname.split('/')[4] ?? '');
          const offset = Number(req.headers.get('x-transfer-offset') ?? '0');
          const chunk = new Uint8Array(await req.arrayBuffer());
          const prev = staging.get(transferId) ?? new Uint8Array(0);
          if (offset !== prev.byteLength) {
            return new Response('Offset mismatch', { status: 409 });
          }
          const combined = new Uint8Array(prev.byteLength + chunk.byteLength);
          combined.set(prev, 0);
          combined.set(chunk, prev.byteLength);
          staging.set(transferId, combined);

          return Response.json({
            transferId,
            receivedBytes: combined.byteLength,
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

  it('resumes interrupted upload from committed server offset and produces byte-identical output', async () => {
    const file = new File([fullPayload], 'resume.bin', { type: 'application/octet-stream' });
    const progressPoints: number[] = [];

    const result = await uploadBrowserFile(baseUrl, file, {
      onProgress: (p) => progressPoints.push(p.loaded),
    });

    expect(result.receivedBytes).toBe(fullPayload.byteLength);
    expect(staging.get('resume.bin:100000')).toEqual(fullPayload);
    expect(progressPoints[progressPoints.length - 1]).toBe(fullPayload.byteLength);
  });
});
