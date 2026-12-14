import { expect, test } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { openDatabase } from './db.js';
import { createFileRepository } from './persistence/fileRepository.js';
import { createGifCatalogStorage, gifCatalogMigration } from './gifCatalogStorage.js';
import type { GifImport } from './gifCatalog.js';
import { removeTestTempDirectory } from '../tests/safeCleanup.js';

const input: GifImport = {
  bytes: Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex'),
  name: 'Cat.gif',
  mime: 'image/gif',
  provenance: {
    provider: 'wikimedia-commons',
    pageId: 123,
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Cat.gif',
    originalUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.gif',
    title: 'Cat.gif',
    artist: 'Alice',
    credit: 'Own work',
    license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attributionRequired: true,
  },
};

test('catalog storage retains source attribution across saved/sent/forwarded copies, restart, and deletion', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-gif-storage-'));
  const uploads = join(directory, 'uploads');
  let database = await openDatabase(directory);
  try {
    database.sqlite.exec(gifCatalogMigration);
    database.sqlite
      .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
      .run('alice', 'alice', 'Alice', 'fixture', 1);
    let files = createFileRepository(database);
    let storage = createGifCatalogStorage({
      database,
      files,
      uploadDir: uploads,
      availableBytes: () => ({ account: 50_000, host: 50_000 }),
    });
    const saved = storage.save('alice', input);
    const sourceId = saved.url.split('/').at(-1)!;
    expect(files.storedBytes('alice')).toBe(input.bytes.length);
    expect(readFileSync(join(uploads, sourceId))).toEqual(input.bytes);
    expect(storage.provenance(sourceId)).toEqual(input.provenance);
    const sentId = randomUUID(),
      forwardId = randomUUID();
    database.sqlite
      .prepare('INSERT INTO conversations (id,kind,created_at) VALUES (?,?,?)')
      .run('chat', 'group', 1);
    const insertMessage = database.sqlite.prepare(
      'INSERT INTO messages (id,scope_type,scope_id,author_id,created_at) VALUES (?,?,?,?,?)',
    );
    for (const [id, messageId] of [
      [sentId, 'sent'],
      [forwardId, 'forwarded'],
    ]) {
      insertMessage.run(messageId, 'conversation', 'chat', 'alice', 1);
      files.insert({
        ...files.libraryCandidate(sourceId, 'alice')!,
        id,
        relative_path: sourceId,
        library_origin: 0,
        message_id: messageId,
      });
    }
    expect(files.deleteLibrary(saved.id, 'alice')).toBeNull();
    expect(storage.provenance(sentId)).toEqual(input.provenance);
    expect(storage.provenance(forwardId)).toEqual(input.provenance);
    database.close();
    database = await openDatabase(directory);
    files = createFileRepository(database);
    storage = createGifCatalogStorage({
      database,
      files,
      uploadDir: uploads,
      availableBytes: () => ({ account: 50_000, host: 50_000 }),
    });
    expect(storage.provenance(forwardId)).toEqual(input.provenance);
    database.orm.transaction(() => files.releaseMessage('sent'), { behavior: 'immediate' });
    expect(storage.provenance(forwardId)).toEqual(input.provenance);
    expect(files.hasReferences(sourceId)).toBe(true);
    database.orm.transaction(() => files.releaseMessage('forwarded'), { behavior: 'immediate' });
    expect(files.isQueued(sourceId)).toBe(true);
    expect(database.sqlite.prepare('SELECT COUNT(*) AS n FROM gif_catalog_provenance').get()).toEqual({
      n: 0,
    });
  } finally {
    database.close();
    removeTestTempDirectory(directory);
  }
});

test('catalog storage enforces quotas and library limit atomically without orphan files on failure', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-gif-quota-'));
  const uploads = join(directory, 'uploads');
  const database = await openDatabase(directory);
  try {
    database.sqlite.exec(gifCatalogMigration);
    database.sqlite
      .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
      .run('alice', 'alice', 'Alice', 'fixture', 1);
    const files = createFileRepository(database);
    let account = 1,
      host = 50_000;
    const storage = createGifCatalogStorage({
      database,
      files,
      uploadDir: uploads,
      availableBytes: () => ({ account, host }),
    });
    expect(() => storage.save('alice', input)).toThrow('Account upload quota is full');
    account = 50_000;
    host = 1;
    expect(() => storage.save('alice', input)).toThrow('Host upload storage is full');
    host = 50_000;
    expect(() => storage.save('missing-user', input)).toThrow();
    expect(readdirSync(uploads)).toEqual([]);
    expect(files.storedBytes()).toBe(0);
    const saved = storage.save('alice', input);
    const id = saved.url.split('/').at(-1)!;
    for (let n = 1; n < 100; n++) storage.save('alice', input);
    expect(() => storage.save('alice', input)).toThrow('Saved media library is full');
    expect(readdirSync(uploads)).toHaveLength(100);
    expect(readdirSync(uploads)).toContain(id);
    expect(files.storedBytes()).toBe(input.bytes.length * 100);
  } finally {
    database.close();
    removeTestTempDirectory(directory);
  }
});
