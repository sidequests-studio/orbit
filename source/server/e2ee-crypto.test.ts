import { describe, expect, test } from 'vitest';
import {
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
  readRecoveryKey,
  safetyNumber,
  sameCode,
  sealMessage,
  unwrapChatKey,
  verifyPublicAccountKeys,
  wrapChatKey,
  fromBase64,
  toBase64,
  FILE_PIECE,
  MAX_MESSAGE_TEXT,
  SEALED_TAG,
  newFileKey,
  openFile,
  readSealedFiles,
  safeFileName,
  sealFile,
  sealedSize,
  callSecrets,
  checkDescription,
  proveDescription,
  sdpFingerprints,
} from '../shared/e2ee';

const chat = { chatId: 'chat-1', epoch: 1 };

describe('0.68 end-to-end encryption: the building blocks', () => {
  test('a recovery key survives typing it back with spaces, lower case and look-alike letters', async () => {
    const key = await newRecoveryKey();
    expect(key).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){12}[0-9A-HJKMNP-TV-Z]{4}$/);
    const typed = key.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o').replace(/1/g, 'l');
    expect(await readRecoveryKey(typed)).toEqual(await readRecoveryKey(key));
    // One wrong character is caught by the checksum (almost always: 1 in 65,536 slips through).
    const wrong = (key[0] === 'A' ? 'B' : 'A') + key.slice(1);
    expect(await readRecoveryKey(wrong)).toBeNull();
    expect(await readRecoveryKey('not a key')).toBeNull();
  });

  test('the backup opens only with its own recovery key and for its own account', async () => {
    const keys = await generateAccountKeys();
    const recovery = await newRecoveryKey();
    const backup = await lockBackup('amy', recovery, keys);
    const opened = await openBackup('amy', recovery, backup);
    expect(opened.signPublic).toBe(keys.signPublic);
    expect(opened.dhPublic).toBe(keys.dhPublic);
    await expect(openBackup('amy', await newRecoveryKey(), backup)).rejects.toThrow(/doesn’t open/);
    await expect(openBackup('bo', recovery, backup)).rejects.toThrow(/doesn’t open/);
  });

  test('published keys carry a proof that ties them to the account', async () => {
    const keys = await generateAccountKeys();
    const published = await publicAccountKeys('amy', keys);
    expect(await verifyPublicAccountKeys('amy', published)).toBe(true);
    expect(await verifyPublicAccountKeys('bo', published)).toBe(false);
    const other = await generateAccountKeys();
    expect(await verifyPublicAccountKeys('amy', { ...published, dh: other.dhPublic })).toBe(false);
  });

  test('a chat key locked for a member opens only for that member and only if a member signed it', async () => {
    const amy = { userId: 'amy', keys: await generateAccountKeys() };
    const bo = { userId: 'bo', keys: await generateAccountKeys() };
    const cy = { userId: 'cy', keys: await generateAccountKeys() };
    const chatKey = newChatKey();
    const forBo = await wrapChatKey(chatKey, chat, { userId: 'bo', dh: bo.keys.dhPublic }, amy);
    expect(await unwrapChatKey(forBo, chat, bo, amy.keys.signPublic)).toEqual(chatKey);
    // Someone else can't open it, and it can't be moved to another epoch or chat.
    await expect(unwrapChatKey(forBo, chat, cy, amy.keys.signPublic)).rejects.toThrow();
    await expect(unwrapChatKey(forBo, { ...chat, epoch: 2 }, bo, amy.keys.signPublic)).rejects.toThrow();
    await expect(
      unwrapChatKey(forBo, { ...chat, chatId: 'chat-2' }, bo, amy.keys.signPublic),
    ).rejects.toThrow();
    // A key the host made itself (signed by nobody we know) is refused before it's used.
    const host = await generateAccountKeys();
    const planted = await wrapChatKey(
      newChatKey(),
      chat,
      { userId: 'bo', dh: bo.keys.dhPublic },
      {
        userId: 'amy',
        keys: host,
      },
    );
    await expect(unwrapChatKey(planted, chat, bo, amy.keys.signPublic)).rejects.toThrow(/signed/);
  });

  test('a sealed message opens with its chat key and author, and nothing about it can be changed', async () => {
    const amy = { userId: 'amy', keys: await generateAccountKeys() };
    const chatKey = newChatKey();
    const content = {
      text: 'hi @bo, see https://example.com',
      mentions: [{ kind: 'user' as const, id: 'bo', start: 3, end: 6 }],
    };
    const sealed = await sealMessage(content, { ...chat, chatKey, nonce: 'n-1' }, amy);
    expect(sealed).not.toContain('hi @bo');
    const envelope = readEnvelope(sealed)!;
    expect(envelope).toMatchObject({ c: 'chat-1', k: 1, a: 'amy', n: 'n-1' });
    expect(await openMessage(envelope, chatKey, amy.keys.signPublic)).toEqual(content);

    // Wrong key, another author's signing key, or any header moved by the host: refused.
    await expect(openMessage(envelope, newChatKey(), amy.keys.signPublic)).rejects.toThrow();
    const bo = await generateAccountKeys();
    await expect(openMessage(envelope, chatKey, bo.signPublic)).rejects.toThrow(/signature/);
    for (const changed of [{ c: 'chat-2' }, { a: 'bo' }, { n: 'n-2' }, { k: 2 }])
      await expect(openMessage({ ...envelope, ...changed }, chatKey, amy.keys.signPublic)).rejects.toThrow();
    // A flipped byte in the ciphertext.
    const bytes = fromBase64(envelope.x);
    bytes[0] ^= 1;
    await expect(
      openMessage({ ...envelope, x: toBase64(bytes) }, chatKey, amy.keys.signPublic),
    ).rejects.toThrow();
    // Only envelopes are read as envelopes.
    expect(readEnvelope('hello')).toBeNull();
    expect(readEnvelope('e1.garbage')).toBeNull();
  });

  test('0.81.1 (security): a sealed link preview opens with only well-formed fields', async () => {
    const amy = { userId: 'amy', keys: await generateAccountKeys() };
    const chatKey = newChatKey();
    const open = async (preview: unknown) => {
      const content = { text: 'https://x.example', preview } as Parameters<typeof sealMessage>[0];
      const sealed = await sealMessage(content, { ...chat, chatKey, nonce: 'n-1' }, amy);
      return (await openMessage(readEnvelope(sealed)!, chatKey, amy.keys.signPublic)).preview;
    };
    const honest = {
      url: 'https://x.example',
      kind: 'page',
      title: 'X',
      description: 'About X',
      site: 'x.example',
    };
    expect(await open(honest)).toEqual(honest);
    // A member's changed app sealing an object where the title goes broke every other member's app.
    const odd = await open({
      url: 'https://x.example',
      kind: 'evil',
      title: { boom: 1 },
      description: 5,
      site: 'x.example',
      image: ['data:'],
    });
    expect(odd).toEqual({ url: 'https://x.example', site: 'x.example' });
    for (const field of ['kind', 'title', 'description', 'image'] as const)
      expect(odd?.[field]).toBeUndefined();
    expect(await open([honest])).toBeUndefined();
    expect(await open({ title: 'no address' })).toBeUndefined();
    expect(await open('https://x.example')).toBeUndefined();
  });

  test('0.81.1 (security): sealed text longer than a readable message isn’t opened; a preview’s words are cut', async () => {
    const amy = { userId: 'amy', keys: await generateAccountKeys() };
    const chatKey = newChatKey();
    const open = async (content: Parameters<typeof sealMessage>[0]) =>
      openMessage(
        readEnvelope(await sealMessage(content, { ...chat, chatKey, nonce: 'n-1' }, amy))!,
        chatKey,
        amy.keys.signPublic,
      );
    expect((await open({ text: 'x'.repeat(MAX_MESSAGE_TEXT) })).text).toHaveLength(MAX_MESSAGE_TEXT);
    // A member's changed app sealed ~70,000 characters of `*_`: Markdown held every reader's app for tens of seconds.
    await expect(open({ text: '*_'.repeat(20_000) })).rejects.toThrow(/too long/);
    await expect(open({ text: 'x'.repeat(MAX_MESSAGE_TEXT + 1) })).rejects.toThrow(/too long/);
    const long = 'w'.repeat(5000);
    const { preview } = await open({
      text: 'https://x.example',
      preview: { url: 'https://x.example', title: long, description: long, site: long },
    });
    expect([preview?.title?.length, preview?.description?.length, preview?.site?.length]).toEqual([
      300, 500, 100,
    ]);
  });

  test('a new device gets the keys only through the code shown on it', async () => {
    const keys = await generateAccountKeys();
    const request = await newDeviceRequestKey();
    const code = await approvalCode('req-1', request.publicKey);
    // 0.68.5: 16 base32 characters (80 bits): the host picks the request id, so it can't be short enough to grind.
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    expect(code).not.toBe(await approvalCode('req-2', request.publicKey));
    // The approving device checks the typed code against the key the host passed on.
    const swapped = await newDeviceRequestKey();
    expect(sameCode(code, await approvalCode('req-1', swapped.publicKey))).toBe(false);
    // Typed in lower case, with spaces instead of dashes: the same code. Part of it: not.
    const typed = code.toLowerCase().replace(/-/g, ' ');
    expect(sameCode(typed, await approvalCode('req-1', request.publicKey))).toBe(true);
    expect(sameCode(code.slice(0, 14), await approvalCode('req-1', request.publicKey))).toBe(false);
    const grant = await grantDevice('amy', 'req-1', request.publicKey, keys);
    const received = await openGrant('amy', 'req-1', request, grant);
    expect(received.signPublic).toBe(keys.signPublic);
    // Someone holding another key can't open it.
    await expect(openGrant('amy', 'req-1', swapped, grant)).rejects.toThrow();
  });

  test('a safety number is the same on both sides and changes with either key', async () => {
    const amy = { userId: 'amy', sign: (await generateAccountKeys()).signPublic };
    const bo = { userId: 'bo', sign: (await generateAccountKeys()).signPublic };
    const number = await safetyNumber(amy, bo);
    expect(number).toMatch(/^(\d{5} ){11}\d{5}$/);
    expect(await safetyNumber(bo, amy)).toBe(number);
    expect(await safetyNumber(amy, { ...bo, sign: (await generateAccountKeys()).signPublic })).not.toBe(
      number,
    );
  });
});

describe('0.68.1 end-to-end encryption: files', () => {
  const bytesOf = (length: number) => {
    const bytes = new Uint8Array(length);
    for (let index = 0; index < length; index += 1) bytes[index] = (index * 31 + (index >> 8)) & 255;
    return bytes;
  };
  const sealedBytes = async (plain: Uint8Array<ArrayBuffer>, key: string) =>
    new Uint8Array(await (await sealFile(new Blob([plain]), key)).arrayBuffer());
  const opened = async (sealed: Blob | AsyncIterable<Uint8Array>, key: string, size: number) =>
    new Uint8Array(await new Blob(await openFile(sealed, { key, size })).arrayBuffer());
  // Comparing megabytes with toEqual is slow; Buffer compares them at once.
  const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));
  const joined = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

  test('a file comes back whole — small, exactly one piece, and several pieces', async () => {
    for (const size of [1, 4096, FILE_PIECE, FILE_PIECE + 1, 2 * FILE_PIECE + 777]) {
      const { key, tag } = newFileKey();
      expect(tag).toMatch(SEALED_TAG);
      const plain = bytesOf(size);
      const sealed = await sealedBytes(plain, key);
      expect(sealed.length).toBe(sealedSize(size));
      expect(same(await opened(new Blob([sealed]), key, size), plain)).toBe(true);
    }
  });

  test('it opens as it downloads, whatever sizes the bytes arrive in', async () => {
    const { key } = newFileKey();
    const plain = bytesOf(FILE_PIECE + 5000);
    const sealed = await sealedBytes(plain, key);
    async function* drip() {
      for (let offset = 0; offset < sealed.length; offset += 70_001)
        yield sealed.subarray(offset, offset + 70_001);
    }
    const progress: number[] = [];
    const pieces = await openFile(drip(), { key, size: plain.length }, (fraction) => progress.push(fraction));
    expect(same(new Uint8Array(await new Blob(pieces).arrayBuffer()), plain)).toBe(true);
    expect(progress.at(-1)).toBe(1);
  });

  test('the host can’t change, cut, reorder or swap what’s inside', async () => {
    const { key } = newFileKey();
    const size = 2 * FILE_PIECE + 100;
    const sealed = await sealedBytes(bytesOf(size), key);
    const piece = FILE_PIECE + 16;
    const flipped = sealed.slice();
    flipped[piece + 5] ^= 1;
    const reordered = joined(
      sealed.subarray(piece, 2 * piece),
      sealed.subarray(0, piece),
      sealed.subarray(2 * piece),
    );
    const other = await sealedBytes(bytesOf(size), newFileKey().key);
    for (const bad of [
      flipped,
      reordered,
      sealed.subarray(0, 2 * piece), // the last piece is missing
      sealed.subarray(0, sealed.length - 1),
      joined(sealed, new Uint8Array(1)),
      other, // another file's bytes under this message
    ])
      await expect(opened(new Blob([bad]), key, size)).rejects.toThrow(/changed or cut/);
    // A shorter file passed off as the whole one: the size inside the message says otherwise.
    const short = await sealedBytes(bytesOf(FILE_PIECE), key);
    await expect(opened(new Blob([short]), key, size)).rejects.toThrow(/changed or cut/);
  });

  test('what another app says about a file is checked before it’s shown', () => {
    const { key, tag } = newFileKey();
    const good = { tag, key, name: 'holiday.jpg', mime: 'image/jpeg', size: 1234, width: 800, height: 600 };
    expect(readSealedFiles([good])).toEqual([good]);
    expect(readSealedFiles('nope')).toEqual([]);
    expect(
      readSealedFiles([
        { ...good, tag: '../../etc/passwd' },
        { ...good, key: 'short' },
        { ...good, size: -5 },
        null,
      ]),
    ).toEqual([]);
    const [odd] = readSealedFiles([
      {
        ...good,
        name: '../..\\evil‮gpj.exe\u0000',
        mime: 'x'.repeat(500),
        width: 10 ** 9,
        thumb: 'javascript:alert(1)',
        kind: 'virus',
      },
    ]);
    expect(odd).toEqual({ tag, key, name: '....evilgpj.exe', mime: 'application/octet-stream', size: 1234 });
    expect(safeFileName('   ')).toBe('file');
    expect(Array.from(safeFileName(`${'é'.repeat(400)}.png`))).toHaveLength(180);
    expect(readSealedFiles(Array.from({ length: 30 }, () => good))).toHaveLength(10);
  });
});

describe('0.68.3 end-to-end encryption: calls', () => {
  // The host's random value for one call (see CALL_NONCE).
  const call = { ...chat, nonce: '0b5c7a52-1d1e-4f7a-9a4b-3c2d1e0f9a8b' };
  const offer = (fingerprint: string) => ({
    type: 'offer',
    sdp: `v=0\r\na=group:BUNDLE 0\r\na=fingerprint:sha-256 ${fingerprint}\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n`,
  });

  test('everyone in a call derives the same keys and code; another chat, key number, call or key gives others', async () => {
    const key = newChatKey();
    const [mine, theirs] = await Promise.all([
      callSecrets(key, call),
      callSecrets(new Uint8Array(key), call),
    ]);
    expect(mine.code).toMatch(/^\d{4} \d{4}$/);
    expect(theirs.code).toBe(mine.code);
    expect(toBase64(new Uint8Array(theirs.media))).toBe(toBase64(new Uint8Array(mine.media)));
    expect(mine.media.byteLength).toBe(32);
    const others = await Promise.all([
      callSecrets(key, { ...call, chatId: 'chat-2' }),
      callSecrets(key, { ...call, epoch: 2 }),
      callSecrets(key, { ...call, nonce: '9d0e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a' }),
      callSecrets(newChatKey(), call),
    ]);
    for (const other of others) {
      expect(other.code).not.toBe(mine.code);
      expect(toBase64(new Uint8Array(other.media))).not.toBe(toBase64(new Uint8Array(mine.media)));
    }
  });

  test('a direct call checks the connection fingerprints the host relayed', async () => {
    const { proof } = await callSecrets(newChatKey(), call);
    const real = offer('AB:CD:EF');
    const signature = await proveDescription(proof, real);
    expect(await checkDescription(proof, real, signature)).toBe(true);
    // The rest of the SDP may change on the way (ICE candidates); the fingerprints and type may not.
    expect(
      await checkDescription(
        proof,
        { ...real, sdp: `${real.sdp}a=candidate:1 1 udp 1 1.2.3.4 9 typ host\r\n` },
        signature,
      ),
    ).toBe(true);
    expect(await checkDescription(proof, offer('66:66:66'), signature)).toBe(false);
    expect(await checkDescription(proof, { ...real, type: 'answer' }, signature)).toBe(false);
    expect(await checkDescription((await callSecrets(newChatKey(), call)).proof, real, signature)).toBe(
      false,
    );
    expect(await checkDescription(proof, real, undefined)).toBe(false);
    expect(await checkDescription(proof, real, 'not base64 !!')).toBe(false);
    // No fingerprint at all can't be proven.
    const bare = { type: 'offer', sdp: 'v=0\r\n' };
    expect(await checkDescription(proof, bare, await proveDescription(proof, bare))).toBe(false);
    expect(sdpFingerprints('a=fingerprint:SHA-256 AA\r\na=fingerprint:sha-1 bb\n')).toBe(
      'sha-1 bb|sha-256 aa',
    );
  });
});
