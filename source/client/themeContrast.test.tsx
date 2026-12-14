// 0.78 (Day 2 #12, accessibility): every built-in theme's colours, read from skin.css, against every one of its
// surfaces — text 4.5:1, edges and other UI parts 3:1 — with and without high contrast; and the keyboard focus ring.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { contrastRatio } from './appearance';
import { ROLE_COLORS } from '../shared/roleColors';

const CLIENT = fileURLToPath(new URL('.', import.meta.url));
const skin = readFileSync(CLIENT + 'skin.css', 'utf8');
const SURFACES = ['--bg', '--rail', '--sidebar', '--main', '--panel', '--surface', '--surface-hover'];
/** Used for text somewhere (placeholders are --muted, see skin.css `.app-shell ::placeholder`). */
const TEXT = [
  '--text',
  '--muted',
  '--link',
  '--accent',
  '--accent-strong',
  '--danger',
  '--green',
  '--amber',
  // 0.81: names and mentions in a role's colour.
  ...ROLE_COLORS.map((name) => `--role-${name}`),
];

/** The hex colour variables of the first rule with exactly this selector. */
function variables(selector: string): Record<string, string> {
  const start = skin.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  const body = skin.slice(start, skin.indexOf('}', start));
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6});/gi)].map(([, name, value]) => [name, value]),
  );
}
const base = variables('.app-shell');
const THEMES: Record<string, Record<string, string>> = {
  midnight: base,
  aurora: { ...base, ...variables('.theme-aurora') },
  light: { ...base, ...variables('.theme-light') },
};

/** `color-mix(in srgb, var(--text) N%, transparent)` over a surface. */
function over(color: string, percent: number, surface: string) {
  const channels = (hex: string) =>
    [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  const [top, bottom] = [channels(color), channels(surface)];
  return `#${top
    .map((value, index) =>
      Math.round((value * percent + bottom[index] * (100 - percent)) / 100)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}
const highContrast = (name: string) => {
  const match = new RegExp(
    `\\.app-shell\\.high-contrast \\{[^}]*${name}: color-mix\\(in srgb, var\\(--text\\) (\\d+)%`,
  ).exec(skin);
  expect(match, name).not.toBeNull();
  return Number(match![1]);
};

describe.each(Object.entries(THEMES))('the %s theme', (_theme, colors) => {
  test.each(TEXT)('%s is 4.5:1 on every surface', (name) => {
    for (const surface of SURFACES)
      expect(contrastRatio(colors[name], colors[surface]), surface).toBeGreaterThanOrEqual(4.5);
  });

  test('text on an accent button, and on a red badge or button, is 4.5:1', () => {
    expect(contrastRatio(colors['--accent-on'], colors['--accent'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors['--accent-on'], colors['--accent-strong'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors['--danger-on'], colors['--danger'])).toBeGreaterThanOrEqual(4.5);
  });

  test('high contrast: grey text 4.5:1 and edges 3:1 on every surface', () => {
    for (const surface of SURFACES) {
      const ground = colors[surface];
      expect(
        contrastRatio(over(colors['--text'], highContrast('--muted'), ground), ground),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(over(colors['--text'], highContrast('--line'), ground), ground),
      ).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('the keyboard focus ring', () => {
  test('is a 2px accent outline everywhere (the accent is 4.5:1 on every surface, above)', () => {
    expect(skin).toMatch(/\n:focus-visible \{\n {2}outline: 2px solid var\(--accent, #c4f24a\);/);
    expect(skin).toMatch(/\n\.app-shell :focus-visible \{\n {2}outline-color: var\(--accent\);/);
    expect(skin).toMatch(
      /\.app-shell\.high-contrast :focus-visible \{\n {2}outline: 3px solid var\(--accent\) !important;/,
    );
  });

  // A focus rule may drop the outline only when it draws something else in its place.
  const REPLACED_ELSEWHERE = new Set([
    '.call-resize-grip:focus-visible', // its bar grows and turns the accent colour (call.css, the rule above it)
  ]);
  const css = readdirSync(CLIENT).filter((name) => name.endsWith('.css'));

  test.each(css)('%s never hides focus without a replacement', (name) => {
    const text = readFileSync(CLIENT + name, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const hiding = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map(([, selector, body]) => ({ selector: selector.trim(), body }))
      .filter(({ selector }) => /:focus(-visible|-within)?\b/.test(selector))
      .filter(({ body }) => /outline:\s*(0|none)\s*;/.test(body))
      .filter(({ body }) => !/box-shadow|border-color|outline-color/.test(body))
      .map(({ selector }) => selector)
      .filter((selector) => !REPLACED_ELSEWHERE.has(selector));
    expect(hiding).toEqual([]);
  });
});
