// 0.62 (Day 1 #18, #13): a wallpaper and accent colour per chat, and text size and high contrast — all kept on
// this PC only (they are how Orbit looks to you).
import { useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { ACCENT_SWATCHES } from './customTheme';
import { LANGUAGES, savedLanguage, setLanguage, t, type Language } from './i18n';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Modal } from './ui/Modal';
import { onThisDevice } from './device';

type Scope = { type: 'channel' | 'conversation'; id: string };
export type ChatLook = { wallpaper?: string; accent?: string };
type TextSize = 90 | 100 | 115 | 130;
/** 0.78: `interfaceSize` is every other text (lists, menus, settings, dialogs); `textSize` is messages only. */
// 0.81 (Day 1, gap day): `compact` is the message display — Compact instead of Cozy (phones always show Cozy).
export type Accessibility = { textSize: TextSize; interfaceSize: TextSize; contrast: boolean; compact: boolean };
const TEXT_SIZES: [TextSize, string][] = [
  [90, 'Small'],
  [100, 'Normal'],
  [115, 'Large'],
  [130, 'Largest'],
];
const textSize = (value: unknown): TextSize =>
  TEXT_SIZES.some(([size]) => size === value) ? (value as TextSize) : 100;
const LOOK_EVENT = 'orbit:look-changed';
const lookKey = (userId: string) => `orbit:chat-looks:${userId}`;
/** 0.62.1 (report 9): your own themes (a wallpaper and accent you made), for any chat. */
const themesKey = (userId: string) => `orbit:chat-themes:${userId}`;
export type ChatTheme = ChatLook & { name: string };
const MAX_THEMES = 12;
/** Your own gradient: two colours, top left to bottom right. */
export const ownGradient = (from: string, to: string) => `linear-gradient(160deg, ${from} 0%, ${to} 100%)`;
const gradientColours = (wallpaper?: string) =>
  /^linear-gradient\(160deg, (#[0-9a-f]{6}) 0%, (#[0-9a-f]{6}) 100%\)$/i.exec(wallpaper ?? '')?.slice(1, 3) as
    | [string, string]
    | undefined;
const accessKey = (userId: string) => `orbit:accessibility:${userId}`;
/** A picture wallpaper is shrunk to fit this, as a JPEG, so it fits in this PC's storage. */
const WALLPAPER_SIDE = 1600;
export const WALLPAPERS: { name: string; value: string }[] = [
  { name: 'Dusk', value: 'linear-gradient(160deg, #241b3a 0%, #0d1b2a 100%)' },
  { name: 'Forest', value: 'linear-gradient(160deg, #10261c 0%, #0b1512 100%)' },
  { name: 'Ember', value: 'linear-gradient(160deg, #3a1b14 0%, #140c0b 100%)' },
  { name: 'Ocean', value: 'linear-gradient(160deg, #0b2b3a 0%, #07151d 100%)' },
  { name: 'Dots', value: 'radial-gradient(#ffffff14 1px, transparent 1px) 0 0 / 18px 18px' },
];

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    window.dispatchEvent(new CustomEvent('nexus:notify', { detail: onThisDevice('This PC has no room to keep that picture.') }));
    return;
  }
  window.dispatchEvent(new Event(LOOK_EVENT));
}
// Re-read when anything here changes (the same values are cached, so React sees no change otherwise).
let version = 0;
if (typeof window !== 'undefined') window.addEventListener(LOOK_EVENT, () => version++);
const subscribe = (listener: () => void) => {
  window.addEventListener(LOOK_EVENT, listener);
  return () => window.removeEventListener(LOOK_EVENT, listener);
};
const useVersion = () => useSyncExternalStore(subscribe, () => version);

export function useChatLook(userId: string, scope: Scope): ChatLook {
  useVersion();
  return readJson<Record<string, ChatLook>>(lookKey(userId), {})[`${scope.type}:${scope.id}`] ?? {};
}
export function setChatLook(userId: string, scope: Scope, look: ChatLook | null) {
  const all = readJson<Record<string, ChatLook>>(lookKey(userId), {});
  if (look && (look.wallpaper || look.accent)) all[`${scope.type}:${scope.id}`] = look;
  else delete all[`${scope.type}:${scope.id}`];
  writeJson(lookKey(userId), all);
}
/**
 * The chat's style: its wallpaper and its accent for buttons and links. 0.62.3 (report 1): `whole` is for the window's
 * frame — the wallpaper under everything, with the readability veil; the panels over it are see-through (skin.css).
 * 0.63 (Day 3): painted once there — a copy per panel, fixed to the window, cost ~145 MB of graphics memory.
 */
export function chatLookStyle(look: ChatLook, whole = false): CSSProperties | undefined {
  if (!look.wallpaper && !look.accent) return undefined;
  const wallpaper = look.wallpaper?.startsWith('data:image/')
    ? `center / cover no-repeat url("${look.wallpaper}")`
    : look.wallpaper;
  // 0.62.3: with no colour picked, buttons and links take the wallpaper's own (so they fit it).
  const accent = look.accent ?? wallpaperAccent(look.wallpaper);
  // 0.62.3: text stays easy to read on what you pick — a veil (skin.css `--chat-veil`) dims a bright wallpaper in dark
  // themes and lightens a dark one in light themes, by how bright it is; grey labels get stronger.
  const light = wallpaperLight(look.wallpaper);
  const readable =
    whole && wallpaper
      ? {
          background: `linear-gradient(var(--chat-veil), var(--chat-veil)), ${wallpaper} var(--main)`,
          '--muted': 'color-mix(in srgb, var(--text) 80%, transparent)',
          ...(light === undefined ? {} : { '--chat-light': light.toFixed(2) }),
        }
      : wallpaper
        ? { background: wallpaper }
        : {};
  return {
    ...readable,
    ...(accent ? { '--accent': accent, '--accent-strong': accent } : {}),
  } as CSSProperties;
}
const luminance = (hex: string) => {
  const value = parseInt(hex.slice(1), 16);
  return (0.2126 * (value >> 16) + 0.7152 * ((value >> 8) & 255) + 0.0722 * (value & 255)) / 255;
};
/** How bright a wallpaper is, 0–1: a colour wallpaper's two colours, a picture counted as fairly bright; dots: unknown. */
export function wallpaperLight(wallpaper?: string) {
  const colours = gradientColours(wallpaper);
  if (colours) return (luminance(colours[0]) + luminance(colours[1])) / 2;
  return wallpaper?.startsWith('data:image/') ? 0.55 : undefined;
}
/** A light shade of a colour wallpaper's brighter colour: its family, but it stands out on it (icons, buttons). */
export function wallpaperAccent(wallpaper?: string) {
  const colours = gradientColours(wallpaper);
  if (!colours) return undefined;
  const brighter = luminance(colours[0]) >= luminance(colours[1]) ? colours[0] : colours[1];
  return `color-mix(in oklch, ${brighter}, white 55%)`;
}

export function useChatThemes(userId: string): ChatTheme[] {
  useVersion();
  return readJson<ChatTheme[]>(themesKey(userId), []).filter((theme) => typeof theme?.name === 'string');
}
export function saveChatThemes(userId: string, themes: ChatTheme[]) {
  writeJson(themesKey(userId), themes.slice(0, MAX_THEMES));
}

export function useAccessibility(userId: string): Accessibility {
  useVersion();
  const saved = readJson<Partial<Accessibility>>(accessKey(userId), {});
  return {
    textSize: textSize(saved.textSize),
    interfaceSize: textSize(saved.interfaceSize),
    contrast: saved.contrast === true,
    compact: saved.compact === true,
  };
}
export const setAccessibility = (userId: string, value: Accessibility) => writeJson(accessKey(userId), value);

/** Settings → Appearance: text size and high contrast (reduce motion sits next to them). */
export function AccessibilitySettings({ userId }: { userId: string }) {
  const value = useAccessibility(userId);
  const sizes = TEXT_SIZES.map(([size, name]) => (
    <option key={size} value={size}>
      {t(name)}
    </option>
  ));
  return (
    <>
      {/* 0.62 (#24): menus, Settings' list and the main screens for now; Orbit reloads to switch. */}
      <label className="field">
        <span>{t('Language')}</span>
        <select value={savedLanguage()} onChange={(event) => setLanguage(event.target.value as Language)}>
          {LANGUAGES.map((language) => (
            <option key={language.code} value={language.code}>
              {language.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>{t('Message text size')}</span>
        <select
          value={value.textSize}
          onChange={(event) => setAccessibility(userId, { ...value, textSize: textSize(Number(event.target.value)) })}
        >
          {sizes}
        </select>
      </label>
      <label className="field">
        <span>Message display</span>
        <select
          value={value.compact ? 'compact' : 'cozy'}
          onChange={(event) => setAccessibility(userId, { ...value, compact: event.target.value === 'compact' })}
        >
          <option value="cozy">Cozy</option>
          <option value="compact">Compact</option>
        </select>
      </label>
      <p className="settings-help">Compact: no pictures, and the time, name and text on one line. Phones always show Cozy.</p>
      <label className="field">
        <span>{t('Interface text size')}</span>
        <select
          value={value.interfaceSize}
          onChange={(event) =>
            setAccessibility(userId, { ...value, interfaceSize: textSize(Number(event.target.value)) })
          }
        >
          {sizes}
        </select>
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          checked={value.contrast}
          onChange={(event) => setAccessibility(userId, { ...value, contrast: event.target.checked })}
        />{' '}
        High contrast (brighter grey text and clearer edges)
      </label>
    </>
  );
}

async function shrinkPicture(file: File) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, WALLPAPER_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.8);
}

/** Right-click a chat → "Wallpaper and colour…". */
export function ChatLookDialog({
  userId,
  scope,
  name,
  onClose,
}: {
  userId: string;
  scope: Scope;
  name: string;
  onClose: () => void;
}) {
  const saved = useChatLook(userId, scope);
  const themes = useChatThemes(userId);
  const [look, setLook] = useState<ChatLook>(saved);
  const [themeName, setThemeName] = useState('');
  const [from, to] = gradientColours(look.wallpaper) ?? ['#2b1f4a', '#0d1b2a'];
  useEffect(() => setLook(saved), [saved.wallpaper, saved.accent]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open onOpenChange={(open) => !open && onClose()} title={`Wallpaper and theme · ${name}`} className="chat-look-dialog">
      <div className="chat-look-preview" style={chatLookStyle(look)}>
        <span className="chat-look-bubble">Only you see this look.</span>
      </div>
      {!!themes.length && (
        <>
          <h4>Your themes</h4>
          <div className="chat-look-choices">
            {themes.map((theme) => (
              <span key={theme.name} className="chat-look-theme">
                <button
                  type="button"
                  aria-pressed={look.wallpaper === theme.wallpaper && look.accent === theme.accent}
                  style={chatLookStyle(theme)}
                  onClick={() => setLook({ wallpaper: theme.wallpaper, accent: theme.accent })}
                >
                  {theme.name}
                </button>
                <button
                  type="button"
                  className="chat-look-theme-remove"
                  aria-label={`Remove the theme ${theme.name}`}
                  onClick={() => saveChatThemes(userId, themes.filter((item) => item !== theme))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </>
      )}
      <h4>Wallpaper</h4>
      <div className="chat-look-choices">
        <button type="button" aria-pressed={!look.wallpaper} onClick={() => setLook({ ...look, wallpaper: undefined })}>
          None
        </button>
        {WALLPAPERS.map((choice) => (
          <button
            key={choice.name}
            type="button"
            aria-pressed={look.wallpaper === choice.value}
            style={{ background: choice.value }}
            onClick={() => setLook({ ...look, wallpaper: choice.value })}
          >
            {choice.name}
          </button>
        ))}
        {/* 0.62.1 (report 9): your own colours. */}
        <span className="chat-look-own" aria-pressed={!!gradientColours(look.wallpaper) || undefined}>
          Your colours
          <input
            type="color"
            aria-label="Wallpaper top colour"
            value={from}
            onChange={(event) => setLook({ ...look, wallpaper: ownGradient(event.target.value, to) })}
          />
          <input
            type="color"
            aria-label="Wallpaper bottom colour"
            value={to}
            onChange={(event) => setLook({ ...look, wallpaper: ownGradient(from, event.target.value) })}
          />
        </span>
        <label className="chat-look-upload">
          Your picture…
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void shrinkPicture(file).then((wallpaper) => setLook({ ...look, wallpaper }));
            }}
          />
        </label>
      </div>
      <h4>Accent colour</h4>
      <div className="chat-look-choices">
        <button type="button" aria-pressed={!look.accent} onClick={() => setLook({ ...look, accent: undefined })}>
          Theme’s
        </button>
        {ACCENT_SWATCHES.map((swatch) => (
          <button
            key={swatch.name}
            type="button"
            className="chat-look-swatch"
            aria-label={swatch.name}
            aria-pressed={look.accent === swatch.color}
            style={{ background: swatch.color }}
            onClick={() => setLook({ ...look, accent: swatch.color })}
          />
        ))}
        <label className="chat-look-own">
          Your colour
          <input
            type="color"
            aria-label="Your own accent colour"
            value={look.accent && /^#[0-9a-f]{6}$/i.test(look.accent) ? look.accent : '#7c5cff'}
            onChange={(event) => setLook({ ...look, accent: event.target.value })}
          />
        </label>
      </div>
      <h4>Save as your theme</h4>
      <form
        className="chat-look-save"
        onSubmit={(event) => {
          event.preventDefault();
          const named = themeName.trim();
          if (!named || (!look.wallpaper && !look.accent)) return;
          saveChatThemes(userId, [{ name: named, ...look }, ...themes.filter((theme) => theme.name !== named)]);
          setThemeName('');
        }}
      >
        <Input
          value={themeName}
          maxLength={30}
          placeholder="Theme name"
          aria-label="Theme name"
          onChange={(event) => setThemeName(event.target.value)}
        />
        <Button type="submit" disabled={!themeName.trim() || (!look.wallpaper && !look.accent)}>
          Save theme
        </Button>
      </form>
      <p className="settings-help">Your themes show here in every chat. Only you see them.</p>
      <div className="dialog-actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          className="primary-button"
          onClick={() => {
            setChatLook(userId, scope, look);
            onClose();
          }}
        >
          Save
        </Button>
      </div>
    </Modal>
  );
}
