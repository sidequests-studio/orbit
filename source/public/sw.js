const users = new Map();
const mediaLimits = new Map();
const mediaSizes = new Map();
const mediaWrites = new Map();
const mediaEpochs = new Map();
const shellBuild = '__NEXUS_SHELL_BUILD__';
const shellPrefix = 'nexus-shell-v2-';
const shellMeta = 'nexus-shell-meta-v2';
const shellLatestKey = new URL('/__nexus_shell_latest', self.location.origin).href;
const shellBuildKey = new URL(`/__nexus_shell_state/${shellBuild}`, self.location.origin).href;
const validShellName = (name) =>
  name === 'nexus-shell-v1' || (typeof name === 'string' && /^nexus-shell-v2-[a-f0-9-]{36}$/.test(name));
const validAsset = (file) =>
  typeof file === 'string' &&
  /^assets\/[a-zA-Z0-9_./-]+$/.test(file) &&
  !file.split('/').some((part) => part === '.' || part === '..');

async function shellState(key = shellBuildKey) {
  const cache = await caches.open(shellMeta);
  try {
    const response = await cache.match(key);
    const value = response && (await response.json());
    if (
      value &&
      validShellName(value.current) &&
      Array.isArray(value.required) &&
      value.required.length <= 256
    )
      return value;
  } catch {
    /* An invalid marker never selects a private media cache. */
  }
  return { current: 'nexus-shell-v1', previous: null, required: [] };
}

function workspaceAssets(manifest, html) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
    throw new Error('Invalid shell manifest.');
  const entries = Object.keys(manifest).filter((key) => manifest[key]?.isEntry);
  if (!entries.length || !manifest['client/Workspace.tsx'])
    throw new Error('Workspace manifest entry is missing.');
  const visited = new Set();
  const paths = new Set(['/favicon.svg', '/emoji-catalog.json', '/asset-manifest.json']);
  const visit = (key) => {
    if (visited.has(key)) return;
    visited.add(key);
    if (visited.size > 128) throw new Error('Shell manifest is too large.');
    const entry = manifest[key];
    if (!entry || !validAsset(entry.file)) throw new Error('Invalid shell asset.');
    paths.add('/' + entry.file);
    for (const file of entry.css ?? []) {
      if (!validAsset(file)) throw new Error('Invalid shell stylesheet.');
      paths.add('/' + file);
    }
    for (const file of entry.assets ?? []) {
      if (!validAsset(file)) throw new Error('Invalid shell dependency asset.');
      paths.add('/' + file);
    }
    for (const dependency of entry.imports ?? []) visit(dependency);
    for (const dependency of entry.dynamicImports ?? []) visit(dependency);
  };
  for (const key of [...entries, 'client/Workspace.tsx']) visit(key);
  // Match the navigation document to its manifest before promoting a generation.
  for (const [, path] of html.matchAll(/(?:src|href)="(\/(?:assets\/[^"?]+|favicon\.svg))"/g)) {
    if (!paths.has(path)) throw new Error('The shell and its manifest belong to different builds.');
  }
  return [...paths];
}

async function installShell() {
  const previous = await shellState(shellLatestKey);
  const name = shellPrefix + crypto.randomUUID();
  const cache = await caches.open(name);
  try {
    const [document, manifestResponse] = await Promise.all([
      fetch('/', { cache: 'no-cache', signal: AbortSignal.timeout(20_000) }),
      fetch('/asset-manifest.json', { cache: 'no-cache', signal: AbortSignal.timeout(20_000) }),
    ]);
    if (!document.ok || !manifestResponse.ok) throw new Error('Shell download failed.');
    const required = workspaceAssets(await manifestResponse.clone().json(), await document.clone().text());
    await cache.put('/', document);
    await cache.put('/asset-manifest.json', manifestResponse);
    const results = await Promise.allSettled(
      required
        .filter((path) => path !== '/asset-manifest.json')
        .map(async (path) => {
          const response = await fetch(path, { cache: 'no-cache', signal: AbortSignal.timeout(20_000) });
          if (!response.ok) throw new Error('A required shell asset is unavailable.');
          await cache.put(path, response);
        }),
    );
    if (results.some((result) => result.status === 'rejected'))
      throw new Error('The offline workspace is incomplete.');
    const state = {
      current: name,
      previous: previous.current,
      required,
      build: shellBuild,
      previousBuild: previous.build ?? null,
    };
    const metadata = await caches.open(shellMeta);
    await metadata.put(
      shellBuildKey,
      new Response(JSON.stringify(state), { headers: { 'Content-Type': 'application/json' } }),
    );
    await metadata.put(
      shellLatestKey,
      new Response(JSON.stringify(state), { headers: { 'Content-Type': 'application/json' } }),
    );
    await self.skipWaiting();
  } catch (error) {
    await caches.delete(name);
    throw error;
  }
}

async function activateShell() {
  const state = await shellState();
  for (const name of await caches.keys())
    if (
      (name.startsWith(shellPrefix) || name === 'nexus-shell-v1') &&
      name !== state.current &&
      name !== state.previous
    )
      await caches.delete(name);
  const metadata = await caches.open(shellMeta);
  const keep = new Set([shellBuildKey, shellLatestKey]);
  if (state.previousBuild)
    keep.add(new URL(`/__nexus_shell_state/${state.previousBuild}`, self.location.origin).href);
  for (const key of await metadata.keys()) if (!keep.has(key.url)) await metadata.delete(key);
  await self.clients.claim();
}

const mediaLimitDefault = 100 * 1024 * 1024;
const mediaLimitMaximum = 512 * 1024 * 1024;
// Classic worker: the attachment ceiling in shared/fileLimits.ts, as sealed (shared/e2ee.ts sealedSize: 16 bytes more
// per MiB). 0.80.1: it was the plain ceiling, so the largest encrypted file was never kept for offline use.
const mediaFileMaximum = 500 * 1024 * 1024 + 16 * 500;
const mediaEntryMaximum = 200;

const validUserId = (value) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const validMediaLimit = (value) => Number.isSafeInteger(value) && value >= 0 && value <= mediaLimitMaximum;
const mediaCacheName = (userId) => `nexus-media-${userId}`;

async function serialMedia(userId, task) {
  const previous = mediaWrites.get(userId) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(task);
  const tail = current.catch(() => {});
  mediaWrites.set(userId, tail);
  try {
    return await current;
  } finally {
    if (mediaWrites.get(userId) === tail) mediaWrites.delete(userId);
  }
}

async function responseBytes(response) {
  let bytes = 0;
  const reader = response.body?.getReader();
  if (!reader) return bytes;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return bytes;
      bytes += chunk.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

async function trimMedia(userId, limitBytes) {
  const cache = await caches.open(mediaCacheName(userId));
  const sizeByUrl = mediaSizes.get(userId) ?? new Map();
  mediaSizes.set(userId, sizeByUrl);
  const entries = [];
  let total = 0;
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    if (!response) continue;
    let size = sizeByUrl.get(request.url);
    if (size === undefined) {
      try {
        size = await responseBytes(response);
      } catch {
        await cache.delete(request);
        continue;
      }
      sizeByUrl.set(request.url, size);
    }
    if (size > mediaFileMaximum) {
      await cache.delete(request);
      sizeByUrl.delete(request.url);
      continue;
    }
    entries.push({ request, size });
    total += size;
  }
  while (entries.length > mediaEntryMaximum || total > limitBytes) {
    const oldest = entries.shift();
    await cache.delete(oldest.request);
    sizeByUrl.delete(oldest.request.url);
    total -= oldest.size;
  }
}

async function cacheMedia(userId, clientId, request, response) {
  const epoch = mediaEpochs.get(userId) ?? 0;
  const stillCurrent = () => users.get(clientId) === userId && (mediaEpochs.get(userId) ?? 0) === epoch;
  const limitBytes = mediaLimits.get(userId) ?? mediaLimitDefault;
  const cancelCopy = () => {
    void response.body?.cancel().catch(() => {});
  };
  if (limitBytes === 0 || request.headers.has('range')) {
    cancelCopy();
    await trimMedia(userId, limitBytes);
    return;
  }
  const announcedSize = Number(response.headers.get('content-length'));
  if (announcedSize > mediaFileMaximum || announcedSize > limitBytes || !stillCurrent()) {
    cancelCopy();
    return;
  }
  // Make room before consuming the stream; a failed body cannot be replayed.
  await trimMedia(
    userId,
    Math.max(0, limitBytes - (Number.isSafeInteger(announcedSize) ? announcedSize : 0)),
  );
  let bytes = 0;
  const body = response.body?.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (!stillCurrent() || bytes > mediaFileMaximum || bytes > limitBytes)
          throw new Error('Downloaded file exceeds the current cache allowance.');
        controller.enqueue(chunk);
      },
    }),
  );
  const cache = await caches.open(mediaCacheName(userId));
  try {
    await cache.put(
      request,
      new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
    );
  } catch {
    return;
  }
  const sizeByUrl = mediaSizes.get(userId) ?? new Map();
  sizeByUrl.set(request.url, bytes);
  mediaSizes.set(userId, sizeByUrl);
  if (!stillCurrent()) {
    await cache.delete(request);
    sizeByUrl.delete(request.url);
    return;
  }
  await trimMedia(userId, limitBytes);
}
self.addEventListener('install', (event) => event.waitUntil(installShell()));
self.addEventListener('activate', (event) => event.waitUntil(activateShell()));
// 0.71.3: clicking one of Orbit's notifications brings an open Orbit tab to the front, or opens one. 0.72: and opens
// its chat (the page does it: Workspace.tsx, 'orbit-open' and ?open=).
const CHAT_SCOPE = /^(channel|conversation):[A-Za-z0-9_-]{1,64}$/;
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const scope = event.notification.data?.scope;
  const chat = typeof scope === 'string' && CHAT_SCOPE.test(scope) ? scope : null;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (!open) return self.clients.openWindow(chat ? `/?open=${encodeURIComponent(chat)}` : '/');
      if (chat) open.postMessage({ type: 'orbit-open', scope: chat });
      return open.focus();
    }),
  );
});

// 0.72 (Day 2 item 8, step 4): phone notifications. The server pushes when you're not using Orbit anywhere
// (server/push.ts); this shows it — unless Orbit is open in front on this device, which shows its own.
async function showPush(message) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (windows.some((client) => client.visibilityState === 'visible')) return;
  const text = (value, length) => (typeof value === 'string' ? value.slice(0, length) : '');
  const tag = text(message?.tag, 100);
  await self.registration.showNotification(text(message?.title, 100) || 'Orbit', {
    body: text(message?.body, 200) || 'Something new in Orbit',
    icon: '/icons/orbit-192.png',
    ...(tag ? { tag, renotify: message.renotify === true } : {}),
    requireInteraction: message?.requireInteraction === true,
    data: {
      scope: typeof message?.scope === 'string' && CHAT_SCOPE.test(message.scope) ? message.scope : null,
    },
  });
}
self.addEventListener('push', (event) => {
  let message = null;
  try {
    message = event.data ? event.data.json() : null;
  } catch {
    // Not from this server: still shown (a browser counts a push it doesn't show against the site).
  }
  event.waitUntil(showPush(message));
});
self.addEventListener('message', (event) => {
  const clientId = event.source?.id;
  const port = event.ports?.[0];
  if (!clientId) return;
  if (event.data?.type === 'USER') {
    if (!validUserId(event.data.userId)) {
      const previousUser = users.get(clientId);
      users.delete(clientId);
      if (previousUser) {
        mediaSizes.delete(previousUser);
        mediaEpochs.set(previousUser, (mediaEpochs.get(previousUser) ?? 0) + 1);
      }
      port?.postMessage('ready');
      return;
    }
    const userId = event.data.userId;
    users.set(clientId, userId);
    mediaLimits.set(
      userId,
      validMediaLimit(event.data.mediaLimitBytes) ? event.data.mediaLimitBytes : mediaLimitDefault,
    );
    event.waitUntil(
      serialMedia(userId, () => trimMedia(userId, mediaLimits.get(userId)))
        .then(() => port?.postMessage('ready'))
        .catch(() => port?.postMessage('error')),
    );
    return;
  }
  if (event.data?.type === 'MEDIA_LIMIT') {
    const userId = event.data.userId;
    if (users.get(clientId) !== userId || !validMediaLimit(event.data.mediaLimitBytes)) {
      port?.postMessage('error');
      return;
    }
    mediaLimits.set(userId, event.data.mediaLimitBytes);
    event.waitUntil(
      serialMedia(userId, () => trimMedia(userId, event.data.mediaLimitBytes))
        .then(() => port?.postMessage('ready'))
        .catch(() => port?.postMessage('error')),
    );
    return;
  }
  port?.postMessage('error');
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (
    event.request.mode === 'navigate' ||
    url.pathname.startsWith('/assets/') ||
    url.pathname === '/asset-manifest.json' ||
    url.pathname === '/emoji-catalog.json' ||
    url.pathname === '/favicon.svg'
  ) {
    event.respondWith(
      (async () => {
        const state = await shellState();
        const cache = await caches.open(state.current);
        try {
          const response = await fetch(event.request);
          if (response.ok && event.request.mode !== 'navigate') {
            try {
              await cache.put(event.request, response.clone());
              const keys = await cache.keys();
              const extras = keys.filter(
                (key) =>
                  new URL(key.url).pathname !== '/' && !state.required.includes(new URL(key.url).pathname),
              );
              if (extras.length > 40) {
                const oldestAsset = extras[0];
                if (oldestAsset) await cache.delete(oldestAsset);
              }
            } catch {
              // A full cache must not turn a successful online load into an offline fallback.
            }
          }
          return response;
        } catch {
          return (
            (await cache.match(event.request.mode === 'navigate' ? '/' : url.pathname, {
              ignoreVary: true,
            })) ??
            (state.previous && validShellName(state.previous)
              ? await (
                  await caches.open(state.previous)
                ).match(event.request.mode === 'navigate' ? '/' : url.pathname, { ignoreVary: true })
              : null) ??
            new Response('Nexus shell unavailable offline', { status: 503 })
          );
        }
      })(),
    );
    return;
  }
  if (!url.pathname.startsWith('/api/attachments/')) return;
  const userId = users.get(event.clientId);
  if (!userId) return;
  const background = [];
  const result = (async () => {
    const cache = await caches.open(mediaCacheName(userId));
    try {
      const response = await fetch(event.request);
      if (response.status === 200 && users.get(event.clientId) === userId) {
        try {
          const copy = response.clone();
          background.push(
            serialMedia(userId, () => cacheMedia(userId, event.clientId, event.request, copy)).catch(
              () => {},
            ),
          );
        } catch {
          // Storage quota must not interrupt an otherwise successful download.
        }
      } else if (response.status === 401 || response.status === 403 || response.status === 404) {
        try {
          await serialMedia(userId, async () => {
            await cache.delete(event.request);
            mediaSizes.get(userId)?.delete(event.request.url);
          });
        } catch {
          // A cache failure must never convert an online denial into an offline cache hit.
        }
      }
      return response;
    } catch {
      if (users.get(event.clientId) !== userId || (mediaLimits.get(userId) ?? mediaLimitDefault) === 0)
        return new Response('File unavailable offline', { status: 503 });
      return (await cache.match(event.request)) ?? new Response('File unavailable offline', { status: 503 });
    }
  })();
  event.respondWith(result);
  event.waitUntil(result.then(() => Promise.all(background)).catch(() => {}));
});
