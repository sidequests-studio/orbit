import { MAX_PROFILE_IMAGE_BYTES } from '../../shared/fileLimits.js';
import type { StatementSync } from 'node:sqlite';
import type { NexusDatabase } from '../db.js';

export type StoredAttachment = {
  id: string;
  owner_id: string;
  message_id: string | null;
  file_name: string;
  mime: string;
  size: number;
  relative_path: string;
  created_at: number;
  library_origin: number;
  media_kind: 'gif' | 'sticker' | null;
};
export type SavedFile = {
  id: string;
  kind: 'gif' | 'sticker';
  created_at: number;
  attachment_id: string;
  file_name: string;
  mime: string;
  size: number;
};
export type ClearableFiles = {
  messageIds: string[];
  files: number;
  /** At most this much is freed: a file also used by a forward, saved media or a profile keeps its bytes. */
  bytes: number;
  /** Files in bookmarked messages of the same age, which stay. */
  kept: number;
};
/** A message whose files Clear files may take (bound to the cutoff time). */
const CLEARABLE = `m.deleted_at IS NULL AND m.created_at < ?
  AND NOT EXISTS (SELECT 1 FROM saved_messages s WHERE s.message_id=m.id AND s.list='bookmark')`;
export class FileStorageError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413,
    message: string,
  ) {
    super(message);
    this.name = 'FileStorageError';
  }
}
export interface FileRepository {
  storedBytes(userId?: string): number;
  releaseMessage(messageId: string): string[];
  releaseProfile(imageId: string): string | null;
  isQueued(sourceId: string): boolean;
  hasReferences(sourceId: string): boolean;
  removeGarbageRecord(sourceId: string): void;
  garbageBatch(after: string): string[];
  legacyCleanupComplete(): boolean;
  cleanupLegacyBatch(): number;
  finishLegacyCleanup(): void;
  forMessage(messageId: string): StoredAttachment[];
  /** 0.68.2: what Clear files would take — files in messages sent before `before` that nobody bookmarked. */
  clearable(before: number): ClearableFiles;
  /** 0.68.2: releases those messages' files (each one checked again here); returns the stored sources to drain. */
  clearMessages(
    messageIds: string[],
    before: number,
  ): { messageIds: string[]; files: number; sources: string[] };

  ownedImage(id: string, userId: string): boolean;
  libraryCandidate(id: string, userId: string): StoredAttachment | undefined;
  commitLibrary(
    id: string,
    userId: string,
    uploadId: string,
    kind: 'gif' | 'sticker',
    now: number,
    limit: number,
  ): void;
  deleteLibrary(id: string, userId: string): string | null;
  deleteUpload(id: string, userId: string): void;
  download(id: string):
    | (StoredAttachment & {
        scope_type: 'channel' | 'conversation' | null;
        scope_id: string | null;
        deleted_at: number | null;
      })
    | undefined;
  availableUpload(id: string, userId: string): boolean;
  /** The upload itself (its type decides whether it may go into an encrypted chat). */
  pendingUpload(id: string, userId: string): StoredAttachment | undefined;
  linkUpload(id: string, userId: string, messageId: string): boolean;
  savedForSend(id: string, userId: string): (StoredAttachment & { kind: 'gif' | 'sticker' }) | undefined;
  insert(record: StoredAttachment): void;
  listSaved(userId: string): SavedFile[];
  saved(id: string): SavedFile | undefined;

  isSaved(uploadId: string): boolean;
}

/** SQL involving shared physical sources is confined to this SQLite adapter. No row results are cached. */
export function createFileRepository(database: NexusDatabase): FileRepository {
  const statements = new Map<string, StatementSync>();
  const statement = (query: string) => {
    let result = statements.get(query);
    if (!result) {
      result = database.sqlite.prepare(query);
      statements.set(query, result);
    }
    return result;
  };
  const one = <T>(query: string, ...args: (string | number | null)[]) =>
    statement(query).get(...args) as T | undefined;
  const many = <T>(query: string, ...args: (string | number | null)[]) =>
    statement(query).all(...args) as T[];
  const run = (query: string, ...args: (string | number | null)[]) => statement(query).run(...args);
  const ownedImage = (id: string, userId: string) =>
    !!one(
      "SELECT 1 FROM attachments WHERE id=? AND owner_id=? AND mime LIKE 'image/%' AND size<=?",
      id,
      userId,
      MAX_PROFILE_IMAGE_BYTES,
    );
  const libraryCandidate = (id: string, userId: string) =>
    one<StoredAttachment>(
      'SELECT * FROM attachments WHERE id=? AND owner_id=? AND message_id IS NULL AND id=relative_path',
      id,
      userId,
    );
  // 0.81.1 (security): soundboard sounds, personal emoji and server stickers are kept in the database, but they
  // fill the same disk, so they count toward both quotas too (whoever added them pays).
  // shortcut: each call scans those tables; keep running totals if they ever hold many thousands of rows.
  const storedUploadBytes = (userId?: string) =>
    one<{ bytes: number }>(
      userId
        ? `SELECT
            COALESCE((SELECT SUM(size) FROM attachments WHERE id=relative_path AND owner_id=?1),0) +
            COALESCE((SELECT SUM(q.size) FROM attachment_gc_queue q WHERE q.owner_id=?1
              AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.id=q.source_id)),0) +
            COALESCE((SELECT SUM(length(data)) FROM sounds WHERE created_by=?1),0) +
            COALESCE((SELECT SUM(length(data)) FROM custom_emoji WHERE owner_id=?1),0) +
            COALESCE((SELECT SUM(length(data)) FROM server_stickers WHERE created_by=?1),0) AS bytes`
        : `SELECT
            COALESCE((SELECT SUM(size) FROM attachments WHERE id=relative_path),0) +
            COALESCE((SELECT SUM(q.size) FROM attachment_gc_queue q
              WHERE NOT EXISTS (SELECT 1 FROM attachments a WHERE a.id=q.source_id)),0) +
            COALESCE((SELECT SUM(length(data)) FROM sounds),0) +
            COALESCE((SELECT SUM(length(data)) FROM custom_emoji),0) +
            COALESCE((SELECT SUM(length(data)) FROM server_stickers),0) AS bytes`,
      ...(userId ? [userId] : []),
    )?.bytes ?? 0;
  const queueUnusedStoredSource = (sourceId: string) => {
    const source = one<{ owner_id: string; size: number }>(
      `SELECT owner_id,size FROM attachments WHERE id=? AND relative_path=id AND message_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM attachments ref WHERE ref.relative_path=? AND ref.id<>?)
        AND NOT EXISTS (SELECT 1 FROM media_library WHERE attachment_id=?)
        AND NOT EXISTS (SELECT 1 FROM users WHERE ? IN (avatar_path, banner_path, avatar_return_path))`,
      sourceId,
      sourceId,
      sourceId,
      sourceId,
      sourceId,
    );
    if (!source) return false;
    if (
      run(
        `DELETE FROM attachments WHERE id=? AND relative_path=id AND message_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM attachments ref WHERE ref.relative_path=? AND ref.id<>?)
          AND NOT EXISTS (SELECT 1 FROM media_library WHERE attachment_id=?)
          AND NOT EXISTS (SELECT 1 FROM users WHERE ? IN (avatar_path, banner_path, avatar_return_path))`,
        sourceId,
        sourceId,
        sourceId,
        sourceId,
        sourceId,
      ).changes === 1
    ) {
      run(
        'INSERT OR IGNORE INTO attachment_gc_queue (source_id,owner_id,size,queued_at) VALUES (?,?,?,?)',
        sourceId,
        source.owner_id,
        source.size,
        Date.now(),
      );
      return true;
    }
    return false;
  };
  const releaseMessageAttachments = (messageId: string) => {
    // Keep one source row while a forwarded message, saved item, or profile
    // image still refers to the same physical file. This runs in a transaction.
    const fileSources = many<{ relative_path: string }>(
      'SELECT DISTINCT relative_path FROM attachments WHERE message_id=?',
      messageId,
    ).map((row) => row.relative_path);
    // A profile can point at a forwarded or saved-media copy. Keep its URL
    // alive after the containing message becomes a tombstone.
    run(
      `UPDATE attachments SET message_id=NULL WHERE message_id=? AND id<>relative_path
        AND EXISTS (SELECT 1 FROM users WHERE attachments.id IN (avatar_path, banner_path, avatar_return_path))`,
      messageId,
    );
    run('DELETE FROM attachments WHERE message_id=? AND id<>relative_path', messageId);
    for (const sourceId of fileSources) {
      run('UPDATE attachments SET message_id=NULL WHERE id=? AND message_id=?', sourceId, messageId);
      queueUnusedStoredSource(sourceId);
    }
    return fileSources;
  };
  const releaseUnusedProfileImage = (imageId: string) => {
    const image = one<{ relative_path: string; message_id: string | null }>(
      'SELECT relative_path,message_id FROM attachments WHERE id=?',
      imageId,
    );
    if (!image) return null;
    if (image.message_id === null && imageId !== image.relative_path)
      run(
        `DELETE FROM attachments WHERE id=? AND message_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM users WHERE ? IN (avatar_path, banner_path, avatar_return_path))`,
        imageId,
        imageId,
      );
    queueUnusedStoredSource(image.relative_path);
    return image.relative_path;
  };
  return {
    ownedImage,
    libraryCandidate,
    commitLibrary(id, userId, uploadId, kind, now, limit) {
      database.orm.transaction(
        () => {
          const n =
            one<{ n: number }>('SELECT COUNT(*) AS n FROM media_library WHERE owner_id=?', userId)?.n ?? 0;
          if (n >= limit) throw new FileStorageError(413, 'Saved media library is full (100 items)');
          if (!libraryCandidate(uploadId, userId))
            throw new FileStorageError(400, 'Choose an upload that belongs to your account');
          run(
            'UPDATE attachments SET library_origin=1 WHERE id=? AND owner_id=? AND message_id IS NULL',
            uploadId,
            userId,
          );
          run(
            'INSERT INTO media_library (id,owner_id,attachment_id,kind,created_at) VALUES (?,?,?,?,?)',
            id,
            userId,
            uploadId,
            kind,
            now,
          );
        },
        { behavior: 'immediate' },
      );
    },
    deleteLibrary(id, userId) {
      return database.orm.transaction(
        () => {
          const item = one<{ attachment_id: string }>(
            'SELECT attachment_id FROM media_library WHERE id=? AND owner_id=?',
            id,
            userId,
          );
          if (!item) throw new FileStorageError(404, 'Saved media not found');
          run('DELETE FROM media_library WHERE id=? AND owner_id=?', id, userId);
          return queueUnusedStoredSource(item.attachment_id) ? item.attachment_id : null;
        },
        { behavior: 'immediate' },
      );
    },
    deleteUpload(id, userId) {
      database.orm.transaction(
        () => {
          const upload = one<StoredAttachment>('SELECT * FROM attachments WHERE id=?', id);
          if (!upload) throw new FileStorageError(404, 'Upload not found');
          if (upload.owner_id !== userId)
            throw new FileStorageError(403, 'Only the uploader can delete this upload');
          if (upload.message_id !== null)
            throw new FileStorageError(409, 'An attached file must be removed with its message');
          if (upload.relative_path !== id)
            throw new FileStorageError(409, 'Upload storage reference is invalid');
          if (one('SELECT 1 FROM users WHERE ? IN (avatar_path, banner_path, avatar_return_path)', id))
            throw new FileStorageError(409, 'A profile image cannot be deleted while in use');
          if (one('SELECT 1 FROM media_library WHERE attachment_id=?', id))
            throw new FileStorageError(409, 'Remove this image from your saved media library first');
          if (one('SELECT 1 FROM attachments WHERE relative_path=? AND id<>?', id, id))
            throw new FileStorageError(409, 'This file is shared by another attachment');
          if (!queueUnusedStoredSource(id))
            throw new FileStorageError(409, 'Upload changed while it was being deleted');
        },
        { behavior: 'immediate' },
      );
    },
    storedBytes: storedUploadBytes,
    releaseMessage: releaseMessageAttachments,
    releaseProfile: releaseUnusedProfileImage,
    isQueued(sourceId) {
      return !!one('SELECT 1 FROM attachment_gc_queue WHERE source_id=?', sourceId);
    },
    hasReferences(sourceId) {
      return !!one(
        `SELECT 1 WHERE
        EXISTS (SELECT 1 FROM attachments WHERE relative_path=?) OR
        EXISTS (SELECT 1 FROM media_library WHERE attachment_id=?) OR
        EXISTS (SELECT 1 FROM users WHERE ? IN (avatar_path, banner_path, avatar_return_path))`,
        sourceId,
        sourceId,
        sourceId,
      );
    },
    removeGarbageRecord(sourceId) {
      run('DELETE FROM attachment_gc_queue WHERE source_id=?', sourceId);
    },
    garbageBatch(after) {
      return many<{ source_id: string }>(
        'SELECT source_id FROM attachment_gc_queue WHERE source_id>? ORDER BY source_id LIMIT 100',
        after,
      ).map((row) => row.source_id);
    },
    legacyCleanupComplete() {
      return !!one('SELECT 1 FROM maintenance_state WHERE name=?', 'deleted-message-attachments-v1');
    },
    cleanupLegacyBatch() {
      const batch = many<{ id: string }>(`SELECT DISTINCT a.message_id AS id FROM attachments a
        JOIN messages m ON m.id=a.message_id WHERE m.deleted_at IS NOT NULL LIMIT 100`);
      if (batch.length)
        database.orm.transaction(
          () => {
            for (const row of batch) releaseMessageAttachments(row.id);
          },
          { behavior: 'immediate' },
        );
      return batch.length;
    },
    finishLegacyCleanup() {
      run(
        'INSERT OR IGNORE INTO maintenance_state (name,completed_at) VALUES (?,?)',
        'deleted-message-attachments-v1',
        Date.now(),
      );
    },
    forMessage(messageId) {
      return many<StoredAttachment>('SELECT * FROM attachments WHERE message_id=?', messageId);
    },
    clearable(before) {
      const rows = many<{ id: string; files: number }>(
        `SELECT m.id, COUNT(*) AS files FROM attachments a JOIN messages m ON m.id=a.message_id
          WHERE ${CLEARABLE} GROUP BY m.id`,
        before,
      );
      const bytes =
        one<{ bytes: number }>(
          `SELECT COALESCE(SUM(size),0) AS bytes FROM attachments WHERE id=relative_path AND id IN
            (SELECT a.relative_path FROM attachments a JOIN messages m ON m.id=a.message_id WHERE ${CLEARABLE})`,
          before,
        )?.bytes ?? 0;
      const kept =
        one<{ n: number }>(
          `SELECT COUNT(*) AS n FROM attachments a JOIN messages m ON m.id=a.message_id
            WHERE m.deleted_at IS NULL AND m.created_at < ?
              AND EXISTS (SELECT 1 FROM saved_messages s WHERE s.message_id=m.id AND s.list='bookmark')`,
          before,
        )?.n ?? 0;
      return {
        messageIds: rows.map((row) => row.id),
        files: rows.reduce((sum, row) => sum + row.files, 0),
        bytes,
        kept,
      };
    },
    clearMessages(messageIds, before) {
      return database.orm.transaction(
        () => {
          const cleared: string[] = [];
          const sources: string[] = [];
          let files = 0;
          for (const id of messageIds) {
            // Bookmarked since the list was made: its files stay.
            const n =
              one<{ n: number }>(
                `SELECT COUNT(*) AS n FROM attachments a JOIN messages m ON m.id=a.message_id
                  WHERE m.id=? AND ${CLEARABLE}`,
                id,
                before,
              )?.n ?? 0;
            if (!n) continue;
            files += n;
            cleared.push(id);
            sources.push(...releaseMessageAttachments(id));
          }
          return { messageIds: cleared, files, sources };
        },
        { behavior: 'immediate' },
      );
    },

    download(id) {
      return one<
        StoredAttachment & {
          scope_type: 'channel' | 'conversation' | null;
          scope_id: string | null;
          deleted_at: number | null;
        }
      >(
        'SELECT a.*,m.scope_type,m.scope_id,m.deleted_at FROM attachments a LEFT JOIN messages m ON m.id=a.message_id WHERE a.id=?',
        id,
      );
    },
    availableUpload(id, userId) {
      return !!one(
        'SELECT 1 FROM attachments WHERE id=? AND owner_id=? AND message_id IS NULL AND library_origin=0',
        id,
        userId,
      );
    },
    pendingUpload(id, userId) {
      return one<StoredAttachment>(
        'SELECT * FROM attachments WHERE id=? AND owner_id=? AND message_id IS NULL AND library_origin=0',
        id,
        userId,
      );
    },
    linkUpload(id, userId, messageId) {
      return (
        run(
          'UPDATE attachments SET message_id=? WHERE id=? AND owner_id=? AND message_id IS NULL AND library_origin=0',
          messageId,
          id,
          userId,
        ).changes === 1
      );
    },
    savedForSend(id, userId) {
      return one<StoredAttachment & { kind: 'gif' | 'sticker' }>(
        'SELECT a.*,l.kind FROM media_library l JOIN attachments a ON a.id=l.attachment_id WHERE l.id=? AND l.owner_id=? AND a.owner_id=? AND a.library_origin=1',
        id,
        userId,
        userId,
      );
    },
    insert(record) {
      run(
        'INSERT INTO attachments (id,owner_id,message_id,file_name,mime,size,relative_path,created_at,library_origin,media_kind) VALUES (?,?,?,?,?,?,?,?,?,?)',
        record.id,
        record.owner_id,
        record.message_id,
        record.file_name,
        record.mime,
        record.size,
        record.relative_path,
        record.created_at,
        record.library_origin,
        record.media_kind,
      );
    },
    listSaved(userId) {
      return many<SavedFile>(
        'SELECT l.id,l.kind,l.created_at,l.attachment_id,a.file_name,a.mime,a.size FROM media_library l JOIN attachments a ON a.id=l.attachment_id WHERE l.owner_id=? ORDER BY l.created_at DESC,l.id DESC LIMIT 100',
        userId,
      );
    },
    saved(id) {
      return one<SavedFile>(
        'SELECT l.id,l.kind,l.created_at,l.attachment_id,a.file_name,a.mime,a.size FROM media_library l JOIN attachments a ON a.id=l.attachment_id WHERE l.id=?',
        id,
      );
    },

    isSaved(uploadId) {
      return !!one('SELECT 1 FROM media_library WHERE attachment_id=?', uploadId);
    },
  };
}
