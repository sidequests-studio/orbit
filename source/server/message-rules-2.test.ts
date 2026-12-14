// 0.81.1 (security): one spam cooldown for every way of sending, polls that can't change under people's
// votes, and countdowns that only people who can still see the chat remove.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import {
  generateAccountKeys,
  lockBackup,
  chatKeyCommit,
  newChatKey,
  newRecoveryKey,
  publicAccountKeys,
  sealMessage,
  wrapChatKey,
} from '../shared/e2ee';
import { buildPollBody } from '../shared/pollFormat';
import { createNexusServer } from './index';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Person = { id: string; cookie: string };

const kit = (host: Host) => {
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { cookie }, payload });
  const register = async (username: string): Promise<Person> => {
    const reply = await call('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(reply.statusCode).toBe(200);
    return { id: reply.json().user.id, cookie: String(reply.headers['set-cookie']).split(';')[0] };
  };
  const group = async (owner: Person, ...others: Person[]) =>
    (await call('POST', '/api/conversations', owner.cookie, { userIds: others.map((other) => other.id) })).json()
      .id as string;
  const send = (person: Person, chatId: string, body: string) =>
    call('POST', `/api/messages/conversation/${chatId}`, person.cookie, {
      body,
      mentionRefs: [],
      clientNonce: crypto.randomUUID(),
    });
  return { call, register, group, send, host };
};

const withHost = async (spamCooldown: boolean, run: (tools: ReturnType<typeof kit>) => Promise<void>) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-message-rules-2-'));
  const host = await createNexusServer({ dataDir, port: 0, spamCooldown });
  try {
    await run(kit(host));
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
};

test('thread replies and new games share the message spam cooldown', () =>
  withHost(true, async ({ call, register, group, send }) => {
    const ana = await register('mr2_ana');
    const ben = await register('mr2_ben');
    const cal = await register('mr2_cal');
    const chatId = await group(ana, ben, cal);
    const root = await send(ana, chatId, 'root');
    expect(root.statusCode).toBe(200);
    const reply = (person: Person) =>
      call('POST', `/api/threads/${root.json().id}`, person.cookie, {
        body: 'reply',
        mentionRefs: [],
        clientNonce: crypto.randomUUID(),
      });
    const game = (person: Person) =>
      call('POST', '/api/games', person.cookie, { scopeType: 'conversation', scopeId: chatId, kind: 'draw' });
    // Thread replies count: the root and six replies make seven sends within 5 s, so the last is held back.
    const statuses: number[] = [];
    for (let index = 0; index < 6; index++) statuses.push((await reply(ana)).statusCode);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    // While cooling down, no route sends: not a thread reply, not a game card, not a message.
    expect((await reply(ana)).statusCode).toBe(429);
    const held = await game(ana);
    expect(held.statusCode).toBe(429);
    expect(held.json().error).toMatch(/Cooling down/);
    expect((await send(ana, chatId, 'one more')).statusCode).toBe(429);
    // Someone else isn't affected.
    expect((await game(ben)).statusCode).toBe(200);
    expect((await reply(cal)).statusCode).toBe(200);
  }));

test('scheduled messages due at once share the spam cooldown and wait instead of going out in a burst', () =>
  withHost(true, async ({ call, register, group, send, host }) => {
    const ana = await register('mr2_sch_ana');
    const ben = await register('mr2_sch_ben');
    const chatId = await group(ana, ben);
    const sendAt = Date.now() + 60_000;
    for (let index = 0; index < 10; index++) {
      const queued = await call('POST', '/api/scheduled', ana.cookie, {
        scopeType: 'conversation',
        scopeId: chatId,
        body: `later ${index}`,
        sendAt,
      });
      expect(queued.statusCode).toBe(200);
    }
    const dueNow = () => host.database.sqlite.prepare('UPDATE scheduled_messages SET send_at=?').run(Date.now() - 1);
    const delivered = async () =>
      (await call('GET', `/api/messages/conversation/${chatId}`, ben.cookie))
        .json()
        .messages.filter((message: { body: string }) => message.body.startsWith('later')).length;
    const waiting = async () => (await call('GET', '/api/scheduled', ana.cookie)).json().length;
    dueNow();
    host.sendDueScheduled();
    // Six go out, like six sends in a row; the rest wait and the sender is cooling down.
    expect(await delivered()).toBe(6);
    expect(await waiting()).toBe(4);
    expect((await send(ana, chatId, 'now')).statusCode).toBe(429);
    // Still due during the cooldown: held again, not dropped.
    dueNow();
    host.sendDueScheduled();
    expect(await delivered()).toBe(6);
    expect(await waiting()).toBe(4);
    // Once the cooldown is over, the rest go out.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6_000 });
    try {
      dueNow();
      host.sendDueScheduled();
    } finally {
      vi.useRealTimers();
    }
    expect(await delivered()).toBe(10);
    expect(await waiting()).toBe(0);
  }));

test('once someone voted, a plain poll can only change when it closes', () =>
  withHost(false, async ({ call, register, group, send }) => {
    const ana = await register('mr2_poll_ana');
    const ben = await register('mr2_poll_ben');
    const cal = await register('mr2_poll_cal');
    const chatId = await group(ana, ben, cal);
    const base = { title: 'Lunch?', choices: ['Pizza', 'Salad'], multiple: false };
    const later = Date.now() + 60 * 60_000;
    const posted = await send(ana, chatId, buildPollBody({ ...base, endsAt: later }));
    expect(posted.statusCode).toBe(200);
    const pollId = posted.json().id as string;
    const edit = (messageId: string, body: string) =>
      call('PATCH', `/api/messages/${messageId}`, ana.cookie, { body, mentionRefs: [] });
    const vote = (person: Person, messageId: string, emoji: string) =>
      call('POST', `/api/messages/${messageId}/reactions`, person.cookie, { emoji });
    // Before anyone votes, the author can still change it.
    const choices = ['Pizza', 'Soup'];
    expect((await edit(pollId, buildPollBody({ ...base, choices, endsAt: later }))).statusCode).toBe(200);
    expect((await vote(ben, pollId, '2️⃣')).statusCode).toBe(200);
    // After a vote: no swapped or added choices, no switch to several answers, no new question, no plain text.
    for (const body of [
      buildPollBody({ ...base, choices: ['Soup', 'Pizza'], endsAt: later }),
      buildPollBody({ ...base, choices: [...choices, 'Tacos'], endsAt: later }),
      buildPollBody({ ...base, choices, multiple: true, endsAt: later }),
      buildPollBody({ ...base, title: 'Dinner?', choices, endsAt: later }),
      'Soup won',
    ]) {
      const refused = await edit(pollId, body);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error).toMatch(/voted/);
    }
    // The owner's "End now" and "Open it again" (they change only the end time) still work.
    const now = Math.floor(Date.now() / 60_000) * 60_000;
    expect((await edit(pollId, buildPollBody({ ...base, choices, endsAt: now }))).statusCode).toBe(200);
    expect((await vote(cal, pollId, '1️⃣')).statusCode).toBe(403);
    expect((await edit(pollId, buildPollBody({ ...base, choices, endsAt: now + 5 * 60_000 }))).statusCode).toBe(
      200,
    );
    expect((await vote(cal, pollId, '1️⃣')).statusCode).toBe(200);
    // Number reactions on a plain message can't be turned into votes by editing it into a poll.
    const plain = await send(ana, chatId, 'How many?');
    expect((await vote(ben, plain.json().id, '2️⃣')).statusCode).toBe(200);
    expect(
      (await edit(plain.json().id, buildPollBody({ ...base, choices, endsAt: later }))).statusCode,
    ).toBe(400);
    expect((await edit(plain.json().id, 'How many cats?')).statusCode).toBe(200);
  }));

test('once someone voted, an encrypted poll keeps its number of choices', () =>
  withHost(false, async ({ call, register, group }) => {
    const amy = await register('mr2_e2_amy');
    const bo = await register('mr2_e2_bo');
    const cy = await register('mr2_e2_cy');
    const amyKeys = await generateAccountKeys();
    const boKeys = await generateAccountKeys();
    for (const [person, keys] of [
      [amy, amyKeys],
      [bo, boKeys],
    ] as const)
      expect(
        (
          await call('PUT', '/api/e2ee/me', person.cookie, {
            keys: await publicAccountKeys(person.id, keys),
            backup: await lockBackup(person.id, await newRecoveryKey(), keys),
          })
        ).statusCode,
      ).toBe(200);
    const chatId = await group(amy, bo, cy);
    const chatKey = newChatKey();
    const me = { userId: amy.id, keys: amyKeys };
    const wrapFor = (userId: string, dh: string) =>
      wrapChatKey(chatKey, { chatId, epoch: 1 }, { userId, dh }, me);
    const epoch = await call('POST', `/api/e2ee/chats/${chatId}/epochs`, amy.cookie, {
      epoch: 1,
      keys: { [amy.id]: await wrapFor(amy.id, amyKeys.dhPublic), [bo.id]: await wrapFor(bo.id, boKeys.dhPublic) },
      commit: await chatKeyCommit(chatKey, chatId, 1),
    });
    expect(epoch.statusCode).toBe(200);
    const nonce = crypto.randomUUID();
    const seal = (text: string) => sealMessage({ text }, { chatId, epoch: 1, chatKey, nonce }, me);
    const outside = (choices: number, endsAt: number | null = null) => ({ anonymous: false, endsAt, choices });
    const posted = await call('POST', `/api/messages/conversation/${chatId}`, amy.cookie, {
      e2ee: await seal('📊 **Lunch?**'),
      clientNonce: nonce,
      poll: outside(2),
    });
    expect(posted.statusCode).toBe(200);
    const pollId = posted.json().id as string;
    const edit = async (poll?: object) =>
      (
        await call('PATCH', `/api/messages/${pollId}`, amy.cookie, {
          e2ee: await seal('📊 **Lunch?** (edited)'),
          ...(poll ? { poll } : {}),
        })
      ).statusCode;
    // Before anyone votes, the author can still change it.
    expect(await edit(outside(3))).toBe(200);
    expect(
      (await call('POST', `/api/messages/${pollId}/reactions`, bo.cookie, { emoji: '3️⃣' })).statusCode,
    ).toBe(200);
    // After a vote: not another number of choices, and not dropping the poll's outside (no limits then).
    expect(await edit(outside(4))).toBe(400);
    expect(await edit()).toBe(400);
    // Its end time still changes.
    expect(await edit(outside(3, Date.now() + 60 * 60_000))).toBe(200);
  }));

test('someone who lost access to a chat can no longer remove their countdown there', () =>
  withHost(false, async ({ call, register, group }) => {
    const ana = await register('mr2_cd_ana');
    const ben = await register('mr2_cd_ben');
    const cal = await register('mr2_cd_cal');
    const chatId = await group(ana, ben, cal);
    const add = (person: Person) =>
      call('POST', `/api/countdowns/conversation/${chatId}`, person.cookie, {
        title: 'Exam',
        endsAt: Date.now() + 60 * 60_000,
      });
    // A member still in the chat removes their own countdown.
    const own = await add(cal);
    expect(own.statusCode).toBe(200);
    expect((await call('DELETE', `/api/countdowns/${own.json().id}`, cal.cookie)).statusCode).toBe(200);
    // Removed from the chat, the creator can't touch theirs any more; the people still there can.
    const added = await add(ben);
    expect(added.statusCode).toBe(200);
    expect(
      (await call('POST', `/api/conversations/${chatId}/members/${ben.id}/remove`, ana.cookie)).statusCode,
    ).toBe(200);
    expect((await call('DELETE', `/api/countdowns/${added.json().id}`, ben.cookie)).statusCode).toBe(403);
    expect((await call('GET', `/api/countdowns/conversation/${chatId}`, ana.cookie)).json()).toHaveLength(1);
    expect((await call('DELETE', `/api/countdowns/${added.json().id}`, ana.cookie)).statusCode).toBe(200);
  }));
