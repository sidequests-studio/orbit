import { safeFileName } from '../shared/e2ee.js';

/**
 * Bound stored names without splitting a Unicode character or losing a short extension. 0.81.1 (security): cleaned
 * like an encrypted chat's file names (no control or direction characters): 'x<U+202E>fdp.exe' showed as 'xexe.pdf'.
 */
export function storedFileName(name: string) {
  return safeFileName(name);
}

/**
 * 0.81.1 (security): a name without direction overrides and isolates (U+202A–U+202E, U+2066–U+2069), which flip the
 * text after them ('Mod<U+202E> nimda'). Arabic and Hebrew letters show right to left without them, so they're kept.
 */
export function withoutBidiControls(text: string) {
  return text.replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
}

export function downloadDisposition(name: string) {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
