import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NexusDatabase } from './db.js';
import type { FileRepository } from './persistence/fileRepository.js';
import type { GifImport } from './gifCatalog.js';
import type { GifProvenance } from '../shared/gifCatalog.js';
import type { SavedMedia } from '../shared/types.js';
import { storedFileName } from './fileNames.js';
import { GifCatalogError, validateCatalogGif } from './gifCatalogProvider.js';

/** Append this SQL to the host's versioned migration list before enabling the catalog. */
export const gifCatalogMigration = `CREATE TABLE IF NOT EXISTS gif_catalog_provenance (
  source_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  provenance_json TEXT NOT NULL CHECK(length(provenance_json)<=12000)
)`;

/** SQLite adapter. Provenance follows the physical source across saved/sent/forwarded aliases. */
export function createGifCatalogStorage(options: {
  database: NexusDatabase;
  files: FileRepository;
  uploadDir: string;
  availableBytes: (userId: string) => { account: number; host: number };
  now?: () => number;
}) {
  const { database, files, uploadDir } = options;
  const { sqlite } = database;
  const now = options.now ?? Date.now;
  const lookup = sqlite.prepare(`SELECT p.provenance_json FROM attachments a
    JOIN gif_catalog_provenance p ON p.source_id=a.relative_path WHERE a.id=?`);
  const count = sqlite.prepare('SELECT COUNT(*) AS n FROM media_library WHERE owner_id=?');
  const insertProvenance = sqlite.prepare(
    'INSERT INTO gif_catalog_provenance (source_id,provenance_json) VALUES (?,?)',
  );
  const insertLibrary = sqlite.prepare(
    'INSERT INTO media_library (id,owner_id,attachment_id,kind,created_at) VALUES (?,?,?,?,?)',
  );
  mkdirSync(uploadDir, { recursive: true });
  return {
    provenance(attachmentId: string): GifProvenance | undefined {
      const row = lookup.get(attachmentId) as { provenance_json: string } | undefined;
      return row ? (JSON.parse(row.provenance_json) as GifProvenance) : undefined;
    },
    save(userId: string, file: GifImport): SavedMedia & { provenance: GifProvenance } {
      validateCatalogGif(file.bytes);
      const sourceId = randomUUID(),
        libraryId = randomUUID(),
        createdAt = now();
      const name = storedFileName(file.name.endsWith('.gif') ? file.name : `${file.name}.gif`);
      const target = join(uploadDir, sourceId);
      const provenance = JSON.stringify(file.provenance);
      if (provenance.length > 12_000) throw new GifCatalogError(400, 'GIF attribution is too large');
      // Synchronous transaction includes quota recheck, exclusive file creation and all metadata.
      // Existing streaming uploads are already subtracted by availableBytes at this instant.
      sqlite.exec('BEGIN IMMEDIATE');
      let wrote = false;
      try {
        const space = options.availableBytes(userId);
        if (file.bytes.length > space.account) throw new GifCatalogError(413, 'Account upload quota is full');
        if (file.bytes.length > space.host) throw new GifCatalogError(507, 'Host upload storage is full');
        if ((count.get(userId) as { n: number }).n >= 100)
          throw new GifCatalogError(413, 'Saved media library is full (100 items)');
        const descriptor = openSync(target, 'wx');
        wrote = true;
        try {
          writeFileSync(descriptor, file.bytes);
          fsyncSync(descriptor);
        } finally {
          closeSync(descriptor);
        }
        files.insert({
          id: sourceId,
          owner_id: userId,
          message_id: null,
          file_name: name,
          mime: 'image/gif',
          size: file.bytes.length,
          relative_path: sourceId,
          created_at: createdAt,
          library_origin: 1,
          media_kind: 'gif',
        });
        insertProvenance.run(sourceId, provenance);
        insertLibrary.run(libraryId, userId, sourceId, 'gif', createdAt);
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        if (wrote) {
          try {
            unlinkSync(target);
          } catch {
            /* A disk failure may leave an unreferenced file for orphan cleanup. */
          }
        }
        throw error;
      }
      return {
        id: libraryId,
        kind: 'gif',
        name,
        mime: 'image/gif',
        size: file.bytes.length,
        url: `/api/attachments/${sourceId}`,
        createdAt,
        provenance: structuredClone(file.provenance),
      };
    },
  };
}
