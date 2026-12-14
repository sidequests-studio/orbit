// @vitest-environment jsdom
// 0.53 (feedback list 5): server folders, /schedule, text files, command details.
import { describe, expect, it } from 'vitest';
import type { Server } from '../shared/types';
import { COMPOSER_COMMANDS, runComposerCommand } from './composerFormatting';
import {
  cleanFolders,
  mergeIntoFolder,
  railEntries,
  withoutServer,
  type ServerFolder,
} from './serverFolders';
import { isTextAttachment } from './TextFilePreview';

const server = (id: string) => ({ id, name: `Server ${id}`, channels: [] }) as unknown as Server;

describe('server folders (#32)', () => {
  const servers = ['a', 'b', 'c', 'd'].map(server);
  it('dropping a server on another makes a folder; on a folder adds to it', () => {
    const made = mergeIntoFolder([], 'b', 'a', 'f1');
    expect(made.created).toBe('f1');
    expect(made.folders).toEqual([{ id: 'f1', name: '', serverIds: ['a', 'b'], open: true }]);
    const added = mergeIntoFolder(made.folders, 'c', 'f1', 'unused');
    expect(added.created).toBeNull();
    expect(added.folders[0].serverIds).toEqual(['a', 'b', 'c']);
    // Dropping onto a server that's already in a folder adds to that folder too.
    expect(mergeIntoFolder(made.folders, 'd', 'a', 'unused').folders[0].serverIds).toEqual(['a', 'b', 'd']);
  });
  it('a folder sits where its first server is, and holds its servers in order', () => {
    const folders: ServerFolder[] = [{ id: 'f', name: 'Games', serverIds: ['d', 'b'], open: false }];
    const entries = railEntries(servers, folders);
    expect(entries.map((entry) => (entry.kind === 'server' ? entry.server.id : entry.folder.id))).toEqual([
      'a',
      'f',
      'c',
    ]);
    const folder = entries[1];
    expect(folder.kind === 'folder' && folder.servers.map((entry) => entry.id)).toEqual(['b', 'd']);
  });
  it('taking servers out, or servers going away, dissolves folders of one', () => {
    const folders: ServerFolder[] = [{ id: 'f', name: '', serverIds: ['a', 'b'], open: true }];
    expect(withoutServer(folders, 'a')).toEqual([]);
    expect(cleanFolders(folders, new Set(['a']))).toEqual([]);
    expect(cleanFolders(folders, new Set(['a', 'b']))).toHaveLength(1);
  });
});

describe('/schedule and command details (#37, #38)', () => {
  it('/schedule hands its text to the schedule window instead of sending', () => {
    expect(runComposerCommand('/schedule happy birthday', [])).toMatchObject({
      body: 'happy birthday',
      schedule: true,
    });
    expect(runComposerCommand('/schedule', [])).toMatchObject({ error: '/schedule needs a message.' });
  });
  it('every command explains itself with an example', () => {
    for (const command of COMPOSER_COMMANDS) {
      expect(command.detail.length, command.name).toBeGreaterThan(10);
      expect(command.example.startsWith(`/${command.name}`), command.name).toBe(true);
    }
  });
});

describe('text files (#42)', () => {
  it('recognises text files by type or name', () => {
    expect(isTextAttachment({ mime: 'text/plain', name: 'notes.txt', size: 10 })).toBe(true);
    expect(isTextAttachment({ mime: 'application/octet-stream', name: 'script.py', size: 10 })).toBe(true);
    expect(isTextAttachment({ mime: 'application/json', name: 'data', size: 10 })).toBe(true);
    expect(isTextAttachment({ mime: 'image/png', name: 'picture.png', size: 10 })).toBe(false);
    expect(isTextAttachment({ mime: 'text/plain', name: 'empty.txt', size: 0 })).toBe(false);
  });
});
