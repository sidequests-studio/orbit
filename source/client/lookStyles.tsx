// Settings → Look & feel (concept E): a sample chat that follows what you pick, ready-made styles with a line of
// what the chosen one sets, and a Simple / Everything switch. Everything is the settings as they were.
import { useCallback, useEffect, useState, type CSSProperties, type RefObject } from 'react';
import { accentVariables, defaultAccentColors } from './appearance';
import { setBadgesShown, useBadgesShown } from './badges';
import { setAccessibility, useAccessibility, type Accessibility } from './chatLook';
import { STARTER_COLORS, themeVariables, type CustomTheme } from './customTheme';
import { LANGUAGES, savedLanguage, setLanguage, t, type Language } from './i18n';
import { Button } from './ui/button';
import { Input } from './ui/input';

export const LOOK_TOPIC = 'Look & feel';
export type LookMode = 'simple' | 'all';
export type LookValues = {
  theme: string;
  textSize: Accessibility['textSize'];
  contrast: boolean;
  reduceMotion: boolean;
  badges: boolean;
};

/** The ready-made styles: each sets these five things at once. */
export const LOOK_STYLES: { id: string; name: string; about: string; values: LookValues }[] = [
  {
    id: 'classic',
    name: 'Classic',
    about: 'Orbit as it comes',
    values: { theme: 'midnight', textSize: 100, contrast: false, reduceMotion: false, badges: true },
  },
  {
    id: 'easy',
    name: 'Easy to read',
    about: 'Bigger text, stronger contrast',
    values: { theme: 'midnight', textSize: 115, contrast: true, reduceMotion: false, badges: true },
  },
  {
    id: 'calm',
    name: 'Calm',
    about: 'Soft colours, less movement',
    values: { theme: 'aurora', textSize: 100, contrast: false, reduceMotion: true, badges: false },
  },
  {
    id: 'bright',
    name: 'Bright',
    about: 'A light look for daytime',
    values: { theme: 'light', textSize: 100, contrast: false, reduceMotion: false, badges: true },
  },
];
const KEYS = ['theme', 'textSize', 'contrast', 'reduceMotion', 'badges'] as const;
/** The style these settings are (null: your own mix). Without the badges feature, badges don't count. */
export const lookStyleOf = (values: LookValues, withBadges = true) =>
  LOOK_STYLES.find((style) =>
    KEYS.every((key) => (key === 'badges' && !withBadges) || style.values[key] === values[key]),
  )?.id ?? null;

const THEMES = ['midnight', 'aurora', 'light'];
const SIZES: Accessibility['textSize'][] = [90, 100, 115, 130];
const SIZE_NAMES: Record<number, string> = { 90: 'Small', 100: 'Normal', 115: 'Large', 130: 'Largest' };
const baseOf = (theme: string): CustomTheme['base'] =>
  theme === 'aurora' || theme === 'light' ? theme : 'midnight';
const themeName = (theme: string) => theme[0].toUpperCase() + theme.slice(1);

const MODE_KEY = 'orbit:look-mode';
/** Simple or Everything, remembered on this PC. */
export function useLookMode() {
  const [mode, setMode] = useState<LookMode>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === 'all' ? 'all' : 'simple';
    } catch {
      return 'simple';
    }
  });
  /** `remember` is false when Orbit opens a section for you (a search result): that's not your choice of mode. */
  const change = useCallback((next: LookMode, remember = true) => {
    setMode(next);
    if (!remember) return;
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      // Without storage the choice lasts until Orbit restarts.
    }
  }, []);
  return [mode, change] as const;
}

/** The five things a style sets, read from where each one lives, and one way to change any of them. */
export function useLook(
  userId: string,
  theme: string,
  setTheme: (theme: string) => void,
  reduceMotion: boolean,
  setReduceMotion: (on: boolean) => void,
) {
  const access = useAccessibility(userId);
  const badges = useBadgesShown(userId);
  const values: LookValues = {
    theme,
    textSize: access.textSize,
    contrast: access.contrast,
    reduceMotion,
    badges,
  };
  const change = (next: Partial<LookValues>) => {
    if (next.theme !== undefined) setTheme(next.theme);
    if (next.reduceMotion !== undefined) setReduceMotion(next.reduceMotion);
    if (next.textSize !== undefined || next.contrast !== undefined)
      setAccessibility(userId, {
        ...access,
        textSize: next.textSize ?? access.textSize,
        contrast: next.contrast ?? access.contrast,
      });
    if (next.badges !== undefined) setBadgesShown(userId, next.badges);
  };
  return { values, change };
}

/** Everything's filter: hides the open topic's rows that don't have the words. */
export function useLookFilter(body: RefObject<HTMLElement | null>, active: boolean, query: string) {
  useEffect(() => {
    const pane = body.current;
    if (!pane) return;
    const words = active ? query.trim().toLowerCase() : '';
    const rows = [...pane.children].filter(
      (child) => !child.matches('[data-settings-keep], [data-topic-off]'),
    );
    for (const row of rows)
      row.toggleAttribute('data-filter-off', !!words && !row.textContent?.toLowerCase().includes(words));
    return () => {
      for (const row of rows) row.removeAttribute('data-filter-off');
    };
  }, [body, active, query]);
}

export function LookModeSwitch({ mode, onChange }: { mode: LookMode; onChange: (mode: LookMode) => void }) {
  return (
    <div className="look-switch" role="group" aria-label={t('How much to show')}>
      {(['simple', 'all'] as const).map((entry) => (
        <button key={entry} type="button" aria-pressed={mode === entry} onClick={() => onChange(entry)}>
          {t(entry === 'simple' ? 'Simple' : 'Everything')}
        </button>
      ))}
    </div>
  );
}

/** A sample chat in the colours, text size and badges picked. With your own theme on, it shows that theme. */
export function LookPreview({
  values,
  accentColor,
  ownTheme,
  withBadges,
}: {
  values: LookValues;
  accentColor: string | null;
  ownTheme: boolean;
  withBadges: boolean;
}) {
  const base = baseOf(values.theme);
  const style = {
    ...(ownTheme
      ? {}
      : themeVariables(
          {
            base,
            colors: {
              ...STARTER_COLORS[base],
              accent: accentColor ?? defaultAccentColors[values.theme] ?? defaultAccentColors.midnight,
            },
            dim: 0,
          },
          null,
        )),
    // 0.80.1: a picked accent in the shade the app will use (worked out on the theme's own colours, not the
    // starter colours above, it came out a shade off).
    ...(ownTheme ? {} : accentVariables(values.theme, accentColor)),
    '--look-size': `${(14.5 * values.textSize) / 100}px`,
  } as CSSProperties;
  const badge = withBadges && values.badges && <span className="look-badge">★ {t('Mod')}</span>;
  const message = (who: 'AT' | 'BO', name: string, time: string, text: string, mod = false) => (
    <div className="look-message">
      <span className="look-avatar" data-two={who === 'BO' || undefined} aria-hidden="true">
        {who}
      </span>
      <div>
        <strong>{name}</strong>
        {mod && badge}
        <time>{time}</time>
        <p>{text}</p>
      </div>
    </div>
  );
  return (
    <aside
      className="look-preview"
      data-settings-keep=""
      data-contrast={values.contrast || undefined}
      style={style}
      aria-label={t('Preview')}
    >
      <header># general</header>
      {message('AT', 'Amy', '21:04', t('Movie night at 9?'), true)}
      {message('BO', 'Bo', '21:05', t('I’m in. Who’s bringing snacks?'))}
      {message('AT', 'Amy', '21:05', `${t('Me')} 🍿`, true)}
      <small>{t('This is how your chats will look.')}</small>
    </aside>
  );
}

/** Simple: the ready-made styles, what the chosen one sets (each part changes on a click), and the language. */
export function LookSimple({
  values,
  onChange,
  onEverything,
  ownTheme,
  withBadges,
}: {
  values: LookValues;
  onChange: (next: Partial<LookValues>) => void;
  onEverything: () => void;
  ownTheme: boolean;
  withBadges: boolean;
}) {
  const current = lookStyleOf(values, withBadges);
  const next = <T,>(list: T[], value: T) => list[(list.indexOf(value) + 1) % list.length];
  const chips: [string, () => void][] = [
    [`${t('Theme')}: ${themeName(values.theme)}`, () => onChange({ theme: next(THEMES, values.theme) })],
    [
      `${t('Text')}: ${t(SIZE_NAMES[values.textSize])}`,
      () => onChange({ textSize: next(SIZES, values.textSize) }),
    ],
    [
      t(values.contrast ? 'High contrast' : 'Normal contrast'),
      () => onChange({ contrast: !values.contrast }),
    ],
    [
      t(values.reduceMotion ? 'Less motion' : 'Full motion'),
      () => onChange({ reduceMotion: !values.reduceMotion }),
    ],
    ...(withBadges
      ? [
          [
            t(values.badges ? 'Badges shown' : 'Badges hidden'),
            () => onChange({ badges: !values.badges }),
          ] as [string, () => void],
        ]
      : []),
  ];
  return (
    <div className="look-simple" data-settings-keep="">
      <h4 className="look-heading">{t('Pick a style')}</h4>
      <div className="look-styles">
        {LOOK_STYLES.map((style) => {
          const colors = STARTER_COLORS[baseOf(style.values.theme)];
          return (
            <button
              key={style.id}
              type="button"
              aria-pressed={current === style.id}
              onClick={() => onChange(style.values)}
            >
              <i
                aria-hidden="true"
                style={
                  {
                    '--b': colors.panel,
                    '--t': colors.text,
                    '--a': defaultAccentColors[style.values.theme],
                  } as CSSProperties
                }
              />
              <strong>{t(style.name)}</strong>
              <small>{t(style.about)}</small>
            </button>
          );
        })}
      </div>
      <div className="look-sets">
        <strong>{t(current ? 'This style sets' : 'Your own mix')}</strong>
        {chips.map(([label, change]) => (
          <button key={label} type="button" title={t('Click to change')} onClick={change}>
            {label}
          </button>
        ))}
      </div>
      {ownTheme && (
        <p className="settings-help" role="status">
          {t(
            'Your own theme is on, so its colours are used instead of the style’s. It’s under Everything → Advanced.',
          )}
        </p>
      )}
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
      <div className="look-more">
        <span>
          <strong>{t('Want to change one part?')}</strong>
          <small>{t('Every setting is under Everything. The preview stays.')}</small>
        </span>
        <Button type="button" className="secondary-button" onClick={onEverything}>
          {t('Show everything')}
        </Button>
      </div>
    </div>
  );
}

/** Everything's first rows: a filter for the settings below, and the style as one more setting. */
export function LookEverythingTop({
  values,
  onChange,
  filter,
  onFilter,
  withBadges,
}: {
  values: LookValues;
  onChange: (next: Partial<LookValues>) => void;
  filter: string;
  onFilter: (words: string) => void;
  withBadges: boolean;
}) {
  return (
    <div className="look-all-top" data-settings-keep="">
      <Input
        type="search"
        value={filter}
        placeholder={t('Filter these settings…')}
        aria-label={t('Filter these settings…')}
        onChange={(event) => onFilter(event.target.value)}
      />
      <label className="field">
        <span>{t('Style')}</span>
        <select
          value={lookStyleOf(values, withBadges) ?? 'own'}
          onChange={(event) => {
            const style = LOOK_STYLES.find((entry) => entry.id === event.target.value);
            if (style) onChange(style.values);
          }}
        >
          {LOOK_STYLES.map((style) => (
            <option key={style.id} value={style.id}>
              {t(style.name)}
            </option>
          ))}
          <option value="own" disabled>
            {t('Your own mix')}
          </option>
        </select>
      </label>
    </div>
  );
}
