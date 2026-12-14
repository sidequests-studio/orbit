import { describe, expect, it } from 'vitest';
import { accessibleAccent, accentVariables, contrastRatio } from './appearance';

const backgrounds = {
  midnight: ['#0c0d10', '#101115', '#121318', '#101115', '#1b1d23', '#262931'],
  aurora: ['#071816', '#0a1d1b', '#0c2220', '#0a1d1b', '#133230', '#1b4441'],
  light: ['#dfe2e9', '#f6f7f9', '#ffffff', '#f6f7f9', '#eceef2', '#dfe2e9'],
};

describe('custom accent contrast', () => {
  it('keeps arbitrary selected colors readable on all theme surfaces and on the accent itself', () => {
    for (const [theme, surfaces] of Object.entries(backgrounds)) {
      for (const requested of ['#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#C4F24A']) {
        const result = accessibleAccent(theme, requested)!;
        for (const surface of surfaces) {
          expect(contrastRatio(result.accent, surface)).toBeGreaterThanOrEqual(7);
          expect(contrastRatio(result.strong, surface)).toBeGreaterThanOrEqual(7);
        }
        expect(contrastRatio(result.accent, result.onAccent)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(result.strong, result.onAccent)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('does not build CSS variables from invalid input or a theme default', () => {
    expect(accessibleAccent('midnight', 'red; color: white')).toBeNull();
    expect(accentVariables('midnight', null)).toBeUndefined();
    expect(accentVariables('light', '#123456')).toMatchObject({
      '--accent-on': '#FFFFFF',
    });
  });
});
