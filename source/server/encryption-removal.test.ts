import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from './db.js';
import { removeTestTempDirectory } from '../tests/safeCleanup.js';

test('a fresh host creates the GIF schema without the removed E2EE or sync stores', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-no-e2ee-'));
  try {
    const database = await openDatabase(directory);
    try {
      const tables = database.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
        name: string;
      }[];
      const names = tables.map((row) => row.name);
      expect(names).toContain('gif_catalog_provenance');
      expect(names.filter((name) => /^crypto_|^account_sync/.test(name))).toEqual([]);
      const columns = database.sqlite.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
      expect(columns.map((column) => column.name)).not.toContain('encryption_json');
    } finally {
      database.close();
    }
  } finally {
    removeTestTempDirectory(directory);
  }
});
