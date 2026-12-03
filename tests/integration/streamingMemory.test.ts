import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_PATHS, STREAM_CHUNK_BYTES } from '../../shared/protocol';

describe('integration/bounded-memory-streaming', () => {
  const TOTAL_BYTES = 200 * 1024 * 1024; // 200 MiB synthetic stream (NFR-002)
  const CHUNK_SIZE = STREAM_CHUNK_BYTES; // 64 KiB
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'rdrop-stream-test-'));

    server = Bun.serve({
      port: 0,
      maxRequestBodySize: 1024 * 1024 * 1024, // 1 GiB streaming test limit
      async fetch(req) {
        const url = new URL(req.url);

        if (req.method === 'GET' && url.pathname === API_PATHS.fileDownload('large-video')) {
          let sent = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent >= TOTAL_BYTES) {
                controller.close();
                return;
              }
              const nextLen = Math.min(CHUNK_SIZE, TOTAL_BYTES - sent);
              const chunk = new Uint8Array(nextLen);
              chunk.fill((sent / CHUNK_SIZE) & 0xff);
              sent += nextLen;
              controller.enqueue(chunk);
            },
          });

          return new Response(stream, {
            status: 200,
            headers: {
              'Content-Length': String(TOTAL_BYTES),
              'Accept-Ranges': 'bytes',
              'Content-Type': 'application/octet-stream',
            },
          });
        }

        if (req.method === 'PUT' && url.pathname === API_PATHS.transferUpload('large-up')) {
          const reader = req.body?.getReader();
          if (!reader) return new Response('No body', { status: 400 });

          const sinkPath = join(tempDir, 'uploaded.bin');
          const writer = Bun.file(sinkPath).writer();
          let received = 0;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                writer.write(value);
                received += value.byteLength;
              }
            }
            await writer.end();
            return Response.json({ transferId: 'large-up', receivedBytes: received });
          } catch {
            return new Response('Aborted', { status: 499 });
          }
        }

        return new Response('Not found', { status: 404 });
      },
    });

    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('streams 200 MiB download with bounded heap growth (< 32 MiB)', async () => {
    Bun.gc(true);
    const heapBefore = process.memoryUsage().heapUsed;

    const res = await fetch(`${baseUrl}${API_PATHS.fileDownload('large-video')}`);
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();

    let totalRead = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) totalRead += value.byteLength;
    }

    Bun.gc(true);
    const heapAfter = process.memoryUsage().heapUsed;
    const heapDeltaMb = (heapAfter - heapBefore) / (1024 * 1024);

    expect(totalRead).toBe(TOTAL_BYTES);
    expect(heapDeltaMb).toBeLessThan(32);
  });

  it('streams 200 MiB upload with bounded heap growth (< 32 MiB)', async () => {
    Bun.gc(true);
    const heapBefore = process.memoryUsage().heapUsed;

    let sent = 0;
    const uploadStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= TOTAL_BYTES) {
          controller.close();
          return;
        }
        const nextLen = Math.min(CHUNK_SIZE, TOTAL_BYTES - sent);
        const chunk = new Uint8Array(nextLen);
        chunk.fill(42);
        sent += nextLen;
        controller.enqueue(chunk);
      },
    });

    const res = await fetch(`${baseUrl}${API_PATHS.transferUpload('large-up')}`, {
      method: 'PUT',
      headers: { 'Content-Length': String(TOTAL_BYTES) },
      body: uploadStream,
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { receivedBytes: number };
    expect(json.receivedBytes).toBe(TOTAL_BYTES);

    Bun.gc(true);
    const heapAfter = process.memoryUsage().heapUsed;
    const heapDeltaMb = (heapAfter - heapBefore) / (1024 * 1024);
    expect(heapDeltaMb).toBeLessThan(32);
  });
});
