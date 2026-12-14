// 0.57 (#14, #4): "Make it yours" — your own colours and a background picture or GIF, saved on this PC per
// account (the picture is kept as a file in this PC's storage), plus a theme file to share with friends.
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { openDB } from 'idb';
import { Download, ImagePlus, Save, Upload, X } from 'lucide-react';
import { accessibleAccent, contrastRatio } from './appearance';
import { saveFile } from './overlays';
import { Button } from './ui/button';
import { arrowFocus } from './ui/arrowFocus';
import { Input } from './ui/input';
import { LoadingSpot } from './OrbitBrand';
import { DEVICE, onThisDevice } from './device';

export type ThemeColors = {
  accent: string;
  background: string;
  panel: string;
  surface: string;
  text: string;
};
export type CustomTheme = {
  name: string;
  base: 'midnight' | 'aurora' | 'light';
  colors: ThemeColors;
  /** 0–90: how much the picture is darkened (lightened on the light base) so text stays readable. */
  dim: number;
  image: Blob | null;
};
type Stored = CustomTheme & { enabled: boolean };

export const MAX_THEME_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const HEX = /^#[0-9A-F]{6}$/;
export const STARTER_COLORS: Record<CustomTheme['base'], ThemeColors> = {
  midnight: {
    accent: '#C4F24A',
    background: '#07080A',
    panel: '#101115',
    surface: '#1B1D23',
    text: '#F3F4F6',
  },
  aurora: { accent: '#5EEAD4', background: '#04100F', panel: '#0A1D1B', surface: '#133230', text: '#EBFFFB' },
  light: { accent: '#317000', background: '#E9EBF0', panel: '#F6F7F9', surface: '#ECEEF2', text: '#16181D' },
};

// ── Session-1 fixes (#18, #19): colours come from a set of solid ones, and finished themes to pick from ──

/** Accent colours (each also makes the gradient: the accent and the same colour turned a little round the wheel). */
export const ACCENT_SWATCHES: { name: string; color: string }[] = [
  { name: 'Lime', color: '#C4F24A' },
  { name: 'Green', color: '#4ADE80' },
  { name: 'Mint', color: '#5EEAD4' },
  { name: 'Sky', color: '#38BDF8' },
  { name: 'Blue', color: '#60A5FA' },
  { name: 'Indigo', color: '#818CF8' },
  { name: 'Violet', color: '#A78BFA' },
  { name: 'Pink', color: '#F472B6' },
  { name: 'Rose', color: '#FB7185' },
  { name: 'Red', color: '#F87171' },
  { name: 'Orange', color: '#FB923C' },
  { name: 'Yellow', color: '#FACC15' },
  // 0.58 (session 2 #6): greys and more pinks and pastels.
  { name: 'Gray', color: '#A1A1AA' },
  { name: 'Silver', color: '#E4E4E7' },
  { name: 'Slate', color: '#94A3B8' },
  { name: 'Fuchsia', color: '#E879F9' },
  { name: 'Teal', color: '#2DD4BF' },
  { name: 'Peach', color: '#FDBA74' },
];
type SurfaceKey = Exclude<keyof ThemeColors, 'accent'>;
/** The other colours of your own theme, for dark bases (Midnight, Aurora) and the Light base. */
export const COLOR_SWATCHES: Record<'dark' | 'light', Record<SurfaceKey, string[]>> = {
  dark: {
    // 0.58 (session 2 #6): the last two of each are grey and pink.
    background: ['#07080A', '#0A0E1A', '#0F0A14', '#04100F', '#140A0A', '#0B0F0B', '#141414', '#140A10'],
    panel: ['#101115', '#111827', '#18121F', '#0A1D1B', '#1C1212', '#121A12', '#1E1E1E', '#1F1219'],
    surface: ['#1B1D23', '#1F2937', '#251C2E', '#133230', '#2A1B1B', '#1C2A1C', '#2C2C2C', '#2E1B26'],
    text: ['#F3F4F6', '#E0F2FE', '#F5F3FF', '#EBFFFB', '#FFF7ED', '#ECFDF5', '#FAFAFA', '#FFF0F6'],
  },
  light: {
    background: ['#E9EBF0', '#F1F5F9', '#FAF5FF', '#ECFDF5', '#FFF7ED', '#FDF2F8', '#EDEDED'],
    panel: ['#F6F7F9', '#FFFFFF', '#F3E8FF', '#D1FAE5', '#FFEDD5', '#FCE7F3', '#F5F5F5'],
    surface: ['#ECEEF2', '#E2E8F0', '#E9D5FF', '#A7F3D0', '#FED7AA', '#FBCFE8', '#E0E0E0'],
    text: ['#16181D', '#0F172A', '#3B0764', '#064E3B', '#431407', '#500724', '#171717'],
  },
};
/** Finished themes anyone can pick (and change afterwards). */
export const READY_THEMES: Omit<CustomTheme, 'image'>[] = [
  { name: 'Midnight', base: 'midnight', colors: STARTER_COLORS.midnight, dim: 40 },
  { name: 'Aurora', base: 'aurora', colors: STARTER_COLORS.aurora, dim: 40 },
  { name: 'Daylight', base: 'light', colors: STARTER_COLORS.light, dim: 40 },
  {
    name: 'Ocean',
    base: 'midnight',
    colors: { accent: '#38BDF8', background: '#0A0E1A', panel: '#111827', surface: '#1F2937', text: '#E0F2FE' },
    dim: 40,
  },
  {
    name: 'Grape',
    base: 'midnight',
    colors: { accent: '#A78BFA', background: '#0F0A14', panel: '#18121F', surface: '#251C2E', text: '#F5F3FF' },
    dim: 40,
  },
  {
    name: 'Ember',
    base: 'midnight',
    colors: { accent: '#FB923C', background: '#140A0A', panel: '#1C1212', surface: '#2A1B1B', text: '#FFF7ED' },
    dim: 40,
  },
  {
    name: 'Forest',
    base: 'aurora',
    colors: { accent: '#4ADE80', background: '#0B0F0B', panel: '#121A12', surface: '#1C2A1C', text: '#ECFDF5' },
    dim: 40,
  },
  {
    name: 'Sakura',
    base: 'light',
    colors: { accent: '#DB2777', background: '#FDF2F8', panel: '#FFFFFF', surface: '#FBCFE8', text: '#500724' },
    dim: 40,
  },
  // 0.58 (session 2 #6)
  {
    name: 'Graphite',
    base: 'midnight',
    colors: { accent: '#E4E4E7', background: '#141414', panel: '#1E1E1E', surface: '#2C2C2C', text: '#FAFAFA' },
    dim: 40,
  },
  {
    name: 'Bubblegum',
    base: 'midnight',
    colors: { accent: '#F472B6', background: '#140A10', panel: '#1F1219', surface: '#2E1B26', text: '#FFF0F6' },
    dim: 40,
  },
  {
    name: 'Cloud',
    base: 'light',
    colors: { accent: '#475569', background: '#EDEDED', panel: '#F5F5F5', surface: '#E0E0E0', text: '#171717' },
    dim: 40,
  },
];

/** A row of colours to pick from (no free colour picker). A colour not in the row (say, from a theme file)
 *  shows first, so what's in use is always visible. */
export function Swatches({
  label,
  value,
  options,
  onChange,
  gradient = false,
  extra,
}: {
  label: string;
  value: string | null;
  options: { name?: string; color: string }[];
  onChange: (color: string) => void;
  /** Draw each swatch as the gradient it makes (accents). */
  gradient?: boolean;
  /** An extra first choice, e.g. "Theme default". */
  extra?: { label: string; selected: boolean; onSelect: () => void; color: string };
}) {
  const shown =
    value && !options.some((option) => option.color === value) ? [{ color: value }, ...options] : options;
  const fill = (color: string) =>
    gradient ? `linear-gradient(135deg, ${color}, oklch(from ${color} l c calc(h + 52)))` : color;
  return (
    <div className="swatch-field">
      <span className="swatch-label">{label}</span>
      <div className="swatches" role="radiogroup" aria-label={label} onKeyDown={arrowFocus}>
        {extra && (
          <button
            type="button"
            role="radio"
            aria-checked={extra.selected}
            className="swatch swatch-extra"
            title={extra.label}
            onClick={extra.onSelect}
            style={{ background: fill(extra.color) }}
          >
            <span>{extra.label}</span>
          </button>
        )}
        {shown.map((option) => (
          <button
            key={option.color}
            type="button"
            role="radio"
            aria-checked={!extra?.selected && option.color === value}
            aria-label={`${option.name ?? 'Colour'} ${option.color}`}
            title={option.name ?? option.color}
            className="swatch"
            style={{ background: fill(option.color) }}
            onClick={() => onChange(option.color)}
          />
        ))}
      </div>
    </div>
  );
}

/** #32: a small window in the chosen colours — background, a panel, a card, a button and the accent. */
export function ThemePreview({ base, colors }: { base: CustomTheme['base']; colors: ThemeColors }) {
  return (
    <div
      className="theme-preview"
      style={themeVariables({ base, colors, dim: 0 }, null)}
      role="group"
      aria-label="Preview of these colours"
    >
      <span className="theme-preview-tag">Background</span>
      <div className="theme-preview-panel">
        <span className="theme-preview-tag">Panel</span>
        <div className="theme-preview-card">
          <span className="theme-preview-avatar" aria-hidden="true">
            A
          </span>
          <div>
            <strong>Card</strong>
            <span className="theme-preview-accent-text">Accent text</span>
          </div>
        </div>
        <div className="theme-preview-buttons">
          <span className="theme-preview-button">Button</span>
          <span className="theme-preview-gradient">Accent</span>
        </div>
      </div>
    </div>
  );
}

const database = () =>
  openDB('orbit-themes-v1', 1, {
    upgrade(db) {
      db.createObjectStore('themes');
    },
  });
const cache = new Map<string, Stored | null>();
const imageUrls = new Map<string, { blob: Blob; url: string }>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

async function load(userId: string) {
  try {
    const value = ((await (await database()).get('themes', userId)) as Stored | undefined) ?? null;
    cache.set(userId, value);
  } catch {
    cache.set(userId, null);
  }
  changed();
}
async function store(userId: string, value: Stored | null) {
  cache.set(userId, value);
  changed();
  const db = await database();
  if (value) await db.put('themes', value, userId);
  else await db.delete('themes', userId);
}

// #19: themes you saved to pick again later, kept next to your current one (same store, "<id>:saved").
const MAX_SAVED_THEMES = 12;
const savedThemes = new Map<string, CustomTheme[]>();
async function loadSavedThemes(userId: string) {
  try {
    const value = (await (await database()).get('themes', `${userId}:saved`)) as CustomTheme[] | undefined;
    savedThemes.set(userId, Array.isArray(value) ? value : []);
  } catch {
    savedThemes.set(userId, []);
  }
  changed();
}
async function storeSavedThemes(userId: string, list: CustomTheme[]) {
  savedThemes.set(userId, list);
  changed();
  await (await database()).put('themes', list, `${userId}:saved`);
}
/** Your saved themes (undefined while they load). */
export function useSavedThemes(userId: string): CustomTheme[] | undefined {
  useEffect(() => {
    if (!savedThemes.has(userId)) void loadSavedThemes(userId);
  }, [userId]);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => savedThemes.get(userId),
  );
}

/** Your saved theme (undefined while it loads, null when you have none). */
export function useCustomTheme(userId: string): Stored | null | undefined {
  useEffect(() => {
    if (!cache.has(userId)) void load(userId);
  }, [userId]);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => cache.get(userId),
  );
}

/** A short blob: address for the picture (the same one while the picture doesn't change). */
function imageUrl(userId: string, image: Blob | null) {
  const current = imageUrls.get(userId);
  if (current?.blob === image) return current.url;
  if (current) URL.revokeObjectURL(current.url);
  if (!image) {
    imageUrls.delete(userId);
    return null;
  }
  const url = URL.createObjectURL(image);
  imageUrls.set(userId, { blob: image, url });
  return url;
}

/** Your own theme as the app's colour variables. */
export const themeStyle = (userId: string, theme: CustomTheme) =>
  themeVariables(theme, imageUrl(userId, theme.image));

/** A theme's colour variables (also a server's, 0.57 #3); the accent is kept readable on its surfaces. */
export function themeVariables(
  theme: Pick<CustomTheme, 'base' | 'colors' | 'dim'>,
  url: string | null,
  /** 0.57 (#17): a section's colour instead of the theme's accent. */
  accentColor = theme.colors.accent,
): CSSProperties {
  const { colors } = theme;
  const accent = accessibleAccent(theme.base, accentColor, [colors.background, colors.panel, colors.surface]);
  const shade = theme.base === 'light' ? '255 255 255' : '0 0 0';
  return {
    '--bg': colors.background,
    '--rail': colors.panel,
    '--sidebar': colors.panel,
    '--main': colors.panel,
    '--panel': colors.panel,
    '--surface': colors.surface,
    '--surface-hover': `color-mix(in srgb, ${colors.surface} 82%, ${colors.text})`,
    '--text': colors.text,
    '--muted': `color-mix(in srgb, ${colors.text} 60%, ${colors.background})`,
    '--line': `color-mix(in srgb, ${colors.text} 9%, transparent)`,
    ...(accent
      ? { '--accent': accent.accent, '--accent-strong': accent.strong, '--accent-on': accent.onAccent }
      : {}),
    ...(url
      ? {
          '--theme-image': `url("${url}")`,
          '--theme-shade': `rgb(${shade} / ${Math.max(0, Math.min(90, theme.dim)) / 100})`,
        }
      : {}),
  } as CSSProperties;
}

// ── 0.57 (#3): your own switch for server themes (on this PC, per account) ──

const serverThemesKey = (userId: string) => `orbit-server-themes-off:${userId}`;
const serverThemeListeners = new Set<() => void>();
const readServerThemesShown = (userId: string) => {
  try {
    return localStorage.getItem(serverThemesKey(userId)) !== '1';
  } catch {
    return true;
  }
};
export function useServerThemesShown(userId: string) {
  return useSyncExternalStore(
    (listener) => {
      serverThemeListeners.add(listener);
      return () => serverThemeListeners.delete(listener);
    },
    () => readServerThemesShown(userId),
  );
}
function setServerThemesShown(userId: string, shown: boolean) {
  try {
    if (shown) localStorage.removeItem(serverThemesKey(userId));
    else localStorage.setItem(serverThemesKey(userId), '1');
  } catch {
    // Without storage the choice lasts until Orbit restarts.
  }
  serverThemeListeners.forEach((listener) => listener());
}

// ── Theme files (.orbittheme): JSON with the picture inside, so a friend gets all of it ──

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('read'));
    reader.onerror = () => reject(new Error('read'));
    reader.readAsDataURL(blob);
  });

export async function exportTheme(theme: CustomTheme) {
  const file = {
    orbitTheme: 1,
    name: theme.name,
    base: theme.base,
    colors: theme.colors,
    dim: theme.dim,
    image: theme.image ? await blobToDataUrl(theme.image) : null,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  const safeName = theme.name.replace(/[^\w -]+/g, '').trim() || 'My theme';
  saveFile(url, `${safeName}.orbittheme`);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Reads a theme file; throws a readable error for anything that isn't one. */
export async function readThemeFile(file: File): Promise<CustomTheme> {
  if (file.size > MAX_THEME_IMAGE_BYTES * 1.4 + 64 * 1024) throw new Error('That theme file is too big.');
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    throw new Error('That is not an Orbit theme file.');
  }
  if (raw?.orbitTheme !== 1) throw new Error('That is not an Orbit theme file.');
  const base = raw.base;
  if (base !== 'midnight' && base !== 'aurora' && base !== 'light')
    throw new Error('The theme file is damaged.');
  const colors = raw.colors as Record<string, unknown> | undefined;
  const picked = {} as ThemeColors;
  for (const key of ['accent', 'background', 'panel', 'surface', 'text'] as const) {
    const value = typeof colors?.[key] === 'string' ? (colors[key] as string).toUpperCase() : '';
    if (!HEX.test(value)) throw new Error('The theme file is damaged.');
    picked[key] = value;
  }
  let image: Blob | null = null;
  if (raw.image !== null && raw.image !== undefined) {
    const match =
      typeof raw.image === 'string'
        ? /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(raw.image)
        : null;
    if (!match) throw new Error('The picture in that theme file is not a PNG, JPEG, GIF or WebP.');
    const bytes = Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0));
    if (bytes.byteLength > MAX_THEME_IMAGE_BYTES)
      throw new Error('The picture in that theme file is too big.');
    image = new Blob([bytes], { type: match[1] });
  }
  const dim =
    typeof raw.dim === 'number' && Number.isFinite(raw.dim)
      ? Math.max(0, Math.min(90, Math.round(raw.dim)))
      : 40;
  const name =
    typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 40) : 'Imported theme';
  return { name, base, colors: picked, dim, image };
}

// ── Settings → Appearance: themes to pick, then "Advanced" (your own theme's colours, picture, files) ──

export function CustomThemeSettings({
  userId,
  base,
  notify,
}: {
  userId: string;
  /** The built-in theme picked above, used as the starting point. */
  base: CustomTheme['base'];
  notify: (text: string) => void;
}) {
  const saved = useCustomTheme(userId);
  const mine = useSavedThemes(userId);
  const serverThemesShown = useServerThemesShown(userId);
  const imageInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  if (saved === undefined || mine === undefined) return <LoadingSpot label="Loading your theme" compact />;
  const theme: Stored = saved ?? {
    enabled: false,
    name: 'My theme',
    base,
    colors: STARTER_COLORS[base],
    dim: 40,
    image: null,
  };
  const update = (patch: Partial<Stored>) =>
    void store(userId, { ...theme, ...patch }).catch(() => notify(onThisDevice('This PC could not save your theme.')));
  const use = (picked: CustomTheme) => update({ ...picked, enabled: true });
  const lowContrast = contrastRatio(theme.colors.text, theme.colors.panel) < 4.5;
  const palette = COLOR_SWATCHES[theme.base === 'light' ? 'light' : 'dark'];
  const colorRow = (key: SurfaceKey, label: string) => (
    <Swatches
      key={key}
      label={label}
      value={theme.colors[key]}
      options={palette[key].map((color) => ({ color }))}
      onChange={(color) => update({ colors: { ...theme.colors, [key]: color } })}
    />
  );
  const sameAsCurrent = (picked: Pick<CustomTheme, 'base' | 'colors'>) =>
    theme.enabled &&
    picked.base === theme.base &&
    (Object.keys(picked.colors) as (keyof ThemeColors)[]).every((key) => picked.colors[key] === theme.colors[key]);
  const card = (picked: CustomTheme, key: string, onRemove?: () => void) => (
    <div key={key} className="theme-card" data-selected={sameAsCurrent(picked) || undefined}>
      <button
        type="button"
        className="theme-card-pick"
        aria-pressed={sameAsCurrent(picked)}
        onClick={() => use(picked)}
        style={themeVariables(picked, null)}
      >
        <span className="theme-card-swatch" aria-hidden="true">
          <i style={{ background: picked.colors.background }} />
          <i style={{ background: picked.colors.panel }} />
          <i style={{ background: picked.colors.surface }} />
          <i
            style={{
              background: `linear-gradient(135deg, ${picked.colors.accent}, oklch(from ${picked.colors.accent} l c calc(h + 52)))`,
            }}
          />
        </span>
        <span className="theme-card-name">{picked.name}</span>
      </button>
      {onRemove && (
        <button type="button" className="theme-card-remove" aria-label={`Remove ${picked.name}`} onClick={onRemove}>
          <X size={13} />
        </button>
      )}
    </div>
  );
  return (
    <section className="custom-theme-settings" aria-label="Themes">
      <h4 className="appearance-subhead">Themes</h4>
      <p className="settings-help">
        Pick a finished theme or one you saved. You can change any of its colours under Advanced.
      </p>
      <div className="theme-gallery" role="group" aria-label="Ready-made themes">
        {READY_THEMES.map((ready) => card({ ...ready, image: null }, `ready:${ready.name}`))}
      </div>
      {mine.length > 0 && (
        <>
          <span className="swatch-label">YOUR THEMES</span>
          <div className="theme-gallery" role="group" aria-label="Your saved themes">
            {mine.map((own, index) =>
              card(own, `mine:${index}:${own.name}`, () =>
                void storeSavedThemes(
                  userId,
                  mine.filter((_, position) => position !== index),
                ).catch(() => notify(onThisDevice('This PC could not change your saved themes.'))),
              ),
            )}
          </div>
        </>
      )}
      <label className="check-row">
        <input
          type="checkbox"
          checked={serverThemesShown}
          onChange={(event) => setServerThemesShown(userId, event.target.checked)}
        />{' '}
        Show server themes (a server with its own theme shows it while you're in it)
      </label>
      <details className="appearance-advanced">
        <summary>Advanced</summary>
        <p className="settings-help">Your own theme, saved on this {DEVICE} as you change it.</p>
        <label className="check-row">
          <input
            type="checkbox"
            checked={theme.enabled}
            onChange={(event) => update({ enabled: event.target.checked })}
          />{' '}
          Use my own theme (instead of the theme and accent above)
        </label>
        {theme.enabled && (
          <>
            <Swatches
              label="ACCENT & GRADIENT"
              value={theme.colors.accent}
              options={ACCENT_SWATCHES}
              gradient
              onChange={(color) => update({ colors: { ...theme.colors, accent: color } })}
            />
            {colorRow('background', 'BACKGROUND')}
            {colorRow('panel', 'PANELS')}
            {colorRow('surface', 'BUTTONS & CARDS')}
            {colorRow('text', 'TEXT')}
            {lowContrast && (
              <p className="settings-help" role="status">
                The text colour is hard to read on your panel colour. Try a lighter or darker one.
              </p>
            )}
            <ThemePreview base={theme.base} colors={theme.colors} />
            <div className="settings-actions">
              <input
                ref={imageInput}
                type="file"
                accept={IMAGE_TYPES.join(',')}
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  if (!IMAGE_TYPES.includes(file.type))
                    return notify('Choose a PNG, JPEG, GIF or WebP picture.');
                  if (file.size > MAX_THEME_IMAGE_BYTES)
                    return notify('That picture is too big. Pick one under 8 MB.');
                  update({ image: file });
                }}
              />
              <Button type="button" className="secondary-button" onClick={() => imageInput.current?.click()}>
                <ImagePlus size={16} />{' '}
                {theme.image ? 'Change background picture' : 'Add a background picture or GIF'}
              </Button>
              {theme.image && (
                <Button type="button" className="secondary-button" onClick={() => update({ image: null })}>
                  <X size={16} /> Remove picture
                </Button>
              )}
            </div>
            {theme.image && (
              <label className="field">
                <span>DIM THE PICTURE ({theme.dim}%)</span>
                <input
                  type="range"
                  min={0}
                  max={90}
                  step={5}
                  value={theme.dim}
                  onChange={(event) => update({ dim: Number(event.target.value) })}
                />
              </label>
            )}
            <label className="field">
              <span>THEME NAME</span>
              <Input value={theme.name} maxLength={40} onChange={(event) => update({ name: event.target.value })} />
            </label>
            <div className="settings-actions">
              <Button
                type="button"
                className="secondary-button"
                disabled={mine.length >= MAX_SAVED_THEMES}
                title={mine.length >= MAX_SAVED_THEMES ? `You can keep up to ${MAX_SAVED_THEMES} themes` : undefined}
                onClick={() => {
                  const copy: CustomTheme = {
                    name: theme.name.trim() || 'My theme',
                    base: theme.base,
                    colors: theme.colors,
                    dim: theme.dim,
                    image: theme.image,
                  };
                  void storeSavedThemes(userId, [...mine, copy])
                    .then(() => notify(`"${copy.name}" is in your themes.`))
                    .catch(() => notify(onThisDevice('This PC could not save that theme.')));
                }}
              >
                <Save size={16} /> Save to my themes
              </Button>
              <Button
                type="button"
                className="secondary-button"
                onClick={() => update({ base, colors: STARTER_COLORS[base] })}
              >
                Start again from {base === 'midnight' ? 'Midnight' : base === 'aurora' ? 'Aurora' : 'Light'}
              </Button>
            </div>
          </>
        )}
        <div className="settings-actions">
          <input
            ref={fileInput}
            type="file"
            accept=".orbittheme,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              setBusy(true);
              void readThemeFile(file)
                .then((imported) => store(userId, { ...imported, enabled: true }))
                .then(() => notify('Theme imported.'))
                .catch((error) => notify(error instanceof Error ? error.message : 'Could not import that theme.'))
                .finally(() => setBusy(false));
            }}
          />
          <Button type="button" className="secondary-button" disabled={busy} onClick={() => fileInput.current?.click()}>
            <Upload size={16} /> Import a theme file
          </Button>
          {theme.enabled && (
            <Button
              type="button"
              className="secondary-button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void exportTheme(theme)
                  .catch(() => notify('Could not export the theme.'))
                  .finally(() => setBusy(false));
              }}
            >
              <Download size={16} /> Export theme file
            </Button>
          )}
        </div>
      </details>
    </section>
  );
}
