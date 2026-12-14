import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readDraft, readDraftMentions, writeDraft } from './drafts';
import { mentionsForSentBody, rebaseMentionRefs, wrapMentionRefs, type MentionInputRef } from './mentionRefs';

const userMention: MentionInputRef = { kind: 'user', id: 'user-b', start: 3, end: 7 };

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('stable composer mentions', () => {
  it('rebases UTF-16 offsets around an emoji, but drops a mention when its text is edited', () => {
    expect(rebaseMentionRefs('Hi @bob', 'Hi 😀 @bob', [userMention])).toEqual([
      { ...userMention, start: 6, end: 10 },
    ]);
    expect(rebaseMentionRefs('Hi @bob', 'Hi @rob', [userMention])).toEqual([]);
    expect(rebaseMentionRefs('Hi @bob', 'Hi @bob!', [userMention])).toEqual([userMention]);
  });

  it('shifts references after trim but drops them for slash-command rewrites', () => {
    const source = '  Hi @bob  ';
    const ref = { ...userMention, start: 5, end: 9 };
    expect(mentionsForSentBody(source, 'Hi @bob', [ref])).toEqual([userMention]);
    expect(mentionsForSentBody(source, '*Hi @bob*', [ref])).toEqual([]);
  });

  it('keeps a selected mention linked when a formatting control wraps it', () => {
    expect(wrapMentionRefs([userMention], 3, 7, 2, 8)).toEqual([{ ...userMention, start: 5, end: 9 }]);
    expect(wrapMentionRefs([userMention], 4, 7, 2, 7)).toEqual([]);
  });

  it('restores refs only with the exact matching account draft body', () => {
    const scope = { type: 'conversation' as const, id: 'dm-1' };
    expect(writeDraft('user-a', scope, 'Hi @bob', [userMention])).toBe(true);
    expect(readDraft('user-a', scope)).toBe('Hi @bob');
    expect(readDraftMentions('user-a', scope, 'Hi @bob')).toEqual([userMention]);
    expect(readDraftMentions('user-a', scope, 'Hi @rob')).toEqual([]);
    expect(readDraftMentions('user-b', scope, 'Hi @bob')).toEqual([]);
    expect(writeDraft('user-a', scope, '')).toBe(true);
    expect(readDraftMentions('user-a', scope, '')).toEqual([]);
  });
});
