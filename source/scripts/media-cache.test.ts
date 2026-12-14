import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { sealedSize } from '../shared/e2ee';
import { MAX_ATTACHMENT_BYTES } from '../shared/fileLimits';

const origin = 'http://nexus.test';

function workerHarness() {
  const handlers = new Map<string, (event: any) => void>();
  const stored = new Map<string, Map<string, Response>>();
  const bodies = new Map<string, { body: string; status: number }>();
  const streams = new Map<string, () => Response>();
  const pending: Promise<unknown>[] = [];
  let offline = false;
  const cacheFor = (name: string) => {
    if (!stored.has(name)) stored.set(name, new Map());
    const items = stored.get(name)!;
    return {
      keys: async () => [...items.keys()].map((url) => new Request(url)),
      match: async (request: Request | string) =>
        items.get(String(request instanceof Request ? request.url : request))?.clone(),
      put: async (request: Request, response: Response) => {
        const body = await response.blob();
        items.set(request.url, new Response(body, { status: response.status, headers: response.headers }));
      },
      delete: async (request: Request) => items.delete(request.url),
    };
  };
  const caches = { open: async (name: string) => cacheFor(name) };
  const fetch = async (request: Request) => {
    if (offline) throw new Error('offline');
    if (streams.has(request.url)) return streams.get(request.url)!();
    const item = bodies.get(request.url);
    if (!item) return new Response('missing', { status: 404 });
    return new Response(item.body, {
      status: item.status,
      headers: { 'Content-Length': String(Buffer.byteLength(item.body)) },
    });
  };
  runInNewContext(readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8'), {
    self: {
      location: { origin },
      addEventListener: (name: string, handler: (event: any) => void) => handlers.set(name, handler),
    },
    caches,
    fetch,
    Request,
    Response,
    TransformStream,
    URL,
    Map,
    Number,
    Promise,
    setTimeout,
    clearTimeout,
  });
  async function message(clientId: string, data: object) {
    const work: Promise<unknown>[] = [];
    const replies: string[] = [];
    handlers.get('message')!({
      source: { id: clientId },
      data,
      ports: [{ postMessage: (value: string) => replies.push(value) }],
      waitUntil: (promise: Promise<unknown>) => work.push(promise),
    });
    await Promise.all(work);
    return replies;
  }
  async function attachment(clientId: string, id: string, waitForCache = true) {
    const work: Promise<unknown>[] = [];
    const request = new Request(`${origin}/api/attachments/${id}`);
    let result!: Promise<Response>;
    handlers.get('fetch')!({
      request,
      clientId,
      respondWith: (promise: Promise<Response>) => (result = promise),
      waitUntil: (promise: Promise<unknown>) => {
        work.push(promise);
        pending.push(promise);
      },
    });
    const response = await result;
    if (waitForCache) await Promise.all(work);
    return response;
  }
  return {
    message,
    attachment,
    stored,
    settle: async () => {
      await Promise.all(pending);
    },
    setStream: (id: string, response: () => Response) =>
      streams.set(`${origin}/api/attachments/${id}`, response),
    setBody: (id: string, body: string, status = 200) =>
      bodies.set(`${origin}/api/attachments/${id}`, { body, status }),
    setOffline: (value: boolean) => (offline = value),
  };
}

describe('service worker attachment retention', () => {
  it('evicts the oldest downloaded file by byte limit without crossing accounts', async () => {
    const worker = workerHarness();
    worker.setBody('first', '123456');
    worker.setBody('second', 'abcdef');
    expect(await worker.message('client-a', { type: 'USER', userId: 'user-a', mediaLimitBytes: 10 })).toEqual(
      ['ready'],
    );
    expect(await worker.message('client-b', { type: 'USER', userId: 'user-b', mediaLimitBytes: 10 })).toEqual(
      ['ready'],
    );
    expect((await worker.attachment('client-a', 'first')).status).toBe(200);
    expect((await worker.attachment('client-a', 'second')).status).toBe(200);
    expect((await worker.attachment('client-b', 'first')).status).toBe(200);
    expect([...worker.stored.get('nexus-media-user-a')!.keys()]).toEqual([
      `${origin}/api/attachments/second`,
    ]);
    expect([...worker.stored.get('nexus-media-user-b')!.keys()]).toEqual([`${origin}/api/attachments/first`]);
    worker.setOffline(true);
    expect((await worker.attachment('client-a', 'first')).status).toBe(503);
    expect((await worker.attachment('client-a', 'second')).status).toBe(200);
    expect((await worker.attachment('client-b', 'first')).status).toBe(200);
  });

  it('trims immediately at zero and never serves an online access denial from cache', async () => {
    const worker = workerHarness();
    worker.setBody('private', 'sensitive');
    await worker.message('client', { type: 'USER', userId: 'user-a', mediaLimitBytes: 100 });
    expect((await worker.attachment('client', 'private')).status).toBe(200);
    worker.setBody('private', 'denied', 403);
    expect((await worker.attachment('client', 'private')).status).toBe(403);
    worker.setOffline(true);
    expect((await worker.attachment('client', 'private')).status).toBe(503);
    worker.setOffline(false);
    worker.setBody('private', 'sensitive');
    expect((await worker.attachment('client', 'private')).status).toBe(200);
    expect(
      await worker.message('client', { type: 'MEDIA_LIMIT', userId: 'user-a', mediaLimitBytes: 0 }),
    ).toEqual(['ready']);
    worker.setOffline(true);
    expect((await worker.attachment('client', 'private')).status).toBe(503);
    expect(worker.stored.get('nexus-media-user-a')?.size).toBe(0);
  });
});

it('returns download headers before cache completion and stores a stream without Content-Length', async () => {
  const worker = workerHarness();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  worker.setStream(
    'streamed',
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            source = controller;
          },
        }),
      ),
  );
  await worker.message('client', { type: 'USER', userId: 'user-a', mediaLimitBytes: 10 });
  const response = await worker.attachment('client', 'streamed', false);
  expect(response.status).toBe(200);
  expect(worker.stored.get('nexus-media-user-a')?.size ?? 0).toBe(0);
  source.enqueue(new TextEncoder().encode('123456'));
  source.close();
  expect(await response.text()).toBe('123456');
  await worker.settle();
  worker.setOffline(true);
  expect(await (await worker.attachment('client', 'streamed')).text()).toBe('123456');
});

it('keeps an over-budget chunked download usable online without caching a partial body', async () => {
  const worker = workerHarness();
  worker.setStream(
    'oversized',
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('12345678901'));
            controller.close();
          },
        }),
      ),
  );
  await worker.message('client', { type: 'USER', userId: 'user-a', mediaLimitBytes: 10 });
  const response = await worker.attachment('client', 'oversized', false);
  expect(await response.text()).toBe('12345678901');
  await worker.settle();
  worker.setOffline(true);
  expect((await worker.attachment('client', 'oversized')).status).toBe(503);
});

it('does not save a delayed private download after the client switches accounts', async () => {
  const worker = workerHarness();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  worker.setStream(
    'private-stream',
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            source = controller;
          },
        }),
      ),
  );
  await worker.message('client', { type: 'USER', userId: 'user-a', mediaLimitBytes: 100 });
  const response = await worker.attachment('client', 'private-stream', false);
  await worker.message('client', { type: 'USER', userId: 'user-b', mediaLimitBytes: 100 });
  source.enqueue(new TextEncoder().encode('private for A'));
  source.close();
  expect(await response.text()).toBe('private for A');
  await worker.settle();
  expect(worker.stored.get('nexus-media-user-a')?.size ?? 0).toBe(0);
  expect(worker.stored.get('nexus-media-user-b')?.size ?? 0).toBe(0);
  worker.setOffline(true);
  expect((await worker.attachment('client', 'private-stream')).status).toBe(503);
});

it('0.80.1: keeps the largest encrypted file (a little over 500 MiB once sealed) and nothing bigger', async () => {
  const worker = workerHarness();
  const largest = sealedSize(MAX_ATTACHMENT_BYTES);
  for (const [id, size] of [
    ['largest', largest],
    ['too-big', largest + 1],
  ] as const)
    worker.setStream(id, () => new Response('x', { headers: { 'Content-Length': String(size) } }));
  await worker.message('client', { type: 'USER', userId: 'user-a', mediaLimitBytes: 512 * 1024 * 1024 });
  expect((await worker.attachment('client', 'largest')).status).toBe(200);
  expect((await worker.attachment('client', 'too-big')).status).toBe(200);
  expect([...worker.stored.get('nexus-media-user-a')!.keys()]).toEqual([`${origin}/api/attachments/largest`]);
});
