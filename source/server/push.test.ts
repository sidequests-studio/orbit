// 0.72 (Day 2 item 8, step 4): phone notifications (Web Push). The encryption matches RFC 8291's own example to the
// byte, the server's signature (VAPID) checks out, it only sends to the push services browsers use, and a new message
// or a call reaches the phone of someone not using Orbit — by the app's own rules — and nobody else.
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  verify,
  type ECDH,
} from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import { createNexusServer } from './index';
import { firebaseFromFile, firebaseSender, type FcmSender } from './fcm';
import { encryptPushPayload, knownPushService, vapidAuthorization } from './push';
import { clockIn, notifyAllowed, quietAt } from '../shared/notifyRules';

const b = (value: string) => Buffer.from(value, 'base64url');

test('RFC 8291: the example message encrypts to the same bytes', () => {
  // RFC 8291 section 5 and Appendix A.
  const body = encryptPushPayload(
    {
      p256dh: b('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'),
      auth: b('BTBZMqHH6r4Tts7J_aSIgg'),
    },
    b('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24'),
    { salt: b('DGv6ra1nlYgDCS1FRnbzlw'), privateKey: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw') },
  );
  const header = b(
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  );
  const ciphertext = b('8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ');
  expect(header).toHaveLength(86);
  expect(body.equals(Buffer.concat([header, ciphertext]))).toBe(true);
});

test('VAPID: a signed token for the push service, with the public key', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), b(jwk.x!), b(jwk.y!)]);
  const now = Date.UTC(2026, 11, 6, 12);
  const header = vapidAuthorization(
    'https://fcm.googleapis.com/fcm/send/abc',
    { privateKey, publicKey: raw },
    'https://orbit.example',
    now,
  );
  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)!;
  expect(match).not.toBeNull();
  const [, head, claims, signature, key] = match;
  expect(JSON.parse(b(head).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
  expect(JSON.parse(b(claims).toString())).toEqual({
    aud: 'https://fcm.googleapis.com',
    exp: now / 1000 + 12 * 3600,
    sub: 'https://orbit.example',
  });
  expect(b(key).equals(raw)).toBe(true);
  expect(
    verify(
      'sha256',
      Buffer.from(`${head}.${claims}`),
      { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' },
      b(signature),
    ),
  ).toBe(true);
});

test('only the push services browsers use', () => {
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc',
    'https://web.push.apple.com/abc',
  ])
    expect(knownPushService(endpoint)).toBe(true);
  for (const endpoint of [
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com:8443/fcm/send/abc',
    'https://fcm.googleapis.com.example.com/abc',
    'https://evilfcm.googleapis.com/abc',
    'https://storage.fcm.googleapis.com/abc',
    'https://127.0.0.1/abc',
    'https://user:pass@fcm.googleapis.com/abc',
    'not a url',
  ])
    expect(knownPushService(endpoint)).toBe(false);
});

test("the device's own choices: a chat's level, focus mode, quiet hours in its own time zone", () => {
  const message = { scope: 'conversation:c1', authorId: 'anna', mentioned: false };
  const now = Date.UTC(2026, 11, 6, 22, 30); // Sunday 22:30 UTC = Monday 01:30 in Amman (UTC+3)
  expect(notifyAllowed({}, message, now)).toBe(true);
  expect(notifyAllowed({ chats: { 'conversation:c1': { level: 'none', until: null } } }, message, now)).toBe(
    false,
  );
  expect(
    notifyAllowed({ chats: { 'conversation:c1': { level: 'none', until: now - 1 } } }, message, now),
  ).toBe(true);
  const mentionsOnly = { chats: { 'conversation:c1': { level: 'mentions' as const, until: null } } };
  expect(notifyAllowed(mentionsOnly, message, now)).toBe(false);
  expect(notifyAllowed(mentionsOnly, { ...message, mentioned: true }, now)).toBe(true);
  const focus = {
    focus: true,
    focusUntil: null,
    people: ['ben'],
    quiet: false,
    days: [0, 1, 2, 3, 4, 5, 6],
    from: '22:00',
    to: '07:00',
    quietLetsPeople: true,
  };
  expect(notifyAllowed({ focus }, message, now)).toBe(false);
  expect(notifyAllowed({ focus }, { ...message, authorId: 'ben' }, now)).toBe(true);
  const quiet = { ...focus, focus: false, quiet: true, days: [0] }; // Sunday nights
  expect(clockIn('Asia/Amman', now)).toEqual({ day: 1, minute: 90 });
  // Monday 01:30 belongs to Sunday night's quiet hours.
  expect(quietAt(quiet, 1, 90)).toBe(true);
  expect(notifyAllowed({ timeZone: 'Asia/Amman', focus: quiet }, message, now)).toBe(false);
  // In London it's Sunday 22:30: also quiet (Sunday's night).
  expect(notifyAllowed({ timeZone: 'Europe/London', focus: quiet }, message, now)).toBe(false);
  // Tokyo: Monday 07:30 — over.
  expect(notifyAllowed({ timeZone: 'Asia/Tokyo', focus: quiet }, message, now)).toBe(true);
});

/** The phone's side of RFC 8291: what a browser does with a push. */
function decrypt(body: Buffer, device: ECDH, auth: Buffer) {
  const salt = body.subarray(0, 16);
  const keyLength = body[20];
  const serverPublic = body.subarray(21, 21 + keyLength);
  const sealed = body.subarray(21 + keyLength);
  const secret = device.computeSecret(serverPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), device.getPublicKey(), serverPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', secret, auth, info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  expect(plain.at(-1)).toBe(2);
  return JSON.parse(plain.subarray(0, -1).toString()) as Record<string, unknown>;
}

async function pushKit(options: { callInviteTtlMs?: number; pushFirebase?: FcmSender } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-push-'));
  const sent: { endpoint: string; headers: Record<string, string>; body: Buffer }[] = [];
  let answer = 201;
  const server = await createNexusServer({
    dataDir,
    port: 0,
    ...options,
    pushEndpointAllowed: (endpoint) => endpoint.startsWith('https://push.test/'),
    pushFetch: async (input, init) => {
      sent.push({
        endpoint: String(input),
        headers: init?.headers as Record<string, string>,
        body: Buffer.from(init?.body as Uint8Array),
      });
      return new Response(null, { status: answer });
    },
  });
  const address = await server.start();
  const sockets: Socket[] = [];
  const request = async (method: string, url: string, cookie?: string, payload?: object) => {
    const response = await server.app.inject({
      method: method as 'GET',
      url,
      headers: cookie ? { cookie } : {},
      payload,
    });
    return {
      status: response.statusCode,
      body: (response.body ? response.json() : null) as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  const register = async (username: string) => {
    const result = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(result.status).toBe(200);
    return { id: result.body.user.id as string, cookie: result.cookie! };
  };
  const chat = async (cookie: string, userIds: string[]) => {
    const result = await request('POST', '/api/conversations', cookie, { userIds });
    expect(result.status).toBe(200);
    return result.body.id as string;
  };
  const say = async (cookie: string, conversationId: string) => {
    const sent = await request('POST', `/api/messages/conversation/${conversationId}`, cookie, {
      body: 'hello',
      clientNonce: randomUUID(),
    });
    expect(sent.body).toMatchObject({ id: expect.any(String) });
  };
  const device = (name: string) => {
    const keys = createECDH('prime256v1');
    keys.generateKeys();
    const auth = randomBytes(16);
    return {
      endpoint: `https://push.test/${name}`,
      keys,
      auth,
      subscription: (rules: object = {}) => ({
        endpoint: `https://push.test/${name}`,
        keys: { p256dh: keys.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
        rules,
      }),
    };
  };
  const socketOf = (cookie: string) =>
    new Promise<Socket>((resolveSocket, reject) => {
      const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
      sockets.push(socket);
      socket.once('connect', () => resolveSocket(socket));
      socket.once('connect_error', reject);
    });
  return {
    server,
    sent,
    request,
    register,
    chat,
    say,
    device,
    socketOf,
    answer: (status: number) => (answer = status),
    /** Pushes are sent in the background: a moment for one that shouldn't come to show up anyway. */
    settle: () => new Promise((resolveWait) => setTimeout(resolveWait, 150)),
    close: async () => {
      for (const socket of sockets) socket.disconnect();
      await server.stop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test('a new message reaches the phone of someone not using Orbit, by the app’s rules, and nobody else', async () => {
  const kit = await pushKit();
  try {
    const [anna, ben, cat] = await Promise.all(['pushanna', 'pushben', 'pushcat'].map(kit.register));
    const phone = kit.device('ben-phone');
    expect((await kit.request('GET', '/api/push/key')).status).toBe(401);
    const key = await kit.request('GET', '/api/push/key', ben.cookie);
    expect(b(key.body.key)).toHaveLength(65);
    // Refused: another address than a push service's, a broken key, no sign-in.
    expect(
      (
        await kit.request('PUT', '/api/push/subscription', ben.cookie, {
          ...phone.subscription(),
          endpoint: 'https://example.com/push',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await kit.request('PUT', '/api/push/subscription', ben.cookie, {
          ...phone.subscription(),
          keys: { p256dh: 'AAAA', auth: phone.auth.toString('base64url') },
        })
      ).status,
    ).toBe(400);
    expect((await kit.request('PUT', '/api/push/subscription', undefined, phone.subscription())).status).toBe(
      401,
    );
    expect(
      (await kit.request('PUT', '/api/push/subscription', ben.cookie, phone.subscription())).status,
    ).toBe(200);

    // Ben isn't using Orbit: his phone gets it — encrypted for it, saying who and never what.
    const direct = await kit.chat(anna.cookie, [ben.id]);
    await kit.say(anna.cookie, direct);
    await vi.waitFor(() => expect(kit.sent).toHaveLength(1));
    const [first] = kit.sent;
    expect(first.endpoint).toBe(phone.endpoint);
    expect(first.headers).toMatchObject({ TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm' });
    expect(first.headers.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
    expect(first.body.includes(Buffer.from('hello'))).toBe(false);
    expect(decrypt(first.body, phone.keys, phone.auth)).toEqual({
      title: 'pushanna',
      body: 'Sent you a message',
      tag: `orbit-chat-conversation-${direct}`,
      scope: `conversation:${direct}`,
      renotify: true,
    });

    // Ben has Orbit open in front: nothing to the phone. Its tab in the background: the phone again.
    const group = await kit.chat(anna.cookie, [ben.id, cat.id]);
    const benOnPc = await kit.socketOf(ben.cookie);
    await kit.say(anna.cookie, group);
    await kit.settle();
    expect(kit.sent).toHaveLength(1);
    benOnPc.emit('presence:hidden', { hidden: true });
    await kit.settle();
    const group2 = await kit.chat(anna.cookie, [ben.id, cat.id]);
    await kit.say(anna.cookie, group2);
    await vi.waitFor(() => expect(kit.sent).toHaveLength(2));
    // Away (the PC idle) counts as not here too.
    benOnPc.emit('presence:hidden', { hidden: false });
    benOnPc.emit('presence:away', { away: true });
    await kit.settle();
    const group3 = await kit.chat(anna.cookie, [ben.id, cat.id]);
    await kit.say(anna.cookie, group3);
    await vi.waitFor(() => expect(kit.sent).toHaveLength(3));
    benOnPc.disconnect();
    await kit.settle();

    // A chat he muted, a chat set to nothing on that phone, Do not disturb: nothing. His own messages: nothing.
    const muted = await kit.chat(anna.cookie, [ben.id, cat.id]);
    expect(
      (await kit.request('PATCH', `/api/conversations/${muted}`, ben.cookie, { muted: true })).status,
    ).toBe(200);
    await kit.say(anna.cookie, muted);
    const quiet = await kit.chat(anna.cookie, [ben.id, cat.id]);
    expect(
      (
        await kit.request(
          'PUT',
          '/api/push/subscription',
          ben.cookie,
          phone.subscription({ chats: { [`conversation:${quiet}`]: { level: 'none', until: null } } }),
        )
      ).status,
    ).toBe(200);
    await kit.say(anna.cookie, quiet);
    await kit.say(ben.cookie, group);
    expect((await kit.request('PATCH', '/api/me', ben.cookie, { status: 'dnd' })).status).toBe(200);
    await kit.say(anna.cookie, group2);
    await kit.settle();
    expect(kit.sent).toHaveLength(3);
    expect((await kit.request('PATCH', '/api/me', ben.cookie, { status: 'online' })).status).toBe(200);

    // The push service says the subscription is gone: it's forgotten.
    kit.answer(410);
    const gone = await kit.chat(anna.cookie, [ben.id, cat.id]);
    await kit.say(anna.cookie, gone);
    await vi.waitFor(() => expect(kit.sent).toHaveLength(4));
    await kit.settle();
    kit.answer(201);
    const after = await kit.chat(anna.cookie, [ben.id, cat.id]);
    await kit.say(anna.cookie, after);
    await kit.settle();
    expect(kit.sent).toHaveLength(4);

    // Signing out ends that device's pushes; switching them off too.
    expect(
      (await kit.request('PUT', '/api/push/subscription', ben.cookie, phone.subscription())).status,
    ).toBe(200);
    expect((await kit.request('POST', '/api/auth/logout', ben.cookie)).status).toBeLessThan(300);
    const later = await kit.chat(anna.cookie, [ben.id, cat.id]);
    await kit.say(anna.cookie, later);
    expect(
      (await kit.request('PUT', '/api/push/subscription', cat.cookie, kit.device('cat').subscription()))
        .status,
    ).toBe(200);
    expect(
      (
        await kit.request('DELETE', '/api/push/subscription', cat.cookie, {
          endpoint: 'https://push.test/cat',
        })
      ).status,
    ).toBe(200);
    await kit.say(anna.cookie, group3);
    await kit.settle();
    expect(kit.sent).toHaveLength(4);
  } finally {
    await kit.close();
  }
});

test('a shared browser gets pushes only for the account signed in there last', async () => {
  const kit = await pushKit();
  try {
    const [anna, ben, cat] = await Promise.all(['shareanna', 'shareben', 'sharecat'].map(kit.register));
    const browser = kit.device('shared');
    expect(
      (await kit.request('PUT', '/api/push/subscription', ben.cookie, browser.subscription())).status,
    ).toBe(200);
    expect(
      (await kit.request('PUT', '/api/push/subscription', cat.cookie, browser.subscription())).status,
    ).toBe(200);
    await kit.say(anna.cookie, await kit.chat(anna.cookie, [ben.id]));
    await kit.settle();
    expect(kit.sent).toHaveLength(0);
    const withCat = await kit.chat(anna.cookie, [cat.id]);
    await kit.say(anna.cookie, withCat);
    await vi.waitFor(() => expect(kit.sent).toHaveLength(1));
    expect(decrypt(kit.sent[0].body, browser.keys, browser.auth)).toMatchObject({ title: 'shareanna' });
    // 0.77.0: Ben switches back here with notifications off — the device stops getting Cat's too.
    expect(
      (
        await kit.request('DELETE', '/api/push/subscription', ben.cookie, {
          endpoint: browser.subscription().endpoint,
        })
      ).status,
    ).toBe(200);
    await kit.say(anna.cookie, withCat);
    await kit.settle();
    expect(kit.sent).toHaveLength(1);
  } finally {
    await kit.close();
  }
});

test('a call rings a phone with Orbit closed, then says it was missed', async () => {
  const kit = await pushKit({ callInviteTtlMs: 400 });
  try {
    const [anna, ben] = await Promise.all(['callanna', 'callben'].map(kit.register));
    const phone = kit.device('ben-call');
    expect(
      (await kit.request('PUT', '/api/push/subscription', ben.cookie, phone.subscription())).status,
    ).toBe(200);
    const direct = await kit.chat(anna.cookie, [ben.id]);
    const annaSocket = await kit.socketOf(anna.cookie);
    expect(await annaSocket.emitWithAck('call:join', { type: 'conversation', id: direct })).toMatchObject({
      peers: expect.any(Array),
    });
    expect(
      await annaSocket.emitWithAck('call:invite', { conversationId: direct, video: false }),
    ).toMatchObject({
      ok: true,
    });
    await vi.waitFor(() => expect(kit.sent).toHaveLength(1));
    expect(kit.sent[0].headers).toMatchObject({ TTL: '1', Urgency: 'high' });
    expect(decrypt(kit.sent[0].body, phone.keys, phone.auth)).toEqual({
      title: 'callanna is calling you',
      body: 'Incoming voice call — tap to open Orbit',
      tag: 'orbit-call',
      scope: `conversation:${direct}`,
      requireInteraction: true,
      renotify: true,
    });
    // Nobody answered: "Missed call" takes its place.
    await vi.waitFor(() => expect(kit.sent).toHaveLength(2), { timeout: 3000 });
    expect(decrypt(kit.sent[1].body, phone.keys, phone.auth)).toEqual({
      title: 'Missed call from callanna',
      body: 'Missed voice call',
      tag: 'orbit-call',
      scope: `conversation:${direct}`,
    });
  } finally {
    await kit.close();
  }
});

// 0.74.0: Orbit's Android app gets its pushes through Firebase (server/fcm.ts) — the same sealed push a browser gets.
test('the Android app: a push through Firebase, sealed for the phone, and a removed app is forgotten', async () => {
  const delivered: {
    token: string;
    sealed: Buffer;
    delivery: { ttl: number; urgency: string; topic: string };
  }[] = [];
  let result: 'sent' | 'gone' = 'sent';
  const kit = await pushKit({
    pushFirebase: async (token, sealed, delivery) => {
      delivered.push({ token, sealed, delivery });
      return result;
    },
  });
  try {
    const [anna, ben, cat] = await Promise.all(['fcmanna', 'fcmben', 'fcmcat'].map(kit.register));
    const phone = kit.device('ben-android');
    const token = `dK3x:APA91b${'x'.repeat(60)}`;
    const subscription = { ...phone.subscription(), endpoint: `fcm:${token}` };
    expect(
      (
        await kit.request('PUT', '/api/push/subscription', ben.cookie, {
          ...subscription,
          endpoint: 'fcm:bad token',
        })
      ).status,
    ).toBe(400);
    expect((await kit.request('PUT', '/api/push/subscription', ben.cookie, subscription)).status).toBe(200);

    const direct = await kit.chat(anna.cookie, [ben.id]);
    await kit.say(anna.cookie, direct);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));
    expect(kit.sent).toHaveLength(0);
    expect(delivered[0].token).toBe(token);
    expect(delivered[0].delivery).toMatchObject({
      ttl: 86400,
      urgency: 'high',
      topic: expect.stringMatching(/^[\w-]{32}$/),
    });
    expect(delivered[0].sealed.includes(Buffer.from('hello'))).toBe(false);
    expect(decrypt(delivered[0].sealed, phone.keys, phone.auth)).toMatchObject({
      title: 'fcmanna',
      tag: `orbit-chat-conversation-${direct}`,
      scope: `conversation:${direct}`,
    });

    // The app was uninstalled: Firebase says so, and the phone gets nothing more.
    result = 'gone';
    const group = await kit.chat(anna.cookie, [ben.id, cat.id]);
    await kit.say(anna.cookie, group);
    await vi.waitFor(() => expect(delivered).toHaveLength(2));
    const other = await kit.chat(anna.cookie, [ben.id, cat.id]);
    await kit.say(anna.cookie, other);
    await kit.settle();
    expect(delivered).toHaveLength(2);
  } finally {
    await kit.close();
  }
});

test('the Android app: without Firebase on the server, its address is refused', async () => {
  const kit = await pushKit();
  try {
    const ben = await kit.register('nofcmben');
    const subscription = { ...kit.device('ben-android').subscription(), endpoint: `fcm:${'y'.repeat(80)}` };
    expect((await kit.request('PUT', '/api/push/subscription', ben.cookie, subscription)).status).toBe(400);
  } finally {
    await kit.close();
  }
});

test('Firebase: signs in with the service account once, sends the sealed push, and tells a removed app', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const account = {
    type: 'service_account',
    project_id: 'orbit-test',
    client_email: 'firebase-adminsdk@orbit-test.iam.gserviceaccount.com',
    private_key: privateKey,
    token_uri: 'https://oauth2.googleapis.com/token',
  };
  const calls: { url: string; init: RequestInit }[] = [];
  let answer: Response = new Response('{}', { status: 200 });
  const send = firebaseSender(JSON.stringify(account), async (input, init) => {
    calls.push({ url: String(input), init: init! });
    if (String(input).startsWith('https://oauth2.googleapis.com/'))
      return Response.json({ access_token: 'access-1', expires_in: 3600 });
    return answer;
  });
  const sealed = randomBytes(120);
  expect(await send('token-1', sealed, { ttl: 60, urgency: 'high', topic: 'topic-1' })).toBe('sent');
  expect(await send('token-2', sealed, { ttl: 60, urgency: 'normal', topic: 'topic-2' })).toBe('sent');
  // One sign-in, a signed token from the service account, for messaging only.
  const signIns = calls.filter((call) => call.url === account.token_uri);
  expect(signIns).toHaveLength(1);
  const assertion = new URLSearchParams(String(signIns[0].init.body)).get('assertion')!;
  const [header, claims, signature] = assertion.split('.');
  expect(
    verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), createPublicKey(publicKey), b(signature)),
  ).toBe(true);
  expect(JSON.parse(b(claims).toString())).toMatchObject({
    iss: account.client_email,
    aud: account.token_uri,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
  });
  const [first, second] = calls.filter((call) => call.url.includes('fcm.googleapis.com'));
  expect(first.url).toBe('https://fcm.googleapis.com/v1/projects/orbit-test/messages:send');
  expect((first.init.headers as Record<string, string>).Authorization).toBe('Bearer access-1');
  expect(JSON.parse(String(first.init.body))).toEqual({
    message: {
      token: 'token-1',
      data: { p: sealed.toString('base64url') },
      android: { priority: 'HIGH', ttl: '60s', collapse_key: 'topic-1' },
    },
  });
  expect(JSON.parse(String(second.init.body)).message.android.priority).toBe('NORMAL');

  answer = new Response('{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}', { status: 400 });
  expect(await send('token-1', sealed, { ttl: 60, urgency: 'high', topic: 't' })).toBe('gone');
  answer = new Response('', { status: 404 });
  expect(await send('token-1', sealed, { ttl: 60, urgency: 'high', topic: 't' })).toBe('gone');
  answer = new Response('', { status: 503 });
  expect(await send('token-1', sealed, { ttl: 60, urgency: 'high', topic: 't' })).toBe('failed');

  // A file that would send the signed sign-in elsewhere is refused.
  expect(() =>
    firebaseSender(JSON.stringify({ ...account, token_uri: 'https://evil.example/token' })),
  ).toThrow();
});

test('Firebase: a damaged service account file never reaches the log', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-fcm-'));
  try {
    const file = join(dir, 'firebase.json');
    writeFileSync(
      file,
      '{"private_key": "-----BEGIN PRIVATE KEY-----\\nSECRETSECRET\\n-----END PRIVATE KEY-----", ',
    );
    const logged: unknown[] = [];
    const log = { error: (...args: unknown[]) => logged.push(args) } as unknown as Parameters<
      typeof firebaseFromFile
    >[1];
    expect(firebaseFromFile(file, log)).toBeUndefined();
    expect(JSON.stringify(logged)).not.toContain('SECRET');
    expect(JSON.stringify(logged)).toContain('not JSON');
    expect(firebaseFromFile(undefined, log)).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
