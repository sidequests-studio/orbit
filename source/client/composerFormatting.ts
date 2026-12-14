import { buildPollBody } from '../shared/pollFormat';
import { mentionsForSentBody, validMentionRefs, wrapMentionRefs, type MentionInputRef } from './mentionRefs';

// 0.53 (#38): every command explains itself while you type it (what goes after it, an example).
export const COMPOSER_COMMANDS = [
  {
    name: 'help',
    usage: '/help',
    description: 'Show this command list',
    argument: '',
    detail: 'Opens a window with every command and the formatting you can use.',
    example: '/help',
  },
  {
    name: 'me',
    usage: '/me message',
    description: 'Send an action in italics',
    argument: 'message',
    detail: 'Write what you are doing. It is sent in italics, like an action.',
    example: '/me waves hello',
  },
  {
    name: 'shrug',
    usage: '/shrug [message]',
    description: 'Add a shrug to your message',
    argument: 'message (optional)',
    detail: 'Adds ¯\\_(ツ)_/¯ after your message, or sends it on its own.',
    example: '/shrug no idea',
  },
  {
    name: 'tableflip',
    usage: '/tableflip [message]',
    description: 'Add a table flip',
    argument: 'message (optional)',
    detail: 'Adds (╯°□°）╯︵ ┻━┻ after your message.',
    example: '/tableflip I give up',
  },
  {
    name: 'unflip',
    usage: '/unflip [message]',
    description: 'Put the table back',
    argument: 'message (optional)',
    detail: 'Adds ┬─┬ ノ( ゜-゜ノ) after your message.',
    example: '/unflip sorry',
  },
  {
    name: 'spoiler',
    usage: '/spoiler message',
    description: 'Hide a message until opened',
    argument: 'message',
    detail: 'The whole message is blurred until someone clicks it.',
    example: '/spoiler the ending is great',
  },
  {
    name: 'quote',
    usage: '/quote message',
    description: 'Quote text without notifying mentioned people',
    argument: 'text to quote',
    detail: 'Each line becomes a quote. Mentions inside a quote don’t ping anyone.',
    example: '/quote To be or not to be',
  },
  {
    name: 'code',
    usage: '/code code',
    description: 'Send a fenced code block',
    argument: 'code',
    detail: 'Sent in a code box with fixed-width letters. Shift+Enter adds lines.',
    example: '/code console.log("hi")',
  },
  {
    name: 'list',
    usage: '/list items',
    description: 'Make each line a bullet point',
    argument: 'items, one per line',
    detail: 'Type an item, press Shift+Enter for the next one, Enter sends the list.',
    example: '/list milk ⇧↵ eggs ⇧↵ bread',
  },
  {
    name: 'numbered',
    usage: '/numbered items',
    description: 'Make a numbered list from your lines',
    argument: 'items, one per line',
    detail: 'Type an item, press Shift+Enter for the next one; they are numbered 1, 2, 3… Enter sends.',
    example: '/numbered wake up ⇧↵ coffee ⇧↵ code',
  },
  {
    name: 'schedule',
    usage: '/schedule message',
    description: 'Send a message later (up to 7 days ahead)',
    argument: 'message',
    detail: 'Press Enter, then pick the day and time. Orbit sends it for you, even if your app is closed.',
    example: '/schedule happy birthday! 🎂',
  },
  // 0.59 (#22)
  {
    name: 'roll',
    usage: '/roll [dice]',
    description: 'Roll dice (the server rolls, so it’s fair)',
    argument: 'dice (optional): 20, d20, 2d6 or 2d6+3',
    detail: 'Without dice it rolls one normal die. Everyone sees what came up.',
    example: '/roll 2d6',
  },
  {
    name: 'coin',
    usage: '/coin',
    description: 'Flip a coin',
    argument: '',
    detail: 'Heads or tails, flipped by the server.',
    example: '/coin',
  },
  {
    name: 'poll',
    usage: '/poll question | choice | choice',
    description: 'Make a poll in one line',
    argument: 'the question, then the choices, split with |',
    detail: 'Two to ten choices. Use the + button → Create a poll for more options.',
    example: '/poll Pizza tonight? | Yes | No | Maybe',
  },
  {
    name: 'remind',
    usage: '/remind when what',
    description: 'Get reminded later',
    argument: 'when (10m, 2h, 1d, 1h30m or 18:30), then what',
    detail: 'Only you get the reminder — under the bell, with a sound, on every device you use.',
    example: '/remind 25m take a break',
  },
  {
    name: 'countdown',
    usage: '/countdown [what]',
    description: 'Show a countdown at the top of this chat',
    argument: 'what it counts down to (optional)',
    detail: 'Pick the day and time; everyone here sees it tick down.',
    example: '/countdown Maths exam',
  },
] as const;

/** 0.59 (#22): "10m", "2h", "1d", "1h30m" or "18:30" → a time; null when it isn't one. */
export function parseWhen(text: string, now = new Date()): number | null {
  const clock = /^(\d{1,2})[:.](\d{2})$/.exec(text);
  if (clock) {
    const [hours, minutes] = [Number(clock[1]), Number(clock[2])];
    if (hours > 23 || minutes > 59) return null;
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes);
    // A time that already passed today means tomorrow.
    if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
    return at.getTime();
  }
  if (!/^(\d{1,4}(d|h|min|m|s))+$/i.test(text)) return null;
  const unit: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, min: 60_000, s: 1000 };
  const ms = [...text.matchAll(/(\d{1,4})(d|h|min|m|s)/gi)].reduce(
    (sum, part) => sum + Number(part[1]) * unit[part[2].toLowerCase()],
    0,
  );
  return ms > 0 ? now.getTime() + ms : null;
}
const DICE = /^(?:\d{1,4}|\d{0,2}d\d{1,4})\s*(?:[+-]\s*\d{1,4})?$/i;

export type ComposerFormat =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'inlineCode'
  | 'code'
  | 'quote'
  | 'list'
  | 'numbered'
  | 'spoiler';

function fence(text: string, minimum: number) {
  return '`'.repeat(Math.max(minimum, ...[...text.matchAll(/`+/g)].map((match) => match[0].length + 1)));
}

function prefixLines(text: string, prefix: (line: number) => string) {
  const positions: number[] = [];
  let result = '',
    line = 0;
  for (let index = 0; index < text.length; index++) {
    if (index === 0 || text[index - 1] === '\n') result += prefix(line++);
    positions[index] = result.length;
    result += text[index];
  }
  positions[text.length] = result.length;
  return { text: result, positions };
}

export function formatComposerSelection(
  body: string,
  refs: MentionInputRef[],
  start: number,
  end: number,
  style: ComposerFormat,
) {
  start = Math.max(0, Math.min(body.length, start));
  end = Math.max(start, Math.min(body.length, end));
  const selected = body.slice(start, end) || (style === 'code' || style === 'inlineCode' ? 'code' : 'text');
  let prefix = '',
    suffix = '',
    inner = selected;
  let positions: number[] | undefined;
  const wrapper = { bold: '**', italic: '*', underline: '++', strike: '~~', spoiler: '||' };
  if (style in wrapper) prefix = suffix = wrapper[style as keyof typeof wrapper];
  if (style === 'inlineCode') {
    const ticks = fence(selected, 1);
    const pad = selected.startsWith('`') || selected.endsWith('`') || /^ .* $/s.test(selected) ? ' ' : '';
    prefix = ticks + pad;
    suffix = pad + ticks;
  }
  if (style === 'code') {
    const ticks = fence(selected, 3);
    prefix = (start && body[start - 1] !== '\n' ? '\n' : '') + ticks + '\n';
    suffix = '\n' + ticks + (end < body.length && body[end] !== '\n' ? '\n' : '');
  }
  if (style === 'quote' || style === 'list' || style === 'numbered') {
    const transformed = prefixLines(selected, (line) =>
      style === 'quote' ? '> ' : style === 'list' ? '- ' : `${line + 1}. `,
    );
    inner = transformed.text;
    positions = transformed.positions;
    prefix = start && body[start - 1] !== '\n' ? '\n' : '';
    suffix = end < body.length && body[end] !== '\n' ? '\n' : '';
  }
  const inserted = prefix + inner + suffix;
  const next = body.slice(0, start) + inserted + body.slice(end);
  const noMentions = style === 'code' || style === 'inlineCode' || style === 'quote';
  const retained = validMentionRefs(body, refs).flatMap((ref) => {
    if (ref.end <= start || ref.start >= end)
      return wrapMentionRefs([ref], start, end, prefix.length, inserted.length);
    if (noMentions || ref.start < start || ref.end > end) return [];
    return [
      {
        ...ref,
        start: start + prefix.length + (positions?.[ref.start - start] ?? ref.start - start),
        end: start + prefix.length + (positions?.[ref.end - start] ?? ref.end - start),
      },
    ];
  });
  return {
    body: next,
    mentions: validMentionRefs(next, retained),
    start: start + prefix.length,
    end: start + prefix.length + inner.length,
  };
}

export function runComposerCommand(source: string, refs: MentionInputRef[], editing = false) {
  const body = source.trim();
  const mentions = mentionsForSentBody(source, body, refs);
  const match = !editing && body.match(/^\/([a-z]+)(?:\s+([\s\S]*))?$/i);
  if (!match) return { body, mentions };
  const name = match[1].toLowerCase();
  if (name === 'help') return { body: '', mentions: [], help: true };
  // 0.53 (#37): /schedule hands the message to the schedule window instead of sending it.
  if (name === 'schedule') {
    const text = match[2]?.trim() ?? '';
    if (!text) return { body, mentions, error: '/schedule needs a message.' };
    return { body: text, mentions: [], schedule: true };
  }
  if (!COMPOSER_COMMANDS.some((item) => item.name === name)) return { body, mentions };
  const argument = match[2]?.trim() ?? '';
  // 0.59 (#22): dice and coins are rolled by the host; polls, reminders and countdowns.
  if (name === 'roll' || name === 'coin') {
    if (name === 'coin' && argument) return { body, mentions, error: '/coin takes nothing after it.' };
    if (name === 'roll' && argument) {
      const dice = /^(\d{1,2})?d(\d{1,4})/i.exec(argument);
      const sides = dice ? Number(dice[2]) : Number(/^\d+/.exec(argument)?.[0] ?? 6);
      if (!DICE.test(argument) || (dice && Number(dice[1] ?? 1) > 20) || sides < 2 || sides > 1000)
        return { body, mentions, error: '/roll takes dice like 20, d20, 2d6 or 2d6+3 (up to 20 dice of 1000 sides).' };
    }
    return { body: `/${name}${argument ? ` ${argument}` : ''}`, mentions: [], dice: true };
  }
  if (name === 'poll') {
    const [question = '', ...choices] = argument.split('|').map((part) => part.trim());
    try {
      return { body: buildPollBody({ title: question, choices, multiple: false }), mentions: [] };
    } catch (error) {
      return { body, mentions, error: error instanceof Error ? `/poll: ${error.message}` : '/poll needs choices.' };
    }
  }
  if (name === 'remind') {
    const parts = /^(\S+)\s+([\s\S]+)$/.exec(argument);
    const dueAt = parts ? parseWhen(parts[1]) : null;
    if (!parts || dueAt === null)
      return { body, mentions, error: '/remind needs when and what, like /remind 10m stretch or /remind 18:30 call mum.' };
    return { body, mentions, remind: { text: parts[2].trim().slice(0, 500), dueAt } };
  }
  if (name === 'countdown') return { body: argument.slice(0, 80), mentions: [], countdown: true };
  if (!argument && !['shrug', 'tableflip', 'unflip'].includes(name))
    return { body, mentions, error: `/${name} needs a message.` };
  if (name === 'spoiler' && argument.includes('||'))
    return { body, mentions, error: 'Spoiler text cannot contain ||. Remove it and try again.' };
  const offset = argument ? body.indexOf(argument, match[1].length + 1) : body.length;
  const argRefs = mentions
    .filter((ref) => ref.start >= offset && ref.end <= offset + argument.length)
    .map((ref) => ({ ...ref, start: ref.start - offset, end: ref.end - offset }));
  if (['quote', 'code', 'list', 'numbered', 'spoiler'].includes(name)) {
    const result = formatComposerSelection(argument, argRefs, 0, argument.length, name as ComposerFormat);
    return { body: result.body, mentions: result.mentions };
  }
  if (name === 'me') {
    const positions: number[] = [];
    let escaped = '';
    for (let index = 0; index < argument.length; index++) {
      positions[index] = escaped.length;
      escaped += /[\\*]/.test(argument[index]) ? '\\' + argument[index] : argument[index];
    }
    positions[argument.length] = escaped.length;
    // Escaping changes Markdown text-node source spans; avoid retaining ambiguous identities.
    return {
      body: `*${escaped}*`,
      mentions: /[\\*]/.test(argument)
        ? []
        : argRefs.map((ref) => ({ ...ref, start: positions[ref.start] + 1, end: positions[ref.end] + 1 })),
    };
  }
  const ending =
    name === 'shrug' ? '`¯\\_(ツ)_/¯`' : name === 'tableflip' ? '(╯°□°）╯︵ ┻━┻' : '┬─┬ ノ( ゜-゜ノ)';
  return { body: (argument ? argument + ' ' : '') + ending, mentions: argRefs };
}

/**
 * Shift+Enter on a list line: the next line gets the next bullet or number (an empty item ends the list).
 * 0.58 (session 2 #10): a new item in the middle of a numbered list renumbers the items under it, so the
 * count stays right (1, 2, new 3, old 3 → 4 …). Deeper-indented lines under an item are left as they are.
 */
export function continueList(value: string, at: number): { body: string; caret: number } | null {
  const lineStart = value.lastIndexOf('\n', at - 1) + 1;
  const line = value.slice(lineStart, at);
  const numbered = /^(\s*)(\d{1,3})([.)])\s+(.*)$/.exec(line);
  const bullet = numbered ? null : /^(\s*)([-*•])\s+(.*)$/.exec(line);
  if (!numbered && !bullet) return null;
  if (!(numbered ? numbered[4] : bullet![3]).trim())
    return { body: value.slice(0, lineStart) + value.slice(at), caret: lineStart };
  const marker = numbered
    ? `${numbered[1]}${Number(numbered[2]) + 1}${numbered[3]} `
    : `${bullet![1]}${bullet![2]} `;
  const caret = at + 1 + marker.length;
  const body = `${value.slice(0, at)}\n${marker}${value.slice(at)}`;
  if (!numbered) return { body, caret };
  const [, indent, number, delimiter] = numbered;
  const lines = body.slice(caret).split('\n');
  let next = Number(number) + 2;
  for (let index = 1; index < lines.length; index++) {
    const item = /^(\s*)(\d{1,3})([.)])(\s.*)$/.exec(lines[index]);
    if (item && item[1] === indent && item[3] === delimiter) lines[index] = `${indent}${next++}${delimiter}${item[4]}`;
    else if (!(lines[index].length > indent.length && /^\s/.test(lines[index].slice(indent.length)))) break;
  }
  return { body: body.slice(0, caret) + lines.join('\n'), caret };
}
