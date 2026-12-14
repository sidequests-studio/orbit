// 0.65 (Day 1): badges next to names. Personal titles are picked from this list; servers make their own badges.

export type Title = { id: string; emoji: string; name: string };

/** The titles anyone can pick for themselves (shown everywhere). */
export const TITLES: Title[] = [
  { id: 'night-owl', emoji: '🦉', name: 'Night Owl' },
  { id: 'early-bird', emoji: '🐤', name: 'Early Bird' },
  { id: 'gamer', emoji: '🎮', name: 'Gamer' },
  { id: 'music-lover', emoji: '🎧', name: 'Music Lover' },
  { id: 'artist', emoji: '🎨', name: 'Artist' },
  { id: 'coder', emoji: '💻', name: 'Coder' },
  { id: 'bookworm', emoji: '📚', name: 'Bookworm' },
  { id: 'foodie', emoji: '🍕', name: 'Foodie' },
  { id: 'traveller', emoji: '✈️', name: 'Traveller' },
  { id: 'athlete', emoji: '⚽', name: 'Athlete' },
  { id: 'chill', emoji: '😎', name: 'Chill' },
  { id: 'chatterbox', emoji: '💬', name: 'Chatterbox' },
  { id: 'meme-lord', emoji: '🐸', name: 'Meme Lord' },
  { id: 'lucky', emoji: '🍀', name: 'Lucky' },
  { id: 'wizard', emoji: '🧙', name: 'Wizard' },
  { id: 'legend', emoji: '🏆', name: 'Legend' },
  { id: 'rocket', emoji: '🚀', name: 'Rocket' },
  { id: 'cat-person', emoji: '🐱', name: 'Cat Person' },
  { id: 'dog-person', emoji: '🐶', name: 'Dog Person' },
  { id: 'coffee', emoji: '☕', name: 'Coffee Addict' },
  { id: 'star', emoji: '⭐', name: 'Star' },
  { id: 'lurker', emoji: '👻', name: 'Lurker' },
  { id: 'helper', emoji: '🤝', name: 'Helper' },
  { id: 'orbiter', emoji: '🪐', name: 'Orbiter' },
];
export const TITLE_IDS = TITLES.map((title) => title.id);
export const MAX_TITLES = 3;
export const MAX_SERVER_BADGES = 30;
export const BADGE_NAME_MAX = 24;
/** Colours a server can give its badges. */
export const BADGE_COLORS = [
  '#F59F00',
  '#FA5252',
  '#E64980',
  '#BE4BDB',
  '#7950F2',
  '#4C6EF5',
  '#228BE6',
  '#15AABF',
  '#12B886',
  '#40C057',
  '#82C91E',
  '#868E96',
];
/** A badge's picture is one emoji (no letters), so it reads at a glance next to a name. */
export const isBadgeEmoji = (value: string) =>
  value.length > 0 &&
  value.length <= 16 &&
  /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(value) &&
  !/\p{L}/u.test(value) &&
  !/\s/u.test(value);
