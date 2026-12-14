// Polls ride on ordinary messages and reactions, so they work on every host version:
// the message body is readable text, and each choice is voted for with a number reaction
// (1️⃣ … 🔟). Older apps simply show the text and the number reactions. Shared by the app
// and the host (which refuses votes after a poll closes).

export const POLL_KEYCAPS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'] as const;
export const MAX_POLL_CHOICES = POLL_KEYCAPS.length;
export const MAX_POLL_TITLE = 200;
export const MAX_POLL_CHOICE = 120;

const SINGLE_FOOTER = '_Vote by reacting with the number of your choice._';
const MULTIPLE_FOOTER = '_Vote by reacting with numbers. You can pick more than one._';
// 0.59 (#12): the host never tells anyone who voted in these (only how many).
const ANONYMOUS_LINE = '_Anonymous poll: nobody can see who voted._';

/** endsAt: when voting closes (ms, whole minutes); null = open until deleted. */
export type Poll = {
  title: string;
  choices: string[];
  multiple: boolean;
  endsAt: number | null;
  /** 0.59: votes are counted but nobody sees who voted. */
  anonymous?: boolean;
};

const clean = (value: string, limit: number) => value.replace(/\s+/g, ' ').trim().slice(0, limit);
// Markdown characters are escaped so the text reads the same in apps that don't know polls.
const escape = (value: string) => value.replace(/[\\`*_~|[\]<>#]/g, '\\$&');
const unescape = (value: string) => value.replace(/\\(.)/g, '$1');
const pad = (value: number) => String(value).padStart(2, '0');
// Readable in apps that don't know polls, and exact enough to read back (UTC, minutes).
function closesLine(endsAt: number) {
  const at = new Date(endsAt);
  const day = `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
  return `_Voting closes ${day} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC._`;
}
const CLOSES = /^_Voting closes (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) UTC\._$/;

export function buildPollBody(poll: Omit<Poll, 'endsAt'> & { endsAt?: number | null }) {
  const title = clean(poll.title, MAX_POLL_TITLE);
  const choices = poll.choices.map((choice) => clean(choice, MAX_POLL_CHOICE)).filter(Boolean);
  if (!title) throw new Error('Give the poll a question.');
  if (choices.length < 2) throw new Error('A poll needs at least two choices.');
  if (choices.length > MAX_POLL_CHOICES)
    throw new Error(`A poll can have up to ${MAX_POLL_CHOICES} choices.`);
  return [
    `📊 **${escape(title)}**`,
    ...choices.map((choice, index) => `${POLL_KEYCAPS[index]} ${escape(choice)}`),
    poll.multiple ? MULTIPLE_FOOTER : SINGLE_FOOTER,
    ...(poll.anonymous ? [ANONYMOUS_LINE] : []),
    ...(poll.endsAt ? [closesLine(Math.ceil(poll.endsAt / 60_000) * 60_000)] : []),
  ].join('\n');
}

/** Reads a poll back from a message body; null for every other message. */
export function parsePoll(body: string): Poll | null {
  if (!body.startsWith('📊 **')) return null;
  const lines = body.split('\n');
  const head = /^📊 \*\*(.+)\*\*$/u.exec(lines[0]);
  if (!head) return null;
  const choices: string[] = [];
  let line = 1;
  for (; line < lines.length && choices.length < MAX_POLL_CHOICES; line++) {
    const keycap = POLL_KEYCAPS[choices.length];
    if (!lines[line].startsWith(`${keycap} `)) break;
    choices.push(unescape(lines[line].slice(keycap.length + 1)));
  }
  const tail = lines.slice(line).map((entry) => entry.trim());
  const anonymous = tail[1] === ANONYMOUS_LINE;
  if (anonymous) tail.splice(1, 1);
  const [footer, closes, ...rest] = tail;
  if (choices.length < 2 || (footer !== SINGLE_FOOTER && footer !== MULTIPLE_FOOTER) || rest.some(Boolean))
    return null;
  let endsAt: number | null = null;
  if (closes) {
    const match = CLOSES.exec(closes);
    if (!match) return null;
    const [year, month, day, hour, minute] = match.slice(1).map(Number);
    endsAt = Date.UTC(year, month - 1, day, hour, minute);
  }
  return {
    title: unescape(head[1]),
    choices,
    multiple: footer === MULTIPLE_FOOTER,
    endsAt,
    ...(anonymous ? { anonymous: true } : {}),
  };
}

export const isPollReaction = (emoji: string) => (POLL_KEYCAPS as readonly string[]).includes(emoji);
export const pollEnded = (poll: Poll, now = Date.now()) => poll.endsAt !== null && now >= poll.endsAt;
