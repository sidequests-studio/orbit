import { expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createNexusServer } from './index';

test('shared files and activity paginate complete DM history, including thread replies', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-panels-'));
  const server = await createNexusServer({ dataDir });
  const request = async (
    method: 'GET' | 'POST' | 'DELETE' | 'PUT',
    url: string,
    cookie?: string,
    payload?: object,
  ) => {
    const response = await server.app.inject({ method, url, headers: cookie ? { cookie } : {}, payload });
    return {
      status: response.statusCode,
      body: response.json() as any,
      cookie: response.headers['set-cookie']?.toString().split(';')[0],
    };
  };
  const register = async (username: string) => {
    const response = await request('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    expect(response.status).toBe(200);
    return { id: response.body.user.id as string, cookie: response.cookie! };
  };
  try {
    const alice = await register('panelalice');
    const bob = await register('panelbob');
    const charlie = await register('panelcharlie');
    const conversation = await request('POST', '/api/conversations', alice.cookie, { userIds: [bob.id] });
    expect(conversation.status).toBe(200);
    const scope = `/api/messages/conversation/${conversation.body.id}`;
    const send = async (body: string) => {
      const response = await request('POST', scope, alice.cookie, { body, clientNonce: randomUUID() });
      expect(response.status).toBe(200);
      return response.body.id as string;
    };
    const root = await send('Thread root');
    const reply = await request('POST', `/api/threads/${root}`, bob.cookie, {
      body: 'Thread reply',
      clientNonce: randomUUID(),
    });
    expect(reply.status).toBe(200);
    const messageIds = [root, reply.body.id as string];
    for (let index = 0; index < 31; index++) messageIds.push(await send(`History ${index}`));
    const deletedMessage = messageIds.at(-1)!;

    // The panel read path is independent of the upload transport. Seed real files
    // directly so this fixture can exercise a page boundary without upload throttling.
    const insertFile = server.database.sqlite.prepare(
      'INSERT INTO attachments (id,owner_id,message_id,file_name,mime,size,relative_path,created_at) VALUES (?,?,?,?,?,?,?,?)',
    );
    const fileIds: string[] = [];
    for (const messageId of messageIds.slice(0, 4)) {
      for (let index = 0; index < 8; index++) {
        const fileId = randomUUID();
        writeFileSync(join(dataDir, 'uploads', fileId), 'x');
        insertFile.run(fileId, alice.id, messageId, `${fileId}.txt`, 'text/plain', 1, fileId, Date.now());
        fileIds.push(fileId);
      }
    }
    const deletedFile = randomUUID();
    writeFileSync(join(dataDir, 'uploads', deletedFile), 'x');
    insertFile.run(
      deletedFile,
      alice.id,
      deletedMessage,
      'deleted.txt',
      'text/plain',
      1,
      deletedFile,
      Date.now(),
    );
    expect((await request('DELETE', `/api/messages/${deletedMessage}`, alice.cookie)).status).toBe(200);

    const firstActivity = await request('GET', `${scope}/activity`, bob.cookie);
    expect(firstActivity.status).toBe(200);
    expect(firstActivity.body.items).toHaveLength(30);
    expect(firstActivity.body.hasMore).toBe(true);
    expect(firstActivity.body.nextCursor).toBe(firstActivity.body.items.at(-1).id);
    const olderActivity = await request(
      'GET',
      `${scope}/activity?before=${firstActivity.body.nextCursor}`,
      bob.cookie,
    );
    expect(olderActivity.status).toBe(200);
    expect(olderActivity.body.items).toHaveLength(2);
    expect(olderActivity.body).toMatchObject({ hasMore: false, nextCursor: null });
    const activityIds = [...firstActivity.body.items, ...olderActivity.body.items].map((item) => item.id);
    expect(new Set(activityIds).size).toBe(32);
    expect(activityIds).toContain(reply.body.id);
    expect(activityIds).not.toContain(deletedMessage);
    expect(
      firstActivity.body.items.every((item: { deletedAt: number | null }) => item.deletedAt === null),
    ).toBe(true);

    const firstFiles = await request('GET', `${scope}/files`, bob.cookie);
    expect(firstFiles.status).toBe(200);
    expect(firstFiles.body.items).toHaveLength(30);
    expect(firstFiles.body.hasMore).toBe(true);
    expect(firstFiles.body.nextCursor).toBe(firstFiles.body.items.at(-1).attachment.id);
    const olderFiles = await request(
      'GET',
      `${scope}/files?before=${firstFiles.body.nextCursor}`,
      bob.cookie,
    );
    expect(olderFiles.status).toBe(200);
    expect(olderFiles.body.items).toHaveLength(2);
    expect(olderFiles.body).toMatchObject({ hasMore: false, nextCursor: null });
    const listedFiles = [...firstFiles.body.items, ...olderFiles.body.items];
    expect(new Set(listedFiles.map((item) => item.attachment.id))).toEqual(new Set(fileIds));
    expect(listedFiles.some((item) => item.message.id === reply.body.id)).toBe(true);
    expect(
      listedFiles.every((item) => item.attachment.url === `/api/attachments/${item.attachment.id}`),
    ).toBe(true);
    expect((await request('GET', `${scope}/files?before=${deletedFile}`, bob.cookie)).status).toBe(400);
    for (const panel of ['activity', 'files']) {
      expect((await request('GET', `${scope}/${panel}`, charlie.cookie)).status).toBe(403);
      expect((await request('GET', `${scope}/${panel}`)).status).toBe(401);
    }

    const group = await request('POST', '/api/conversations', alice.cookie, {
      userIds: [bob.id, charlie.id],
      name: 'Group',
    });
    expect(group.status).toBe(200);
    const groupScope = `/api/messages/conversation/${group.body.id}`;
    const groupMessage = await request('POST', groupScope, alice.cookie, {
      body: 'Group message',
      clientNonce: randomUUID(),
    });
    expect(groupMessage.status).toBe(200);
    const groupFile = randomUUID();
    writeFileSync(join(dataDir, 'uploads', groupFile), 'x');
    insertFile.run(
      groupFile,
      alice.id,
      groupMessage.body.id,
      'group.txt',
      'text/plain',
      1,
      groupFile,
      Date.now(),
    );
    expect((await request('GET', `${groupScope}/files`, bob.cookie)).body.items[0].attachment.id).toBe(
      groupFile,
    );
    expect((await request('GET', `${groupScope}/activity`, charlie.cookie)).body.items[0].id).toBe(
      groupMessage.body.id,
    );
    expect((await request('GET', `${scope}/files?before=${groupFile}`, bob.cookie)).status).toBe(400);
    expect(
      (await request('GET', `${scope}/activity?before=${groupMessage.body.id}`, bob.cookie)).status,
    ).toBe(400);
    expect((await request('POST', `/api/conversations/${group.body.id}/leave`, bob.cookie, {})).status).toBe(
      200,
    );
    expect((await request('GET', `${groupScope}/files`, bob.cookie)).status).toBe(403);
    expect((await request('GET', `${groupScope}/activity`, bob.cookie)).status).toBe(403);

    const createdServer = await request('POST', '/api/servers', alice.cookie, { name: 'Panels server' });
    expect(createdServer.status).toBe(200);
    const serverId = createdServer.body.id as string;
    const invite = await request('POST', `/api/servers/${serverId}/invites`, alice.cookie, {});
    expect((await request('POST', `/api/invites/${invite.body.code}/join`, bob.cookie, {})).status).toBe(200);
    const channel = await request('POST', `/api/servers/${serverId}/channels`, alice.cookie, {
      name: 'notes',
      type: 'text',
      private: true,
    });
    const channelScope = `/api/messages/channel/${channel.body.id}`;
    const channelMessage = await request('POST', channelScope, alice.cookie, {
      body: 'Channel message',
      clientNonce: randomUUID(),
    });
    const channelFile = randomUUID();
    writeFileSync(join(dataDir, 'uploads', channelFile), 'x');
    insertFile.run(
      channelFile,
      alice.id,
      channelMessage.body.id,
      'channel.txt',
      'text/plain',
      1,
      channelFile,
      Date.now(),
    );
    expect((await request('GET', `${channelScope}/files`, alice.cookie)).body.items[0].attachment.id).toBe(
      channelFile,
    );
    expect((await request('GET', `${channelScope}/activity`, alice.cookie)).body.items[0].id).toBe(
      channelMessage.body.id,
    );
    expect((await request('GET', `${channelScope}/files`, bob.cookie)).status).toBe(403);
    expect((await request('GET', `${channelScope}/activity`, bob.cookie)).status).toBe(403);
    expect(
      (
        await request('PUT', `/api/channels/${channel.body.id}/permissions`, alice.cookie, {
          subjectType: 'member',
          subjectId: bob.id,
          view: 'allow',
        })
      ).status,
    ).toBe(200);
    expect((await request('GET', `${channelScope}/files`, bob.cookie)).status).toBe(200);
    expect((await request('GET', `${channelScope}/activity`, bob.cookie)).status).toBe(200);
    const voice = await request('POST', `/api/servers/${serverId}/channels`, alice.cookie, {
      name: 'voice',
      type: 'voice',
    });
    expect((await request('GET', `/api/messages/channel/${voice.body.id}/files`, alice.cookie)).status).toBe(
      400,
    );
    expect(
      (await request('GET', `/api/messages/channel/${voice.body.id}/activity`, alice.cookie)).status,
    ).toBe(400);
  } finally {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
