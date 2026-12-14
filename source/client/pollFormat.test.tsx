import { describe, expect, it } from 'vitest';
import { buildPollBody, isPollReaction, parsePoll, POLL_KEYCAPS, pollEnded } from '../shared/pollFormat';

describe('poll messages', () => {
  it('round-trips a poll through readable message text', () => {
    const body = buildPollBody({
      title: 'What should we play?',
      choices: ['Rocket League', 'Minecraft'],
      multiple: false,
    });
    expect(body.split('\n')).toEqual([
      '📊 **What should we play?**',
      '1️⃣ Rocket League',
      '2️⃣ Minecraft',
      '_Vote by reacting with the number of your choice._',
    ]);
    expect(parsePoll(body)).toEqual({
      title: 'What should we play?',
      choices: ['Rocket League', 'Minecraft'],
      multiple: false,
      endsAt: null,
    });
  });

  it('keeps markdown characters literal and remembers multiple answers', () => {
    const body = buildPollBody({ title: '*Best* snack?', choices: ['a_b', '[c]', '  '], multiple: true });
    expect(parsePoll(body)).toEqual({
      title: '*Best* snack?',
      choices: ['a_b', '[c]'],
      multiple: true,
      endsAt: null,
    });
  });

  it('refuses polls without a question or with too few or too many choices', () => {
    expect(() => buildPollBody({ title: ' ', choices: ['a', 'b'], multiple: false })).toThrow();
    expect(() => buildPollBody({ title: 'Q', choices: ['a', ''], multiple: false })).toThrow();
    expect(() =>
      buildPollBody({ title: 'Q', choices: Array.from({ length: 11 }, (_, i) => `${i}`), multiple: false }),
    ).toThrow();
  });

  it('ignores ordinary messages that only look a bit like polls', () => {
    expect(parsePoll('hello')).toBeNull();
    expect(parsePoll('📊 **Stats**\n1️⃣ only one')).toBeNull();
    expect(parsePoll('📊 **Q**\n1️⃣ a\n2️⃣ b\nsomething else')).toBeNull();
  });

  it('treats the number reactions as votes', () => {
    expect(isPollReaction(POLL_KEYCAPS[0])).toBe(true);
    expect(isPollReaction('👍')).toBe(false);
  });
});

describe('poll end times', () => {
  it('writes a readable closing time and reads it back', () => {
    const endsAt = Date.UTC(2026, 9, 16, 20, 29, 10);
    const body = buildPollBody({ title: 'Q', choices: ['a', 'b'], multiple: false, endsAt });
    expect(body.split('\n').at(-1)).toBe('_Voting closes 2026-10-16 20:30 UTC._');
    expect(parsePoll(body)?.endsAt).toBe(Date.UTC(2026, 9, 16, 20, 30));
    expect(pollEnded(parsePoll(body)!, Date.UTC(2026, 9, 16, 20, 31))).toBe(true);
    expect(pollEnded(parsePoll(body)!, Date.UTC(2026, 9, 16, 20, 0))).toBe(false);
  });
});
