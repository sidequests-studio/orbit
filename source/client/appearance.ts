import type { CSSProperties } from 'react';

type Rgb = [number, number, number];

export const defaultAccentColors: Record<string, string> = {
  midnight: '#C4F24A',
  aurora: '#5EEAD4',
  light: '#317000',
};

const themeSurfaces: Record<string, string[]> = {
  midnight: ['#0c0d10', '#101115', '#121318', '#101115', '#1b1d23', '#262931'],
  aurora: ['#071816', '#0a1d1b', '#0c2220', '#0a1d1b', '#133230', '#1b4441'],
  light: ['#dfe2e9', '#f6f7f9', '#ffffff', '#f6f7f9', '#eceef2', '#dfe2e9'],
};

function rgb(hex: string): Rgb {
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16)) as Rgb;
}

function hex([red, green, blue]: Rgb): string {
  return `#${[red, green, blue]
    .map((component) => component.toString(16).padStart(2, '0'))
    .join('')}`.toUpperCase();
}

function luminance([red, green, blue]: Rgb): number {
  const [r, g, b] = [red, green, blue].map((component) => {
    const channel = component / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(first: string, second: string): number {
  const a = luminance(rgb(first));
  const b = luminance(rgb(second));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function mix(source: Rgb, target: number, amount: number): Rgb {
  return source.map((channel) => Math.round(channel + (target - channel) * amount)) as Rgb;
}

/** Keep custom accent text readable on every opaque theme surface, including hover surfaces. */
export function accessibleAccent(
  theme: string,
  requested: string,
  /** 0.57: your own theme's surfaces instead of the built-in theme's. */
  custom?: string[],
): {
  accent: string;
  strong: string;
  onAccent: '#000000' | '#FFFFFF';
} | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(requested)) return null;
  const surfaces = custom ?? themeSurfaces[theme] ?? themeSurfaces.midnight;
  const target = theme === 'light' ? 0 : 255;
  const source = rgb(requested);
  let amount = 0;
  let accent = requested.toUpperCase();
  // Seven to one leaves room for the translucent accent backgrounds used by badges.
  for (let step = 0; step <= 255; step += 1) {
    amount = step / 255;
    accent = hex(mix(source, target, amount));
    if (surfaces.every((surface) => contrastRatio(accent, surface) >= 7)) break;
  }
  const strong = hex(mix(source, target, Math.min(1, amount + 0.08)));
  const onAccent =
    contrastRatio(accent, '#FFFFFF') >= contrastRatio(accent, '#000000') ? '#FFFFFF' : '#000000';
  return { accent, strong, onAccent };
}

export function accentVariables(theme: string, requested: string | null): CSSProperties | undefined {
  if (!requested) return undefined;
  const colors = accessibleAccent(theme, requested);
  if (!colors) return undefined;
  return {
    '--accent': colors.accent,
    '--accent-strong': colors.strong,
    '--accent-on': colors.onAccent,
  } as CSSProperties;
}
