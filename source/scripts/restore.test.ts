import { expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('verifies a backup and restores it into a new folder without accepting tampering', () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-restore-test-'));
  try {
    const live = join(root, 'live');
    mkdirSync(join(live, 'uploads'), { recursive: true });
    const database = new DatabaseSync(join(live, 'nexus.db'));
    database.exec("CREATE TABLE proof (value TEXT NOT NULL); INSERT INTO proof VALUES ('persisted')");
    database.close();
    const uploadId = 'fe8707b3-cc46-475c-b80a-9071e3319ed2';
    writeFileSync(join(live, 'uploads', uploadId), 'uploaded bytes');
    const backupOutput = execFileSync(process.execPath, ['scripts/backup.mjs', '--', live], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
    const backupDir = backupOutput.trim().replace(/^Backup created: /, '');
    expect(backupDir).not.toBe(backupOutput.trim());
    expect(
      execFileSync(process.execPath, ['scripts/restore.mjs', '--', backupDir, '--verify-only'], {
        cwd: process.cwd(),
        encoding: 'utf8',
      }),
    ).toContain('Backup verified');
    const target = join(root, 'restored');
    execFileSync(process.execPath, ['scripts/restore.mjs', backupDir, target], { cwd: process.cwd() });
    const reopened = new DatabaseSync(join(target, 'nexus.db'), { readOnly: true });
    expect(reopened.prepare('SELECT value FROM proof').get()).toEqual({ value: 'persisted' });
    reopened.close();
    expect(readFileSync(join(target, 'uploads', uploadId), 'utf8')).toBe('uploaded bytes');
    expect(() =>
      execFileSync(process.execPath, ['scripts/restore.mjs', backupDir, target], {
        cwd: process.cwd(),
        stdio: 'ignore',
      }),
    ).toThrow();
    writeFileSync(join(backupDir, 'uploads', uploadId), 'tampered');
    const rejectedTarget = join(root, 'tampered-restore');
    expect(() =>
      execFileSync(process.execPath, ['scripts/restore.mjs', backupDir, rejectedTarget], {
        cwd: process.cwd(),
        stdio: 'ignore',
      }),
    ).toThrow();
    expect(existsSync(rejectedTarget)).toBe(false);
  } finally {
    removeTestTempDirectory(root);
  }
});
