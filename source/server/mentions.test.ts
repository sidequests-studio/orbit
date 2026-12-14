import { unified } from 'unified';
import { describe, expect, test, vi } from 'vitest';
import { allowedMentionSpans, mentionInAllowedText, mentionTokenIsValid } from './mentions';

describe('0.81.1 (security): mentions in long messages', () => {
  const filler = 'Plain words fill this paragraph so the message is long enough. '.repeat(17).trim();
  const allowed = (body: string) => {
    const refs = [...body.matchAll(/@bob/g)].map((match) => ({
      kind: 'user' as const,
      id: 'ignored',
      start: match.index,
      end: match.index + 4,
    }));
    const spans = allowedMentionSpans(body, refs);
    return refs.map((ref) => mentionInAllowedText(ref, spans));
  };

  test('the Markdown parser never reads more than 1000 characters of one message', () => {
    const parse = vi.spyOn(Object.getPrototypeOf(unified()) as { parse: (text: string) => unknown }, 'parse');
    const parsedLength = (body: string) => {
      parse.mockClear();
      allowed(body);
      return parse.mock.calls.reduce((sum, [text]) => sum + String(text).length, 0);
    };
    try {
      // One line of nested list and quote markers took the parser ~0.4 s.
      expect(parsedLength(`${'- >'.repeat(1300)} @bob`)).toBe(0);
      const blocks = parsedLength(Array.from({ length: 30 }, () => `${'- >'.repeat(40)} @bob`).join('\n\n'));
      expect(blocks).toBeGreaterThan(0);
      expect(blocks).toBeLessThanOrEqual(1000);
      expect(parsedLength(`${'>'.repeat(996)}@bob`)).toBe(1000);
    } finally {
      parse.mockRestore();
    }
  });

  test('a block of a long message is judged like in the whole message, or not at all', () => {
    expect(filler.length).toBeGreaterThan(1000);
    expect(allowed(`${filler}\n\nThanks @bob for the review`)).toEqual([true]);
    expect(allowed(`${filler}\r\n\r\n- item @bob\r\n- [x] done @bob`)).toEqual([true, true]);
    expect(allowed(`${filler}\n\n> quoted\n@bob`)).toEqual([false]);
    expect(allowed(`${filler}\n\n\`@bob\` [@bob](https://example.com/@bob)`)).toEqual([false, false, false]);
    // Fences, HTML blocks and definitions reach across blank lines: the blocks after them don't ping.
    expect(allowed(`${filler}\n\n\`\`\`\ncode\n\n@bob\n\`\`\``)).toEqual([false]);
    expect(allowed(`${filler}\n\n<!--\n\n@bob\n\n-->`)).toEqual([false]);
    expect(allowed(`${filler}\n\n[x][@bob]\n\n[@bob]: https://example.com`)).toEqual([false, false]);
    // Too long to parse: the mention stays plain text.
    expect(allowed(`${filler} @bob`)).toEqual([false]);
    const paragraph = `${'word '.repeat(90)}@bob`;
    expect(allowed(`${filler}\n\n${paragraph}\n\n${paragraph}\n\n${paragraph}`)).toEqual([true, true, false]);
  });
});

describe('mention source validation', () => {
  test('allows plain Markdown text but excludes code, links, quotes, and escaped markers', () => {
    const body = [
      'Hi @bob and **@bob**',
      '`@bob` [@bob](https://example.com) \\@bob',
      '> @bob',
      '```text',
      '@bob',
      '```',
    ].join('\n');
    const spans = allowedMentionSpans(body);
    const offsets = [...body.matchAll(/@bob/g)].map((match) => match.index);
    expect(offsets).toHaveLength(7);
    expect(
      offsets.map((start) =>
        mentionInAllowedText({ kind: 'user', id: 'ignored', start, end: start + 4 }, spans),
      ),
    ).toEqual([true, true, false, false, false, false, false]);
    expect(mentionTokenIsValid('hello @bob', { kind: 'user', id: 'ignored', start: 6, end: 10 })).toBe(true);
    expect(mentionTokenIsValid('alice@bob.com', { kind: 'user', id: 'ignored', start: 5, end: 9 })).toBe(
      false,
    );
  });
});
