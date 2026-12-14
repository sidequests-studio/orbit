import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, test, vi } from 'vitest';
import { createNexusServer } from './index';

type Incoming = {
  invitationId: string;
  conversationId: string;
  fromUserId: string;
  video: boolean;
  sentAt: number;
  expiresAt: number;
};

function nextEvent<T>(socket: Socket, name: string, label = name) {
  return new Promise<T>((resolveEvent, reject) => {
    const onEvent = (event: T) => {
      clearTimeout(timer);
      resolveEvent(event);
    };
    const timer = setTimeout(() => {
      socket.off(name, onEvent);
      reject(new Error(`${label} was not delivered`));
    }, 3_000);
    socket.once(name, onEvent);
  });
}

async function joinConversationCall(socket: Socket, conversationId: string) {
  expect(await socket.emitWithAck('call:join', { type: 'conversation', id: conversationId })).toMatchObject({
    peers: expect.any(Array),
  });
}

test('call invitations reach only online conversation members and reject abuse', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-invite-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      expect(response.statusCode).toBe(200);
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const [alice, bob, charlie, outsider] = await Promise.all(
      ['invitealice', 'invitebob', 'invitecharlie', 'inviteoutsider'].map(register),
    );
    const createConversation = async (userIds: string[]) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/conversations',
        headers: { cookie: alice.cookie },
        payload: { userIds },
      });
      expect(response.statusCode).toBe(200);
      return response.json().id as string;
    };
    const groupId = await createConversation([bob.id, charlie.id]);
    const directId = await createConversation([charlie.id]);
    const address = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolveSocket, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolveSocket(socket));
        socket.once('connect_error', reject);
      });
    const [aliceSocket, aliceSecond, bobFirst, bobSecond, outsiderSocket] = await Promise.all([
      connectUser(alice.cookie),
      connectUser(alice.cookie),
      connectUser(bob.cookie),
      connectUser(bob.cookie),
      connectUser(outsider.cookie),
    ]);
    const outsiderEvents: Incoming[] = [];
    const senderEvents: Incoming[] = [];
    outsiderSocket.on('call:incoming', (event: Incoming) => outsiderEvents.push(event));
    aliceSocket.on('call:incoming', (event: Incoming) => senderEvents.push(event));
    expect(await aliceSocket.emitWithAck('call:invite', { conversationId: groupId, video: true })).toEqual({
      error: 'Join the call before inviting others',
    });
    await joinConversationCall(aliceSocket, groupId);
    const firstBobInvite = nextEvent<Incoming>(bobFirst, 'call:incoming');
    const secondBobInvite = nextEvent<Incoming>(bobSecond, 'call:incoming');
    const groupAck = await aliceSocket.emitWithAck('call:invite', {
      conversationId: groupId,
      video: true,
    });
    expect(groupAck).toMatchObject({ ok: true, recipients: 1, invitationId: expect.any(String) });
    for (const invite of await Promise.all([firstBobInvite, secondBobInvite])) {
      expect(invite).toMatchObject({
        invitationId: groupAck.invitationId,
        conversationId: groupId,
        fromUserId: alice.id,
        video: true,
        expiresAt: expect.any(Number),
      });
      expect(invite.expiresAt - invite.sentAt).toBe(45_000);
    }
    expect(
      await bobSecond.emitWithAck('call:resolve', {
        invitationId: groupAck.invitationId,
        decision: 'accept',
      }),
    ).toEqual({ error: 'Check the call invitation before accepting' });
    expect(await bobFirst.emitWithAck('call:check', { invitationId: groupAck.invitationId })).toMatchObject({
      ok: true,
      claimExpiresAt: expect.any(Number),
    });
    expect(await bobSecond.emitWithAck('call:check', { invitationId: groupAck.invitationId })).toEqual({
      error: 'Call invitation is being answered on another device',
    });
    expect(await bobSecond.emitWithAck('call:release', { invitationId: groupAck.invitationId })).toEqual({
      error: 'Call invitation is not claimed by this device',
    });
    expect(await bobFirst.emitWithAck('call:release', { invitationId: groupAck.invitationId })).toEqual({
      ok: true,
    });
    expect(await bobSecond.emitWithAck('call:check', { invitationId: groupAck.invitationId })).toMatchObject({
      ok: true,
      claimExpiresAt: expect.any(Number),
    });
    expect(await outsiderSocket.emitWithAck('call:check', { invitationId: groupAck.invitationId })).toEqual({
      error: 'Call invitation is no longer available',
    });
    const firstResolved = nextEvent<{ invitationId: string; decision: string; resolvedBySocketId: string }>(
      bobFirst,
      'call:resolved',
    );
    const secondResolved = nextEvent<{ invitationId: string; decision: string; resolvedBySocketId: string }>(
      bobSecond,
      'call:resolved',
    );
    expect(
      await bobSecond.emitWithAck('call:resolve', {
        invitationId: groupAck.invitationId,
        decision: 'accept',
      }),
    ).toEqual({ ok: true });
    for (const resolved of await Promise.all([firstResolved, secondResolved]))
      expect(resolved).toMatchObject({
        invitationId: groupAck.invitationId,
        decision: 'accept',
        resolvedBySocketId: bobSecond.id,
      });
    expect(
      await bobSecond.emitWithAck('call:resolve', {
        invitationId: groupAck.invitationId,
        decision: 'accept',
      }),
    ).toEqual({ error: 'Call invitation is no longer available' });
    expect(outsiderEvents).toEqual([]);
    expect(senderEvents).toEqual([]);

    await joinConversationCall(aliceSocket, directId);
    expect(
      await aliceSocket.emitWithAck('call:invite', { conversationId: directId, video: false }),
    ).toMatchObject({
      ok: true,
      recipients: 0,
      invitationId: expect.any(String),
    });
    const charlieSocket = await connectUser(charlie.cookie);
    expect(await aliceSocket.emitWithAck('call:invite', { conversationId: directId, video: false })).toEqual({
      error: 'Wait before inviting this conversation again',
    });
    const charlieInvite = nextEvent<Incoming>(charlieSocket, 'call:incoming');
    const afterOfflineCooldown = Date.now() + 20_001;
    const directClock = vi.spyOn(Date, 'now').mockReturnValue(afterOfflineCooldown);
    let directAck: { invitationId: string; ok?: boolean; recipients?: number };
    try {
      directAck = await aliceSocket.emitWithAck('call:invite', {
        conversationId: directId,
        video: false,
      });
    } finally {
      directClock.mockRestore();
    }
    expect(directAck).toMatchObject({ ok: true, recipients: 1, invitationId: expect.any(String) });
    expect(await charlieInvite).toMatchObject({
      invitationId: directAck.invitationId,
      conversationId: directId,
      fromUserId: alice.id,
      video: false,
      sentAt: expect.any(Number),
    });
    expect(await outsiderSocket.emitWithAck('call:cancel', { invitationId: directAck.invitationId })).toEqual(
      {
        error: 'Call invitation is no longer available',
      },
    );
    expect(await aliceSecond.emitWithAck('call:cancel', { invitationId: directAck.invitationId })).toEqual({
      error: 'Call invitation is no longer available',
    });
    const cancelled = nextEvent<{ invitationId: string; reason: string }>(charlieSocket, 'call:cancelled');
    expect(await aliceSocket.emitWithAck('call:cancel', { invitationId: directAck.invitationId })).toEqual({
      ok: true,
    });
    expect(await cancelled).toMatchObject({ invitationId: directAck.invitationId, reason: 'cancelled' });
    expect(await charlieSocket.emitWithAck('call:check', { invitationId: directAck.invitationId })).toEqual({
      error: 'Call invitation is no longer available',
    });
    expect(await aliceSocket.emitWithAck('call:invite', { conversationId: directId, video: false })).toEqual({
      error: 'Wait before inviting this conversation again',
    });

    const nextGroupId = await createConversation([bob.id, charlie.id]);
    await joinConversationCall(aliceSocket, nextGroupId);
    const nextGroupInvites = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<Incoming>(member, 'call:incoming'),
    );
    const nextGroupAck = await aliceSocket.emitWithAck('call:invite', {
      conversationId: nextGroupId,
      video: true,
    });
    expect(nextGroupAck).toMatchObject({ ok: true, recipients: 2, invitationId: expect.any(String) });
    for (const invite of await Promise.all(nextGroupInvites))
      expect(invite.invitationId).toBe(nextGroupAck.invitationId);
    expect(
      await bobFirst.emitWithAck('call:check', { invitationId: nextGroupAck.invitationId }),
    ).toMatchObject({
      ok: true,
      claimExpiresAt: expect.any(Number),
    });
    const withinClaimTime = Date.now() + 20_001;
    const withinClaimClock = vi.spyOn(Date, 'now').mockReturnValue(withinClaimTime);
    try {
      expect(await bobSecond.emitWithAck('call:check', { invitationId: nextGroupAck.invitationId })).toEqual({
        error: 'Call invitation is being answered on another device',
      });
    } finally {
      withinClaimClock.mockRestore();
    }
    const bobResolutions = [bobFirst, bobSecond].map((member) =>
      nextEvent<{ invitationId: string; decision: string }>(member, 'call:resolved'),
    );
    expect(
      await bobFirst.emitWithAck('call:resolve', {
        invitationId: nextGroupAck.invitationId,
        decision: 'decline',
      }),
    ).toEqual({ ok: true });
    for (const resolution of await Promise.all(bobResolutions))
      expect(resolution).toMatchObject({ invitationId: nextGroupAck.invitationId, decision: 'decline' });
    expect(
      await charlieSocket.emitWithAck('call:check', { invitationId: nextGroupAck.invitationId }),
    ).toMatchObject({
      ok: true,
      claimExpiresAt: expect.any(Number),
    });
    const charlieResolved = nextEvent<{ invitationId: string; decision: string }>(
      charlieSocket,
      'call:resolved',
    );
    expect(
      await charlieSocket.emitWithAck('call:resolve', {
        invitationId: nextGroupAck.invitationId,
        decision: 'accept',
      }),
    ).toEqual({ ok: true });
    expect(await charlieResolved).toMatchObject({
      invitationId: nextGroupAck.invitationId,
      decision: 'accept',
    });

    const replacementGroupId = await createConversation([bob.id, charlie.id]);
    await joinConversationCall(aliceSocket, replacementGroupId);
    const firstReplacementInvites = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<Incoming>(member, 'call:incoming'),
    );
    const firstReplacementAck = await aliceSocket.emitWithAck('call:invite', {
      conversationId: replacementGroupId,
      video: false,
    });
    await Promise.all(firstReplacementInvites);
    const replaced = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<{ invitationId: string; reason: string }>(member, 'call:cancelled'),
    );
    const secondReplacementInvites = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<Incoming>(member, 'call:incoming'),
    );
    const advancedTime = Date.now() + 20_001;
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(advancedTime);
    let secondReplacementAck: { invitationId: string };
    try {
      secondReplacementAck = await aliceSocket.emitWithAck('call:invite', {
        conversationId: replacementGroupId,
        video: false,
      });
    } finally {
      dateSpy.mockRestore();
    }
    expect(secondReplacementAck).toMatchObject({ ok: true, recipients: 2, invitationId: expect.any(String) });
    for (const cancelledInvite of await Promise.all(replaced))
      expect(cancelledInvite).toMatchObject({
        invitationId: firstReplacementAck.invitationId,
        reason: 'replaced',
      });
    for (const invite of await Promise.all(secondReplacementInvites))
      expect(invite.invitationId).toBe(secondReplacementAck.invitationId);
    expect(
      await bobFirst.emitWithAck('call:check', { invitationId: firstReplacementAck.invitationId }),
    ).toEqual({ error: 'Call invitation is no longer available' });
    const replacementCancelled = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<{ invitationId: string; reason: string }>(member, 'call:cancelled'),
    );
    expect(
      await aliceSocket.emitWithAck('call:cancel', { invitationId: secondReplacementAck.invitationId }),
    ).toEqual({ ok: true });
    for (const cancelledInvite of await Promise.all(replacementCancelled))
      expect(cancelledInvite).toMatchObject({
        invitationId: secondReplacementAck.invitationId,
        reason: 'cancelled',
      });

    const leaveGroupId = await createConversation([bob.id, charlie.id]);
    await joinConversationCall(aliceSocket, leaveGroupId);
    const leaveInvites = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<Incoming>(member, 'call:incoming'),
    );
    const leaveAck = await aliceSocket.emitWithAck('call:invite', {
      conversationId: leaveGroupId,
      video: false,
    });
    await Promise.all(leaveInvites);
    const leaveCancelled = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<{ invitationId: string; reason: string }>(member, 'call:cancelled'),
    );
    aliceSocket.emit('call:leave', { type: 'conversation', id: leaveGroupId });
    for (const cancelledInvite of await Promise.all(leaveCancelled))
      expect(cancelledInvite).toMatchObject({ invitationId: leaveAck.invitationId, reason: 'cancelled' });

    expect(await outsiderSocket.emitWithAck('call:invite', { conversationId: groupId, video: true })).toEqual(
      { error: 'Conversation call access denied' },
    );
    expect(await aliceSocket.emitWithAck('call:invite', { conversationId: groupId, video: 'yes' })).toEqual({
      error: 'Invalid call invitation',
    });

    const blocked = await server.app.inject({
      method: 'POST',
      url: `/api/blocks/${bob.id}`,
      headers: { cookie: alice.cookie },
    });
    expect(blocked.statusCode).toBe(200);
    // 0.50: blocking is only between the two people; the group call is still open (the invite limit applies).
    expect(
      await aliceSocket.emitWithAck('call:invite', { conversationId: groupId, video: true }),
    ).not.toEqual({ error: 'Conversation call access denied' });
    const unblocked = await server.app.inject({
      method: 'DELETE',
      url: `/api/blocks/${bob.id}`,
      headers: { cookie: alice.cookie },
    });
    expect(unblocked.statusCode).toBe(200);
    const disconnectGroupId = await createConversation([bob.id, charlie.id]);
    await joinConversationCall(aliceSocket, disconnectGroupId);
    const disconnectInvites = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<Incoming>(member, 'call:incoming'),
    );
    const disconnectAck = await aliceSocket.emitWithAck('call:invite', {
      conversationId: disconnectGroupId,
      video: true,
    });
    await Promise.all(disconnectInvites);
    const disconnectCancelled = [bobFirst, bobSecond, charlieSocket].map((member) =>
      nextEvent<{ invitationId: string; reason: string }>(member, 'call:cancelled'),
    );
    aliceSocket.disconnect();
    for (const cancelledInvite of await Promise.all(disconnectCancelled))
      expect(cancelledInvite).toMatchObject({
        invitationId: disconnectAck.invitationId,
        reason: 'caller-disconnected',
      });
    expect(await bobFirst.emitWithAck('call:check', { invitationId: disconnectAck.invitationId })).toEqual({
      error: 'Call invitation is no longer available',
    });
    expect(outsiderEvents).toEqual([]);
    expect(senderEvents).toEqual([]);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    if (resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`))
      rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);

test('unanswered call invitations expire and cannot be accepted afterward', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-invite-expiry-'));
  const server = await createNexusServer({
    dataDir,
    port: 0,
    callInviteTtlMs: 500,
    callInviteClaimTtlMs: 1_500,
  });
  const sockets: Socket[] = [];
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      expect(response.statusCode).toBe(200);
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const caller = await register('expirycaller');
    const recipient = await register('expiryrecipient');
    const third = await register('expirythird');
    const conversation = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: caller.cookie },
      payload: { userIds: [recipient.id] },
    });
    expect(conversation.statusCode).toBe(200);
    const conversationId = conversation.json().id as string;
    const createGroup = async () => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/conversations',
        headers: { cookie: caller.cookie },
        payload: { userIds: [recipient.id, third.id] },
      });
      expect(response.statusCode).toBe(200);
      return response.json().id as string;
    };
    const address = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolveSocket, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolveSocket(socket));
        socket.once('connect_error', reject);
      });
    const [callerSocket, recipientSocket, thirdSocket] = await Promise.all([
      connectUser(caller.cookie),
      connectUser(recipient.cookie),
      connectUser(third.cookie),
    ]);
    await joinConversationCall(callerSocket, conversationId);
    const incoming = nextEvent<Incoming>(recipientSocket, 'call:incoming');
    const cancelled = nextEvent<{ invitationId: string; reason: string }>(
      recipientSocket,
      'call:cancelled',
      'unanswered expiry',
    );
    const ack = await callerSocket.emitWithAck('call:invite', { conversationId, video: false });
    expect(ack).toMatchObject({ ok: true, recipients: 1, invitationId: expect.any(String) });
    expect((await incoming).expiresAt).toBeGreaterThan(0);
    expect(await cancelled).toMatchObject({ invitationId: ack.invitationId, reason: 'expired' });
    expect(await recipientSocket.emitWithAck('call:check', { invitationId: ack.invitationId })).toEqual({
      error: 'Call invitation is no longer available',
    });
    expect(
      await recipientSocket.emitWithAck('call:resolve', {
        invitationId: ack.invitationId,
        decision: 'accept',
      }),
    ).toEqual({ error: 'Call invitation is no longer available' });

    const groupId = await createGroup();
    await joinConversationCall(callerSocket, groupId);
    const recipientIncoming = nextEvent<Incoming>(recipientSocket, 'call:incoming');
    const thirdIncoming = nextEvent<Incoming>(thirdSocket, 'call:incoming');
    const thirdExpired = nextEvent<{ invitationId: string; reason: string }>(
      thirdSocket,
      'call:cancelled',
      'unclaimed group expiry',
    );
    const groupAck = await callerSocket.emitWithAck('call:invite', { conversationId: groupId, video: true });
    await Promise.all([recipientIncoming, thirdIncoming]);
    const claim = await recipientSocket.emitWithAck('call:check', { invitationId: groupAck.invitationId });
    expect(claim).toMatchObject({ ok: true, claimExpiresAt: expect.any(Number) });
    expect(await thirdExpired).toMatchObject({ invitationId: groupAck.invitationId, reason: 'expired' });
    expect(await recipientSocket.emitWithAck('call:check', { invitationId: groupAck.invitationId })).toEqual(
      claim,
    );
    const resolved = nextEvent<{ invitationId: string; decision: string }>(recipientSocket, 'call:resolved');
    expect(
      await recipientSocket.emitWithAck('call:resolve', {
        invitationId: groupAck.invitationId,
        decision: 'accept',
      }),
    ).toEqual({ ok: true });
    expect(await resolved).toMatchObject({ invitationId: groupAck.invitationId, decision: 'accept' });

    const timeoutGroupId = await createGroup();
    await joinConversationCall(callerSocket, timeoutGroupId);
    const timeoutIncoming = nextEvent<Incoming>(recipientSocket, 'call:incoming');
    const timeoutAck = await callerSocket.emitWithAck('call:invite', {
      conversationId: timeoutGroupId,
      video: false,
    });
    await timeoutIncoming;
    const timeoutClaim = await recipientSocket.emitWithAck('call:check', {
      invitationId: timeoutAck.invitationId,
    });
    expect(timeoutClaim).toMatchObject({ ok: true, claimExpiresAt: expect.any(Number) });
    const claimCancelled = nextEvent<{ invitationId: string; reason: string }>(
      recipientSocket,
      'call:cancelled',
      'claim deadline expiry',
    );
    expect(await claimCancelled).toMatchObject({ invitationId: timeoutAck.invitationId, reason: 'expired' });
    expect(
      await recipientSocket.emitWithAck('call:check', { invitationId: timeoutAck.invitationId }),
    ).toEqual({
      error: 'Call invitation is no longer available',
    });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    if (resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`))
      rmSync(dataDir, { recursive: true, force: true });
  }
}, 10_000);

// 0.74.1 (feedback: "when i click answer it only opens the app"): someone with Orbit closed is rung on their phone;
// Answer opens Orbit, which asks for that chat's ringing call and answers it. A device coming online doesn't ring by
// itself, an answered call can't be picked up again, and someone the call doesn't ring gets nothing.
test('Answer on a phone: Orbit opened late is handed the ringing call and answers it', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-pending-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      expect(response.statusCode).toBe(200);
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const [caller, phone, outsider] = await Promise.all(
      ['pendcaller', 'pendphone', 'pendoutsider'].map(register),
    );
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { cookie: caller.cookie },
      payload: { userIds: [phone.id] },
    });
    const conversationId = created.json().id as string;
    const address = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolveSocket, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolveSocket(socket));
        socket.once('connect_error', reject);
      });
    const callerSocket = await connectUser(caller.cookie);
    await joinConversationCall(callerSocket, conversationId);
    // The phone's owner has Orbit closed: nobody online to ring.
    const invite = (await callerSocket.emitWithAck('call:invite', { conversationId, video: false })) as {
      invitationId: string;
      recipients: number;
    };
    expect(invite).toMatchObject({ invitationId: expect.any(String), recipients: 0 });

    // Answer opens Orbit: it connects (no ring by itself), asks for this chat's call, and accepts it.
    const phoneSocket = await connectUser(phone.cookie);
    let rangByItself = false;
    phoneSocket.on('call:incoming', () => (rangByItself = true));
    const outsiderSocket = await connectUser(outsider.cookie);
    expect(await outsiderSocket.emitWithAck('call:pending', { conversationId })).toEqual({
      error: 'The call is no longer ringing',
    });
    const pending = (await phoneSocket.emitWithAck('call:pending', { conversationId })) as {
      invite: Incoming;
    };
    expect(pending.invite).toMatchObject({
      invitationId: invite.invitationId,
      conversationId,
      fromUserId: caller.id,
      video: false,
      expiresAt: expect.any(Number),
    });
    expect(await phoneSocket.emitWithAck('call:check', { invitationId: invite.invitationId })).toMatchObject({
      ok: true,
    });
    expect(
      await phoneSocket.emitWithAck('call:resolve', {
        invitationId: invite.invitationId,
        decision: 'accept',
      }),
    ).toEqual({ ok: true });
    expect(rangByItself).toBe(false);
    // Answered: it can't be handed over again.
    expect(await phoneSocket.emitWithAck('call:pending', { conversationId })).toEqual({
      error: 'The call is no longer ringing',
    });
    expect(await phoneSocket.emitWithAck('call:pending', { conversationId: 'not valid!' })).toEqual({
      error: 'Invalid call',
    });
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    if (resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`))
      rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);

// 0.81.1 (security): the 20 s wait was per list of ids, so a made-up id (or another list) rang someone nonstop.
test('the ring wait is per person: made-up ids, other lists or the whole chat can’t ring them sooner', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-call-ring-wait-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const sockets: Socket[] = [];
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      expect(response.statusCode).toBe(200);
      return {
        id: response.json().user.id as string,
        cookie: response.headers['set-cookie']!.toString().split(';')[0],
      };
    };
    const [caller, victim, third] = await Promise.all(
      ['ringwaitcaller', 'ringwaitvictim', 'ringwaitthird'].map(register),
    );
    const createConversation = async (userIds: string[]) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/conversations',
        headers: { cookie: caller.cookie },
        payload: { userIds },
      });
      expect(response.statusCode).toBe(200);
      return response.json().id as string;
    };
    const directId = await createConversation([victim.id]);
    const groupId = await createConversation([victim.id, third.id]);
    const address = await server.start();
    const connectUser = (cookie: string) =>
      new Promise<Socket>((resolveSocket, reject) => {
        const socket = connect(address, { extraHeaders: { cookie }, transports: ['websocket'] });
        sockets.push(socket);
        socket.once('connect', () => resolveSocket(socket));
        socket.once('connect_error', reject);
      });
    const [callerSocket, victimSocket, thirdSocket] = await Promise.all([
      connectUser(caller.cookie),
      connectUser(victim.cookie),
      connectUser(third.cookie),
    ]);
    const rings: Incoming[] = [];
    victimSocket.on('call:incoming', (event: Incoming) => rings.push(event));
    const ring = (conversationId: string, userIds?: string[]) =>
      callerSocket.emitWithAck('call:invite', { conversationId, video: false, ...(userIds && { userIds }) });

    await joinConversationCall(callerSocket, directId);
    const directRing = nextEvent<Incoming>(victimSocket, 'call:incoming');
    expect(await ring(directId, [victim.id])).toMatchObject({ ok: true, recipientIds: [victim.id] });
    await directRing;
    expect(await ring(directId, [victim.id, randomUUID()])).toEqual({ error: 'Invalid call invitation' });
    expect(await ring(directId, [victim.id, caller.id])).toEqual({
      error: 'Wait a moment before ringing them again',
    });
    expect(await ring(directId)).toEqual({ error: 'Wait before inviting this conversation again' });

    // In a group, another list with them in it rings only the others.
    await joinConversationCall(callerSocket, groupId);
    const groupRing = nextEvent<Incoming>(victimSocket, 'call:incoming');
    expect(await ring(groupId, [victim.id])).toMatchObject({ ok: true, recipientIds: [victim.id] });
    await groupRing;
    const thirdRing = nextEvent<Incoming>(thirdSocket, 'call:incoming');
    expect(await ring(groupId, [victim.id, third.id])).toMatchObject({ ok: true, recipientIds: [third.id] });
    await thirdRing;
    expect(await ring(groupId)).toEqual({ error: 'Wait before inviting this conversation again' });
    // Time for a stray ring to arrive.
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    expect(rings).toHaveLength(2);
  } finally {
    for (const socket of sockets) socket.disconnect();
    await server.stop();
    if (resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`))
      rmSync(dataDir, { recursive: true, force: true });
  }
}, 15_000);
