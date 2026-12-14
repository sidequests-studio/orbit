import { useEffect, useState } from 'react';
export type EmojiOption = {
  name: string;
  symbol: string;
  aliases?: readonly string[];
  description?: string;
  category?: string;
  keywords?: readonly string[];
};

// Bundled names keep emoji completion available when the app is offline.
export const EMOJI_CATALOG: readonly EmojiOption[] = [
  { name: 'grinning', symbol: '😀', aliases: ['happy'] },
  { name: 'smile', symbol: '😄' },
  { name: 'laughing', symbol: '😆' },
  { name: 'joy', symbol: '😂', aliases: ['tears_of_joy'] },
  { name: 'wink', symbol: '😉' },
  { name: 'blush', symbol: '😊' },
  { name: 'heart_eyes', symbol: '😍' },
  { name: 'thinking', symbol: '🤔' },
  { name: 'sweat_smile', symbol: '😅' },
  { name: 'sunglasses', symbol: '😎', aliases: ['cool'] },
  { name: 'neutral_face', symbol: '😐' },
  { name: 'sleeping', symbol: '😴' },
  { name: 'cry', symbol: '😢' },
  { name: 'sob', symbol: '😭' },
  { name: 'angry', symbol: '😠' },
  { name: 'pleading_face', symbol: '🥺' },
  { name: 'nerd_face', symbol: '🤓' },
  { name: 'hugging_face', symbol: '🤗' },
  { name: 'facepalm', symbol: '🤦' },
  { name: 'shrug', symbol: '🤷' },
  { name: 'skull', symbol: '💀' },
  { name: 'saluting_face', symbol: '🫡' },
  { name: 'thumbs_up', symbol: '👍', aliases: ['thumbsup', '+1'] },
  { name: 'thumbs_down', symbol: '👎', aliases: ['thumbsdown', '-1'] },
  { name: 'clap', symbol: '👏' },
  { name: 'wave', symbol: '👋' },
  { name: 'pray', symbol: '🙏' },
  { name: 'raised_hands', symbol: '🙌' },
  { name: 'muscle', symbol: '💪' },
  { name: 'fist', symbol: '👊' },
  { name: 'victory', symbol: '✌️' },
  { name: 'ok_hand', symbol: '👌' },
  { name: 'point_up', symbol: '☝️' },
  { name: 'heart', symbol: '❤️', aliases: ['red_heart'] },
  { name: 'broken_heart', symbol: '💔' },
  { name: 'fire', symbol: '🔥' },
  { name: 'sparkles', symbol: '✨' },
  { name: 'star', symbol: '⭐' },
  { name: 'tada', symbol: '🎉', aliases: ['party'] },
  { name: 'rocket', symbol: '🚀' },
  { name: 'eyes', symbol: '👀' },
  { name: 'check', symbol: '✅', aliases: ['white_check_mark'] },
  { name: 'x', symbol: '❌', aliases: ['cross_mark'] },
  { name: 'warning', symbol: '⚠️' },
  { name: 'hundred', symbol: '💯', aliases: ['100'] },
  { name: 'handshake', symbol: '🤝' },
  { name: 'coffee', symbol: '☕' },
  { name: 'pizza', symbol: '🍕' },
  { name: 'cake', symbol: '🎂' },
  { name: 'gift', symbol: '🎁' },
  { name: 'cat', symbol: '🐱' },
  { name: 'dog', symbol: '🐶' },
  { name: 'sun', symbol: '☀️' },
  { name: 'moon', symbol: '🌙' },
  { name: 'rain_cloud', symbol: '🌧️' },
  { name: 'snowflake', symbol: '❄️' },
  { name: 'earth', symbol: '🌍', aliases: ['world'] },
  { name: 'soccer', symbol: '⚽' },
  { name: 'basketball', symbol: '🏀' },
  { name: 'video_game', symbol: '🎮', aliases: ['game'] },
  { name: 'musical_note', symbol: '🎵', aliases: ['music'] },
  { name: 'camera', symbol: '📷' },
  { name: 'video_camera', symbol: '📹' },
  { name: 'computer', symbol: '💻', aliases: ['laptop'] },
  { name: 'phone', symbol: '📱' },
  { name: 'books', symbol: '📚', aliases: ['book'] },
  { name: 'pencil', symbol: '✏️' },
  { name: 'paperclip', symbol: '📎' },
  { name: 'folder', symbol: '📁' },
  { name: 'link', symbol: '🔗' },
  { name: 'lock', symbol: '🔒' },
  { name: 'unlock', symbol: '🔓' },
  { name: 'key', symbol: '🔑' },
  { name: 'bulb', symbol: '💡', aliases: ['idea'] },
  { name: 'gear', symbol: '⚙️', aliases: ['settings'] },
  { name: 'tools', symbol: '🛠️' },
  { name: 'bug', symbol: '🐛' },
  { name: 'clock', symbol: '⏰' },
  { name: 'hourglass', symbol: '⏳' },
  { name: 'moneybag', symbol: '💰' },
];

let catalog: readonly EmojiOption[] = EMOJI_CATALOG;
let loaded = false;
let loading: Promise<readonly EmojiOption[]> | null = null;
const catalogListeners = new Set<(result: readonly EmojiOption[]) => void>();
const symbolKey = (symbol: string) => symbol.replace(/\uFE0F/g, '');
const hasSkinTone = (symbol: string) => /[\u{1F3FB}-\u{1F3FF}]/u.test(symbol);
const normal = (value: string) => value.toLowerCase().trim().replace(/\s+/g, '_');
type IndexedEmoji = { emoji: EmojiOption; index: number; names: string[]; fields: string[] };
const indexes = new WeakMap<readonly EmojiOption[], IndexedEmoji[]>();

export function parseEmojiCatalog(value: unknown): EmojiOption[] {
  if (!value || typeof value !== 'object') throw new Error('Invalid emoji catalog.');
  const data = value as { schemaVersion?: unknown; entries?: unknown };
  if (
    data.schemaVersion !== 1 ||
    !Array.isArray(data.entries) ||
    data.entries.length < 1000 ||
    data.entries.length > 8000
  )
    throw new Error('Incomplete emoji catalog.');
  const symbols = new Set<string>();
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return data.entries.map((raw: unknown) => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid emoji catalog entry.');
    const entry = raw as Record<string, unknown>;
    if (
      typeof entry.name !== 'string' ||
      !/^[a-z0-9_+-]{1,120}$/.test(entry.name) ||
      typeof entry.symbol !== 'string' ||
      !entry.symbol ||
      entry.symbol.length > 16 ||
      [...segmenter.segment(entry.symbol)].length !== 1 ||
      symbols.has(entry.symbol) ||
      typeof entry.description !== 'string' ||
      entry.description.length > 200 ||
      typeof entry.category !== 'string' ||
      entry.category.length > 50
    )
      throw new Error('Invalid emoji catalog entry.');
    const strings = (key: string) => {
      const values = entry[key];
      if (
        !Array.isArray(values) ||
        values.length > 30 ||
        values.some((item) => typeof item !== 'string' || item.length > 120)
      )
        throw new Error('Invalid emoji catalog names.');
      return values as string[];
    };
    symbols.add(entry.symbol);
    return {
      name: entry.name,
      symbol: entry.symbol,
      description: entry.description,
      category: entry.category,
      aliases: strings('aliases'),
      keywords: strings('keywords'),
    };
  });
}

export function loadEmojiCatalog(): Promise<readonly EmojiOption[]> {
  if (loaded) return Promise.resolve(catalog);
  if (loading) return loading;
  loading = (async () => {
    const response = await fetch('/emoji-catalog.json', {
      cache: 'no-cache',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error('Could not load the full emoji catalog.');
    const full = parseEmojiCatalog(await response.json());
    const bySymbol = new Map(full.map((emoji) => [symbolKey(emoji.symbol), emoji]));
    const commonKeys = new Set(EMOJI_CATALOG.map((emoji) => symbolKey(emoji.symbol)));
    catalog = [
      ...EMOJI_CATALOG.map((common) => {
        const entry = bySymbol.get(symbolKey(common.symbol));
        return {
          ...entry,
          ...common,
          aliases: [
            ...new Set([
              ...(common.aliases ?? []),
              ...(entry?.aliases ?? []),
              ...(entry ? [entry.name] : []),
            ]),
          ].filter((name) => name !== common.name),
        };
      }),
      ...full.filter((emoji) => !commonKeys.has(symbolKey(emoji.symbol))),
    ];
    loaded = true;
    for (const listener of catalogListeners) listener(catalog);
    return catalog;
  })().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

export function useEmojiCatalog() {
  const [state, setState] = useState({ catalog, loading: !loaded, error: '' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const receive = (result: readonly EmojiOption[]) => {
      if (active) setState({ catalog: result, loading: false, error: '' });
    };
    catalogListeners.add(receive);
    setState({ catalog, loading: !loaded, error: '' });
    void loadEmojiCatalog().then(
      (result) => {
        if (active) setState({ catalog: result, loading: false, error: '' });
      },
      () => {
        if (active)
          setState({
            catalog,
            loading: false,
            error: 'Full catalog unavailable. Common emoji are still available.',
          });
      },
    );
    return () => {
      active = false;
      catalogListeners.delete(receive);
    };
  }, [attempt]);
  return { ...state, retry: () => setAttempt((value) => value + 1) };
}

export function searchEmoji(query: string, limit = 8, choices = catalog): EmojiOption[] {
  const text = normal(query);
  if (!text) return choices.slice(0, limit);
  let indexed = indexes.get(choices);
  if (!indexed) {
    indexed = choices.map((emoji, index) => ({
      emoji,
      index,
      names: [emoji.name, ...(emoji.aliases ?? [])].map(normal),
      fields: [emoji.description ?? '', ...(emoji.keywords ?? [])].map(normal),
    }));
    indexes.set(choices, indexed);
  }
  return indexed
    .map(({ emoji, index, names, fields }) => {
      const score =
        emoji.symbol === query || names.includes(text)
          ? 0
          : names.some((name) => name.startsWith(text))
            ? 1
            : names.some((field) => field.includes(text)) || fields.some((field) => field.includes(text))
              ? 2
              : 3;
      const penalty =
        !text.includes('skin') && !text.includes('tone') && hasSkinTone(emoji.symbol) ? 0.25 : 0;
      return { emoji, index, score: score + penalty };
    })
    .filter(({ score }) => score < 3)
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .slice(0, limit)
    .map(({ emoji }) => emoji);
}
