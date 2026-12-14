import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
const require = createRequire(import.meta.url);
const { createTrustedRemoteHandler, uploadWithProgress } = require('../electron/trusted-remote-client.cjs');

test('remote UI is served exclusively from local files and unsafe remote responses cannot supply executable code', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-ui-'));
  mkdirSync(join(directory, 'assets'));
  writeFileSync(join(directory, 'index.html'), '<h1>Local interface</h1>');
  writeFileSync(join(directory, 'assets', 'app.js'), 'window.localCode=true');
  const requests: { url: string; init: RequestInit & { bypassCustomProtocolHandlers: boolean } }[] = [];
  let response = new Response(JSON.stringify({ ok: true }), {
    headers: { 'content-type': 'application/json' },
  });
  const handler = createTrustedRemoteHandler(
    'https://host.example',
    directory,
    async (url: string, init: RequestInit & { bypassCustomProtocolHandlers: boolean }) => {
      requests.push({ url, init });
      return response;
    },
  );
  try {
    expect(await (await handler(new Request('https://host.example/'))).text()).toContain('Local interface');
    expect(await (await handler(new Request('https://host.example/assets/app.js'))).text()).toBe(
      'window.localCode=true',
    );
    expect(requests).toHaveLength(0);
    expect((await handler(new Request('https://host.example/assets/remote.js'))).status).toBe(404);
    expect((await handler(new Request('https://other.example/'))).status).toBe(403);
    expect((await handler(new Request('https://host.example/%5c..%5csecret'))).status).toBe(400);
    expect((await handler(new Request('https://host.example/', { method: 'POST' }))).status).toBe(405);
    const foreign = new Request('https://host.example/api/health') as Request & { initiatorOrigin: string };
    foreign.initiatorOrigin = 'https://other.example';
    expect((await handler(foreign)).status).toBe(403);
    const api = await handler(
      new Request('https://host.example/api/health', {
        headers: {
          'X-Nexus-Account': 'owner',
          'X-Orbit-Device': 'device-0123456789abcdef',
          Authorization: 'must-not-forward',
        },
      }),
    );
    expect(await api.json()).toEqual({ ok: true });
    expect(requests[0].init.bypassCustomProtocolHandlers).toBe(true);
    expect(new Headers(requests[0].init.headers).get('origin')).toBe('https://host.example');
    expect(new Headers(requests[0].init.headers).get('x-nexus-account')).toBe('owner');
    expect(new Headers(requests[0].init.headers).get('x-orbit-device')).toBe('device-0123456789abcdef');
    expect(new Headers(requests[0].init.headers).has('authorization')).toBe(false);
    response = new Response('window.stolenKeys=true', {
      headers: { 'content-type': 'application/javascript' },
    });
    expect((await handler(new Request('https://host.example/api/host-code'))).status).toBe(502);
    response = new Response('<script>window.stolenKeys=true</script>', {
      headers: { 'content-type': 'text/html' },
    });
    expect((await handler(new Request('https://host.example/api/host-html'))).status).toBe(502);
    response = new Response('ok', { headers: { 'content-type': 'text/html' } });
    const acknowledgement = await handler(
      new Request('https://host.example/socket.io/?transport=polling', { method: 'POST' }),
    );
    expect(await acknowledgement.text()).toBe('ok');
    expect(acknowledgement.headers.get('content-type')).toContain('text/plain');
    response = new Response('<script>window.stolenKeys=true</script>', {
      headers: { 'content-type': 'text/html' },
    });
    expect(
      (await handler(new Request('https://host.example/socket.io/?transport=polling', { method: 'POST' })))
        .status,
    ).toBe(502);
    response = new Response('x'.repeat(4 * 1024 * 1024 + 1), {
      headers: { 'content-type': 'application/json' },
    });
    expect((await handler(new Request('https://host.example/api/oversize'))).status).toBe(502);
    response = new Response(Buffer.from('GIF89a'), { headers: { 'content-type': 'image/gif' } });
    const image = await handler(
      new Request('https://host.example/api/attachments/11111111-1111-4111-8111-111111111111'),
    );
    expect(image.status).toBe(200);
    expect(await image.text()).toBe('GIF89a');
    expect(image.headers.get('x-content-type-options')).toBe('nosniff');
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('remote GIF previews allow only the narrow GIF route and bounded image responses', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-gif-'));
  let mime = 'image/gif';
  let bytes = Buffer.from('GIF89a');
  const handler = createTrustedRemoteHandler(
    'https://host.example',
    directory,
    async () => new Response(bytes, { headers: { 'content-type': mime } }),
  );
  const url = 'https://host.example/api/gif-catalog/previews/11111111-1111-4111-8111-111111111111';
  try {
    expect((await handler(new Request(url))).status).toBe(200);
    expect((await handler(new Request(url.replace('/previews/', '/other/')))).status).toBe(502);
    expect((await handler(new Request(url.replace('4111', '7111')))).status).toBe(502);
    expect((await handler(new Request(url, { method: 'POST' }))).status).toBe(502);
    for (const unsafe of [
      'text/html',
      'application/javascript',
      'image/svg+xml',
      'image/png',
      'application/octet-stream',
    ]) {
      mime = unsafe;
      expect((await handler(new Request(url))).status).toBe(502);
    }
    mime = 'image/gif';
    bytes = Buffer.alloc(10 * 1024 * 1024 + 1);
    expect((await handler(new Request(url))).status).toBe(502);
    expect((await handler(new Request(url.replace('host.example', 'other.example')))).status).toBe(403);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.50: uploads through the relay report how many bytes went out, and the upload id stays local', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-upload-'));
  const progress: [string, number][] = [];
  let forwarded: Headers | null = null;
  let received = 0;
  const handler = createTrustedRemoteHandler(
    'https://host.example',
    directory,
    async (_url: string, init: RequestInit & { uploadProgress?: (loaded: number) => void }) => {
      forwarded = new Headers(init.headers);
      const reader = (init.body as ReadableStream<Uint8Array>).getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        init.uploadProgress?.(received);
      }
      return new Response(JSON.stringify({ id: 'upload' }), {
        headers: { 'content-type': 'application/json' },
      });
    },
    (id: string, loaded: number) => progress.push([id, loaded]),
  );
  try {
    const id = crypto.randomUUID();
    const body = new Uint8Array(300_000).fill(7);
    const answer = await handler(
      new Request('https://host.example/api/uploads', {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/octet-stream', 'X-Orbit-Upload': id },
      }),
    );
    expect(await answer.json()).toEqual({ id: 'upload' });
    expect(received).toBe(body.byteLength);
    expect(progress.at(-1)).toEqual([id, body.byteLength]);
    expect(forwarded!.has('x-orbit-upload')).toBe(false);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('session 1 (#2): upload progress follows what the network sent, not how fast the file was read', async () => {
  const { EventEmitter } = await import('node:events');
  // A stand-in for Electron's net request: like the real one, a write only finishes once the (slow) network took it.
  const writes: number[] = [];
  let options: Record<string, unknown> = {};
  const headersSet: Record<string, string> = {};
  const request = Object.assign(new EventEmitter(), {
    chunkedEncoding: false,
    setHeader: (name: string, value: string) => (headersSet[name] = value),
    write: (chunk: Buffer, done: () => void) => {
      writes.push(chunk.length);
      setTimeout(done, 40);
    },
    end: () => {
      setTimeout(() => {
        const response = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
        });
        request.emit('response', response);
        response.emit('data', Buffer.from('{"id":"upload"}'));
        response.emit('end');
      }, 10);
    },
    abort: () => {},
  });
  const reported: number[] = [];
  // Ten chunks of 30 kB, as a page's upload arrives.
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 0; index < 10; index++) controller.enqueue(new Uint8Array(30_000));
      controller.close();
    },
  });
  const answer: Response = await uploadWithProgress(
    (given: Record<string, unknown>) => ((options = given), request),
    'https://host.example/api/uploads',
    {
      method: 'POST',
      body,
      headers: { 'content-type': 'multipart/form-data; boundary=x', origin: 'https://host.example' },
    },
    (loaded: number) => reported.push(loaded),
  );
  expect(await answer.json()).toEqual({ id: 'upload' });
  expect(writes.reduce((sum, size) => sum + size, 0)).toBe(300_000);
  // It climbed with the network (several steps, the first well short of the end) instead of jumping.
  expect(reported.length).toBeGreaterThan(2);
  expect(reported[0]).toBeLessThan(150_000);
  expect(reported).toEqual([...reported].sort((a, b) => a - b));
  expect(reported.at(-1)).toBe(300_000);
  expect(options).toMatchObject({ origin: 'https://host.example', bypassCustomProtocolHandlers: true });
  expect(request.chunkedEncoding).toBe(true);
  expect(headersSet).toEqual({ 'content-type': 'multipart/form-data; boundary=x' });
});

test('0.51: link-preview pictures and GIFs come through the relay; other types on that path do not', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-picture-'));
  let response = new Response(new Uint8Array([71, 73, 70]), { headers: { 'content-type': 'image/gif' } });
  const handler = createTrustedRemoteHandler('https://host.example', directory, async () => response);
  try {
    const picture = await handler(new Request('https://host.example/api/link-preview/image?u=x&s=y'));
    expect(picture.status).toBe(200);
    expect(picture.headers.get('content-type')).toBe('image/gif');
    expect(new Uint8Array(await picture.arrayBuffer())).toEqual(new Uint8Array([71, 73, 70]));
    response = new Response('<script>bad()</script>', { headers: { 'content-type': 'text/html' } });
    expect((await handler(new Request('https://host.example/api/link-preview/image?u=x&s=y'))).status).toBe(
      502,
    );
    response = new Response('x', { headers: { 'content-type': 'image/svg+xml' } });
    expect((await handler(new Request('https://host.example/api/link-preview/image?u=x&s=y'))).status).toBe(
      502,
    );
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.70.3: an encrypted file (sealed) comes through the relay, kept like any other file', async () => {
  // The server stores end-to-end encrypted files as SEALED_MIME (shared/e2ee.ts); the relay turned them into a 502,
  // so every encrypted picture in the desktop app said "This file couldn't be downloaded".
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-sealed-'));
  const handler = createTrustedRemoteHandler(
    'https://host.example',
    directory,
    async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: {
          'content-type': 'application/vnd.orbit.sealed',
          'cache-control': 'private, max-age=31536000, immutable',
        },
      }),
  );
  try {
    const response = await handler(
      new Request('https://host.example/api/attachments/0b0e6f9e-8c2e-4c56-9d55-3a2b1c0d9e8f'),
    );
    expect(response.status).toBe(200);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.55: the relay keeps the private cache rule from the host for files and preview pictures only', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-cache-'));
  let response = new Response('x');
  const handler = createTrustedRemoteHandler('https://host.example', directory, async () => response);
  const file = 'https://host.example/api/attachments/0b0e6f9e-8c2e-4c56-9d55-3a2b1c0d9e8f';
  const cacheOf = async (url: string) => (await handler(new Request(url))).headers.get('cache-control');
  try {
    response = new Response('img', {
      headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000, immutable' },
    });
    expect(await cacheOf(file)).toBe('private, max-age=31536000, immutable');
    response = new Response('img', {
      headers: { 'content-type': 'image/gif', 'cache-control': 'private, max-age=86400' },
    });
    expect(await cacheOf('https://host.example/api/link-preview/image?u=x&s=y')).toBe(
      'private, max-age=86400',
    );
    // Not "private", not a success, or not a file: never kept.
    response = new Response('img', {
      headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=60' },
    });
    expect(await cacheOf(file)).toBe('no-store');
    response = new Response(JSON.stringify({ error: 'File is unavailable' }), {
      status: 403,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'private, max-age=31536000, immutable',
      },
    });
    expect(await cacheOf(file)).toBe('no-store');
    response = new Response('{}', {
      headers: { 'content-type': 'application/json', 'cache-control': 'private, max-age=600' },
    });
    expect(await cacheOf('https://host.example/api/bootstrap')).toBe('no-store');
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.56: starting the relay removes old background workers but keeps the downloaded-file cache', async () => {
  const { installTrustedRemoteClient } = require('../electron/trusted-remote-client.cjs');
  const calls: string[] = [];
  const session = {
    clearStorageData: async (options: { storages: string[] }) => void calls.push(`clear ${options.storages}`),
    clearCache: async () => void calls.push('clear HTTP cache'),
    fetch: async () => new Response('{}'),
    protocol: { handle: () => void calls.push('relay installed') },
  };
  await installTrustedRemoteClient(session, 'https://host.example', tmpdir());
  expect(calls).toEqual(['clear serviceworkers', 'relay installed']);
});

test('0.57.6: a problem report zip comes through the relay as a download; nothing else on that path', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-report-'));
  const id = '00000000-0000-4000-8000-000000000000';
  let response = new Response(new Uint8Array([80, 75, 5, 6]), {
    headers: { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="orbit-report.zip"' },
  });
  const handler = createTrustedRemoteHandler('https://host.example', directory, async () => response);
  try {
    const zip = await handler(new Request(`https://host.example/api/problem-reports/${id}/download`));
    expect(zip.status).toBe(200);
    expect(zip.headers.get('content-disposition')).toBe('attachment; filename="orbit-report.zip"');
    expect(new Uint8Array(await zip.arrayBuffer())).toEqual(new Uint8Array([80, 75, 5, 6]));
    response = new Response('x', { headers: { 'content-type': 'application/zip', 'content-disposition': 'inline' } });
    expect((await handler(new Request(`https://host.example/api/problem-reports/${id}/download`))).headers.get('content-disposition')).toBe('attachment');
    response = new Response('<script>bad()</script>', { headers: { 'content-type': 'text/html' } });
    expect((await handler(new Request(`https://host.example/api/problem-reports/${id}/download`))).status).toBe(502);
    response = new Response('x', { headers: { 'content-type': 'application/zip' } });
    expect((await handler(new Request('https://host.example/api/problem-reports'))).status).toBe(502);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.59 bug list (#13–#15): report .txt downloads (one or all) and pictures come through as downloads', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-report-txt-'));
  const id = '00000000-0000-4000-8000-000000000000';
  let response = new Response('REPORT #1 of 1', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const handler = createTrustedRemoteHandler('https://host.example', directory, async () => response);
  try {
    const one = await handler(new Request(`https://host.example/api/problem-reports/${id}/download`));
    expect(one.status).toBe(200);
    expect(one.headers.get('content-disposition')).toBe('attachment');
    expect(await one.text()).toBe('REPORT #1 of 1');
    response = new Response('all', {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename="orbit-reports.txt"' },
    });
    const all = await handler(new Request('https://host.example/api/problem-reports/download'));
    expect(all.headers.get('content-disposition')).toBe('attachment; filename="orbit-reports.txt"');
    expect(await all.text()).toBe('all');
    response = new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
    const picture = await handler(new Request(`https://host.example/api/problem-reports/${id}/picture`));
    expect(picture.status).toBe(200);
    expect(picture.headers.get('content-disposition')).toBe('attachment');
    // Nothing else on those paths, and no other method.
    response = new Response('<p>x</p>', { headers: { 'content-type': 'text/html' } });
    expect((await handler(new Request('https://host.example/api/problem-reports/download'))).status).toBe(502);
    response = new Response('x', { headers: { 'content-type': 'image/png' } });
    expect((await handler(new Request(`https://host.example/api/problem-reports/${id}/download`))).status).toBe(502);
    response = new Response('x', { headers: { 'content-type': 'text/plain' } });
    expect((await handler(new Request(`https://host.example/api/problem-reports/${id}/picture`))).status).toBe(502);
    expect(
      (await handler(new Request('https://host.example/api/problem-reports/download', { method: 'POST', body: 'x' })))
        .status,
    ).toBe(502);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.59: personal emoji pictures and soundboard sounds come through the relay; nothing else on those paths', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-emoji-'));
  let response = new Response(new Uint8Array([137, 80, 78, 71]), {
    headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000, immutable' },
  });
  const handler = createTrustedRemoteHandler('https://host.example', directory, async () => response);
  try {
    const emoji = await handler(new Request('https://host.example/api/emoji/0123456789abcdef'));
    expect(emoji.status).toBe(200);
    expect(emoji.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(new Uint8Array(await emoji.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
    response = new Response(new Uint8Array([79, 103, 103, 83]), { headers: { 'content-type': 'audio/ogg' } });
    expect((await handler(new Request('https://host.example/api/sounds/0123456789abcdef'))).status).toBe(200);
    response = new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } });
    expect((await handler(new Request('https://host.example/api/emoji/0123456789abcdef'))).status).toBe(502);
    response = new Response('x', { headers: { 'content-type': 'text/html' } });
    expect((await handler(new Request('https://host.example/api/sounds/0123456789abcdef'))).status).toBe(502);
    response = new Response('x', { headers: { 'content-type': 'image/png' } });
    expect((await handler(new Request('https://host.example/api/emoji/not-an-id'))).status).toBe(502);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.62.1 report 1: only the YouTube player and https video files the page asks for leave for other sites', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-ui-'));
  const fetched: string[] = [];
  const handler = createTrustedRemoteHandler('https://host.example', directory, async (url: string) => {
    fetched.push(url);
    // A video link that redirects: to another CDN (fine) or into the local network (refused).
    if (url.endsWith('/moved.mp4')) return new Response(null, { status: 302, headers: { location: 'https://cdn2.example.com/clip.mp4' } });
    if (url.endsWith('/sneaky.mp4')) return new Response(null, { status: 302, headers: { location: 'https://192.168.1.1/x.mp4' } });
    return new Response('ok');
  });
  const asked = (url: string, initiator?: string, method = 'GET') => {
    const request = new Request(url, { method }) as Request & { initiatorOrigin?: string };
    request.initiatorOrigin = initiator;
    return handler(request);
  };
  try {
    expect((await asked('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', 'https://host.example')).status).toBe(200);
    expect((await asked('https://rr1.googlevideo.com/videoplayback', 'https://www.youtube-nocookie.com')).status).toBe(200);
    expect((await asked('https://cdn.example.com/clip.mp4', 'https://host.example')).status).toBe(200);
    expect(fetched).toHaveLength(3);
    // Not from the page, not a video, not https, or a YouTube look-alike: refused.
    expect((await asked('https://cdn.example.com/clip.mp4', 'https://www.youtube-nocookie.com')).status).toBe(403);
    expect((await asked('https://cdn.example.com/page.html', 'https://host.example')).status).toBe(403);
    expect((await asked('https://cdn.example.com/clip.mp4', 'https://host.example', 'POST')).status).toBe(403);
    expect((await asked('https://youtube.com.evil.example/x', 'https://host.example')).status).toBe(403);
    expect((await asked('https://www.youtube.com/x', 'https://other.example')).status).toBe(403);
    expect(fetched).toHaveLength(3);
    // Local network addresses, and Google's helper sites unless the player itself asks.
    expect((await asked('https://192.168.1.1/x.mp4', 'https://host.example')).status).toBe(403);
    expect((await asked('https://nas.local/x.mp4', 'https://host.example')).status).toBe(403);
    expect((await asked('https://storage.googleapis.com/x.mp4', 'https://host.example')).status).toBe(403);
    expect((await asked('https://jnn-pa.googleapis.com/x', 'https://www.youtube-nocookie.com', 'POST')).status).toBe(200);
    // Redirects are checked again.
    expect((await asked('https://cdn.example.com/moved.mp4', 'https://host.example')).status).toBe(200);
    expect(fetched.at(-1)).toBe('https://cdn2.example.com/clip.mp4');
    expect((await asked('https://cdn.example.com/sneaky.mp4', 'https://host.example')).status).toBe(403);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.62.3 report 2: the player frame gets the page referrer as a Referer (YouTube refuses an embed without one)', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-referer-'));
  const sent: { url: string; referer: string | null; policy?: string }[] = [];
  const handler = createTrustedRemoteHandler('https://host.example', directory, async (url: string, init: RequestInit) => {
    sent.push({ url, referer: new Headers(init.headers).get('referer'), policy: init.referrerPolicy });
    return new Response('ok');
  });
  const asked = (url: string, initiator: string, referrer: string) => {
    const request = new Request(url) as Request & { initiatorOrigin?: string };
    request.initiatorOrigin = initiator;
    // Electron hands the referrer over as a property (never as a header).
    Object.defineProperty(request, 'referrer', { value: referrer });
    return handler(request);
  };
  try {
    expect((await asked('https://www.youtube-nocookie.com/embed/abc', 'https://host.example', 'https://host.example/')).status).toBe(200);
    expect(sent.at(-1)).toEqual({ url: 'https://www.youtube-nocookie.com/embed/abc', referer: 'https://host.example/', policy: 'unsafe-url' });
    // The page itself sends none (no-referrer): nothing is made up.
    expect((await asked('https://cdn.example.com/clip.mp4', 'https://host.example', '')).status).toBe(200);
    expect(sent.at(-1)).toMatchObject({ referer: null, policy: undefined });
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.62.3: a database backup comes through the relay as a download; nothing else on that path', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-backup-'));
  let response = new Response(new Uint8Array([83, 81, 76]), {
    headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="nexus-x.db"' },
  });
  const handler = createTrustedRemoteHandler('https://host.example', directory, async () => response);
  const name = 'nexus-2026-11-06T13-31-58-131Z.db';
  try {
    const backup = await handler(new Request(`https://host.example/api/db-backups/${name}`));
    expect(backup.status).toBe(200);
    expect(backup.headers.get('content-disposition')).toBe('attachment; filename="nexus-x.db"');
    expect(new Uint8Array(await backup.arrayBuffer())).toEqual(new Uint8Array([83, 81, 76]));
    response = new Response('x', { headers: { 'content-type': 'application/octet-stream' } });
    const beforeUpdate = await handler(new Request(`https://host.example/api/db-backups/${name.replace('.db', '-before-update.db')}`));
    expect(beforeUpdate.headers.get('content-disposition')).toBe('attachment');
    response = new Response('<script>bad()</script>', { headers: { 'content-type': 'text/html' } });
    expect((await handler(new Request(`https://host.example/api/db-backups/${name}`))).status).toBe(502);
    response = new Response('x', { headers: { 'content-type': 'application/octet-stream' } });
    expect((await handler(new Request('https://host.example/api/db-backups/other.bin'))).status).toBe(502);
  } finally {
    removeTestTempDirectory(directory);
  }
});
