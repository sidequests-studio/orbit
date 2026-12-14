import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import { removeTestTempDirectory } from '../tests/safeCleanup';
const require = createRequire(import.meta.url);
const { RecordingFiles, MAX_CHUNK } = require('../electron/recording-files.cjs');
const header = Buffer.from('1a45dfa301020304', 'hex');

test('recording writes are ordered, bounded, scoped to a window, and atomically replace approved files', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-recording-files-'));
  const files = new RecordingFiles();
  try {
    const destination = join(directory, 'call.webm');
    writeFileSync(destination, 'old recording');
    const results = await Promise.allSettled([
      files.begin(1, destination),
      files.begin(1, join(directory, 'duplicate.webm')),
    ]);
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const record = results.find((item) => item.status === 'fulfilled') as PromiseFulfilledResult<{
      id: string;
    }>;
    const id = record.value.id;
    expect(() => files.append(2, id, 0, header)).toThrow('no longer available');
    expect(() => files.append(1, id, 1, header)).toThrow('out of order');
    expect(() => files.append(1, id, 0, new Uint8Array(MAX_CHUNK + 1))).toThrow('limit');
    expect(() => files.append(1, id, 0, Buffer.from('wrong format'))).toThrow('header');
    const writes = [
      files.append(1, id, 0, header),
      files.append(1, id, 1, Buffer.from('first')),
      files.append(1, id, 2, Buffer.from('second')),
    ];
    expect(() => files.append(1, id, 2, header)).toThrow('out of order');
    await Promise.all(writes);
    expect(readFileSync(destination, 'utf8')).toBe('old recording');
    const saved = await files.finish(1, id);
    expect(saved.bytes).toBe(header.length + 11);
    expect(readFileSync(destination)).toEqual(Buffer.concat([header, Buffer.from('firstsecond')]));
    expect(readFileSync(saved.previousBackup, 'utf8')).toBe('old recording');
    expect(files.reveal(1, id)).toBe(destination);
    expect(() => files.reveal(2, id)).toThrow('no longer available');
    expect(readdirSync(directory).some((name) => name.includes('partial'))).toBe(false);
  } finally {
    await files.closeOwner(1);
    removeTestTempDirectory(directory);
  }
});

test('save failures and interrupted recordings preserve written bytes and never overwrite a changed destination', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-recording-preserve-'));
  const files = new RecordingFiles();
  try {
    const destination = join(directory, 'call.webm');
    writeFileSync(destination, 'original');
    const first = await files.begin(1, destination);
    await files.append(1, first.id, 0, header);
    writeFileSync(destination, 'changed by another program');
    await expect(files.finish(1, first.id)).rejects.toThrow('destination file changed');
    expect(readFileSync(destination, 'utf8')).toBe('changed by another program');
    const partials = readdirSync(directory).filter((name) => name.endsWith('partial.webm'));
    expect(partials).toHaveLength(1);
    expect(readFileSync(join(directory, partials[0]))).toEqual(header);
    const empty = await files.begin(1, join(directory, 'empty.webm'));
    expect(await files.abort(1, empty.id)).toBeNull();
    expect(existsSync(join(directory, 'empty.webm'))).toBe(false);
    const second = await files.begin(1, join(directory, 'failed.webm'));
    await files.append(1, second.id, 0, header);
    files.records.get(second.id).handle.write = async () => {
      throw new Error('simulated disk full');
    };
    await expect(files.append(1, second.id, 1, Buffer.from('more'))).rejects.toThrow('disk full');
    const interrupted = await files.closeOwner(1);
    expect(interrupted).toHaveLength(2);
    expect(readFileSync(interrupted[0])).toEqual(header);
    expect(files.hasOpen(1)).toBe(false);
  } finally {
    await files.closeOwner(1);
    removeTestTempDirectory(directory);
  }
});

test('a file created between the final check and publication is never overwritten', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-recording-race-'));
  const files = new RecordingFiles();
  const destination = join(directory, 'raced.webm');
  const original = fs.lstat.bind(fs);
  let injected = false;
  try {
    const recording = await files.begin(1, destination);
    await files.append(1, recording.id, 0, header);
    const spy = vi.spyOn(fs, 'lstat').mockImplementation(async (...args: Parameters<typeof fs.lstat>) => {
      try {
        return await original(...args);
      } catch (error) {
        if (String(args[0]) === destination && !injected) {
          injected = true;
          writeFileSync(destination, 'created by another program');
        }
        throw error;
      }
    });
    try {
      await files.finish(1, recording.id).catch(() => {});
    } finally {
      spy.mockRestore();
    }
    expect(injected).toBe(true);
    expect(readFileSync(destination, 'utf8')).toBe('created by another program');
  } finally {
    vi.restoreAllMocks();
    await files.closeOwner(1);
    removeTestTempDirectory(directory);
  }
});

test('filesystems without hard links use an exclusive copy and retain the complete recording', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-recording-copy-'));
  const files = new RecordingFiles();
  try {
    const recording = await files.begin(1, join(directory, 'copied.webm'));
    await files.append(1, recording.id, 0, header);
    const spy = vi
      .spyOn(fs, 'link')
      .mockRejectedValue(Object.assign(new Error('No hard links'), { code: 'EPERM' }));
    let saved;
    try {
      saved = await files.finish(1, recording.id);
    } finally {
      spy.mockRestore();
    }
    expect(readFileSync(saved.path)).toEqual(header);
    expect(readdirSync(directory)).toEqual(['copied.webm']);
  } finally {
    vi.restoreAllMocks();
    await files.closeOwner(1);
    removeTestTempDirectory(directory);
  }
});
