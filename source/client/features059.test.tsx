// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { buildPollBody, parsePoll } from '../shared/pollFormat';
import { parseWhen, runComposerCommand } from './composerFormatting';
import { collapseCustomEmoji, expandCustomEmoji } from './customEmoji';
import { readVoiceName, squeeze, voiceName } from './VoiceMessages';
import { countdownText } from './Countdowns';
import { onlyCustomEmoji, spoilerSafePreview } from './SafeMarkdown';
import type { CustomEmoji } from '../shared/types';

test('0.59 #22: /roll, /coin, /poll, /remind and /countdown', () => {
  expect(runComposerCommand('/roll 2d6', [])).toMatchObject({ body: '/roll 2d6', dice: true });
  expect(runComposerCommand('/roll', [])).toMatchObject({ body: '/roll', dice: true });
  expect(runComposerCommand('/roll 30d6', [])).toHaveProperty('error');
  expect(runComposerCommand('/roll banana', [])).toHaveProperty('error');
  expect(runComposerCommand('/coin', [])).toMatchObject({ body: '/coin', dice: true });
  expect(runComposerCommand('/coin x', [])).toHaveProperty('error');
  const poll = runComposerCommand('/poll Pizza? | Yes | No', []);
  expect(parsePoll(poll.body)).toMatchObject({ title: 'Pizza?', choices: ['Yes', 'No'] });
  expect(runComposerCommand('/poll Pizza? | Yes', [])).toHaveProperty('error');
  const before = Date.now();
  const remind = runComposerCommand('/remind 10m stretch your legs', []) as {
    remind?: { text: string; dueAt: number };
  };
  expect(remind.remind?.text).toBe('stretch your legs');
  expect(remind.remind!.dueAt - before).toBeGreaterThanOrEqual(600_000);
  expect(remind.remind!.dueAt - before).toBeLessThan(605_000);
  expect(runComposerCommand('/remind soon stretch', [])).toHaveProperty('error');
  expect(runComposerCommand('/countdown Maths exam', [])).toMatchObject({
    body: 'Maths exam',
    countdown: true,
  });
  // Editing never runs commands.
  expect(runComposerCommand('/roll', [], true)).toEqual({ body: '/roll', mentions: [] });
});

test('0.59 #22: when a reminder goes off', () => {
  const now = new Date(2026, 9, 26, 20, 0, 0);
  expect(parseWhen('10m', now)).toBe(now.getTime() + 600_000);
  expect(parseWhen('1h30m', now)).toBe(now.getTime() + 5_400_000);
  expect(parseWhen('2d', now)).toBe(now.getTime() + 172_800_000);
  expect(parseWhen('21:15', now)).toBe(new Date(2026, 9, 26, 21, 15).getTime());
  // A time already gone today is tomorrow.
  expect(parseWhen('08:00', now)).toBe(new Date(2026, 9, 27, 8, 0).getTime());
  expect(parseWhen('25:00', now)).toBeNull();
  expect(parseWhen('10x', now)).toBeNull();
  expect(parseWhen('0m', now)).toBeNull();
});

test('0.59 #4: :name: becomes your emoji (not in code), and back for editing; mentions move with it', () => {
  const emoji: CustomEmoji[] = [{ id: '0123456789abcdef', name: 'party', url: '', ownerId: 'me' }];
  const body = 'hi :party: @bo `:party:` :nope:';
  const mention = { kind: 'user' as const, id: 'bo', start: 11, end: 14 };
  const expanded = expandCustomEmoji(body, [mention], emoji);
  expect(expanded.body).toBe('hi <:party:0123456789abcdef> @bo `:party:` :nope:');
  expect(expanded.body.slice(expanded.refs[0].start, expanded.refs[0].end)).toBe('@bo');
  const collapsed = collapseCustomEmoji(expanded.body, expanded.refs);
  expect(collapsed.body).toBe(body);
  expect(collapsed.refs[0]).toEqual(mention);
  // An existing token is left alone.
  expect(expandCustomEmoji('<:party:0123456789abcdef>', [], emoji).body).toBe('<:party:0123456789abcdef>');
  expect(onlyCustomEmoji('<:party:0123456789abcdef> <:party:0123456789abcdef>')).toBe(true);
  expect(onlyCustomEmoji('yay <:party:0123456789abcdef>')).toBe(false);
  expect(spoilerSafePreview('yay <:party:0123456789abcdef>')).toBe('yay :party:');
});

test('0.81.1 (security): emoji with long gaps and one stray letter is answered at once, not after minutes', () => {
  const token = '<:ab:0123456789abcdef>';
  expect(onlyCustomEmoji(`  ${Array(10).fill(token).join('   ')}  `)).toBe(true);
  expect(onlyCustomEmoji(Array(11).fill(token).join(' '))).toBe(false);
  // Before, the spaces between the emoji could be split in many ways, and every one was tried before giving up.
  for (const [count, gap] of [
    [6, 20],
    [10, 380],
  ]) {
    const started = performance.now();
    expect(onlyCustomEmoji(`${Array(count).fill(token).join(' '.repeat(gap))} x`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  }
});

test('0.59 #3: a voice message carries its length and waveform in its name', () => {
  const peaks = squeeze([0, 0.5, 1, 0.25], 4);
  const name = voiceName(12.34, peaks, 'webm');
  expect(name).toMatch(/^voice-message-12\.3s-[0-9a-z]{4}\.webm$/);
  const read = readVoiceName(name)!;
  expect(read.seconds).toBe(12.3);
  expect(read.peaks.map((peak) => Math.round(peak * 10) / 10)).toEqual([0.1, 0.5, 1, 0.3]);
  expect(readVoiceName('holiday.webm')).toBeNull();
});

test('0.59 #12: anonymous polls read back as anonymous and keep their end time', () => {
  const endsAt = Date.UTC(2026, 10, 1, 12, 0);
  const body = buildPollBody({ title: 'Q', choices: ['a', 'b'], multiple: true, anonymous: true, endsAt });
  expect(parsePoll(body)).toEqual({
    title: 'Q',
    choices: ['a', 'b'],
    multiple: true,
    endsAt,
    anonymous: true,
  });
  expect(parsePoll(buildPollBody({ title: 'Q', choices: ['a', 'b'], multiple: false }))).not.toHaveProperty(
    'anonymous',
  );
});

test('0.59 #24: countdown text', () => {
  expect(countdownText(0)).toBe('Now!');
  expect(countdownText(65_000)).toBe('01m 05s');
  expect(countdownText(3 * 86_400_000 + 4 * 3_600_000 + 12 * 60_000)).toBe('3d 4h 12m');
  expect(countdownText(2 * 3_600_000 + 5_000)).toBe('2h 00m 05s');
});

test('0.59 #4 #23: math, personal emoji and code render through the safe pipeline', async () => {
  const { render } = await import('@testing-library/react');
  const { SafeMarkdown } = await import('./SafeMarkdown');
  const view = render(
    <SafeMarkdown>
      {'Area $$\\pi r^2$$ costs $5 or $6 <:party:0123456789abcdef>\n\n$$\n\\frac{a}{b}\n$$'}
    </SafeMarkdown>,
  );
  // 0.70.4: maths and code colouring load the first time a message needs them.
  await vi.waitFor(() => expect(view.container.querySelectorAll('.katex')).toHaveLength(2), {
    timeout: 10_000,
  });
  expect(view.container.querySelector('.katex-display')).not.toBeNull();
  expect(view.container.textContent).toContain('costs $5 or $6');
  const emoji = view.container.querySelector<HTMLImageElement>('img.custom-emoji');
  expect(emoji?.getAttribute('src')).toBe('/api/emoji/0123456789abcdef');
  expect(emoji?.dataset.emojiId).toBe('0123456789abcdef');
  // Nothing a message says can sneak HTML or links past the sanitizer through math.
  const hostile = render(
    <SafeMarkdown>{'$$\\href{javascript:alert(1)}{x}$$ <img src=x onerror=alert(1)>'}</SafeMarkdown>,
  );
  // \href is refused (shown as red text), so there's no link at all.
  expect(hostile.container.querySelector('a, [href]')).toBeNull();
  expect(hostile.container.querySelector('img[onerror]')).toBeNull();
  const code = render(<SafeMarkdown>{'```js\nconst a = 1; // hi\n```'}</SafeMarkdown>);
  await vi.waitFor(() => expect(code.container.querySelector('.hljs-keyword')?.textContent).toBe('const'));
  expect(code.container.querySelector('.hljs-comment')).not.toBeNull();
  // 0.70.5: the lazy maths load can pass vitest's 5 s per-test limit when the whole suite runs at once.
}, 20_000);

test('0.59 #16 #17: focus mode lets only chosen people through; quiet hours follow the week', async () => {
  const { alertAllowed, inQuietHours, saveFocus, DEFAULT_FOCUS } = await import('./focus');
  const me = 'focus-me';
  saveFocus(me, { ...DEFAULT_FOCUS, focus: true, people: ['friend'] });
  expect(alertAllowed(me, 'friend')).toBe(true);
  expect(alertAllowed(me, 'stranger')).toBe(false);
  saveFocus(me, { ...DEFAULT_FOCUS, focus: true, focusUntil: Date.now() - 1, people: [] });
  expect(alertAllowed(me, 'stranger')).toBe(true);
  // 22:00–07:00 on Mondays only (Monday night into Tuesday morning).
  const quiet = { ...DEFAULT_FOCUS, quiet: true, days: [1], from: '22:00', to: '07:00', people: ['friend'] };
  expect(inQuietHours(quiet, new Date(2026, 9, 26, 23, 0))).toBe(true); // Monday 23:00
  expect(inQuietHours(quiet, new Date(2026, 9, 27, 6, 59))).toBe(true); // Tuesday 06:59
  expect(inQuietHours(quiet, new Date(2026, 9, 27, 7, 0))).toBe(false);
  expect(inQuietHours(quiet, new Date(2026, 9, 27, 23, 0))).toBe(false); // Tuesday night
  expect(inQuietHours(quiet, new Date(2026, 9, 26, 6, 0))).toBe(false); // Monday morning belongs to Sunday
  saveFocus(me, quiet);
  expect(alertAllowed(me, 'stranger', new Date(2026, 9, 26, 23, 0))).toBe(false);
  expect(alertAllowed(me, 'friend', new Date(2026, 9, 26, 23, 0))).toBe(true);
  saveFocus(me, { ...quiet, quietLetsPeople: false });
  expect(alertAllowed(me, 'friend', new Date(2026, 9, 26, 23, 0))).toBe(false);
});

test('0.59 #7: nicknames replace names only where they are set', async () => {
  const { withNicknames } = await import('./people');
  const users = [
    { id: 'a', displayName: 'Amy' },
    { id: 'b', displayName: 'Bo' },
  ] as Parameters<typeof withNicknames>[0];
  expect(withNicknames(users, { a: 'Captain' }).map((user) => user.displayName)).toEqual(['Captain', 'Bo']);
  expect(withNicknames(users, {})).toBe(users);
});

test('0.59 #19: the quick switcher matches loosely and puts recent places first', async () => {
  const { matchScore, rankTargets } = await import('./quickSwitcher');
  expect(matchScore('# general', 'gen')).toBeGreaterThan(matchScore('# my-general', 'gen'));
  expect(matchScore('# general', 'gnrl')).toBeGreaterThan(0);
  expect(matchScore('# general', 'xyz')).toBe(0);
  const targets = [
    { key: 'chat:a', kind: 'chat' as const, id: 'a', name: 'Amy' },
    { key: 'channel:b', kind: 'channel' as const, id: 'b', name: '# general', detail: 'Pixel Forge' },
    { key: 'server:c', kind: 'server' as const, id: 'c', name: 'Pixel Forge' },
    { key: 'person:d', kind: 'person' as const, id: 'd', name: 'Gene', detail: '@gene' },
  ];
  expect(rankTargets(targets, 'gen', []).map((t) => t.key)).toEqual(['channel:b', 'person:d']);
  expect(rankTargets(targets, 'pixel', []).map((t) => t.key)).toEqual(['server:c', 'channel:b']);
  expect(rankTargets(targets, '', ['server:c'])[0].key).toBe('server:c');
});

test('0.59 #26: the decoy chats are ordinary-looking and the same each time', async () => {
  const { decoyConversations, isDecoyId } = await import('./decoy');
  const me = { id: 'me-1', displayName: 'Me' } as Parameters<typeof decoyConversations>[0];
  const first = decoyConversations(me, 0);
  expect(first).toHaveLength(3);
  expect(decoyConversations(me, 0)).toEqual(first);
  expect(first.every((chat) => isDecoyId(chat.id) && chat.hidden && chat.members[0] === me)).toBe(true);
  expect(isDecoyId('0b0e6f9e-8c2e-4c56-9d55-3a2b1c0d9e8f')).toBe(false);
});
