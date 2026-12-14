// 0.81 (Day 1, bot builder): limits both sides check, and the keyword matcher. Channel messages are end-to-end
// encrypted, so the sender's app matches before sealing and names the bots it woke; the host can't read the text.
import { wordPattern } from './messageFilter.js';
import type { Server } from './types.js';

export type KeywordBot = NonNullable<Server['keywordBots']>[number];
export type BotTrigger = 'join' | 'keyword' | 'schedule';
/** A bot as owners and admins see and save it (Server settings → Bots). */
export type ServerBot = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: BotTrigger;
  /** Keyword bots: whole words, any case. */
  keywords: string[];
  /** Keyword bots: the channels the words count in (empty: every text channel). */
  channelIds: string[];
  /** Schedule bots: 'HH:MM' on these weekdays (0 = Sunday) in this IANA time zone. */
  scheduleTime: string | null;
  scheduleDays: number[];
  timeZone: string | null;
  postChannelId: string | null;
  postText: string | null;
  roleId: string | null;
};

export const BOT_LIMITS = {
  bots: 25,
  name: 40,
  keywords: 20,
  keywordLength: 40,
  text: 1000,
  /** Bots one message may wake. */
  triggers: 5,
  /** Runs of one bot in a minute (stops two bots feeding each other, and spam). */
  runsPerMinute: 5,
};

/** Lowercased, single-spaced, without repeats or empty entries. */
export const cleanKeywords = (keywords: string[]) => [
  ...new Set(
    keywords
      .map((word) => word.trim().toLowerCase().replace(/\s+/g, ' '))
      .filter((word) => word.replace(/\*$/, '').trim()),
  ),
];

/** The keyword bots this message wakes in this channel (whole words, any case), at most BOT_LIMITS.triggers. */
export function botTriggers(text: string, channelId: string, bots: KeywordBot[] = []): string[] {
  return bots
    .filter((bot) => !bot.channelIds.length || bot.channelIds.includes(channelId))
    .filter((bot) => {
      const patterns = bot.keywords.map(wordPattern).filter(Boolean);
      return patterns.length > 0 && new RegExp(patterns.join('|'), 'iu').test(text);
    })
    .map((bot) => bot.id)
    .slice(0, BOT_LIMITS.triggers);
}
