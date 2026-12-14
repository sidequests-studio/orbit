// 0.68.1 (4 Dec 2026): end-to-end encryption, part 2 — files, pictures and voice messages in direct and group
// chats. The sender's app seals a file before uploading it; the host must keep only unreadable bytes under a
// random name, and must keep readable files out of encrypted chats.
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import {
  E2EE_FILES_NEEDED,
  SEALED_MIME,
  generateAccountKeys,
  lockBackup,
  newChatKey,
  newFileKey,
  newRecoveryKey,
  openFile,
  openMessage,
  publicAccountKeys,
  readEnvelope,
  readSealedFiles,
  sealFile,
  sealMessage,
  sealedSize,
  wrapChatKey,
  chatKeyCommit,
  type AccountKeys,
  type SealedContent,
  type SealedFile,
} from '../shared/e2ee';
import type { E2eeChatState, Message } from '../shared/types';

test('0.68.1: files in encrypted chats — the host holds sealed bytes only and refuses readable files there', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-e2ee-files-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  const request = (method: 'GET' | 'POST' | 'PUT', url: string, cookie: string, payload?: object) =>
    host.app.inject({ method, url, headers: { cookie }, payload });
  type Person = { id: string; cookie: string; keys: AccountKeys };
  const register = async (username: string): Promise<Person> => {
    const response = await request('POST', '/api/auth/register', '', {
      username,
      displayName: username,
      password: 'test-password-123',
    });
    const person = {
      id: response.json().user.id as string,
      cookie: response.headers['set-cookie']!.toString().split(';')[0],
      keys: await generateAccountKeys(),
    };
    await request('PUT', '/api/e2ee/me', person.cookie, {
      keys: await publicAccountKeys(person.id, person.keys),
      backup: await lockBackup(person.id, await newRecoveryKey(), person.keys),
    });
    return person;
  };
  const me = (person: Person) => ({ userId: person.id, keys: person.keys });
  const upload = (person: Person, bytes: Uint8Array, filename: string, mime: string) => {
    const boundary = `orbit-${crypto.randomUUID()}`;
    return host.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: person.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
        ),
        bytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
  };
  /** What an app does with a file for an encrypted chat: seal it, upload it under its random name. */
  const uploadSealed = async (person: Person, plain: Uint8Array<ArrayBuffer>, name: string, mime: string) => {
    const { tag, key } = newFileKey();
    const sealed = new Uint8Array(await (await sealFile(new Blob([plain]), key)).arrayBuffer());
    const response = await upload(person, sealed, tag, SEALED_MIME);
    expect(response.statusCode, response.body).toBe(200);
    const file: SealedFile = { tag, key, name, mime, size: plain.length };
    return { id: response.json().id as string, file };
  };
  const send = async (
    person: Person,
    chatId: string,
    chatKey: Uint8Array<ArrayBuffer> | null,
    content: SealedContent,
    extra: object = {},
  ) => {
    const clientNonce = crypto.randomUUID();
    return request('POST', `/api/messages/conversation/${chatId}`, person.cookie, {
      clientNonce,
      ...(chatKey
        ? { e2ee: await sealMessage(content, { chatId, epoch: 1, chatKey, nonce: clientNonce }, me(person)) }
        : { body: content.text, mentionRefs: [] }),
      ...extra,
    });
  };
  const encrypt = async (person: Person, chatId: string) => {
    const chatKey = newChatKey();
    const chat = (await request('GET', `/api/e2ee/chats/${chatId}`, person.cookie)).json() as E2eeChatState;
    const keys: Record<string, unknown> = {};
    for (const [userId, published] of Object.entries(chat.members))
      keys[userId] = await wrapChatKey(chatKey, { chatId, epoch: 1 }, { userId, dh: published!.dh }, me(person));
    expect(
      (
        await request('POST', `/api/e2ee/chats/${chatId}/epochs`, person.cookie, {
          epoch: 1,
          keys,
          commit: await chatKeyCommit(chatKey, chatId, 1),
        })
      ).statusCode,
    ).toBe(200);
    return chatKey;
  };

  try {
    const amy = await register('ef_amy');
    const bo = await register('ef_bo');
    const cy = await register('ef_cy');
    expect((await request('GET', '/api/bootstrap', amy.cookie)).json().features).toContain('e2ee-files');
    const newGroup = async () =>
      ((await request('POST', '/api/conversations', amy.cookie, { userIds: [bo.id, cy.id] })).json() as { id: string })
        .id;
    const secretChat = await newGroup();
    const otherSecretChat = await newGroup();
    const plainChat = await newGroup();
    const key = await encrypt(amy, secretChat);
    const otherKey = await encrypt(bo, otherSecretChat);

    // A sealed file: the host stores unreadable bytes under the random name, nothing of the real one.
    const words = 'the door code is 4471 — do not write it down';
    const plain = new TextEncoder().encode(words.repeat(40));
    const sealed = await uploadSealed(amy, plain, 'door code.txt', 'text/plain');
    const stored = host.database.sqlite
      .prepare('SELECT file_name, mime, size FROM attachments WHERE id=?')
      .get(sealed.id) as { file_name: string; mime: string; size: number };
    expect(stored).toEqual({ file_name: sealed.file.tag, mime: SEALED_MIME, size: sealedSize(plain.length) });
    for (const name of readdirSync(join(dataDir, 'uploads')))
      expect(readFileSync(join(dataDir, 'uploads', name)).includes('door code')).toBe(false);
    // A sealed upload must come under a random name (never the real one).
    expect((await upload(amy, plain, 'door code.txt', SEALED_MIME)).statusCode).toBe(400);

    // It goes out with the message that carries its key; a member downloads the bytes and opens them.
    const sent = await send(amy, secretChat, key, { text: 'here', files: [sealed.file] }, { attachmentIds: [sealed.id] });
    expect(sent.statusCode, sent.body).toBe(200);
    const forBo = (
      (await request('GET', `/api/messages/conversation/${secretChat}`, bo.cookie)).json().messages as Message[]
    ).find((item) => item.id === sent.json().id)!;
    expect(forBo.attachments).toEqual([
      expect.objectContaining({ name: sealed.file.tag, mime: SEALED_MIME, size: sealedSize(plain.length) }),
    ]);
    const amySign = (await request('GET', `/api/e2ee/users?ids=${amy.id}`, bo.cookie)).json()[amy.id].sign;
    const [meta] = readSealedFiles((await openMessage(readEnvelope(forBo.e2ee)!, key, amySign)).files);
    expect(meta).toMatchObject({ name: 'door code.txt', mime: 'text/plain', size: plain.length });
    const download = await host.app.inject({
      method: 'GET',
      url: forBo.attachments[0].url,
      headers: { cookie: bo.cookie },
    });
    expect(download.headers['content-disposition']).toMatch(/^attachment/);
    const opened = await new Blob(await openFile(new Blob([new Uint8Array(download.rawPayload)]), meta)).text();
    expect(opened).toBe(words.repeat(40));

    // A readable file can't go into an encrypted chat — not beside an envelope, not from the saved GIFs,
    // and not with the one kind of readable message an encrypted chat still takes (/coin).
    const readable = (await upload(amy, plain, 'notes.txt', 'text/plain')).json().id as string;
    for (const extra of [{ attachmentIds: [readable] }, { mediaLibraryIds: [crypto.randomUUID()] }]) {
      const refused = await send(amy, secretChat, key, { text: 'oops' }, extra);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error).toBe(E2EE_FILES_NEEDED);
    }
    const coin = await send(amy, secretChat, null, { text: '/coin' }, { attachmentIds: [readable] });
    expect(coin.json().error).toBe(E2EE_FILES_NEEDED);
    // And a sealed file is of no use in a readable message.
    const lone = await uploadSealed(amy, plain, 'x.txt', 'text/plain');
    expect((await send(amy, plainChat, null, { text: 'hi' }, { attachmentIds: [lone.id] })).statusCode).toBe(400);

    // Forwarding. Encrypted chat → encrypted chat: the sealed bytes go along (the new envelope carries the key).
    const forwarded = await send(
      bo,
      otherSecretChat,
      otherKey,
      { text: 'here', files: [meta] },
      { forwardedFrom: forBo.id },
    );
    expect(forwarded.json().attachments).toEqual([expect.objectContaining({ name: sealed.file.tag, mime: SEALED_MIME })]);
    // Encrypted chat → readable chat: the sealed bytes stay behind (the app sends a copy it opened itself).
    const outward = await send(bo, plainChat, null, { text: 'here' }, { forwardedFrom: forBo.id });
    expect(outward.statusCode, outward.body).toBe(200);
    expect(outward.json().attachments).toEqual([]);
    // Readable chat → encrypted chat: the readable file stays behind; the app's sealed copy goes instead.
    const plainMessage = await send(amy, plainChat, null, { text: 'notes' }, { attachmentIds: [readable] });
    expect(plainMessage.json().attachments).toHaveLength(1);
    const copy = await uploadSealed(bo, plain, 'notes.txt', 'text/plain');
    const inward = await send(
      bo,
      secretChat,
      key,
      { text: 'notes', files: [copy.file] },
      { forwardedFrom: plainMessage.json().id, attachmentIds: [copy.id] },
    );
    expect(inward.json().attachments).toEqual([expect.objectContaining({ name: copy.file.tag, mime: SEALED_MIME })]);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});
