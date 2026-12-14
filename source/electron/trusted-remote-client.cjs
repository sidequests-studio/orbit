const { readFile, stat } = require('node:fs/promises');
const path = require('node:path');
const { normalizeRemoteUrl } = require('./connection.cjs');

const installed = new WeakMap();
const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: https:; frame-src https://www.youtube-nocookie.com; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};
function headers(type) {
  return {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  };
}
function failure(status, message) {
  return new Response(JSON.stringify({ error: message }), { status, headers: headers('application/json') });
}
async function limitedBody(response, maximum) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) {
        await reader.cancel();
        throw new Error('The server response is too large');
      }
      chunks.push(value);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  } finally {
    reader.releaseLock();
  }
}
/**
 * 0.50: the page can't see an upload's progress through the relay, so the relay reports it.
 * Session-1 fix (#2): counting the bytes as fetch read them jumped to 99% at once (fetch reads the whole file
 * before it goes out). Electron's own request only finishes each write once the network has taken it, so
 * finished writes are the real progress (measured: within ~5% of what a slow server had received;
 * `getUploadProgress()` stays at 0 for chunked uploads). `createRequest` is `net.request` (a stand-in in tests).
 */
function uploadWithProgress(createRequest, url, init, report) {
  return new Promise((resolve, reject) => {
    const sent = new Headers(init.headers);
    const request = createRequest({
      method: init.method,
      url,
      origin: sent.get('origin') ?? undefined,
      credentials: 'include',
      useSessionCookies: true,
      redirect: 'error',
      bypassCustomProtocolHandlers: true,
    });
    for (const [name, value] of sent) if (name !== 'origin') request.setHeader(name, value);
    request.chunkedEncoding = true;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    init.signal?.addEventListener(
      'abort',
      () => {
        request.abort();
        fail(new DOMException('Upload cancelled', 'AbortError'));
      },
      { once: true },
    );
    request.on('error', fail);
    request.on('response', (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) {
          request.abort();
          return fail(new Error('Upload answer too large'));
        }
        chunks.push(chunk);
      });
      response.on('error', fail);
      response.on('end', () => {
        if (settled) return;
        settled = true;
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers))
          for (const item of [value].flat()) headers.append(name, item);
        const empty = [204, 205, 304].includes(response.statusCode);
        resolve(new Response(empty ? null : Buffer.concat(chunks), { status: response.statusCode, headers }));
      });
    });
    void (async () => {
      const reader = init.body.getReader();
      let sent = 0;
      let last = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          await new Promise((written) => request.write(Buffer.from(value), written));
          sent += value.byteLength;
          if (Date.now() - last > 120) {
            last = Date.now();
            report(sent);
          }
        }
        report(sent);
        request.end();
      } catch (error) {
        request.abort();
        fail(error);
      }
    })();
  });
}
// 0.62.1 (report 1): watching together. The YouTube player (in its own frame, from its own sites) and https video
// files the Orbit page itself asks for may leave this PC; everything else still goes only to the selected server.
const YOUTUBE_PLAYER_HOSTS = /(^|\.)(youtube-nocookie\.com|youtube\.com|ytimg\.com|googlevideo\.com|ggpht\.com)$/;
/** Google's helper sites the player itself uses — only for requests the player makes, never the Orbit page. */
const YOUTUBE_HELPER_HOSTS = /(^|\.)(gstatic\.com|googleapis\.com|google\.com)$/;
const hostOf = (origin) => {
  try {
    return new URL(origin).hostname;
  } catch {
    return '';
  }
};
/** IP addresses and local names are never reached this way (a call member picks the link). */
const localHost = (host) =>
  /^\[|^\d+\.\d+\.\d+\.\d+$/.test(host) || host === 'localhost' || /\.(local|localhost|internal|lan|home|arpa)$/.test(host);
function outsideAllowed(url, method, initiator, target) {
  if (url.origin === target || url.protocol !== 'https:' || localHost(url.hostname)) return false;
  const fromPlayer = !!initiator && YOUTUBE_PLAYER_HOSTS.test(hostOf(initiator));
  if (YOUTUBE_PLAYER_HOSTS.test(url.hostname)) return !initiator || initiator === target || fromPlayer;
  if (YOUTUBE_HELPER_HOSTS.test(url.hostname)) return fromPlayer;
  return initiator === target && ['GET', 'HEAD'].includes(method) && /\.(mp4|webm)$/i.test(url.pathname);
}
/** Fetches an allowed outside address; each redirect is checked again (an allowed link may point elsewhere). */
async function fetchOutside(fetchUpstream, request, target) {
  // 0.62.3 (report 2): the request's referrer isn't one of its headers here, and YouTube refuses an embed without it
  // ("Error 153"). Chromium already cut it down by the page's rules (the player frame: the server's address only),
  // so it goes out as it is ('unsafe-url' only stops the network layer from cutting or refusing it again).
  const referrer = /^https:\/\//.test(request.referrer ?? '') ? request.referrer : '';
  const headers = new Headers(request.headers);
  if (referrer) headers.set('Referer', referrer);
  let url = request.url;
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetchUpstream(url, {
      method: request.method,
      headers,
      ...(referrer ? { referrerPolicy: 'unsafe-url' } : {}),
      signal: request.signal,
      redirect: 'manual',
      ...(request.body && hop === 0 ? { body: request.body, duplex: 'half' } : {}),
      bypassCustomProtocolHandlers: true,
    });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!location || !['GET', 'HEAD'].includes(request.method)) return response;
    url = new URL(location, url).href;
    if (!outsideAllowed(new URL(url), request.method, request.initiatorOrigin, target))
      return failure(403, 'This client only connects to the selected server');
  }
  return failure(508, 'Too many redirects');
}
function createTrustedRemoteHandler(origin, directory, fetchUpstream, onUploadProgress) {
  const target = normalizeRemoteUrl(origin);
  const root = path.resolve(directory);
  return async (request) => {
    try {
      const url = new URL(request.url);
      if (outsideAllowed(url, request.method, request.initiatorOrigin, target))
        return fetchOutside(fetchUpstream, request, target);
      if (url.origin !== target) return failure(403, 'This client only connects to the selected server');
      if (request.initiatorOrigin && request.initiatorOrigin !== target)
        return failure(403, 'Untrusted request origin');
      const resource = decodeURIComponent(url.pathname);
      if (resource.includes('\\') || resource.includes('\0')) return failure(400, 'Invalid resource path');
      if (resource.startsWith('/api/') || resource === '/socket.io/' || resource === '/socket.io') {
        if (!['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'].includes(request.method))
          return failure(405, 'Unsupported request method');
        const allowed = new Headers();
        for (const name of ['content-type', 'range', 'if-range', 'x-nexus-account', 'x-orbit-device']) {
          const value = request.headers.get(name);
          if (value) allowed.set(name, value);
        }
        allowed.set('Origin', target);
        const uploadId = request.headers.get('x-orbit-upload');
        const counted =
          request.body &&
          onUploadProgress &&
          request.method === 'POST' &&
          (resource === '/api/uploads' || resource === '/api/app-update') &&
          uploadId &&
          /^[0-9a-f-]{36}$/.test(uploadId);
        const response = await fetchUpstream(request.url, {
          method: request.method,
          headers: allowed,
          credentials: 'include',
          redirect: 'error',
          signal: request.signal,
          ...(request.body ? { body: request.body, duplex: 'half' } : {}),
          bypassCustomProtocolHandlers: true,
          // The upstream reports what went out (see uploadWithProgress); the id never leaves this PC.
          ...(counted ? { uploadProgress: (loaded) => onUploadProgress(uploadId, loaded) } : {}),
        });
        const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        const attachment = /^\/api\/attachments\/[0-9a-f-]{36}$/.test(resource);
        const gifPreview =
          /^\/api\/gif-catalog\/previews\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            resource,
          );
        const socket = resource.startsWith('/socket.io');
        if (socket && request.method === 'POST' && mime === 'text/html' && response.status === 200) {
          const acknowledgement = await limitedBody(response, 64);
          if (new TextDecoder().decode(acknowledgement) !== 'ok')
            return failure(502, 'Invalid socket acknowledgement');
          return new Response('ok', { headers: headers('text/plain; charset=utf-8') });
        }
        const json = mime === 'application/json';
        // 0.70.3: vnd.orbit.sealed = an end-to-end encrypted file (SEALED_MIME in shared/e2ee.ts); it was missing,
        // so every encrypted picture failed in the desktop app ("couldn't be downloaded").
        const safeAttachment =
          attachment &&
          /^(image\/(png|jpeg|gif|webp)|audio\/(mpeg|ogg|wav|webm|mp4)|video\/(mp4|webm|ogg)|application\/(pdf|zip|octet-stream|vnd\.orbit\.sealed)|text\/plain)$/.test(
            mime,
          );
        const safeSocket = socket && ['text/plain', 'application/octet-stream'].includes(mime);
        const safeGifPreview = gifPreview && ['GET', 'HEAD'].includes(request.method) && mime === 'image/gif';
        // 0.51: link-preview pictures and GIFs come through the host's signed picture route.
        const safeLinkPicture =
          resource === '/api/link-preview/image' &&
          ['GET', 'HEAD'].includes(request.method) &&
          /^image\/(png|jpeg|gif|webp|avif)$/.test(mime);
        // 0.57.6: a problem report the server owner downloads; always saved as a file.
        // 0.59 bugs (#13–#15): one report or all of them as .txt (older servers: .zip), and a report's picture.
        const reportFile =
          request.method === 'GET' &&
          ((/^\/api\/problem-reports\/(?:[0-9a-f-]{36}\/)?download$/.test(resource) &&
            ['text/plain', 'application/zip'].includes(mime)) ||
            (/^\/api\/problem-reports\/[0-9a-f-]{36}\/picture$/.test(resource) && mime === 'image/png'));
        // 0.62.2 (Day 2 #4): a database backup the server owner downloads; always saved as a file.
        const backupFile =
          request.method === 'GET' &&
          /^\/api\/db-backups\/nexus-[0-9TZ-]+(?:-before-update)?\.db$/.test(resource) &&
          mime === 'application/octet-stream';
        // 0.59: people's own emoji (pictures) and soundboard sounds, kept in the host's database.
        const safeEmoji =
          /^\/api\/emoji\/[0-9a-f]{16}$/.test(resource) &&
          ['GET', 'HEAD'].includes(request.method) &&
          /^image\/(png|jpeg|gif|webp)$/.test(mime);
        const safeSound =
          /^\/api\/sounds\/[0-9a-f]{16}$/.test(resource) &&
          ['GET', 'HEAD'].includes(request.method) &&
          /^audio\/(mpeg|ogg|wav|webm|mp4)$/.test(mime);
        if (
          !json &&
          !safeAttachment &&
          !safeSocket &&
          !safeGifPreview &&
          !safeLinkPicture &&
          !reportFile &&
          !backupFile &&
          !safeEmoji &&
          !safeSound &&
          response.status !== 204 &&
          request.method !== 'HEAD'
        ) {
          await response.body?.cancel();
          return failure(502, 'The server returned an unsupported response');
        }
        const output = new Headers(
          headers(response.headers.get('content-type') ?? 'application/octet-stream'),
        );
        for (const name of ['content-range', 'accept-ranges', 'content-disposition']) {
          const value = response.headers.get(name);
          if (value) output.set(name, value);
        }
        if (attachment && !/^(image|audio|video)\//.test(mime))
          output.set('Content-Disposition', 'attachment');
        if ((reportFile || backupFile) && !/^attachment\b/.test(output.get('content-disposition') ?? ''))
          output.set('Content-Disposition', 'attachment');
        // 0.55: files and preview pictures keep the host's "private" cache rule (only successful answers), so
        // the desktop app reuses them instead of downloading them again; everything else stays no-store.
        const cacheRule = response.headers.get('cache-control') ?? '';
        if (
          (safeAttachment || safeLinkPicture || safeEmoji || safeSound) &&
          response.status === 200 &&
          /^private\b/.test(cacheRule)
        )
          output.set('Cache-Control', cacheRule);
        const body =
          request.method === 'HEAD' || response.status === 204
            ? null
            : safeGifPreview
              ? await limitedBody(response, 10 * 1024 * 1024)
              : safeLinkPicture
                ? await limitedBody(response, 16 * 1024 * 1024)
                : safeEmoji || safeSound
                  ? await limitedBody(response, 2 * 1024 * 1024)
                  : json || safeSocket
                    ? await limitedBody(response, 4 * 1024 * 1024)
                    : response.body;
        return new Response(body, { status: response.status, headers: output });
      }
      if (!['GET', 'HEAD'].includes(request.method)) return failure(405, 'Interface files are read only');
      const file = path.resolve(root, '.' + (resource === '/' ? '/index.html' : resource));
      const relative = path.relative(root, file);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
        return failure(400, 'Invalid resource path');
      const mime = types[path.extname(file).toLowerCase()];
      if (!mime) return failure(404, 'Interface file not found');
      const info = await stat(file).catch(() => null);
      if (!info?.isFile() || info.size > 16 * 1024 * 1024) return failure(404, 'Interface file not found');
      return new Response(request.method === 'HEAD' ? null : await readFile(file), {
        headers: headers(mime),
      });
    } catch {
      return failure(502, 'Could not reach the selected HTTPS server');
    }
  };
}
async function installTrustedRemoteClient(session, origin, directory) {
  const target = normalizeRemoteUrl(origin);
  // Retain account data and downloaded media; remove executable workers supplied by the host.
  // 0.56: the HTTP cache is kept too (it was cleared on every start, so each launch downloaded every picture
  // again). It only holds what the relay fetched: interface files never come from the host.
  await session.clearStorageData({ storages: ['serviceworkers'] });
  if (installed.has(session)) {
    if (installed.get(session) !== target) throw new Error('Remote client session belongs to another server');
    return;
  }
  const { net, webContents } = require('electron');
  const reportUpload = (id, loaded) => {
    for (const contents of webContents.getAllWebContents())
      if (!contents.isDestroyed()) contents.send('orbit:upload-progress', { id, loaded });
  };
  const upstream = ({ uploadProgress, ...init }, url) =>
    uploadProgress
      ? uploadWithProgress((options) => net.request({ ...options, session }), url, init, uploadProgress)
      : session.fetch(url, init);
  session.protocol.handle(
    'https',
    createTrustedRemoteHandler(target, directory, (url, init) => upstream(init, url), reportUpload),
  );
  installed.set(session, target);
}
module.exports = { createTrustedRemoteHandler, installTrustedRemoteClient, uploadWithProgress };
