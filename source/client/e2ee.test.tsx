// @vitest-environment jsdom
// 0.68 (Day 1): end-to-end encryption on the app side, against a small fake host that keeps only what the real one
// keeps (public keys, the locked backup, locked chat keys).
import { fireEvent, render, screen } from '@testing-library/react';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import * as E from '../shared/e2ee';
import type { E2eeChatState } from '../shared/types';
import {
  confirmKeyChange,
  e2eeEvent,
  forgetE2eeKeys,
  LOCKED_TEXT,
  mustSeal,
  openResponse,
  sealCallLine,
  sealFor,
  sendTo,
  startE2ee,
  unlockWithRecoveryKey,
  useE2ee,
} from './e2ee';
import { ApproveDeviceDialog, RecoveryKeyDialog, thisDeviceName } from './E2eeScreens';

const AMY = '00000000-0000-4000-8000-0000000000a1';
const BOB = '00000000-0000-4000-8000-0000000000b2';
const CHAT = '00000000-0000-4000-8000-0000000000c3';

/** What the host stores — nothing here can be read without a member's keys. */
const host = {
  accounts: new Map<string, { keys: E.PublicAccountKeys; backup: E.KeyBackup | null }>(),
  epochs: [] as { epoch: number; members: string[] }[],
  wrapped: new Map<string, E.WrappedChatKey>(), // `${epoch}|${userId}`
  chatReads: 0,
  healPosts: [] as { epoch: number; userId: string }[],
  wanted: 0,
  /** 0.81.1: each epoch's commitment, and the copies Amy's app dropped. */
  commits: new Map<number, string>(),
  dropped: [] as number[],
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
function chatState(userId: string): E2eeChatState {
  const latest = host.epochs.at(-1)?.epoch ?? 0;
  const mine: E2eeChatState['mine'] = {};
  for (const { epoch } of host.epochs) {
    const found = host.wrapped.get(`${epoch}|${userId}`);
    if (found) mine[epoch] = found;
  }
  const members = Object.fromEntries([AMY, BOB].map((id) => [id, host.accounts.get(id)?.keys ?? null]));
  const missing = Object.keys(mine).flatMap((epoch) =>
    [AMY, BOB]
      .filter((id) => id !== userId && host.accounts.has(id) && !host.wrapped.has(`${epoch}|${id}`))
      .map((id) => ({ userId: id, epoch: Number(epoch) })),
  );
  return {
    latest,
    stale: false,
    epochs: host.epochs.map((item) => ({
      ...item,
      createdBy: AMY,
      createdAt: 0,
      commit: host.commits.get(item.epoch) ?? null,
    })),
    mine,
    members,
    missing,
  };
}
async function fakeHost(input: RequestInfo | URL, init: RequestInit = {}) {
  const url = new URL(String(input), 'http://orbit.test');
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : null;
  const path = url.pathname;
  if (path === '/api/e2ee/me' && method === 'GET') {
    const mine = host.accounts.get(AMY);
    return json({ keys: mine?.keys ?? null, backup: mine?.backup ?? null });
  }
  if (path === '/api/e2ee/me' && method === 'PUT') {
    if (!(await E.verifyPublicAccountKeys(AMY, body.keys))) return json({ error: 'bad proof' }, 400);
    host.accounts.set(AMY, { keys: body.keys, backup: body.backup });
    return json({ ok: true });
  }
  if (path === '/api/e2ee/devices') return json([]);
  if (path === '/api/e2ee/users') {
    const ids = (url.searchParams.get('ids') ?? '').split(',');
    return json(Object.fromEntries(ids.map((id) => [id, host.accounts.get(id)?.keys ?? null])));
  }
  if (path === `/api/e2ee/chats/${CHAT}`) {
    host.chatReads += 1;
    return json(chatState(AMY));
  }
  if (path === `/api/e2ee/chats/${CHAT}/epochs`) {
    host.epochs.push({ epoch: body.epoch, members: Object.keys(body.keys) });
    if (body.commit) host.commits.set(body.epoch, body.commit);
    for (const [userId, wrapped] of Object.entries(body.keys))
      host.wrapped.set(`${body.epoch}|${userId}`, wrapped as E.WrappedChatKey);
    return json({ ok: true });
  }
  if (path.startsWith(`/api/e2ee/chats/${CHAT}/keys/`) && method === 'DELETE') {
    const epoch = Number(path.split('/').pop());
    host.dropped.push(epoch);
    host.wrapped.delete(`${epoch}|${AMY}`);
    return json({ ok: true });
  }
  if (path === `/api/e2ee/chats/${CHAT}/wanted` && method === 'POST') {
    host.wanted += 1;
    return json({ ok: true });
  }
  if (path === `/api/e2ee/chats/${CHAT}/keys`) {
    for (const item of body.keys) {
      host.healPosts.push({ epoch: item.epoch, userId: item.userId });
      host.wrapped.set(`${item.epoch}|${item.userId}`, item.key);
    }
    return json({ ok: true });
  }
  return json({ error: `not in the fake host: ${method} ${path}` }, 404);
}

let bob: E.AccountKeys;
let recovery = '';
beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn(fakeHost));
  bob = await E.generateAccountKeys();
  host.accounts.set(BOB, { keys: await E.publicAccountKeys(BOB, bob), backup: null });
});
afterAll(() => {
  vi.unstubAllGlobals();
});

const message = (id: string, authorId: string, e2ee: string, clientNonce: string | null) => ({
  id,
  scopeType: 'conversation',
  scopeId: CHAT,
  author: { id: authorId },
  body: E.E2EE_PLACEHOLDER,
  mentions: [] as unknown[],
  clientNonce,
  e2ee,
  sealed: undefined as string | undefined,
});

test('the first app of an account makes its keys, publishes only the public half and shows the recovery key once', async () => {
  await startE2ee(AMY, true, () => {});
  const state = useE2ee.getState();
  expect(state.status).toBe('ready');
  expect(state.recoveryToShow).toMatch(/^[0-9A-Z-]{60,70}$/);
  recovery = state.recoveryToShow!;
  const published = host.accounts.get(AMY)!;
  expect(await E.verifyPublicAccountKeys(AMY, published.keys)).toBe(true);
  // The backup opens with the recovery key only.
  expect((await E.openBackup(AMY, recovery, published.backup!)).signPublic).toBe(published.keys.sign);
  expect(JSON.stringify(published)).not.toContain(recovery.replace(/-/g, ''));
});

test('chats are sealed; channels and dice rolls are not', () => {
  expect(mustSeal('conversation', 'hi')).toBe(true);
  expect(mustSeal('channel', 'hi')).toBe(false);
  expect(mustSeal('conversation', '/roll 2d6')).toBe(false);
});

test('a sealed message is readable by the other member with their own keys, and opens back in the app', async () => {
  const sealed = await sealFor(CHAT, 'nonce-1', '  hello Bob  ');
  expect(sealed.e2ee.startsWith('e1.')).toBe(true);
  expect(sealed.e2ee).not.toContain('hello');
  expect(host.epochs).toEqual([{ epoch: 1, members: expect.arrayContaining([AMY, BOB]) }]);
  // Bob, on his own device, with only the host's data and his keys:
  const envelope = E.readEnvelope(sealed.e2ee)!;
  const chatKey = await E.unwrapChatKey(
    host.wrapped.get(`1|${BOB}`)!,
    { chatId: CHAT, epoch: 1 },
    { userId: BOB, keys: bob },
    host.accounts.get(AMY)!.keys.sign,
  );
  expect((await E.openMessage(envelope, chatKey, host.accounts.get(AMY)!.keys.sign)).text).toBe('hello Bob');
  // Bob answers; Amy's app opens it wherever it appears in an answer from the host.
  const reply = await E.sealMessage(
    { text: 'hi Amy' },
    { chatId: CHAT, epoch: 1, chatKey, nonce: 'nonce-2' },
    { userId: BOB, keys: bob },
  );
  const page = { items: [message('m2', BOB, reply, 'nonce-2')] };
  await openResponse(page);
  expect(page.items[0]).toMatchObject({ body: 'hi Amy', sealed: 'ok' });
  // The host putting it under someone else's name, or as another message, is caught.
  const moved = { items: [message('m3', AMY, reply, 'nonce-2'), message('m4', BOB, reply, 'nonce-9')] };
  await openResponse(moved);
  expect(moved.items.map((item) => item.sealed)).toEqual(['broken', 'broken']);
});

test('signing out leaves nothing readable; the recovery key brings it back', async () => {
  const sealedByBob = (await openResponseOf()).e2ee;
  await forgetE2eeKeys();
  await startE2ee(AMY, true, () => {});
  expect(useE2ee.getState().status).toBe('locked');
  const page = { items: [message('m2', BOB, sealedByBob, 'nonce-2')] };
  await openResponse(page);
  expect(page.items[0]).toMatchObject({ body: LOCKED_TEXT, sealed: 'locked' });
  expect(() => mustSeal('conversation', 'hi')).toThrow(/Unlock encryption/);
  await expect(
    unlockWithRecoveryKey('0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000-0000'),
  ).rejects.toThrow();
  await unlockWithRecoveryKey(recovery.toLowerCase().replace(/-/g, ' '));
  expect(useE2ee.getState().status).toBe('ready');
  const again = { items: [message('m2', BOB, sealedByBob, 'nonce-2')] };
  await openResponse(again);
  expect(again.items[0]).toMatchObject({ body: 'hi Amy', sealed: 'ok' });
});

test('when Orbit starts, messages that arrive while the keys load wait for them, and chats loaded earlier load again', async () => {
  const sealedByBob = (await openResponseOf()).e2ee;
  await startE2ee(AMY, false, () => {}); // as if the app had just been opened
  const early = { items: [message('m2', BOB, sealedByBob, 'nonce-2')] };
  await openResponse(early); // before the check starts: left alone
  expect(early.items[0].sealed).toBeUndefined();
  const refresh = vi.fn();
  const started = startE2ee(AMY, true, refresh);
  expect(useE2ee.getState().status).toBe('checking');
  const page = { items: [message('m2', BOB, sealedByBob, 'nonce-2')] };
  await openResponse(page);
  expect(page.items[0]).toMatchObject({ body: 'hi Amy', sealed: 'ok' });
  await started;
  expect(refresh).toHaveBeenCalledWith(null);
});

test('when a contact’s keys change, new messages still reach them but history waits until the change is confirmed', async () => {
  // Bob starts over (or someone swapped his keys on the host): his old chat keys are gone.
  bob = await E.generateAccountKeys();
  host.accounts.set(BOB, { keys: await E.publicAccountKeys(BOB, bob), backup: null });
  host.wrapped.delete(`1|${BOB}`);
  e2eeEvent('account-changed', { userId: BOB });
  e2eeEvent('chat-keys', { chatId: CHAT });
  const reads = host.chatReads;
  await sealFor(CHAT, 'nonce-3', 'still there?');
  await vi.waitFor(() => expect(host.chatReads).toBeGreaterThan(reads + 1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(useE2ee.getState().keyChanges.map((change) => change.userId)).toEqual([BOB]);
  expect(host.healPosts).toEqual([]);
  await confirmKeyChange(BOB);
  expect(useE2ee.getState().keyChanges).toEqual([]);
  e2eeEvent('chat-keys', { chatId: CHAT });
  await sealFor(CHAT, 'nonce-4', 'checked in person');
  await vi.waitFor(() => expect(host.healPosts).toEqual([{ epoch: 1, userId: BOB }]));
});

async function openResponseOf() {
  // Bob's reply from the earlier test, sealed again with the current epoch-1 key Amy holds.
  const chatKey = await E.unwrapChatKey(
    host.wrapped.get(`1|${AMY}`)!,
    { chatId: CHAT, epoch: 1 },
    { userId: AMY, keys: await E.openBackup(AMY, recovery, host.accounts.get(AMY)!.backup!) },
    host.accounts.get(AMY)!.keys.sign,
  );
  return {
    e2ee: await E.sealMessage(
      { text: 'hi Amy' },
      { chatId: CHAT, epoch: 1, chatKey, nonce: 'nonce-2' },
      { userId: BOB, keys: bob },
    ),
  };
}

test('the recovery key dialog only closes once the key is saved', () => {
  useE2ee.setState({ recoveryToShow: 'ABCD-EFGH' });
  render(<RecoveryKeyDialog recoveryKey="ABCD-EFGH" />);
  expect(screen.getByLabelText('Recovery key').textContent).toBe('ABCD-EFGH');
  const done = screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement;
  expect(done.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('alert').textContent).toMatch(/Tick the box/);
  expect(useE2ee.getState().recoveryToShow).toBe('ABCD-EFGH');
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(done);
  expect(useE2ee.getState().recoveryToShow).toBeNull();
});

test('0.68.5: approving a device needs the whole 16-character code', () => {
  render(
    <ApproveDeviceDialog
      request={{ id: 'r1', publicKey: 'x', device: 'Orbit app on Windows', createdAt: 0, expiresAt: 1 }}
      onLater={() => {}}
    />,
  );
  const approve = screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement;
  expect(approve.disabled).toBe(true);
  const field = screen.getByLabelText('THE 16-CHARACTER CODE IT SHOWS');
  fireEvent.change(field, { target: { value: '7KQ2-ABCD-1234' } });
  expect(approve.disabled).toBe(true);
  // Lower case and spaces are fine (the code is compared without them).
  fireEvent.change(field, { target: { value: '7kq2 abcd 1234 wxyz' } });
  expect(approve.disabled).toBe(false);
  expect(thisDeviceName('Mozilla/5.0 (Windows NT 10.0) Electron/44')).toBe('Orbit app on Windows');
  expect(thisDeviceName('Mozilla/5.0 (Macintosh) Safari')).toBe('Browser on Mac');
});

// 0.76.0: someone who sets up encryption after a chat's key was made (their first Orbit since 0.68, or a brand-new
// account written to before it ever opened Orbit) used to wait until someone's Orbit loaded that chat again.
test("someone's new keys get the chat's key from an app that has the chat open, straight away", async () => {
  await sealFor(CHAT, 'nonce-20', 'the chat is open here');
  e2eeEvent('chat-keys', { chatId: CHAT }); // as after a chat key is made: the app keeps the key, not the chat's state
  const latest = host.epochs.at(-1)!.epoch;
  host.wrapped.delete(`${latest}|${BOB}`); // Bob had no keys when this chat key was made
  const posted = host.healPosts.length;
  e2eeEvent('account-changed', { userId: BOB });
  await vi.waitFor(() => expect(host.healPosts.slice(posted)).toEqual([{ epoch: latest, userId: BOB }]));
});

// 0.80 (found by the Mac tour): someone who joins a server after its channel's first message waited for a member's next
// message (and none came within 30 s of that member's last). Now their app asks, and a holder's app answers at once.
test('a member who asks for a chat key gets a copy straight away, even right after the last hand-out', async () => {
  await sealFor(CHAT, 'nonce-30', 'just before Bob arrives'); // passes keys on now: the 30-second wait starts
  const latest = host.epochs.at(-1)!.epoch;
  host.wrapped.delete(`${latest}|${BOB}`); // Bob is new here
  const posted = host.healPosts.length;
  e2eeEvent('keys-wanted', { chatId: CHAT });
  await vi.waitFor(() => expect(host.healPosts.slice(posted)).toEqual([{ epoch: latest, userId: BOB }]));
});

test("a message sealed with a key this app lacks asks the chat's members for it, once in a while", async () => {
  const epoch = host.epochs.at(-1)!.epoch + 1;
  const chatKey = E.newChatKey();
  host.epochs.push({ epoch, members: [BOB] }); // made before Amy was in the chat: no copy for her yet
  host.wrapped.set(
    `${epoch}|${BOB}`,
    await E.wrapChatKey(
      chatKey,
      { chatId: CHAT, epoch },
      { userId: BOB, dh: host.accounts.get(BOB)!.keys.dh },
      {
        userId: BOB,
        keys: bob,
      },
    ),
  );
  const sealed = await E.sealMessage(
    { text: 'from before Amy came' },
    { chatId: CHAT, epoch, chatKey, nonce: 'nonce-31' },
    { userId: BOB, keys: bob },
  );
  const asked = host.wanted;
  for (const id of ['m31', 'm32']) {
    const page = { items: [message(id, BOB, sealed, 'nonce-31')] };
    await openResponse(page);
    expect(page.items[0].body).not.toBe('from before Amy came');
  }
  expect(host.wanted).toBe(asked + 1);
});

test('0.80.1: a message written while the start-up check could not reach the host is checked again and goes out sealed', async () => {
  const fetchMock = vi.mocked(globalThis.fetch);
  await startE2ee(AMY, false, () => {}); // as if the app had just been opened
  fetchMock.mockImplementationOnce(async () => {
    throw new TypeError('Failed to fetch'); // the host is out of reach
  });
  await startE2ee(AMY, true, () => {});
  expect(useE2ee.getState().status).toBe('error');
  const posted: Record<string, unknown>[] = [];
  fetchMock.mockImplementation(async (input, init = {}) => {
    const url = new URL(String(input), 'http://orbit.test');
    if (url.pathname === `/api/messages/conversation/${CHAT}` && init.method === 'POST') {
      posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return json({ id: 'm9' });
    }
    return fakeHost(input, init);
  });
  try {
    await sendTo({ type: 'conversation', id: CHAT }, { body: 'written offline', clientNonce: 'nonce-9' });
    expect(useE2ee.getState().status).toBe('ready');
    expect(posted).toHaveLength(1);
    expect(posted[0].e2ee).toEqual(expect.any(String));
    expect(JSON.stringify(posted[0])).not.toContain('written offline');
  } finally {
    fetchMock.mockImplementation(fakeHost);
  }
});

// 0.81.1 (security): a member could lock someone a copy of another key — signed, so it opened — and the app kept it
// for good: that person's messages and the others' no longer matched. A copy that isn't the key its epoch's maker
// committed to is dropped now (so a good copy can come), and this app commits to every key it makes.
test('0.81.1: a copy of a key other than its epoch’s committed one is dropped, not kept', async () => {
  const epoch = host.epochs.at(-1)!.epoch + 1;
  const realKey = E.newChatKey();
  host.epochs.push({ epoch, members: [AMY, BOB] });
  host.commits.set(epoch, await E.chatKeyCommit(realKey, CHAT, epoch));
  // Bob's app locks Amy a different key than the one it committed to.
  host.wrapped.set(
    `${epoch}|${AMY}`,
    await E.wrapChatKey(
      E.newChatKey(),
      { chatId: CHAT, epoch },
      { userId: AMY, dh: host.accounts.get(AMY)!.keys.dh },
      { userId: BOB, keys: bob },
    ),
  );
  const sealed = await E.sealMessage(
    { text: 'with the real key' },
    { chatId: CHAT, epoch, chatKey: realKey, nonce: 'nonce-40' },
    { userId: BOB, keys: bob },
  );
  e2eeEvent('chat-keys', { chatId: CHAT });
  const page = { items: [message('m40', BOB, sealed, 'nonce-40')] };
  await openResponse(page);
  expect(page.items[0].sealed).toBe('waiting');
  expect(host.dropped).toEqual([epoch]);
  expect(host.wrapped.has(`${epoch}|${AMY}`)).toBe(false);

  // Without the newest key, Amy's next message makes a new one, with its commitment.
  e2eeEvent('chat-keys', { chatId: CHAT });
  await sealFor(CHAT, 'nonce-41', 'a fresh key');
  const made = host.epochs.at(-1)!.epoch;
  expect(made).toBe(epoch + 1);
  const bobsCopy = await E.unwrapChatKey(
    host.wrapped.get(`${made}|${BOB}`)!,
    { chatId: CHAT, epoch: made },
    { userId: BOB, keys: bob },
    host.accounts.get(AMY)!.keys.sign,
  );
  expect(host.commits.get(made)).toBe(await E.chatKeyCommit(bobsCopy, CHAT, made));
});

test('0.81.1: a call-chat line is sealed with the chat key and opens back like a message', async () => {
  const line = await sealCallLine(CHAT, '  meet in the lobby ');
  expect(line.e2ee.startsWith('e1.')).toBe(true);
  expect(line.e2ee).not.toContain('lobby');
  const shown = { id: 'l1', authorId: AMY, body: E.E2EE_PLACEHOLDER, createdAt: 0, ...line };
  await openResponse(shown);
  expect(shown.body).toBe('meet in the lobby');
});

test('0.80.3: a browser that can’t do X25519 or Ed25519 (an iPhone before iOS 17) is told what to update', async () => {
  const { problemMessage } = await import('./e2ee');
  expect(problemMessage(new DOMException('The algorithm is not supported', 'NotSupportedError'))).toContain(
    'iOS 17',
  );
  expect(problemMessage(new Error('Offline'))).toBe('Offline');
  expect(problemMessage('plain')).toBe('plain');
});
