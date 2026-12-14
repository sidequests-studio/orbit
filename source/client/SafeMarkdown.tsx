import { Button } from './ui/button';
import {
  Children,
  cloneElement,
  createContext,
  Fragment,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkMath from 'remark-math';
import type { PluggableList } from 'unified';
import { openExternal } from './overlays';
import { roleColorStyle } from './roleLook';
import type { RoleColor } from '../shared/roleColors';

type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  title?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hName?: string; hProperties?: Record<string, string | number> };
};

export type RenderedMention = {
  kind: 'user' | 'channel' | 'role';
  id: string;
  start: number;
  end: number;
  label: string;
  /** 0.81: a role's colour (the role mentioned, or the person's highest role with one). */
  color?: RoleColor | null;
};

const spoilerSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'mark', 'button'],
  attributes: {
    ...defaultSchema.attributes,
    button: ['type', 'dataMentionIndex'],
  },
};

// Only server-validated source spans become controls. Match the original source exactly;
// Markdown escapes and entities may change a text node's rendered value and its offsets.
function remarkMentions(body: string, mentions: RenderedMention[]) {
  return () => (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node.children || ['link', 'linkReference', 'code', 'inlineCode', 'html'].includes(node.type))
        return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value) {
          visit(child);
          return [child];
        }
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        if (start === undefined || end === undefined || body.slice(start, end) !== child.value)
          return [child];
        const matches = mentions
          .map((mention, index) => ({ mention, index }))
          .filter(
            ({ mention }) =>
              mention.start >= start &&
              mention.end <= end &&
              body.slice(mention.start, mention.end) ===
                child.value?.slice(mention.start - start, mention.end - start),
          )
          .sort((a, b) => a.mention.start - b.mention.start);
        if (!matches.length) return [child];
        const pieces: MarkdownNode[] = [];
        let cursor = start;
        for (const { mention, index } of matches) {
          if (mention.start < cursor) continue;
          if (mention.start > cursor) pieces.push({ type: 'text', value: body.slice(cursor, mention.start) });
          pieces.push({
            type: 'strong',
            data: { hName: 'button', hProperties: { type: 'button', dataMentionIndex: index } },
            children: [{ type: 'text', value: mention.label }],
          });
          cursor = mention.end;
        }
        if (cursor < end) pieces.push({ type: 'text', value: body.slice(cursor, end) });
        return pieces;
      });
    };
    visit(tree);
  };
}

// Turn soft line breaks into real breaks, as chat users expect. Runs after the other
// plugins because mention matching relies on the original text node offsets.
function remarkBreaks() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node.children) return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value?.includes('\n')) {
          visit(child);
          return [child];
        }
        const lines = child.value.split('\n');
        return lines.flatMap((line, index) => [
          ...(line ? [{ type: 'text', value: line }] : []),
          ...(index < lines.length - 1 ? [{ type: 'break' }] : []),
        ]);
      });
    };
    visit(tree);
  };
}

const inlineContainers = new Set(['paragraph', 'heading', 'strong', 'emphasis', 'delete']);

// Pair delimiter text across Markdown nodes so ||**bold** and [links](https://example.com)|| work.
// Code and link labels retain their literal pipes.
function remarkInlineSpoilers() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node.children) return;
      if (node.type === 'link' || node.type === 'linkReference') return;
      node.children.forEach(visit);
      if (!inlineContainers.has(node.type)) return;

      const result: MarkdownNode[] = [];
      const state: { hidden: MarkdownNode[] | null } = { hidden: null };
      const append = (child: MarkdownNode) => (state.hidden ? state.hidden.push(child) : result.push(child));
      const toggle = () => {
        if (state.hidden === null) {
          state.hidden = [];
        } else {
          if (state.hidden.length) {
            result.push({ type: 'emphasis', data: { hName: 'mark' }, children: state.hidden });
          } else {
            result.push({ type: 'text', value: '||||' });
          }
          state.hidden = null;
        }
      };

      for (const child of node.children) {
        if (child.type !== 'text' || !child.value?.includes('||')) {
          append(child);
          continue;
        }
        const pieces = child.value.split('||');
        pieces.forEach((piece, index) => {
          if (piece) append({ type: 'text', value: piece });
          if (index < pieces.length - 1) toggle();
        });
      }
      if (state.hidden !== null) result.push({ type: 'text', value: '||' }, ...state.hidden);
      node.children = result;
    };
    visit(tree);
  };
}

/** Blurred until revealed. Hidden content is also removed from the accessibility tree and focus order. */
function Spoiler({ children, block = false }: { children: ReactNode; block?: boolean }) {
  const [revealed, setRevealed] = useState(false);
  const contentId = useId();
  const Container = block ? 'div' : 'span';
  return (
    <Container
      className={`${block ? 'message-spoiler' : 'inline-spoiler'}${revealed ? ' revealed' : ''}`}
      data-state={revealed ? 'revealed' : 'hidden'}
      // 0.53 (#22): a click anywhere on a hidden spoiler reveals it (the button only covered its first
      // line when it wrapped).
      onClick={revealed ? undefined : () => setRevealed(true)}
    >
      <Container
        id={contentId}
        className={block ? 'message-spoiler-content' : 'inline-spoiler-content'}
        aria-hidden={!revealed}
        inert={!revealed}
      >
        {children}
      </Container>
      <Button
        type="button"
        className="spoiler-toggle"
        aria-controls={contentId}
        aria-expanded={revealed}
        aria-label={revealed ? 'Hide spoiler' : 'Reveal spoiler'}
        onClick={() => setRevealed((current) => !current)}
      >
        <span className="spoiler-label">{revealed ? 'Hide' : 'Reveal'}</span>
      </Button>
    </Container>
  );
}

export function spoilerSafePreview(body: string, maxLength?: number) {
  const plain = body
    // 0.81 (release): a server sticker reads as "Sticker".
    .replace(/<sticker:[0-9a-f]{16}>/g, 'Sticker')
    // 0.59 (#4): a personal emoji reads as :name:.
    .replace(/<:([a-z0-9_]{2,32}):[0-9a-f]{16}>/g, ':$1:')
    .replace(/\|\|[\s\S]*?\|\|/g, '[spoiler]')
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*~>#]+/g, '')
    // An underscore inside a word (view_a) is part of it, not emphasis.
    .replace(/(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLength === undefined || plain.length <= maxLength) return plain;
  if (maxLength <= 0) return '';
  return `${plain.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

// 0.59 (#4): personal emoji are sent as <:name:id> and shown as small pictures (the host serves them).
const EMOJI_TOKEN = /<:([a-z0-9_]{2,32}):([0-9a-f]{16})>/g;
function remarkCustomEmoji() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value?.includes('<:')) {
          visit(child);
          return [child];
        }
        const pieces: MarkdownNode[] = [];
        let cursor = 0;
        for (const match of child.value.matchAll(EMOJI_TOKEN)) {
          if (match.index > cursor)
            pieces.push({ type: 'text', value: child.value.slice(cursor, match.index) });
          pieces.push({
            type: 'image',
            url: `/api/emoji/${match[2]}`,
            alt: `:${match[1]}:`,
            title: `:${match[1]}:`,
          });
          cursor = match.index + match[0].length;
        }
        if (!pieces.length) return [child];
        if (cursor < child.value.length) pieces.push({ type: 'text', value: child.value.slice(cursor) });
        return pieces;
      });
    };
    visit(tree);
  };
}
/**
 * A message that is only personal emoji (up to 10) shows them big. 0.81.1 (security): the leading spaces sit outside
 * the repeat — with \s* at both ends of it, a run of spaces could be split between two rounds in many ways, and one
 * message of emoji and long gaps froze every app that showed it.
 */
export const onlyCustomEmoji = (body: string) => /^\s*(<:[a-z0-9_]{2,32}:[0-9a-f]{16}>\s*){1,10}$/.test(body);

// 0.59 (#23): math between $$ and $$ (one $ is left alone — it's usually money). Big inputs can't stall the app.
// A language is guessed only among these (guessing among all of them is slow on long blocks).
const HIGHLIGHT_OPTIONS = {
  detect: true,
  subset: [
    'javascript',
    'typescript',
    'python',
    'json',
    'bash',
    'css',
    'xml',
    'sql',
    'java',
    'cpp',
    'csharp',
    'go',
  ],
};
const KATEX_OPTIONS = { maxSize: 20, maxExpand: 200, strict: 'ignore' as const, trust: false };

// 0.70.4: maths and code colouring load the first time a message needs them (client/markdownRich.ts); until then
// such a message shows its maths and code as plain text, then draws again.
type Rich = typeof import('./markdownRich');
let rich: Rich | null = null;
let richLoading: Promise<Rich> | null = null;
/** Maths ($$) or a code block (fenced, or indented — guessed and coloured too). */
export const needsRich = (text: string) =>
  text.includes('$$') || text.includes('```') || text.includes('~~~') || /(^|\n)( {4}|\t)\S/.test(text);
function loadRich() {
  richLoading ??= import('./markdownRich').then(
    (module) => (rich = module),
    (error: unknown) => {
      richLoading = null; // offline or a new version: the next message that needs it tries again
      throw error;
    },
  );
  return richLoading;
}

// `++text++` is Orbit's underline syntax. Markdown's `__text__` means bold.
function remarkUnderline() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node.children) return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== 'text' || !child.value?.includes('++')) {
          visit(child);
          return [child];
        }
        const pieces: MarkdownNode[] = [];
        let cursor = 0;
        for (const match of child.value.matchAll(/\+\+(.+?)\+\+/g)) {
          const start = match.index;
          if (start > cursor) pieces.push({ type: 'text', value: child.value.slice(cursor, start) });
          pieces.push({
            type: 'emphasis',
            data: { hName: 'ins' },
            children: [{ type: 'text', value: match[1] }],
          });
          cursor = start + match[0].length;
        }
        if (cursor < child.value.length) pieces.push({ type: 'text', value: child.value.slice(cursor) });
        return pieces;
      });
    };
    visit(tree);
  };
}

function externalHref(href?: string) {
  if (!href) return null;
  try {
    const url = new URL(href);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** 0.62 (#16): "Copy message link" — opens that message when clicked in Orbit on this host. */
export const messageLink = (message: { scopeType: string; scopeId: string; id: string }) =>
  `${window.location.origin}/#message/${message.scopeType}/${message.scopeId}/${message.id}`;
// shortcut: only links made on this same host address open in Orbit; one copied on another address opens the browser.
export function messageLinkTarget(href: string) {
  try {
    const url = new URL(href);
    const match = /^#message\/(channel|conversation)\/([\w-]+)\/([\w-]+)$/.exec(url.hash);
    return match && url.origin === window.location.origin
      ? { scopeType: match[1] as 'channel' | 'conversation', scopeId: match[2], id: match[3] }
      : null;
  } catch {
    return null;
  }
}

// 0.52: most chat messages are a line or two of plain words. For those the Markdown pipeline
// (parse, five plugins, sanitize, highlight) makes exactly <p>text<br/>text</p>, so they skip it.
// Anything that could mean Markdown — a marker character, a line that could start a list,
// heading, quote or code block, a link or an address — takes the full path instead.
// eslint-disable-next-line no-control-regex
const MARKUP = /[*_~`|[\]\\<>&@+#\u0000-\u0009\u000b-\u001f]|:\/\/|www\.|\$\$/i;
const BLOCK_START = /^(?:[-=]|\d+[.)])/;

/** The lines of a message that renders as plain text, or null when Markdown is needed. */
export function plainLines(body: string): string[] | null {
  if (!body || MARKUP.test(body)) return null;
  const lines = body.split('\n');
  for (const line of lines) if (!line || line.trim() !== line || BLOCK_START.test(line)) return null;
  return lines;
}

const sameMentions = (a: RenderedMention[] = [], b: RenderedMention[] = []) =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (mention, index) =>
        mention.kind === b[index].kind &&
        mention.id === b[index].id &&
        mention.start === b[index].start &&
        mention.end === b[index].end &&
        mention.label === b[index].label &&
        mention.color === b[index].color,
    ));

// 0.52: a message only goes through Markdown again when its text or mentions change, not on
// every redraw of the list. `onMention` is a stable dispatcher (see SafeMarkdown).
const MarkdownContent = memo(
  function MarkdownContent({
    children,
    mentions = [],
    onMention,
  }: {
    children: string;
    mentions?: RenderedMention[];
    onMention?: (mention: RenderedMention) => void;
  }) {
    const plain = mentions.length ? null : plainLines(children);
    const waitsForRich = !plain && !rich && needsRich(children);
    const [, setRichArrived] = useState(0);
    useEffect(() => {
      if (waitsForRich) void loadRich().then(() => setRichArrived((count) => count + 1), () => {});
    }, [waitsForRich]);
    if (plain)
      return (
        <p>
          {plain.map((line, index) => (
            <Fragment key={index}>
              {/* Markdown writes a newline after each <br>; copied text keeps its line breaks. */}
              {index > 0 && (
                <>
                  <br />
                  {'\n'}
                </>
              )}
              {line}
            </Fragment>
          ))}
        </p>
      );
    return (
      <MarkdownTree mentions={mentions} onMention={onMention}>
        {children}
      </MarkdownTree>
    );
  },
  (before, after) =>
    before.children === after.children &&
    before.onMention === after.onMention &&
    sameMentions(before.mentions, after.mentions),
);

// 0.65.2: a mention button finds its mention and the click handler here, so a kept Markdown result (below) always
// reaches the message it's shown in.
const MentionContext = createContext<{
  mentions: RenderedMention[];
  onMention?: (mention: RenderedMention) => void;
}>({ mentions: [] });

function MentionButton({ index, children }: { index: number; children?: ReactNode }) {
  const { mentions, onMention } = useContext(MentionContext);
  const mention = Number.isInteger(index) ? mentions[index] : undefined;
  const style = roleColorStyle(mention?.color);
  return mention && onMention ? (
    <Button
      type="button"
      className={`message-mention${style ? ' role-colored' : ''}`}
      style={style}
      onClick={() => onMention(mention)}
    >
      {children}
    </Button>
  ) : (
    <span style={style}>{children}</span>
  );
}

// 0.81.1 (security): each picture in a message is a request the viewer's browser makes on their own account, so a
// message full of ![](/api/users?1) used up every viewer's rate limit and locked them out of Orbit. Pictures come only
// from Orbit's picture routes (personal emoji, uploaded files), at most MAX_MESSAGE_IMAGES different ones a message;
// any other shows its alt text. Pictures from other sites never showed (the page's CSP allows only its own).
const MAX_MESSAGE_IMAGES = 10;
const MESSAGE_IMAGE_PATH = /^\/api\/(?:emoji\/[0-9a-f]{16}|attachments\/[0-9a-fA-F-]{36})$/;
type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

function messageImageSource(src: unknown) {
  if (typeof src !== 'string') return null;
  try {
    const url = new URL(src, window.location.origin);
    return url.origin === window.location.origin && !url.search && !url.hash && MESSAGE_IMAGE_PATH.test(url.pathname)
      ? url.pathname
      : null;
  } catch {
    return null;
  }
}

function rehypeMessageImages() {
  return (tree: HastNode) => {
    const shown = new Set<string>();
    const visit = (node: HastNode) => {
      if (!node.children) return;
      node.children = node.children.map((child) => {
        if (child.tagName !== 'img') {
          visit(child);
          return child;
        }
        const src = messageImageSource(child.properties?.src);
        if (src && (shown.has(src) || shown.size < MAX_MESSAGE_IMAGES)) {
          shown.add(src);
          return { ...child, properties: { ...child.properties, src } };
        }
        const alt = child.properties?.alt;
        return { type: 'text', value: typeof alt === 'string' ? alt : '' };
      });
    };
    visit(tree);
  };
}

const MARKDOWN_COMPONENTS: Components = {
  img: ({ src, alt, title }) =>
    typeof src === 'string' && src.startsWith('/api/emoji/') ? (
      <img
        className="custom-emoji"
        src={src}
        alt={alt ?? ''}
        title={title ?? undefined}
        data-emoji-id={src.slice('/api/emoji/'.length)}
        draggable={false}
        loading="lazy"
        decoding="async"
      />
    ) : (
      <img
        src={typeof src === 'string' ? src : undefined}
        alt={alt ?? ''}
        title={title ?? undefined}
        loading="lazy"
        decoding="async"
      />
    ),
  mark: ({ children }) => <Spoiler>{children}</Spoiler>,
  // 0.62 (#26): the numbers are real text (not list markers), so copying a list copies them too.
  ol: ({ start, children }) => {
    let number = start ?? 1;
    return (
      <ol start={start} className="numbered-list">
        {Children.map(children, (child) =>
          isValidElement<{ children?: ReactNode }>(child) && child.type === 'li'
            ? cloneElement(child, {}, <span className="list-number">{number++}. </span>, child.props.children)
            : child,
        )}
      </ol>
    );
  },
  button: ({ node, children }) => (
    <MentionButton index={Number(node?.properties?.dataMentionIndex)}>{children}</MentionButton>
  ),
  a: ({ href, children }) => {
    const safeHref = externalHref(href);
    const inOrbit = safeHref ? messageLinkTarget(safeHref) : null;
    return safeHref ? (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          event.preventDefault();
          if (inOrbit) window.dispatchEvent(new CustomEvent('orbit:open-message', { detail: inOrbit }));
          else openExternal(safeHref);
        }}
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    );
  },
};

// 0.65.2: what the latest messages' Markdown became, by text and mentions. A message is made again each time it
// scrolls back into view or its chat opens again, and reading the Markdown (and colouring code) was most of that.
const kept = new Map<string, ReactElement>();
const KEEP = 400;

function MarkdownTree({
  children,
  mentions,
  onMention,
}: {
  children: string;
  mentions: RenderedMention[];
  onMention?: (mention: RenderedMention) => void;
}) {
  // Whether maths and code colouring were in: a message drawn before they loaded is drawn again after.
  const key = JSON.stringify([children, mentions.map((m) => [m.kind, m.id, m.start, m.end, m.label]), !!rich]);
  let tree = kept.get(key);
  if (tree) kept.delete(key);
  else
    // No hooks inside (react-markdown's plain version), so it can be called and its result kept.
    tree = ReactMarkdown({
      children,
      remarkPlugins: [
        remarkGfm,
        [remarkMath, { singleDollarTextMath: false }],
        remarkMentions(children, mentions),
        remarkUnderline,
        remarkInlineSpoilers,
        remarkCustomEmoji,
        remarkBreaks,
      ],
      // KaTeX runs on what the sanitizer let through (only the math code), so its own output is kept as is.
      rehypePlugins: [
        [rehypeSanitize, spoilerSchema],
        rehypeMessageImages,
        ...((rich
          ? [
              [rich.rehypeKatex, KATEX_OPTIONS],
              [rich.rehypeHighlight, HIGHLIGHT_OPTIONS],
            ]
          : []) as PluggableList),
      ],
      components: MARKDOWN_COMPONENTS,
    });
  kept.set(key, tree);
  if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return <MentionContext.Provider value={{ mentions, onMention }}>{tree}</MentionContext.Provider>;
}

/**
 * 0.62.1 (report 4): a list's numbers are text (so plain text keeps them), but a rich paste (Word, Docs …) also
 * numbers the list itself — "1. 1. eggs". The copied HTML leaves the number text out, so every paste shows it once.
 */
export function listNumbersOnce(event: ClipboardEvent) {
  const selection = document.getSelection();
  if (!event.clipboardData || !selection || selection.isCollapsed || !selection.rangeCount) return;
  const holder = document.createElement('div');
  for (let index = 0; index < selection.rangeCount; index++) holder.append(selection.getRangeAt(index).cloneContents());
  const numbers = holder.querySelectorAll('.list-number');
  if (!numbers.length) return;
  const first = parseInt(numbers[0].textContent ?? '', 10) || 1;
  numbers.forEach((number) => number.remove());
  // A selection inside one list clones only its items: put them back in a list that starts at the same number.
  if (holder.firstElementChild?.tagName === 'LI') {
    const list = document.createElement('ol');
    list.start = first;
    list.append(...holder.childNodes);
    holder.append(list);
  }
  event.clipboardData.setData('text/plain', selection.toString());
  event.clipboardData.setData('text/html', holder.innerHTML);
  event.preventDefault();
}
if (typeof document !== 'undefined') document.addEventListener('copy', listNumbersOnce);

export function SafeMarkdown({
  children,
  mentions,
  onMention,
}: {
  children: string;
  mentions?: RenderedMention[];
  onMention?: (mention: RenderedMention) => void;
}) {
  // Mention clicks go through a dispatcher that never changes, so the memoised content doesn't
  // re-render for a new callback; it always reaches the latest handler and mentions.
  const latest = useRef({ mentions, onMention });
  useEffect(() => {
    latest.current = { mentions, onMention };
  });
  const dispatch = useCallback((mention: RenderedMention) => latest.current.onMention?.(mention), []);
  const dispatchInner = useCallback((innerMention: RenderedMention) => {
    const original = latest.current.mentions?.find(
      (mention) =>
        mention.kind === innerMention.kind &&
        mention.id === innerMention.id &&
        mention.start === innerMention.start + 2 &&
        mention.end === innerMention.end + 2,
    );
    if (original) latest.current.onMention?.(original);
  }, []);
  if (
    children.startsWith('||') &&
    children.endsWith('||') &&
    children.length > 4 &&
    !children.slice(2, -2).includes('||')
  ) {
    const inner = children.slice(2, -2);
    const innerMentions = mentions
      ?.filter((mention) => mention.start >= 2 && mention.end <= children.length - 2)
      .map((mention) => ({ ...mention, start: mention.start - 2, end: mention.end - 2 }));
    return (
      <Spoiler block>
        <MarkdownContent mentions={innerMentions} onMention={onMention ? dispatchInner : undefined}>
          {inner}
        </MarkdownContent>
      </Spoiler>
    );
  }
  return (
    <MarkdownContent mentions={mentions} onMention={onMention ? dispatch : undefined}>
      {children}
    </MarkdownContent>
  );
}
