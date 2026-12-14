import {
  createCipheriv,
  createECDH,
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { NexusDatabase } from './db.js';
import type { FcmSender } from './fcm.js';
import { notifyAllowed, type PushRules } from '../shared/notifyRules.js';

/**
 * 0.72 (Day 2 item 8, step 4): phone notifications — Web Push. A browser (the Android app is Chrome) hands the app a
 * push subscription: an address at its maker's push service (Google, Mozilla, Microsoft, Apple) and two keys. When you
 * aren't using Orbit anywhere, the server sends a notification there; the push service wakes the phone and Orbit's
 * helper (public/sw.js) shows it, also with Orbit closed. The payload is encrypted for that one device (RFC 8291), so
 * the push service sees only that something was sent; the server says who it is with its own key (VAPID, RFC 8292).
 * No account with anyone. Messages stay end-to-end encrypted: a push says who wrote, never what.
 */

/** One record: push services take 4096 bytes; the header and encryption add 103. */
const RECORD_SIZE = 4096;
const MAX_PAYLOAD = 3000;
const MAX_DEVICES_PER_ACCOUNT = 20;
/** A chat's messages push at most once in this long per device (a burst wakes the phone once; calls always go). */
const SAME_CHAT_GAP_MS = 3_000;
/** Pushes on their way at once; more wait their turn (a big group, an @mention in a busy server). */
const IN_FLIGHT = 20;
const MAX_WAITING = 2_000;
/** The signature for a push service is valid 12 hours; one is made again after this long. */
const SIGNATURE_REUSE_MS = 3_600_000;

/** RFC 8291 (aes128gcm): `plaintext` sealed for the subscription's keys. `fixed`: tests only (the RFC's example). */
export function encryptPushPayload(
  keys: { p256dh: Buffer; auth: Buffer },
  plaintext: Buffer,
  fixed?: { salt: Buffer; privateKey: Buffer },
) {
  if (plaintext.length > MAX_PAYLOAD) throw new Error('Push payload too large');
  const ecdh = createECDH('prime256v1');
  if (fixed) ecdh.setPrivateKey(fixed.privateKey);
  else ecdh.generateKeys();
  const serverPublic = ecdh.getPublicKey();
  // Throws for a key that isn't a point on the curve.
  const secret = ecdh.computeSecret(keys.p256dh);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), keys.p256dh, serverPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', secret, keys.auth, keyInfo, 32));
  const salt = fixed?.salt ?? randomBytes(16);
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02: the last (and only) record, no padding.
  const sealed = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = serverPublic.length;
  return Buffer.concat([header, serverPublic, sealed]);
}

export type VapidKeys = { privateKey: KeyObject; publicKey: Buffer };
/** RFC 8292: the server's signed "it's me" for one push service, valid 12 hours. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject };
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: keys.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${keys.publicKey.toString('base64url')}`;
}

/** The server's own key pair, made on first use and kept with the server's settings (and in its backups). */
function vapidKeys(database: NexusDatabase): VapidKeys {
  const read = () =>
    (
      database.sqlite.prepare("SELECT value FROM host_settings WHERE key='push_vapid'").get() as
        { value: string } | undefined
    )?.value;
  if (!read()) {
    const made = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    database.sqlite
      .prepare("INSERT INTO host_settings (key, value) VALUES ('push_vapid', ?) ON CONFLICT(key) DO NOTHING")
      .run(JSON.stringify(made));
  }
  const jwk = JSON.parse(read()!) as { kty: string; crv: string; x: string; y: string; d: string };
  return {
    privateKey: createPrivateKey({ key: jwk, format: 'jwk' }),
    publicKey: Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x, 'base64url'),
      Buffer.from(jwk.y, 'base64url'),
    ]),
  };
}

/**
 * The push services browsers use. The server only ever sends to these: a subscription comes from the app, but its
 * address is whatever a request says, and anything else would let someone make the server call any address.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com'];
/** Microsoft's and Apple's give each device a server under these. */
const PUSH_DOMAINS = ['notify.windows.com', 'push.apple.com'];
/** 0.74.0: the Android app's push address — "fcm:" and its Firebase token. */
const FCM_ENDPOINT = /^fcm:[\w:-]{20,1000}$/;

export function knownPushService(endpoint: string) {
  try {
    const url = new URL(endpoint);
    return (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      (PUSH_HOSTS.includes(url.hostname) ||
        PUSH_DOMAINS.some((domain) => url.hostname.endsWith(`.${domain}`)))
    );
  } catch {
    return false;
  }
}

const keyOf = (length: number) =>
  z
    .string()
    .max(200)
    .regex(/^[A-Za-z0-9_-]+=*$/)
    .refine((value) => Buffer.from(value, 'base64url').length === length, 'Invalid key');
const validTimeZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const rulesSchema = z.object({
  timeZone: z.string().max(64).refine(validTimeZone).optional(),
  chats: z
    .record(
      z.string().regex(/^(channel|conversation):[A-Za-z0-9_-]{1,64}$/),
      z.object({ level: z.enum(['mentions', 'none']), until: z.number().int().nullable() }),
    )
    .refine((chats) => Object.keys(chats).length <= 500, 'Too many chats')
    .optional(),
  focus: z
    .object({
      focus: z.boolean(),
      focusUntil: z.number().int().nullable(),
      people: z.array(z.string().max(64)).max(200),
      quiet: z.boolean(),
      days: z.array(z.number().int().min(0).max(6)).max(7),
      from: clock,
      to: clock,
      quietLetsPeople: z.boolean(),
    })
    .optional(),
});
const subscriptionSchema = z.object({
  endpoint: z.string().max(1000),
  keys: z.object({
    p256dh: keyOf(65).refine((value) => Buffer.from(value, 'base64url')[0] === 4, 'Invalid key'),
    auth: keyOf(16),
  }),
  rules: rulesSchema.default({}),
});

/** What the phone shows. `scope` ("conversation:<id>"): the chat a tap opens. */
export type PushMessage = {
  title: string;
  body: string;
  tag: string;
  scope?: string;
  requireInteraction?: boolean;
  renotify?: boolean;
};
type Stored = { endpoint: string; p256dh: string; auth: string; rules: string };

export function registerPush(
  app: FastifyInstance,
  options: {
    database: NexusDatabase;
    user: (request: FastifyRequest) => string;
    /** The sign-in this request came with: signing out (or removing the device) ends its pushes. */
    sessionHash: (request: FastifyRequest) => string;
    rateKey: (request: FastifyRequest) => string;
    /** Who's sending (RFC 8292 "sub"): the server's public address. */
    subject: string;
    /** Tests: a stand-in push service. */
    endpointAllowed?: (endpoint: string) => boolean;
    fetchImpl?: typeof fetch;
    /** 0.74.0: Orbit's Android app, through Firebase (server/fcm.ts); without it, its phones get no pushes. */
    firebase?: FcmSender;
  },
) {
  const { database } = options;
  const allowed = options.endpointAllowed ?? knownPushService;
  const send = options.fetchImpl ?? fetch;
  let keys: VapidKeys | null = null;
  const serverKeys = () => (keys ??= vapidKeys(database));
  // Apple's push service turns away a sender address that is neither https nor mailto (a server on plain http).
  if (!/^(https|mailto):/.test(options.subject))
    app.log.warn('Phone notifications on iPhones need an https public address (NEXUS_PUBLIC_ORIGIN)');
  const signatures = new Map<string, { header: string; until: number }>();
  const signed = (endpoint: string, now: number) => {
    const origin = new URL(endpoint).origin;
    const kept = signatures.get(origin);
    if (kept && kept.until > now) return kept.header;
    if (signatures.size > 1000) signatures.clear();
    const header = vapidAuthorization(endpoint, serverKeys(), options.subject, now);
    signatures.set(origin, { header, until: now + SIGNATURE_REUSE_MS });
    return header;
  };
  let running = 0;
  const waiting: Array<() => void> = [];
  const inTurn = async (job: () => Promise<void>) => {
    if (running < IN_FLIGHT) running++;
    // A finished push hands its place straight to the next one.
    else if (waiting.length < MAX_WAITING) await new Promise<void>((go) => waiting.push(go));
    else throw new Error('Too many push notifications waiting');
    try {
      await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
  const fail = (statusCode: number, message: string): never => {
    throw Object.assign(new Error(message), { statusCode });
  };
  const upsert = database.sqlite.prepare(
    `INSERT INTO push_subscriptions (endpoint, user_id, session_hash, p256dh, auth, rules, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint, user_id) DO UPDATE SET session_hash=excluded.session_hash, p256dh=excluded.p256dh,
       auth=excluded.auth, rules=excluded.rules`,
  );
  const trim = database.sqlite.prepare(
    `DELETE FROM push_subscriptions WHERE user_id=? AND endpoint NOT IN
       (SELECT endpoint FROM push_subscriptions WHERE user_id=? ORDER BY created_at DESC LIMIT ${MAX_DEVICES_PER_ACCOUNT})`,
  );
  const claim = database.sqlite.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id<>?');
  const forget = database.sqlite.prepare('DELETE FROM push_subscriptions WHERE endpoint=?');
  const ofUser = database.sqlite.prepare(
    'SELECT endpoint, p256dh, auth, rules FROM push_subscriptions WHERE user_id=?',
  );
  const limit = { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: options.rateKey } } };

  app.get('/api/push/key', limit, async (request) => {
    options.user(request);
    return { key: serverKeys().publicKey.toString('base64url') };
  });
  // Also how the app keeps the device's own notification choices (`rules`) current here.
  app.put('/api/push/subscription', limit, async (request) => {
    const userId = options.user(request);
    const parsed = subscriptionSchema.safeParse(request.body);
    if (!parsed.success) fail(400, 'Invalid push subscription');
    const { endpoint, keys: deviceKeys, rules } = parsed.data!;
    // 0.74.0: the Android app's address is its Firebase token ("fcm:…"), taken when this server has Firebase.
    const supported = FCM_ENDPOINT.test(endpoint) ? !!options.firebase : allowed(endpoint);
    if (!supported) fail(400, "This browser's push service isn't supported");
    // One account per browser: someone signing in on a shared one stops the last person's pushes coming there.
    claim.run(endpoint, userId);
    upsert.run(
      endpoint,
      userId,
      options.sessionHash(request),
      deviceKeys.p256dh,
      deviceKeys.auth,
      JSON.stringify(rules),
      Date.now(),
    );
    trim.run(userId, userId);
    return { ok: true };
  });
  app.delete('/api/push/subscription', limit, async (request) => {
    options.user(request); // signed in
    const endpoint = z.object({ endpoint: z.string().max(1000) }).safeParse(request.body);
    if (!endpoint.success) fail(400, 'Invalid push subscription');
    // 0.77.0: the device's account in use has notifications off, so the device stops getting anyone's (an account
    // switched away from on the phone, or the last person on a shared browser) — knowing the address is having it.
    forget.run(endpoint.data!.endpoint);
    return { ok: true };
  });

  const lastSent = new Map<string, number>();
  const tooSoon = (endpoint: string, tag: string, now: number) => {
    const key = `${endpoint}\n${tag}`;
    if (now - (lastSent.get(key) ?? 0) < SAME_CHAT_GAP_MS) return true;
    if (lastSent.size >= 5000)
      for (const [kept, at] of lastSent) if (now - at >= SAME_CHAT_GAP_MS) lastSent.delete(kept);
    lastSent.set(key, now);
    return false;
  };
  const deliver = async (
    device: Stored,
    message: PushMessage,
    delivery: { ttl: number; urgency: 'normal' | 'high' },
  ) => {
    const now = Date.now();
    const body = encryptPushPayload(
      { p256dh: Buffer.from(device.p256dh, 'base64url'), auth: Buffer.from(device.auth, 'base64url') },
      Buffer.from(JSON.stringify(message)),
    );
    // A newer push about the same chat replaces one the phone hasn't picked up yet.
    const topic = createHash('sha256').update(message.tag).digest('base64url').slice(0, 32);
    if (device.endpoint.startsWith('fcm:')) {
      const result = options.firebase
        ? await options.firebase(device.endpoint.slice(4), body, { ...delivery, topic })
        : 'failed';
      if (result === 'gone') forget.run(device.endpoint);
      else if (result === 'failed') app.log.warn('Firebase refused a notification');
      return;
    }
    const response = await send(device.endpoint, {
      method: 'POST',
      headers: {
        TTL: String(delivery.ttl),
        Urgency: delivery.urgency,
        Topic: topic,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        Authorization: signed(device.endpoint, now),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    // The browser dropped the subscription (signed out of the browser, cleared site data, uninstalled the app).
    if (response.status === 404 || response.status === 410) forget.run(device.endpoint);
    else if (!response.ok) app.log.warn({ status: response.status }, 'A push service refused a notification');
  };

  return {
    /**
     * Sends `message` to every device this account gets pushes on. `about`: the message or call it's about, checked
     * against each device's own choices (a chat set to mentions only, focus mode, quiet hours); a missed call leaves it
     * out. A chat's messages are spaced out per device; a ringing call (`requireInteraction`) never is.
     */
    notify(
      userId: string,
      message: PushMessage,
      delivery: {
        ttl: number;
        urgency: 'normal' | 'high';
        about?: { scope: string; authorId: string; mentioned: boolean };
      },
    ) {
      const now = Date.now();
      for (const device of ofUser.all(userId) as Stored[]) {
        if (delivery.about) {
          let rules: PushRules = {};
          try {
            rules = JSON.parse(device.rules) as PushRules;
          } catch {
            // Saved by this server after checking it: never expected; send as if there were no choices.
          }
          if (!notifyAllowed(rules, delivery.about, now)) continue;
          if (!message.requireInteraction && tooSoon(device.endpoint, message.tag, now)) continue;
        }
        void inTurn(() => deliver(device, message, delivery)).catch((error: unknown) =>
          app.log.warn({ err: error }, 'Could not send a push notification'),
        );
      }
    },
  };
}
