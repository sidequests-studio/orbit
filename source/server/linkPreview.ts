// 0.50: link previews. The host fetches a link's title, description and picture so every app can
// show a card; pictures come back through the host (the app may only load images from it).
// Safety: http(s) only, every connection (also after redirects) is checked so it can't reach the
// host's own network, small size and time limits, and picture URLs are signed so the picture
// route can't be used as an open proxy.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { LinkPreview } from '../shared/types.js';

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(network, prefix, 'ipv4');
// 0.53: no '::ffff:0:0/96' rule here. Node's BlockList matches every IPv4 address against it, so it
// refused every ordinary website and no preview ever appeared. IPv4-mapped addresses are unwrapped below.
for (const [network, prefix] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['64:ff9b::', 96],
] as const)
  blocked.addSubnet(network, prefix, 'ipv6');

/** True for loopback, private, link-local and other non-public addresses (IPv4-mapped IPv6 included). */
export function isPrivateAddress(address: string) {
  const literal = address.replace(/^\[|\]$/g, '');
  if (isIP(literal) !== 6) return blocked.check(literal, 'ipv4');
  // The URL parser writes IPv6 in one canonical form, e.g. ::ffff:10.0.0.1 → [::ffff:a00:1].
  const canonical = new URL(`http://[${literal}]/`).hostname;
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/.exec(canonical);
  if (!mapped) return blocked.check(literal, 'ipv6');
  const high = parseInt(mapped[1], 16);
  const low = parseInt(mapped[2], 16);
  return blocked.check(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`, 'ipv4');
}
const isBlocked = isPrivateAddress;

class PreviewError extends Error {}

type Fetched = { status: number; type: string; body: Buffer; url: string };

// 0.59 bugs (#2.5): how long and how much of the pictures fetched for previews the server keeps.
const PICTURE_KEEP_MS = 60 * 60_000;
const PICTURE_KEEP_ONE = 8_000_000;
const PICTURE_KEEP_ALL = 64_000_000;
// 0.81.1 (security): a whole answer must arrive within this time. The socket timeout only fires when the link goes
// quiet, so a site sending a byte a second held the connection and its buffered body forever.
const FETCH_DEADLINE_MS = 10_000;
// 0.81.1 (security): pictures (up to 15 MB each) fetched at once; the rest wait their turn, so many slow pictures
// can't pin the server's memory.
const PICTURE_FETCHES_AT_ONCE = 8;

export function createLinkPreviewer(options: { allowPrivate?: boolean } = {}) {
  const secret = randomBytes(32);
  const cache = new Map<string, { at: number; value: LinkPreview | null }>();
  const safeLookup = (
    hostname: string,
    lookupOptions: { all?: boolean },
    callback: (error: Error | null, address: string | LookupAddress[], family?: number) => void,
  ) =>
    dnsLookup(hostname, { all: true }, (error, addresses) => {
      if (error) return callback(error, '');
      const usable = options.allowPrivate
        ? addresses
        : addresses.filter((entry) => !isBlocked(entry.address));
      if (!usable.length) return callback(new PreviewError('That address is not allowed'), '');
      if (lookupOptions.all) return callback(null, usable);
      callback(null, usable[0].address, usable[0].family);
    });

  function fetchOnce(url: URL, accept: string, maxBytes: number): Promise<Fetched & { location?: string }> {
    return new Promise((resolve, reject) => {
      if (url.protocol !== 'http:' && url.protocol !== 'https:')
        return reject(new PreviewError('Unsupported link'));
      const literal = url.hostname.replace(/^\[|\]$/g, '');
      if (isIP(literal) && !options.allowPrivate && isBlocked(literal))
        return reject(new PreviewError('That address is not allowed'));
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const request = send(
        url,
        {
          method: 'GET',
          lookup: safeLookup as never,
          timeout: 5000,
          headers: {
            Accept: accept,
            'Accept-Language': 'en',
            'User-Agent': 'Mozilla/5.0 (compatible; OrbitLinkPreview/0.51)',
          },
        },
        (response: IncomingMessage) => {
          const status = response.statusCode ?? 0;
          const type = String(response.headers['content-type'] ?? '').toLowerCase();
          if (status >= 300 && status < 400 && response.headers.location) {
            response.resume();
            return resolve({
              status,
              type,
              body: Buffer.alloc(0),
              url: url.href,
              location: response.headers.location,
            });
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) {
              // Pages: the head is enough. Pictures: too big.
              chunks.push(chunk.subarray(0, Math.max(0, chunk.length - (size - maxBytes))));
              response.destroy();
              resolve({ status, type, body: Buffer.concat(chunks), url: url.href });
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => resolve({ status, type, body: Buffer.concat(chunks), url: url.href }));
          response.on('error', reject);
        },
      );
      request.on('timeout', () => request.destroy(new PreviewError('The link took too long to answer')));
      // 0.81.1 (security): see FETCH_DEADLINE_MS.
      const deadline = setTimeout(() => {
        const error = new PreviewError('The link took too long to answer');
        request.destroy(error);
        reject(error);
      }, FETCH_DEADLINE_MS);
      request.on('close', () => clearTimeout(deadline));
      request.on('error', reject);
      request.end();
    });
  }

  async function fetchLimited(href: string, accept: string, maxBytes: number) {
    let url = new URL(href);
    for (let hop = 0; hop < 4; hop++) {
      const result = await fetchOnce(url, accept, maxBytes);
      if (!result.location) return result;
      url = new URL(result.location, url);
    }
    throw new PreviewError('Too many redirects');
  }

  async function fetchPicture(href: string) {
    // GIFs may be up to 15 MB (they're whole animations); other pictures up to 8 MB.
    const result = await fetchLimited(
      href,
      'image/avif,image/webp,image/png,image/jpeg,image/gif',
      15_000_000,
    ).catch(() => null);
    if (!result || result.status !== 200) return null;
    const type = result.type.split(';')[0].trim();
    if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(type)) return null;
    if (result.body.length >= (type === 'image/gif' ? 15_000_000 : 8_000_000)) return null;
    return { type, body: result.body };
  }
  type Picture = NonNullable<Awaited<ReturnType<typeof fetchPicture>>>;
  const pictures = new Map<string, { at: number; picture: Picture }>();
  const fetching = new Map<string, Promise<Picture | null>>();
  let keptBytes = 0;
  const keepPicture = (href: string, picture: Picture) => {
    const old = pictures.get(href);
    if (old) {
      pictures.delete(href);
      keptBytes -= old.picture.body.length;
    }
    if (picture.body.length > PICTURE_KEEP_ONE) return;
    pictures.set(href, { at: Date.now(), picture });
    keptBytes += picture.body.length;
    // The oldest go first once they add up to too much.
    for (const [key, entry] of pictures) {
      if (keptBytes <= PICTURE_KEEP_ALL) break;
      pictures.delete(key);
      keptBytes -= entry.picture.body.length;
    }
  };
  // 0.81.1 (security): see PICTURE_FETCHES_AT_ONCE. A finished fetch hands its turn straight to the next one waiting.
  let picturesFetching = 0;
  const pictureTurns: (() => void)[] = [];
  async function pictureTurn() {
    if (picturesFetching < PICTURE_FETCHES_AT_ONCE) picturesFetching++;
    else await new Promise<void>((go) => pictureTurns.push(go));
  }
  const endPictureTurn = () => {
    const next = pictureTurns.shift();
    if (next) next();
    else picturesFetching--;
  };

  const sign = (url: string) => createHmac('sha256', secret).update(url).digest('base64url').slice(0, 32);
  const imagePath = (url: string) => `/api/link-preview/image?u=${encodeURIComponent(url)}&s=${sign(url)}`;
  const validSignature = (url: string, signature: string) => {
    const expected = Buffer.from(sign(url));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  };

  const decode = (value: string) =>
    value
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  const clip = (value: string | undefined, limit: number) =>
    value ? (value.length > limit ? `${value.slice(0, limit - 1)}…` : value) : '';

  function parsePage(html: string, base: string) {
    const meta = new Map<string, string>();
    // 0.81.1 (security): cut at the last '>' so an unclosed '<meta' or '<title' can't make these scans quadratic (a
    // crafted page froze the server for ~20 s). Every tag ends with a '>', so nothing real is lost.
    const head = html.slice(0, html.lastIndexOf('>', 599_999) + 1);
    for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
      const attribute = (name: string) =>
        new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
      const key = attribute('property') ?? attribute('name');
      const content = attribute('content');
      if (!key || !content) continue;
      const name = (key[2] ?? key[3] ?? key[4] ?? '').toLowerCase();
      if (name && !meta.has(name)) meta.set(name, decode(content[2] ?? content[3] ?? content[4] ?? ''));
    }
    // The title's end is found with one plain search, not a lazy scan from every '<title'.
    const top = head.slice(0, head.lastIndexOf('>', 199_999) + 1);
    const open = /<title[^>]*>/i.exec(top);
    const text = open ? top.slice(open.index + open[0].length) : '';
    const end = text.search(/<\/title>/i);
    const title = end >= 0 ? text.slice(0, end) : undefined;
    const picture = meta.get('og:image') ?? meta.get('og:image:url') ?? meta.get('twitter:image');
    let image: string | null = null;
    if (picture)
      try {
        const resolved = new URL(picture, base);
        if (resolved.protocol === 'https:' || resolved.protocol === 'http:') image = resolved.href;
      } catch {
        image = null;
      }
    const type = meta.get('og:type') ?? '';
    const imageType = meta.get('og:image:type') ?? '';
    return {
      title: clip(meta.get('og:title') ?? meta.get('twitter:title') ?? (title ? decode(title) : ''), 200),
      description: clip(
        meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description'),
        300,
      ),
      siteName: clip(meta.get('og:site_name') ?? new URL(base).hostname.replace(/^www\./, ''), 80),
      image,
      video: type.startsWith('video') || !!meta.get('og:video') || !!meta.get('og:video:url'),
      // 0.51: the page's picture is a GIF (Tenor, Giphy and similar GIF pages).
      gif: imageType === 'image/gif' || (!!image && /\.gif$/i.test(new URL(image).pathname)),
    };
  }

  const GIPHY_WEBP = /^https:\/\/media\.giphy\.com\/media\/[A-Za-z0-9]+\/giphy\.webp$/;
  // 0.51: GIF sites. Their links should show the moving GIF itself, not a card.
  const GIF_HOSTS = /(^|\.)(tenor\.com|giphy\.com|gfycat\.com)$/i;
  /** A direct GIF address for links whose page we don't need to read. */
  const directGif = (url: URL) => {
    const host = url.hostname.toLowerCase();
    // i.imgur.com/abc.gifv is a video page; the same name with .gif is the GIF.
    if (host === 'i.imgur.com' && /\.gifv$/i.test(url.pathname))
      return `https://i.imgur.com${url.pathname.replace(/\.gifv$/i, '.gif')}`;
    // giphy.com/gifs/some-words-ID → the GIF file for ID.
    // 0.59 bugs (#2.5): its animated WebP — the same moving picture at a fraction of the GIF's size (often several
    // MB); image() falls back to the GIF when there's no WebP.
    const giphy =
      host.replace(/^www\./, '') === 'giphy.com' &&
      /^\/gifs\/(?:[^/]*-)?([A-Za-z0-9]+)\/?$/.exec(url.pathname);
    if (giphy) return `https://media.giphy.com/media/${giphy[1]}/giphy.webp`;
    return null;
  };

  // YouTube and Spotify answer reliably through oEmbed (their pages may show a consent wall).
  const oembedFor = (url: URL) => {
    const host = url.hostname.replace(/^www\.|^m\./, '');
    if (host === 'youtube.com' || host === 'youtu.be' || host === 'music.youtube.com') {
      // 0.53: Shorts, live and embed links are asked about as the ordinary watch page.
      const id = /^\/(?:shorts|live|embed)\/([\w-]{6,})/.exec(url.pathname)?.[1];
      const watch = id ? `https://www.youtube.com/watch?v=${id}` : url.href;
      return `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`;
    }
    if (host === 'open.spotify.com')
      return `https://open.spotify.com/oembed?url=${encodeURIComponent(url.href)}`;
    return null;
  };

  async function build(href: string): Promise<LinkPreview | null> {
    const url = new URL(href);
    const oembed = oembedFor(url);
    if (oembed) {
      const answer = await fetchLimited(oembed, 'application/json', 200_000);
      if (answer.status === 200) {
        const data = JSON.parse(answer.body.toString('utf8')) as {
          title?: string;
          author_name?: string;
          provider_name?: string;
          thumbnail_url?: string;
        };
        return {
          url: href,
          kind: url.hostname.includes('spotify') ? 'page' : 'video',
          title: clip(data.title, 200),
          description: clip(data.author_name, 120),
          siteName: data.provider_name ?? (url.hostname.includes('spotify') ? 'Spotify' : 'YouTube'),
          image: data.thumbnail_url ? imagePath(data.thumbnail_url) : null,
        };
      }
      // Their pages are consent walls in many places; a wrong card is worse than none.
      return null;
    }
    const siteName = url.hostname.replace(/^www\./, '');
    const gifFile = directGif(url);
    if (gifFile)
      return { url: href, kind: 'gif', title: '', description: '', siteName, image: imagePath(gifFile) };
    const page = await fetchLimited(href, 'text/html,application/xhtml+xml,image/*;q=0.8', 700_000);
    if (page.status < 200 || page.status >= 300) return null;
    if (page.type.startsWith('image/'))
      return {
        url: href,
        kind: page.type.startsWith('image/gif') ? 'gif' : 'image',
        title: '',
        description: '',
        siteName,
        image: imagePath(href),
      };
    if (!page.type.includes('html')) return null;
    const parsed = parsePage(page.body.toString('utf8'), page.url);
    if (!parsed.title && !parsed.image) return null;
    if (parsed.image && (parsed.gif || GIF_HOSTS.test(url.hostname)))
      return {
        url: href,
        kind: 'gif',
        title: parsed.title,
        description: '',
        siteName: parsed.siteName,
        image: imagePath(parsed.image),
      };
    return {
      url: href,
      kind: parsed.video ? 'video' : 'page',
      title: parsed.title,
      description: parsed.description,
      siteName: parsed.siteName,
      image: parsed.image ? imagePath(parsed.image) : null,
    };
  }

  return {
    async preview(href: string): Promise<LinkPreview | null> {
      const cached = cache.get(href);
      const now = Date.now();
      if (cached && now - cached.at < (cached.value ? 60 * 60_000 : 10 * 60_000)) return cached.value;
      let value: LinkPreview | null;
      try {
        value = await build(href);
      } catch {
        value = null;
      }
      cache.set(href, { at: now, value });
      if (cache.size > 500) cache.delete(cache.keys().next().value!);
      return value;
    },
    /** 0.58: the signed picture address (Giphy search previews use it too). */
    picture: imagePath,
    /** A picture for a preview, when the signature matches; null when it isn't a usable picture. */
    async image(href: string, signature: string) {
      if (!validSignature(href, signature)) return null;
      // 0.59 bugs (#2.5): pictures fetched lately are kept a while, so a GIF everyone in a chat sees is fetched
      // once (each viewer's app used to make the server fetch it again).
      const kept = pictures.get(href);
      if (kept && Date.now() - kept.at < PICTURE_KEEP_MS) return kept.picture;
      // People opening the same chat at once share one fetch.
      let pending = fetching.get(href);
      if (!pending) {
        pending = (async () => {
          await pictureTurn();
          try {
            let picture = await fetchPicture(href);
            if (!picture && GIPHY_WEBP.test(href))
              picture = await fetchPicture(href.replace(/\.webp$/, '.gif'));
            if (picture) keepPicture(href, picture);
            return picture;
          } finally {
            endPictureTurn();
          }
        })().finally(() => fetching.delete(href));
        fetching.set(href, pending);
      }
      return pending;
    },
  };
}
