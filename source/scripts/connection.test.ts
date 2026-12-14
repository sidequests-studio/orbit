import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const {
  normalizeRemoteUrl,
  remotePartition,
  readConnectionChoice,
  saveConnectionChoice,
} = require('../electron/connection.cjs');
const root = mkdtempSync(join(tmpdir(), 'nexus-connection-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('desktop connection choice', () => {
  it('accepts only a clean HTTPS server origin', () => {
    expect(normalizeRemoteUrl('  https://chat.example.com:8443/  ')).toBe('https://chat.example.com:8443');
    for (const invalid of [
      'http://chat.example.com',
      'https://user:password@chat.example.com',
      'https://@chat.example.com',
      'https://chat.example.com/path',
      'https://chat.example.com/?token=secret',
      'https://chat.example.com/?',
      'https://chat.example.com/#fragment',
      'https://chat.example.com/#',
      'https:\\chat.example.com',
      'javascript:alert(1)',
    ]) {
      expect(() => normalizeRemoteUrl(invalid), invalid).toThrow();
    }
  });

  it('isolates each remote origin in a separate persistent browser partition', () => {
    expect(remotePartition('https://one.example')).toMatch(/^persist:nexus-remote-[a-f0-9]{24}$/);
    expect(remotePartition('https://one.example/')).toBe(remotePartition('https://one.example'));
    expect(remotePartition('https://one.example')).not.toBe(remotePartition('https://two.example'));
    // 0.62 (#23): another account on the same server has storage of its own; the first keeps the old one.
    expect(remotePartition('https://one.example', 0)).toBe(remotePartition('https://one.example'));
    expect(remotePartition('https://one.example', 2)).toBe(`${remotePartition('https://one.example')}-a2`);
  });

  it('persists explicit local and remote choices, and ignores a damaged file', async () => {
    expect(await readConnectionChoice(root)).toBeNull();
    await saveConnectionChoice(root, { mode: 'remote', url: 'https://chat.example.com/' });
    expect(await readConnectionChoice(root)).toEqual({ mode: 'remote', url: 'https://chat.example.com' });
    expect(readFileSync(join(root, 'connection-choice.json'), 'utf8')).not.toContain('password');
    await saveConnectionChoice(root, { mode: 'local' });
    expect(await readConnectionChoice(root)).toEqual({ mode: 'local' });
    writeFileSync(join(root, 'connection-choice.json'), '{broken');
    expect(await readConnectionChoice(root)).toBeNull();
    await expect(saveConnectionChoice(root, { mode: 'remote', url: 'http://unsafe' })).rejects.toThrow();
  });
});
