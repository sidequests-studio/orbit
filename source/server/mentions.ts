import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { z } from 'zod';
import type { MentionRef } from '../shared/types.js';

const uuid = z.string().uuid();
export const mentionRefsSchema = z
  .array(
    z
      .object({
        kind: z.enum(['user', 'channel', 'role']),
        id: uuid,
        start: z.number().int().nonnegative(),
        end: z.number().int().positive(),
      })
      .strict(),
  )
  .max(32)
  .default([]);

type Position = { start?: { offset?: number }; end?: { offset?: number } };
type MarkdownNode = { type: string; value?: string; position?: Position; children?: MarkdownNode[] };
const excluded = new Set([
  'code',
  'inlineCode',
  'link',
  'linkReference',
  'image',
  'imageReference',
  'definition',
  'html',
  'blockquote',
]);
// The desktop/server build is CommonJS. On current Node/Electron versions,
// requiring these ESM plugins can wrap their default export one extra time.
// Unwrap that shape so the production bundle receives the actual plugins.
const parsePlugin =
  (remarkParse as typeof remarkParse & { default?: typeof remarkParse }).default ?? remarkParse;
const gfmPlugin = (remarkGfm as typeof remarkGfm & { default?: typeof remarkGfm }).default ?? remarkGfm;
const parser = unified().use(parsePlugin).use(gfmPlugin);

type Span = { start: number; end: number };
// 0.81.1 (security): parsing grows much faster than the text on crafted Markdown (deep '>'/'-' nesting, lazy
// lines, emphasis runs): a whole 4000-character body held the server's only thread for ~0.4 s per message.
// The parser never reads more than this many characters of one message.
const PARSE_BUDGET = 1000;
// 0.81.1 (security): a longer message is parsed one block (a run of non-blank lines) at a time. A blank line
// closes everything but code fences and HTML blocks, a line at column 0 continues no list, and definitions
// reach from anywhere, so a block parses alone exactly like in the whole body when it starts at column 0 and
// none of those is outside it (nor indented code right before it, after which the parser won't start some
// lists). Otherwise its mentions don't ping.
const crossesBlankLines = /```|~~~|<[!?]|<(?:script|pre|style|textarea)/i;
const blankLine = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?=\r|\n)/g;
const indented = /^(?: {0,3}\t| {4})/;

// Only plain Markdown text nodes are eligible. Requiring a byte-for-byte source
// match prevents escaped markers, entities, and code/link syntax from pinging.
function textSpans(source: string, offset: number): Span[] {
  const spans: Span[] = [];
  const visit = (node: MarkdownNode) => {
    if (excluded.has(node.type)) return;
    if (node.type === 'text' && node.position && typeof node.value === 'string') {
      const start = node.position.start?.offset;
      const end = node.position.end?.offset;
      if (
        start !== undefined &&
        end !== undefined &&
        start >= 0 &&
        end <= source.length &&
        source.slice(start, end) === node.value
      )
        spans.push({ start: start + offset, end: end + offset });
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(parser.parse(source) as MarkdownNode);
  return spans;
}

// The run of non-blank lines holding `ref`, or null when a blank line cuts through it.
function blockAround(body: string, ref: Span): Span | null {
  let start = 0;
  for (const blank of body.matchAll(blankLine)) {
    if (blank.index >= ref.end) return { start, end: blank.index };
    if (blank.index + blank[0].length > ref.start) return null;
    start = blank.index + blank[0].length;
  }
  return { start, end: body.length };
}

// `refs` (offsets into `body`) name the blocks of a long message that are parsed.
export function allowedMentionSpans(body: string, refs: readonly Span[] = []): Span[] {
  if (body.length <= PARSE_BUDGET) return textSpans(body, 0);
  let budget = PARSE_BUDGET;
  const parsed = new Set<number>();
  const spans: Span[] = [];
  for (const ref of [...refs].sort((a, b) => a.start - b.start)) {
    const block = ref.start >= 0 && ref.end <= body.length ? blockAround(body, ref) : null;
    if (!block || parsed.has(block.start) || block.end - block.start > budget) continue;
    const before = body.slice(0, block.start);
    const source = body.slice(block.start, block.end);
    const previous = before.trimEnd();
    const previousLine = previous.slice(Math.max(previous.lastIndexOf('\n'), previous.lastIndexOf('\r')) + 1);
    if (
      !/^[\r\n]*\S/.test(source) ||
      indented.test(previousLine) ||
      crossesBlankLines.test(before) ||
      `${before}\n${body.slice(block.end)}`.includes(']:')
    )
      continue;
    parsed.add(block.start);
    budget -= source.length;
    spans.push(...textSpans(source, block.start));
  }
  return spans;
}

export function structurallyValidMentionRefs(body: string, refs: MentionRef[]): boolean {
  let previousEnd = 0;
  for (const [index, ref] of [...refs].sort((a, b) => a.start - b.start).entries()) {
    if (ref.start < 0 || ref.end <= ref.start || ref.end > body.length) return false;
    if (index > 0 && ref.start < previousEnd) return false;
    previousEnd = ref.end;
  }
  return true;
}

export function mentionTokenIsValid(body: string, ref: MentionRef): boolean {
  const token = body.slice(ref.start, ref.end);
  // 0.81: a role's name may have spaces (the host then checks it is the role's name).
  const pattern =
    ref.kind === 'user'
      ? /^@[a-zA-Z0-9_-]{1,32}$/
      : ref.kind === 'role'
        ? /^@[^\s@][^\n@]{0,31}$/
        : /^#[a-zA-Z0-9_-]{1,40}$/;
  if (!pattern.test(token)) return false;
  if (ref.start > 0 && /[a-zA-Z0-9_@#-]/.test(body[ref.start - 1])) return false;
  if (ref.end < body.length && /[a-zA-Z0-9_@#-]/.test(body[ref.end])) return false;
  return true;
}

export function mentionInAllowedText(ref: MentionRef, spans: Array<{ start: number; end: number }>): boolean {
  return spans.some((span) => ref.start >= span.start && ref.end <= span.end);
}
