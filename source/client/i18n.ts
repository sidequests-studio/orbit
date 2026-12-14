// 0.62 (Day 1 #24): Orbit in other languages. For now menus, Settings' list, dialogs and the main screens are
// translated (locales/strings.ts); everything else stays English. Arabic turns the layout right to left.
// Kept on this PC; changing it reloads Orbit.
import { TOUCH_ONLY } from './touch';
import { onThisDevice } from './device';
import { LANGS, STRINGS } from './locales/strings';

export const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'ar', name: 'العربية' },
  { code: 'es', name: 'Español' },
  { code: 'ru', name: 'Русский' },
  { code: 'zh', name: '中文（简体）' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'pt', name: 'Português' },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'ja', name: '日本語' },
  { code: 'tr', name: 'Türkçe' },
] as const;
export type Language = (typeof LANGUAGES)[number]['code'];
const KEY = 'orbit:language';
const RTL = new Set<Language>(['ar']);

export function savedLanguage(): Language {
  try {
    const saved = localStorage.getItem(KEY);
    if (LANGUAGES.some((language) => language.code === saved)) return saved as Language;
  } catch {
    // No storage: English.
  }
  return 'en';
}

let table = new Map<string, string>();
// 0.74.1 (feedback: "the ui thinks im on pc it says enable notifications for desktop"): a phone's words for a phone.
const PHONE_WORDS: Record<string, string> = {
  'Desktop notifications': 'Notifications',
  'Desktop notifications on': 'Notifications on',
  'Desktop notifications off': 'Notifications off',
  'Desktop app, games, updates, connection and storage': 'Games, connection and storage',
  'Sounds, desktop notifications, focus and quiet hours': 'Sounds, notifications, focus and quiet hours',
  'Microphone, camera, push-to-talk and screen sharing': 'Microphone, camera and noise removal',
};
/** The text in the chosen language (or as it is, when it has no translation yet). */
export const t = (text: string) => {
  const words = (TOUCH_ONLY && PHONE_WORDS[text]) || text;
  // 0.80.2: "this PC" as this device (This Mac, This phone); a language without that line keeps its PC one.
  const here = onThisDevice(words);
  return table.get(here) ?? table.get(words) ?? here;
};

/** Picks the words for `language` and sets the page's language and direction. */
export function applyLanguage(language: Language = savedLanguage()) {
  const column = LANGS.indexOf(language as (typeof LANGS)[number]) + 1;
  table = new Map(column > 0 ? STRINGS.flatMap((row) => (row[column] ? [[row[0], row[column]] as const] : [])) : []);
  document.documentElement.lang = language;
  document.documentElement.dir = RTL.has(language) ? 'rtl' : 'ltr';
}

export function setLanguage(language: Language) {
  try {
    localStorage.setItem(KEY, language);
  } catch {
    return;
  }
  window.location.reload();
}
