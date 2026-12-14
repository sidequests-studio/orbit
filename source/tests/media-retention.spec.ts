import { test, expect, chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('real service worker bounds cached media per account and preserves a queued Blob', async () => {
  test.setTimeout(30_000);
  const workerSource = readFileSync(join(process.cwd(), 'public', 'sw.js'));
  const files = new Map([
    ['/api/attachments/first', '123456'],
    ['/api/attachments/second', 'abcdef'],
    [
      '/asset-manifest.json',
      JSON.stringify({
        'index.html': { isEntry: true, file: 'assets/app.js' },
        'client/Workspace.tsx': { file: 'assets/workspace.js' },
      }),
    ],
    ['/assets/app.js', '// Worker fixture application'],
    ['/assets/workspace.js', '// Worker fixture workspace'],
    ['/favicon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['/emoji-catalog.json', '{"entries":[]}'],
  ]);
  const server = createServer((request, response) => {
    if (request.url === '/sw.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      response.end(workerSource);
      return;
    }
    if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<!doctype html><html><body>Orbit worker test</body></html>');
      return;
    }
    const file = files.get(request.url || '');
    if (file !== undefined) {
      response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(file) });
      response.end(file);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not start test server');
  const browser = await chromium.launch({ channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome', headless: true });
  try {
    const context = await browser.newContext({ baseURL: `http://127.0.0.1:${address.port}` });
    const page = await context.newPage();
    await page.goto('/');
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    const post = (data: object) =>
      page.evaluate(
        (message) =>
          new Promise<string>((resolve) => {
            const channel = new MessageChannel();
            channel.port1.onmessage = (event) => resolve(event.data);
            navigator.serviceWorker.controller!.postMessage(message, [channel.port2]);
          }),
        data,
      );
    const fetchStatus = (id: string) =>
      page.evaluate(async (fileId) => (await fetch(`/api/attachments/${fileId}`)).status, id);

    expect(await post({ type: 'USER', userId: 'user-a', mediaLimitBytes: 10 })).toBe('ready');
    expect(await fetchStatus('first')).toBe(200);
    expect(await fetchStatus('second')).toBe(200);
    expect(await post({ type: 'USER', userId: 'user-b', mediaLimitBytes: 10 })).toBe('ready');
    expect(await fetchStatus('first')).toBe(200);
    const accountKeys = await page.evaluate(async () => ({
      a: (await (await caches.open('nexus-media-user-a')).keys()).map((request) => request.url),
      b: (await (await caches.open('nexus-media-user-b')).keys()).map((request) => request.url),
    }));
    expect(accountKeys.a.map((url) => new URL(url).pathname)).toEqual(['/api/attachments/second']);
    expect(accountKeys.b.map((url) => new URL(url).pathname)).toEqual(['/api/attachments/first']);

    const pendingText = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('nexus-cache-v1', 2);
        request.onupgradeneeded = () => request.result.createObjectStore('queue', { keyPath: 'clientNonce' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction('queue', 'readwrite');
        transaction.objectStore('queue').put({
          clientNonce: 'unsent',
          attachmentFiles: [{ blob: new Blob(['pending upload']) }],
        });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      db.close();
      return 'pending upload';
    });
    expect(pendingText).toBe('pending upload');

    expect(await post({ type: 'USER', userId: 'user-a', mediaLimitBytes: 10 })).toBe('ready');
    expect(await post({ type: 'MEDIA_LIMIT', userId: 'user-a', mediaLimitBytes: 0 })).toBe('ready');
    await context.setOffline(true);
    expect(await fetchStatus('second')).toBe(503);
    expect(await post({ type: 'USER', userId: 'user-b', mediaLimitBytes: 10 })).toBe('ready');
    expect(await fetchStatus('first')).toBe(200);
    const retainedBlob = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('nexus-cache-v1', 2);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const record = await new Promise<{ attachmentFiles: { blob: Blob }[] }>((resolve, reject) => {
        const transaction = db.transaction('queue');
        const request = transaction.objectStore('queue').get('unsent');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.close();
      return record.attachmentFiles[0].blob.text();
    });
    expect(retainedBlob).toBe('pending upload');
    await context.close();
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
