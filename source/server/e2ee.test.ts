// 0.68 (Day 1, 3 Dec 2026): end-to-end encrypted direct and group chats, driven by three real "apps" that use
// the same crypto as Orbit (shared/e2ee.ts). The host must never see a message's text, and must keep
// encrypted chats encrypted.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import {
  chatKeyCommit,
  E2EE_PLACEHOLDER,
  approvalCode,
  generateAccountKeys,
  grantDevice,
  lockBackup,
  newChatKey,
  newDeviceRequestKey,
  newRecoveryKey,
  openBackup,
  openGrant,
  openMessage,
  publicAccountKeys,
  readEnvelope,
  sealMessage,
  signBackupUpdate,
  unwrapChatKey,
  wrapChatKey,
  type AccountKeys,
  type SealedContent,
} from '../shared/e2ee';
import type { E2eeChatState } from '../shared/types';

test('0.68: encrypted direct and group chats — the host stores only envelopes and keeps chats encrypted', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-'));
  const host = await createNexusServer({ dataDir, port: 0, owners: ['e2_amy'] });
  const request = (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    cookie: string,
    payload?: object,
  ) => host.app.inject({ method, url, headers: { cookie }, payload });
  type Person = { id: string; cookie: string; keys: AccountKeys; recovery: string };
  const register = async (username: string): Promise<Person> => {
    const response = await request('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    return {
      id: response.json().user.id,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
      keys: await generateAccountKeys(),
      recovery: await newRecoveryKey(),
    };
  };
  const setUp = async (person: Person) =>
    request('PUT', '/api/e2ee/me', person.cookie, {
      keys: await publicAccountKeys(person.id, person.keys),
      backup: await lockBackup(person.id, person.recovery, person.keys),
    });
  const me = (person: Person) => ({ userId: person.id, keys: person.keys });
  const state = async (person: Person, chatId: string) =>
    (await request('GET', `/api/e2ee/chats/${chatId}`, person.cookie)).json() as E2eeChatState;
  const makeEpoch = async (
    person: Person,
    chatId: string,
    epoch: number,
    chatKey: Uint8Array<ArrayBuffer>,
  ) => {
    const current = await state(person, chatId);
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries(current.members))
      if (published)
        keys[userId] = await wrapChatKey(
          chatKey,
          { chatId, epoch },
          { userId, dh: published.dh },
          me(person),
        );
    const commit = await chatKeyCommit(chatKey, chatId, epoch);
    return request('POST', `/api/e2ee/chats/${chatId}/epochs`, person.cookie, { epoch, keys, commit });
  };
  const chatKeyOf = async (person: Person, chatId: string, epoch: number) => {
    const current = await state(person, chatId);
    const wrapped = current.mine[epoch];
    const signer = (await request('GET', `/api/e2ee/users?ids=${wrapped.by}`, person.cookie)).json()[
      wrapped.by
    ];
    return unwrapChatKey(wrapped, { chatId, epoch }, me(person), signer.sign);
  };
  const sendSealed = async (
    person: Person,
    chatId: string,
    epoch: number,
    chatKey: Uint8Array<ArrayBuffer>,
    content: SealedContent,
    extra: object = {},
  ) => {
    const nonce = crypto.randomUUID();
    const e2ee = await sealMessage(content, { chatId, epoch, chatKey, nonce }, me(person));
    return request('POST', `/api/messages/conversation/${chatId}`, person.cookie, {
      e2ee,
      clientNonce: nonce,
      ...extra,
    });
  };
  const signKeyOf = async (viewer: Person, userId: string) =>
    (await request('GET', `/api/e2ee/users?ids=${userId}`, viewer.cookie)).json()[userId].sign as string;

  try {
    const amy = await register('e2_amy');
    const bo = await register('e2_bo');
    const cy = await register('e2_cy');
    expect((await request('GET', '/api/bootstrap', amy.cookie)).json().features).toContain('e2ee');

    // Keys: made by the first app; the host keeps a backup only the recovery key opens.
    expect((await request('GET', '/api/e2ee/me', amy.cookie)).json()).toEqual({ keys: null, backup: null });
    expect((await setUp(amy)).statusCode).toBe(200);
    expect((await setUp(bo)).statusCode).toBe(200);
    const mine = (await request('GET', '/api/e2ee/me', amy.cookie)).json();
    expect((await openBackup(amy.id, amy.recovery, mine.backup)).signPublic).toBe(amy.keys.signPublic);
    // Keys that don't belong to the account are refused.
    const stray = await generateAccountKeys();
    expect(
      (
        await request('PUT', '/api/e2ee/me', cy.cookie, {
          keys: await publicAccountKeys(amy.id, stray),
          backup: await lockBackup(cy.id, cy.recovery, stray),
        })
      ).statusCode,
    ).toBe(400);
    // Public keys only of people you share a chat with.
    expect((await request('GET', `/api/e2ee/users?ids=${bo.id}`, amy.cookie)).json()).toEqual({});

    const group = (
      await request('POST', '/api/conversations', amy.cookie, { userIds: [bo.id, cy.id] })
    ).json() as { id: string };
    // Before any key, the chat is as before (readable text is still taken).
    let chat = await state(amy, group.id);
    expect(chat).toMatchObject({ latest: 0, stale: false, epochs: [] });
    expect(chat.members[cy.id]).toBeNull(); // cy's app is older: no keys yet

    // The first chat key: every member with keys must get it.
    const key1 = newChatKey();
    const partial = await request('POST', `/api/e2ee/chats/${group.id}/epochs`, amy.cookie, {
      epoch: 1,
      keys: {
        [amy.id]: await wrapChatKey(
          key1,
          { chatId: group.id, epoch: 1 },
          { userId: amy.id, dh: amy.keys.dhPublic },
          me(amy),
        ),
      },
    });
    expect(partial.statusCode).toBe(400);
    expect((await makeEpoch(amy, group.id, 1, key1)).statusCode).toBe(200);
    expect((await makeEpoch(bo, group.id, 1, newChatKey())).statusCode).toBe(409); // amy was first
    expect(await chatKeyOf(bo, group.id, 1)).toEqual(key1);

    // An encrypted message: the host stores a placeholder and the envelope, never the words.
    const secret = 'the cake is in the blue cupboard @e2_bo';
    const sent = await sendSealed(
      amy,
      group.id,
      1,
      key1,
      {
        text: secret,
        mentions: [{ kind: 'user', id: bo.id, start: secret.length - 6, end: secret.length }],
      },
      { mentionUserIds: [bo.id, crypto.randomUUID()] },
    );
    expect(sent.statusCode).toBe(200);
    const message = sent.json();
    expect(message.body).toBe(E2EE_PLACEHOLDER);
    expect(message.mentions).toEqual([]);
    const rows = host.database.sqlite
      .prepare(
        "SELECT body FROM messages WHERE scope_id=? UNION ALL SELECT body FROM message_text_fts WHERE body LIKE '%cupboard%'",
      )
      .all(group.id) as { body: string }[];
    expect(rows.some((row) => row.body.includes('cupboard'))).toBe(false);
    // bo opens it with the chat key and amy's signing key.
    const seen = (await request('GET', `/api/messages/conversation/${group.id}`, bo.cookie)).json().messages;
    const forBo = seen.find((item: { id: string }) => item.id === message.id);
    expect(await openMessage(readEnvelope(forBo.e2ee)!, key1, await signKeyOf(bo, amy.id))).toMatchObject({
      text: secret,
    });
    // bo was alerted about the mention (as a number, without the words).
    const boChats = (await request('GET', '/api/bootstrap', bo.cookie)).json().conversations;
    expect(boChats.find((item: { id: string }) => item.id === group.id).mentions).toBeGreaterThan(0);
    // The host's search can't find it (the app searches encrypted chats itself).
    expect(
      (await request('GET', `/api/messages/conversation/${group.id}/search?q=cupboard`, bo.cookie)).json()
        .messages ?? [],
    ).toEqual([]);

    // Once encrypted, the chat takes only envelopes — older apps are told to update. /roll still works.
    const plain = await request('POST', `/api/messages/conversation/${group.id}`, bo.cookie, {
      body: 'hello in plain text',
      mentionRefs: [],
      clientNonce: crypto.randomUUID(),
    });
    expect(plain.statusCode).toBe(400);
    expect(plain.json().error).toMatch(/end-to-end encrypted/);
    const roll = await request('POST', `/api/messages/conversation/${group.id}`, bo.cookie, {
      body: '/coin',
      mentionRefs: [],
      clientNonce: crypto.randomUUID(),
    });
    expect(roll.statusCode).toBe(200);
    // An envelope can't be filed under another author, another nonce or another chat.
    const boNonce = crypto.randomUUID();
    const boEnvelope = await sealMessage(
      { text: 'mine' },
      { chatId: group.id, epoch: 1, chatKey: key1, nonce: boNonce },
      me(bo),
    );
    for (const [cookie, nonce] of [
      [amy.cookie, boNonce],
      [bo.cookie, crypto.randomUUID()],
    ])
      expect(
        (
          await request('POST', `/api/messages/conversation/${group.id}`, cookie, {
            e2ee: boEnvelope,
            clientNonce: nonce,
          })
        ).statusCode,
      ).toBe(400);
    expect(
      (
        await request('POST', `/api/messages/conversation/${group.id}`, bo.cookie, {
          e2ee: boEnvelope,
          clientNonce: boNonce,
          body: 'mine',
        })
      ).statusCode,
    ).toBe(400); // text beside the envelope is refused (it would leak it)

    // A reply shows the replied message's envelope; the app cuts the preview.
    const reply = await sendSealed(bo, group.id, 1, key1, { text: 'got it' }, { replyTo: message.id });
    expect(reply.json().replyPreview).toMatchObject({ id: message.id, body: '', e2ee: forBo.e2ee });

    // Editing: a new envelope with the message's own nonce; plain edits are refused.
    expect(
      (await request('PATCH', `/api/messages/${message.id}`, amy.cookie, { body: 'plain', mentionRefs: [] }))
        .statusCode,
    ).toBe(400);
    const editedEnvelope = await sealMessage(
      { text: 'the cake is gone' },
      { chatId: group.id, epoch: 1, chatKey: key1, nonce: message.clientNonce },
      me(amy),
    );
    const edited = await request('PATCH', `/api/messages/${message.id}`, amy.cookie, {
      e2ee: editedEnvelope,
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({ e2ee: editedEnvelope, editedAt: expect.any(Number) });

    // An encrypted anonymous poll: the host knows only its outside.
    const poll = await sendSealed(
      amy,
      group.id,
      1,
      key1,
      { text: '📊 **Pizza?**' },
      {
        poll: { anonymous: true, endsAt: null, choices: 2 },
      },
    );
    // 0.81.1 (security): an edit can't drop that outside (the host would then name the poll's voters).
    const pollEdit = await sealMessage(
      { text: '📊 **Pizza?**' },
      { chatId: group.id, epoch: 1, chatKey: key1, nonce: poll.json().clientNonce },
      me(amy),
    );
    const dropped = await request('PATCH', `/api/messages/${poll.json().id}`, amy.cookie, { e2ee: pollEdit });
    expect(dropped.statusCode).toBe(400);
    expect(dropped.json().error).toMatch(/stays anonymous/);
    expect(
      (await request('POST', `/api/messages/${poll.json().id}/reactions`, bo.cookie, { emoji: '3️⃣' }))
        .statusCode,
    ).toBe(400);
    const voted = await request('POST', `/api/messages/${poll.json().id}/reactions`, bo.cookie, {
      emoji: '1️⃣',
    });
    expect(voted.json().reactions).toEqual([expect.objectContaining({ emoji: '1️⃣', count: 1, userIds: [] })]);

    // cy updates Orbit: amy's app sees cy lacks the key and locks a copy for them (history stays readable).
    expect((await setUp(cy)).statusCode).toBe(200);
    chat = await state(amy, group.id);
    expect(chat.missing).toEqual([{ userId: cy.id, epoch: 1 }]);
    const shared = await request('POST', `/api/e2ee/chats/${group.id}/keys`, amy.cookie, {
      keys: [
        {
          epoch: 1,
          userId: cy.id,
          key: await wrapChatKey(
            key1,
            { chatId: group.id, epoch: 1 },
            { userId: cy.id, dh: cy.keys.dhPublic },
            me(amy),
          ),
        },
      ],
    });
    expect(shared.json()).toMatchObject({ added: 1 });
    expect(await chatKeyOf(cy, group.id, 1)).toEqual(key1);

    // cy is removed: the old key can't be used for new messages; a new key goes only to who's left.
    await request('POST', `/api/conversations/${group.id}/members/${cy.id}/remove`, amy.cookie);
    expect((await state(bo, group.id)).stale).toBe(true);
    const late = await sendSealed(bo, group.id, 1, key1, { text: 'after cy left' });
    expect(late.statusCode).toBe(409);
    const key2 = newChatKey();
    expect((await makeEpoch(bo, group.id, 2, key2)).statusCode).toBe(200);
    expect((await request('GET', `/api/e2ee/chats/${group.id}`, cy.cookie)).statusCode).toBe(404);
    chat = await state(amy, group.id);
    expect(chat).toMatchObject({ latest: 2, stale: false });
    expect(chat.epochs.at(-1)!.members.sort()).toEqual([amy.id, bo.id].sort());
    expect((await sendSealed(bo, group.id, 2, key2, { text: 'after cy left' })).statusCode).toBe(200);

    // A chat report of an encrypted message carries what the reporter's app showed.
    expect(
      (
        await request('POST', `/api/messages/${message.id}/report`, bo.cookie, {
          reason: 'test',
          shownText: 'the cake is gone',
        })
      ).statusCode,
    ).toBe(200);
    const reports = (await request('GET', '/api/chat-reports', amy.cookie)).json();
    expect(reports[0]).toMatchObject({ body: 'the cake is gone', shownByReporter: true });

    // A scheduled encrypted message keeps its envelope (sealed with its own id as nonce).
    const scheduledId = crypto.randomUUID();
    const scheduled = await request('POST', '/api/scheduled', amy.cookie, {
      scopeType: 'conversation',
      scopeId: group.id,
      sendAt: Date.now() + 3_600_000,
      id: scheduledId,
      e2ee: await sealMessage(
        { text: 'later' },
        { chatId: group.id, epoch: 2, chatKey: key2, nonce: scheduledId },
        me(amy),
      ),
    });
    expect(scheduled.statusCode).toBe(200);
    expect(scheduled.json()).toMatchObject({
      id: scheduledId,
      body: E2EE_PLACEHOLDER,
      e2ee: expect.any(String),
    });
    expect(
      (
        await request('POST', '/api/scheduled', amy.cookie, {
          scopeType: 'conversation',
          scopeId: group.id,
          sendAt: Date.now() + 3_600_000,
          body: 'plain later',
        })
      ).statusCode,
    ).toBe(400);

    // A new recovery key needs the keys' own signature.
    const newRecovery = await newRecoveryKey();
    const backup = await lockBackup(amy.id, newRecovery, amy.keys);
    expect(
      (
        await request('PUT', '/api/e2ee/me/backup', amy.cookie, {
          backup,
          signature: await signBackupUpdate(amy.id, backup, bo.keys),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await request('PUT', '/api/e2ee/me/backup', amy.cookie, {
          backup,
          signature: await signBackupUpdate(amy.id, backup, amy.keys),
        })
      ).statusCode,
    ).toBe(200);

    // A new device: it asks, shows a code, a device with the keys answers.
    const ask = await newDeviceRequestKey();
    const asked = (
      await request('POST', '/api/e2ee/devices', amy.cookie, { publicKey: ask.publicKey, device: 'Phone' })
    ).json();
    const waiting = (await request('GET', '/api/e2ee/devices', amy.cookie)).json();
    expect(waiting).toEqual([
      expect.objectContaining({ id: asked.id, device: 'Phone', publicKey: ask.publicKey }),
    ]);
    expect(await approvalCode(asked.id, waiting[0].publicKey)).toBe(
      await approvalCode(asked.id, ask.publicKey),
    );
    expect((await request('GET', `/api/e2ee/devices/${asked.id}`, amy.cookie)).json().grant).toBeNull();
    const grant = await grantDevice(amy.id, asked.id, waiting[0].publicKey, amy.keys);
    expect(
      (await request('POST', `/api/e2ee/devices/${asked.id}/grant`, amy.cookie, { grant })).statusCode,
    ).toBe(200);
    expect(
      (await request('POST', `/api/e2ee/devices/${asked.id}/grant`, amy.cookie, { grant })).statusCode,
    ).toBe(404);
    const received = (await request('GET', `/api/e2ee/devices/${asked.id}`, amy.cookie)).json().grant;
    expect((await openGrant(amy.id, asked.id, ask, received)).signPublic).toBe(amy.keys.signPublic);
    expect((await request('GET', `/api/e2ee/devices/${asked.id}`, bo.cookie)).statusCode).toBe(404);

    // Resetting encryption needs the password; the old chat keys locked for bo go, so they're locked again.
    const fresh = { ...bo, keys: await generateAccountKeys() };
    expect((await setUp(fresh)).statusCode).toBe(403);
    expect(
      (
        await request('PUT', '/api/e2ee/me', bo.cookie, {
          keys: await publicAccountKeys(bo.id, fresh.keys),
          backup: await lockBackup(bo.id, bo.recovery, fresh.keys),
          password: 'test-password-123',
        })
      ).json(),
    ).toMatchObject({ reset: true });
    expect((await state(amy, group.id)).missing).toEqual(
      expect.arrayContaining([
        { userId: bo.id, epoch: 1 },
        { userId: bo.id, epoch: 2 },
      ]),
    );

    // Server channels aren't encrypted yet.
    const server = (await request('POST', '/api/servers', amy.cookie, { name: 'Club' })).json();
    expect(
      (
        await request('POST', `/api/messages/channel/${server.channelId}`, amy.cookie, {
          e2ee: boEnvelope,
          clientNonce: crypto.randomUUID(),
        })
      ).statusCode,
    ).toBe(400);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
