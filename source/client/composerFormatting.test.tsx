import { describe, expect, it, test } from 'vitest';
import { continueList, formatComposerSelection, runComposerCommand } from './composerFormatting';
import { allowedMentionSpans, mentionInAllowedText } from '../server/mentions';
const ref = { kind: 'user' as const, id: 'bob', start: 3, end: 7 };

describe('composer formatting with mention identities', () => {
  it('keeps mentions linked in formatting and lists with correct UTF-16 offsets', () => {
    for (const style of ['bold', 'italic', 'underline', 'strike', 'spoiler', 'list', 'numbered'] as const) {
      const result = formatComposerSelection('Hi @bob', [ref], 0, 7, style);
      expect(result.mentions).toHaveLength(1);
      const mention = result.mentions[0];
      expect(result.body.slice(mention.start, mention.end)).toBe('@bob');
      expect(mentionInAllowedText(mention, allowedMentionSpans(result.body))).toBe(true);
    }
    const result = formatComposerSelection(
      '😀 @bob\n@bob',
      [
        { ...ref, start: 3, end: 7 },
        { ...ref, start: 8, end: 12 },
      ],
      0,
      12,
      'numbered',
    );
    expect(result.body).toBe('1. 😀 @bob\n2. @bob');
    for (const mention of result.mentions) expect(result.body.slice(mention.start, mention.end)).toBe('@bob');
    expect(result.mentions).toHaveLength(2);
  });
  it('drops identities in code and quotes but keeps references outside the selection', () => {
    const body = '@bob Hi @bob';
    for (const style of ['code', 'inlineCode', 'quote'] as const) {
      const result = formatComposerSelection(
        body,
        [
          { ...ref, start: 0, end: 4 },
          { ...ref, start: 8, end: 12 },
        ],
        8,
        12,
        style,
      );
      expect(result.mentions).toEqual([{ ...ref, start: 0, end: 4 }]);
    }
  });
  it('uses safe fences and separates blocks from surrounding paragraphs', () => {
    expect(formatComposerSelection('``danger``', [], 0, 10, 'inlineCode').body).toBe('``` ``danger`` ```');
    expect(formatComposerSelection('````\ncode', [], 0, 9, 'code').body).toBe('`````\n````\ncode\n`````');
    expect(formatComposerSelection('abc', [], 1, 2, 'quote').body).toBe('a\n> b\nc');
  });
  it('runs all formatting commands, validates missing text, and preserves literal unknown commands and edits', () => {
    expect(runComposerCommand('/help', []).help).toBe(true);
    expect(runComposerCommand('/code', []).error).toBe('/code needs a message.');
    expect(runComposerCommand('/list milk\neggs', []).body).toBe('- milk\n- eggs');
    expect(runComposerCommand('/numbered first\nsecond', []).body).toBe('1. first\n2. second');
    expect(runComposerCommand('/code print(1)', []).body).toBe('```\nprint(1)\n```');
    expect(runComposerCommand('/quote @bob', [{ ...ref, start: 7, end: 11 }]).mentions).toEqual([]);
    const result = runComposerCommand(' /list @bob ', [{ ...ref, start: 7, end: 11 }]);
    expect(result.mentions).toEqual([{ ...ref, start: 2, end: 6 }]);
    expect(runComposerCommand('/unknown word', []).body).toBe('/unknown word');
    expect(runComposerCommand('/list word', [], true).body).toBe('/list word');
    expect(runComposerCommand('/spoiler x || y', []).error).toBeTruthy();
  });
});

test('0.58 (session 2 #10): a new item in the middle of a numbered list renumbers the ones under it', () => {
  const list = '1. eggs\n2. milk\n3. bread\n4. jam';
  const at = list.indexOf('\n3.');
  const result = continueList(list, at)!;
  expect(result.body).toBe('1. eggs\n2. milk\n3. \n4. bread\n5. jam');
  expect(result.body.slice(0, result.caret)).toBe('1. eggs\n2. milk\n3. ');
  // Indented lines under an item stay; the count carries on after them; the list ends at a blank line.
  expect(continueList('1) a\n2) b\n   - note\n3) c\n\n9) other', 4)!.body).toBe('1) a\n2) \n3) b\n   - note\n4) c\n\n9) other');
  // Caret in the middle of an item: the rest moves to the new item.
  expect(continueList('1. ab\n2. c', 4)!.body).toBe('1. a\n2. b\n3. c');
  // Bullets, an empty item ending the list, and plain text are as before.
  expect(continueList('- a', 3)).toEqual({ body: '- a\n- ', caret: 6 });
  expect(continueList('1. a\n2. ', 8)).toEqual({ body: '1. a\n', caret: 5 });
  expect(continueList('hello', 5)).toBeNull();
});
