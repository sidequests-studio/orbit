// @vitest-environment node
// 0.68.1 (Day 2): files in end-to-end encrypted chats, on the app side, against a small fake host that keeps only what
// the real one keeps (sealed bytes under random names, envelopes).
import { resolveObjectURL } from 'node:buffer';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import * as E from '../shared/e2ee';
import type { Attachment, E2eeChatState, Message } from '../shared/types';
import {
  callKeys,
  editMessage,
  filesFor,
  forgetE2eeKeys,
  isSealedUpload,
  mustSeal,
  mustSealFiles,
  openResponse,
  prepareCall,
  sendTo,
  startE2ee,
  useE2ee,
} from './e2ee';
import { forwardFiles, openFailure, openSealedFile, sealSavedMedia, uploadAttachment } from './e2eeFiles';

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return { ...actual, uploadFile: (form: FormData) => fakeUpload(form) };
});

const AMY = '00000000-0000-4000-8000-0000000000a1';
const BOB = '00000000-0000-4000-8000-0000000000b2';
const CHAT = '00000000-0000-4000-8000-0000000000c3';
const CHANNEL = '00000000-0000-4000-8000-0000000000d4';

/** What the host stores. */
const host = {
  accounts: new Map<string, { keys: E.PublicAccountKeys; backup: E.KeyBackup | null }>(),
  epochs: [] as number[],
  wrapped: new Map<string, E.WrappedChatKey>(),
  uploads: new Map<string, { name: string; mime: string; bytes: Uint8Array<ArrayBuffer> }>(),
  posts: [] as { path: string; body: Record<string, unknown> }[],
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
async function fakeUpload(form: FormData) {
  const file = form.get('file') as File;
  const id = crypto.randomUUID();
  host.uploads.set(id, { name: file.name, mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) });
  return { id };
}
const attachmentOf = (id: string): Attachment => {
  const upload = host.uploads.get(id)!;
  return {
    id,
    name: upload.name,
    mime: upload.mime,
    size: upload.bytes.length,
    url: `/api/attachments/${id}`,
  };
};
const messageOf = (id: string, authorId: string, body: Record<string, unknown>) => ({
  id,
  scopeType: 'conversation',
  scopeId: CHAT,
  author: { id: authorId },
  body: E.E2EE_PLACEHOLDER,
  mentions: [],
  clientNonce: body.clientNonce as string,
  e2ee: body.e2ee as string,
  attachments: ((body.attachmentIds as string[] | undefined) ?? []).map(attachmentOf),
});
function chatState(userId: string): E2eeChatState {
  const mine: E2eeChatState['mine'] = {};
  for (const epoch of host.epochs) {
    const found = host.wrapped.get(`${epoch}|${userId}`);
    if (found) mine[epoch] = found;
  }
  return {
    latest: host.epochs.at(-1) ?? 0,
    stale: false,
    epochs: host.epochs.map((epoch) => ({ epoch, members: [AMY, BOB], createdBy: AMY, createdAt: 0 })),
    mine,
    members: Object.fromEntries([AMY, BOB].map((id) => [id, host.accounts.get(id)?.keys ?? null])),
    missing: [],
  };
}
async function fakeHost(input: RequestInfo | URL, init: RequestInit = {}) {
  if (String(input).startsWith('blob:')) return new Response(resolveObjectURL(String(input)) as Blob);
  const url = new URL(String(input), 'http://orbit.test');
  const method = init.method ?? 'GET';
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  const path = url.pathname;
  if (path === '/api/e2ee/me' && method === 'GET') {
    const mine = host.accounts.get(AMY);
    return json({ keys: mine?.keys ?? null, backup: mine?.backup ?? null });
  }
  if (path === '/api/e2ee/me' && method === 'PUT') {
    host.accounts.set(AMY, { keys: body.keys, backup: body.backup });
    return json({ ok: true });
  }
  if (path === '/api/e2ee/devices') return json([]);
  if (path === '/api/e2ee/users') {
    const ids = (url.searchParams.get('ids') ?? '').split(',');
    return json(Object.fromEntries(ids.map((id) => [id, host.accounts.get(id)?.keys ?? null])));
  }
  if (path === `/api/e2ee/chats/${CHAT}`) return json(chatState(AMY));
  if (path === `/api/e2ee/chats/${CHAT}/epochs`) {
    host.epochs.push(body.epoch);
    for (const [userId, wrapped] of Object.entries(body.keys))
      host.wrapped.set(`${body.epoch}|${userId}`, wrapped as E.WrappedChatKey);
    return json({ ok: true });
  }
  if (path === '/api/media-library')
    return json([
      {
        id: 'lib-1',
        name: 'cat.gif',
        mime: 'image/gif',
        size: 3,
        kind: 'gif',
        url: '/api/attachments/lib-file',
      },
    ]);
  if (path === '/api/attachments/lib-file') return new Response(new Uint8Array([71, 73, 70]));
  if (path.startsWith('/api/attachments/')) {
    const upload = host.uploads.get(path.slice('/api/attachments/'.length));
    return upload ? new Response(upload.bytes) : json({ error: 'File not found' }, 404);
  }
  if (path.startsWith('/api/messages/')) {
    host.posts.push({ path: `${method} ${path}`, body });
    return json(messageOf(crypto.randomUUID(), AMY, body));
  }
  return json({ error: `not in the fake host: ${method} ${path}` }, 404);
}

let bob: E.AccountKeys;
beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn(fakeHost));
  bob = await E.generateAccountKeys();
  host.accounts.set(BOB, { keys: await E.publicAccountKeys(BOB, bob), backup: null });
  // A 0.68.3 host: files and calls in encrypted chats are sealed too.
  await startE2ee(AMY, true, () => {}, true, true);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

/** Bob, on his own device, with only what the host has and his keys. */
async function asBob(envelope: string) {
  const header = E.readEnvelope(envelope)!;
  const chatKey = await E.unwrapChatKey(
    host.wrapped.get(`${header.k}|${BOB}`)!,
    { chatId: CHAT, epoch: header.k },
    { userId: BOB, keys: bob },
    host.accounts.get(AMY)!.keys.sign,
  );
  return { chatKey, content: await E.openMessage(header, chatKey, host.accounts.get(AMY)!.keys.sign) };
}
const blobText = async (url: string) => (resolveObjectURL(url) as Blob).text();
const words = 'a picture of the spare key under the third flowerpot';
let sent: Message;

test('a file for an encrypted chat is sealed before it leaves, and the message carries its key', async () => {
  expect(mustSealFiles('conversation')).toBe(true);
  expect(mustSealFiles('channel')).toBe(false);
  const { id, sealed } = await uploadAttachment('conversation', new Blob([words]), 'flowerpot.png', {
    mime: 'image/png',
  });
  // The host got unreadable bytes under a random name.
  const stored = host.uploads.get(id)!;
  expect(stored.name).toMatch(E.SEALED_TAG);
  expect(stored.name).toBe(sealed!.tag);
  expect(stored.mime).toBe(E.SEALED_MIME);
  expect(Buffer.from(stored.bytes).includes(Buffer.from('flowerpot'))).toBe(false);
  expect(isSealedUpload(id)).toBe(true);

  sent = await sendTo<Message>(
    { type: 'conversation', id: CHAT },
    { body: 'look', clientNonce: crypto.randomUUID(), attachmentIds: [id] },
  );
  // The app shows the real name; the host never had it.
  expect(sent.attachments).toEqual([
    expect.objectContaining({ id, name: 'flowerpot.png', mime: 'image/png', size: words.length }),
  ]);
  expect(JSON.stringify(host.posts.at(-1))).not.toContain('flowerpot');
  await vi.waitFor(() => expect(isSealedUpload(id)).toBe(false));

  // Bob opens the message and then the file with nothing but his keys.
  const { content } = await asBob(String(host.posts.at(-1)!.body.e2ee));
  const [meta] = E.readSealedFiles(content.files);
  expect(meta).toMatchObject({ name: 'flowerpot.png', mime: 'image/png', size: words.length });
  expect(await new Blob(await E.openFile(new Blob([stored.bytes]), meta)).text()).toBe(words);

  // And this app opens it to show it.
  expect(await blobText(await openSealedFile(sent.attachments[0]))).toBe(words);
});

test('0.80.1: a file added while the start-up check could not reach the host is sealed once it can', async () => {
  await startE2ee(AMY, false, () => {}); // as if the app had just been opened
  vi.mocked(globalThis.fetch).mockImplementationOnce(async () => {
    throw new TypeError('Failed to fetch'); // Orbit opened offline
  });
  await startE2ee(AMY, true, () => {}, true, true);
  expect(useE2ee.getState().status).toBe('error');
  expect(mustSealFiles('conversation')).toBe(false);
  // Back online: the upload checks again first, so the file goes up sealed (the message that names it needs that).
  const { id, sealed } = await uploadAttachment('conversation', new Blob([words]), 'offline.png', {
    mime: 'image/png',
  });
  expect(useE2ee.getState().status).toBe('ready');
  expect(sealed).toBeDefined();
  expect(host.uploads.get(id)!.mime).toBe(E.SEALED_MIME);
  expect(isSealedUpload(id)).toBe(true);
});

test('a file the host changed, or one it slipped under a message, isn’t shown', async () => {
  // Another sealed upload's bytes served under this message's file.
  const other = await uploadAttachment('conversation', new Blob(['something else']), 'x.txt', {
    mime: 'text/plain',
  });
  const swapped = { ...sent.attachments[0], id: crypto.randomUUID(), url: `/api/attachments/${other.id}` };
  await expect(openSealedFile(swapped)).rejects.toThrow(/changed or cut/);
  await vi.waitFor(() => expect(openFailure(swapped.id)).toMatch(/changed or cut/));
  // A file the message doesn't name is dropped when it's opened.
  const page = {
    items: [{ ...messageOf('m9', AMY, host.posts.at(-1)!.body), attachments: [attachmentOf(other.id)] }],
  };
  await openResponse(page);
  expect(page.items[0].attachments).toEqual([]);
});

test('editing an encrypted message keeps its files; an older message’s readable files are left as they were', async () => {
  await editMessage(sent, 'look again');
  const { content } = await asBob(String(host.posts.at(-1)!.body.e2ee));
  expect(content.text).toBe('look again');
  expect(content.files).toEqual([sent.attachments[0].sealedFile]);
  const older = {
    ...sent,
    attachments: [{ id: 'old', name: 'old.png', mime: 'image/png', size: 1, url: '/api/attachments/old' }],
  };
  await editMessage(older, 'older one');
  expect((await asBob(String(host.posts.at(-1)!.body.e2ee))).content.files).toBeUndefined();
});

test('forwarding sends the sealed file along, or this device’s own copy across encrypted and readable chats', async () => {
  // Encrypted → encrypted: the host copies the sealed bytes; the new envelope names the same key.
  expect(await forwardFiles(sent, { type: 'conversation', id: CHAT })).toEqual({
    attachmentIds: [],
    sealedFiles: [sent.attachments[0].sealedFile],
  });
  // Encrypted → a server channel: opened here, uploaded readable.
  const outward = await forwardFiles(sent, { type: 'channel', id: CHANNEL });
  expect(outward.sealedFiles).toEqual([]);
  const plainCopy = host.uploads.get(outward.attachmentIds[0])!;
  expect(plainCopy).toMatchObject({ name: 'flowerpot.png', mime: 'image/png' });
  expect(Buffer.from(plainCopy.bytes).toString()).toBe(words);
  // Readable → encrypted: sealed here.
  const readable = { attachments: [attachmentOf(outward.attachmentIds[0])] };
  const inward = await forwardFiles(readable, { type: 'conversation', id: CHAT });
  expect(host.uploads.get(inward.attachmentIds[0])!.mime).toBe(E.SEALED_MIME);
  expect(await filesFor(inward.attachmentIds)).toEqual([expect.objectContaining({ name: 'flowerpot.png' })]);
  // Readable → readable: the host copies it.
  expect(await forwardFiles(readable, { type: 'channel', id: CHANNEL })).toEqual({
    attachmentIds: [],
    sealedFiles: [],
  });
});

test('a saved GIF goes into an encrypted chat as a sealed copy; an upload that wasn’t sealed is refused', async () => {
  const { id } = await sealSavedMedia('conversation', { id: 'lib-1', name: 'cat.gif', kind: 'gif' });
  expect(host.uploads.get(id)!.mime).toBe(E.SEALED_MIME);
  expect(await filesFor([id])).toEqual([
    expect.objectContaining({ name: 'cat.gif', mime: 'image/gif', kind: 'gif' }),
  ]);
  await expect(filesFor([crypto.randomUUID()])).rejects.toThrow(/wasn’t encrypted/);
});

test('0.68.3: a call this app asked to encrypt never falls back, and a damaged key pin is refused', async () => {
  expect(await prepareCall('conversation', CHAT)).toBe(true);
  expect(await prepareCall('channel', CHANNEL)).toBe(false);
  // A host that pins calls answered without a key: refused, not joined unencrypted.
  await expect(callKeys(CHAT, {}, true)).rejects.toThrow(E.E2EE_CALL_NOT_SEALED);
  // Voice channels (and apps that didn't ask) carry on as before.
  await expect(callKeys(CHANNEL, {}, false)).resolves.toBeNull();
  const epoch = host.epochs.at(-1)!;
  await expect(callKeys(CHAT, { e2eeEpoch: epoch, e2eeNonce: 'not-random' }, true)).rejects.toThrow(
    /damaged/,
  );
  await expect(callKeys(CHAT, { e2eeEpoch: -1, e2eeNonce: crypto.randomUUID() }, true)).rejects.toThrow(
    /damaged/,
  );
  const nonce = crypto.randomUUID();
  const secrets = await callKeys(CHAT, { e2eeEpoch: epoch, e2eeNonce: nonce }, true);
  expect(secrets?.code).toMatch(/^\d{4} \d{4}$/);
  // Bob, on his own device, derives the same code from his copy of the chat key.
  const bobKey = await E.unwrapChatKey(
    host.wrapped.get(`${epoch}|${BOB}`)!,
    { chatId: CHAT, epoch },
    { userId: BOB, keys: bob },
    host.accounts.get(AMY)!.keys.sign,
  );
  expect((await E.callSecrets(bobKey, { chatId: CHAT, epoch, nonce })).code).toBe(secrets?.code);
});

test('0.68.5: a link preview is made by the desktop app itself; the host is never asked about the link', async () => {
  const askedHost = () =>
    vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('link-preview'));
  const link = 'https://example.com/the-flowerpot-plan';
  // A browser can't fetch other sites by itself: no preview, and nothing asked of the host.
  await sendTo({ type: 'conversation', id: CHAT }, { body: `see ${link}`, clientNonce: crypto.randomUUID() });
  expect((await asBob(String(host.posts.at(-1)!.body.e2ee))).content.preview).toBeUndefined();
  // The desktop app fetches it from this PC; the preview travels sealed.
  const linkPreview = vi.fn(async (url: string) => ({
    url,
    kind: 'page' as const,
    title: 'The flowerpot plan',
    description: 'Where the spare key is',
    siteName: 'example.com',
    picture: null,
  }));
  vi.stubGlobal('nexusDesktop', { linkPreview });
  try {
    await sendTo(
      { type: 'conversation', id: CHAT },
      { body: `see ${link}`, clientNonce: crypto.randomUUID() },
    );
  } finally {
    vi.stubGlobal('nexusDesktop', undefined);
  }
  expect(linkPreview).toHaveBeenCalledWith(link);
  expect((await asBob(String(host.posts.at(-1)!.body.e2ee))).content.preview).toMatchObject({
    url: link,
    title: 'The flowerpot plan',
    site: 'example.com',
  });
  expect(JSON.stringify(host.posts.at(-1))).not.toContain('flowerpot');
  expect(askedHost()).toBe(false);
});

test('0.68.4: on a host that seals channels they are sealed too, and a post’s title goes inside the envelope', async () => {
  expect(mustSeal('channel')).toBe(false);
  await startE2ee(AMY, true, () => {}, true, true, true);
  try {
    expect(mustSeal('channel')).toBe(true);
    expect(mustSeal('channel', '/roll')).toBe(false);
    const posted = await sendTo<Message & { title?: string }>(
      { type: 'conversation', id: CHAT },
      { body: 'bring snacks', clientNonce: crypto.randomUUID(), title: 'Plans for Friday' },
    );
    expect(host.posts.at(-1)!.body.title).toBeUndefined();
    expect(JSON.stringify(host.posts.at(-1))).not.toContain('Friday');
    expect(posted.title).toBe('Plans for Friday');
    expect((await asBob(String(host.posts.at(-1)!.body.e2ee))).content.title).toBe('Plans for Friday');
  } finally {
    await startE2ee(AMY, true, () => {}, true, true);
  }
  expect(mustSeal('channel')).toBe(false);
});

test('a locked device shows encrypted files as locked and can’t add files to encrypted chats', async () => {
  const envelope = String(
    host.posts.find((post) => (post.body.attachmentIds as string[])?.length)!.body.e2ee,
  );
  await forgetE2eeKeys();
  await startE2ee(AMY, true, () => {}, true);
  expect(useE2ee.getState().status).toBe('locked');
  const page = {
    items: [
      {
        ...messageOf('m1', AMY, { e2ee: envelope, clientNonce: E.readEnvelope(envelope)!.n }),
        attachments: [] as Attachment[],
      },
    ],
  };
  page.items[0].attachments = [sent.attachments[0]].map((file) => attachmentOf(file.id));
  await openResponse(page);
  expect(page.items[0]).toMatchObject({ sealed: 'locked' });
  expect(page.items[0].attachments[0]).toMatchObject({ locked: true, mime: E.SEALED_MIME });
  expect(() => mustSealFiles('conversation')).toThrow(/Unlock encryption/);
  expect(mustSealFiles('channel')).toBe(false);
  // 0.68.3: nor join calls in them.
  await expect(prepareCall('conversation', CHAT)).rejects.toThrow(/Unlock encryption/);
});

test('0.80.1: a sealed GIF keeps its credit; a credit that isn’t a real one (or links somewhere odd) is dropped', () => {
  const provenance = {
    provider: 'wikimedia-commons',
    pageId: 7,
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Cat.gif',
    originalUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/a0/Cat.gif',
    title: 'File:Cat.gif',
    artist: 'Alice',
    credit: 'Own work',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    attributionRequired: true,
  };
  const file = {
    tag: 'T'.repeat(22),
    key: 'A'.repeat(43),
    name: 'Cat.gif',
    mime: 'image/gif',
    size: 10,
    kind: 'gif',
  };
  expect(E.readSealedFiles([{ ...file, provenance }])[0].provenance).toEqual(provenance);
  expect(
    E.readSealedFiles([{ ...file, provenance: { ...provenance, sourceUrl: 'javascript:alert(1)' } }])[0],
  ).not.toHaveProperty('provenance');
});
