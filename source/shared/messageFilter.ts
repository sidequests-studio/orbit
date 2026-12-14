// 0.76 (Day 2 item 10): a server's word and link filter. Channel messages are end-to-end encrypted, so the
// host can't read them: the sender's app checks before sealing. A changed app can skip it (like any E2EE app).
import type { ServerFilter } from './types.js';

export const FILTER_LIMITS = { words: 200, wordLength: 60, sites: 50, siteLength: 100 };

const LETTER = '[\\p{L}\\p{N}_]';
const IS_LETTER = new RegExp(`^${LETTER}$`, 'u');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole words and phrases; a trailing * also matches longer words ("spam*" → spammer). An edge that isn't a
 * letter ("$$$", "c++") needs no word boundary there. */
export const wordPattern = (entry: string) => {
  const prefix = entry.endsWith('*');
  const text = (prefix ? entry.slice(0, -1) : entry).trim();
  const letters = Array.from(text);
  if (!letters.length) return '';
  const start = IS_LETTER.test(letters[0]) ? `(?<!${LETTER})` : '';
  const end = prefix ? `${LETTER}*` : IS_LETTER.test(letters[letters.length - 1]) ? `(?!${LETTER})` : '';
  return start + text.split(/\s+/).map(escape).join('\\s+') + end;
};
/** What the message text turns into a link: anything with :// and www. addresses (like GitHub markdown). */
const LINK = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)([^\s/?#<>"'`)\],;!]+)/giu;
const HOSTNAME = /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u;

/** example.com from "https://www.Example.com/page", "user@example.com:443", "*.example.com" or "**example.com.**" */
export const siteOf = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^\*\./, '')
    .split(/[/?#]/)[0]
    .replace(/^[^@]*@/, '')
    // A port, or markdown and punctuation right after the address (**, ~~, |).
    .replace(/[^\p{L}\p{N}.-].*$/u, '')
    .replace(/\.+$/, '')
    .replace(/^www\./, '');

/** Lowercased, without repeats or empty entries; sites that aren't hostnames are dropped. */
export function cleanFilter(filter: ServerFilter): ServerFilter {
  const words = filter.words.map((word) => word.trim().toLowerCase().replace(/\s+/g, ' '));
  return {
    words: [...new Set(words.filter((word) => word.replace(/\*$/, '').trim()))],
    blockLinks: filter.blockLinks,
    allowedSites: [...new Set(filter.allowedSites.map(siteOf).filter((site) => HOSTNAME.test(site)))],
  };
}

/** Why this server's filter stops the message, or null. Links to `ownSite` (this Orbit) are always fine. */
export function filterRefusal(text: string, filter: ServerFilter | undefined, ownSite = ''): string | null {
  if (!filter) return null;
  if (filter.words.length) {
    const patterns = filter.words.map(wordPattern).filter(Boolean);
    const found = patterns.length ? new RegExp(patterns.join('|'), 'iu').exec(text) : null;
    if (found) return `This server's filter blocks “${found[0]}”. Change it to send.`;
  }
  if (!filter.blockLinks) return null;
  const allowed = [...filter.allowedSites, siteOf(ownSite)].filter(Boolean);
  for (const match of text.matchAll(LINK)) {
    const host = siteOf(match[1]);
    if (allowed.some((site) => host === site || host.endsWith(`.${site}`))) continue;
    return filter.allowedSites.length
      ? `This server only allows links to ${filter.allowedSites.join(', ')}.`
      : "This server doesn't allow links.";
  }
  return null;
}
