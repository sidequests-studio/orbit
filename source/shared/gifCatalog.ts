export type GifProvenance = {
  provider: 'wikimedia-commons';
  pageId: number;
  sourceUrl: string;
  originalUrl: string;
  title: string;
  artist: string;
  credit: string;
  license: string;
  licenseUrl: string;
  attributionRequired: boolean;
};

export type GifCatalogItem = {
  id: string;
  title: string;
  width: number;
  height: number;
  size: number;
  previewUrl: string;
  provenance: GifProvenance;
};

export type GifCatalogResults = {
  provider: 'wikimedia-commons';
  items: GifCatalogItem[];
  expiresAt: number;
};

/** Check host-supplied attribution before rendering external links in the trusted client. */
export function isGifProvenance(value: unknown): value is GifProvenance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  if (
    p.provider !== 'wikimedia-commons' ||
    !Number.isSafeInteger(p.pageId) ||
    Number(p.pageId) < 1 ||
    typeof p.attributionRequired !== 'boolean'
  )
    return false;
  for (const [field, limit] of [
    ['title', 240],
    ['artist', 500],
    ['credit', 500],
    ['license', 100],
  ] as const) {
    if (typeof p[field] !== 'string' || p[field].length > limit || (field !== 'credit' && !p[field]))
      return false;
  }
  const link = (field: string) => {
    const raw = p[field];
    if (typeof raw !== 'string' || raw.length > 2048) return null;
    try {
      const url = new URL(raw);
      return url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !url.port &&
        !url.hash &&
        !url.search
        ? url
        : null;
    } catch {
      return null;
    }
  };
  const source = link('sourceUrl'),
    original = link('originalUrl'),
    license = link('licenseUrl');
  if (!source || source.hostname !== 'commons.wikimedia.org' || !source.pathname.startsWith('/wiki/File:'))
    return false;
  if (
    !original ||
    original.hostname !== 'upload.wikimedia.org' ||
    !/^\/wikipedia\/commons\/[0-9a-f]\/[0-9a-f]{2}\/[^/]+\.gif$/i.test(original.pathname) ||
    /%(2f|5c|00)/i.test(original.pathname)
  )
    return false;
  return (
    !!license &&
    ((license.hostname === 'creativecommons.org' && /^\/(licenses|publicdomain)\//.test(license.pathname)) ||
      (license.hostname === 'commons.wikimedia.org' && license.pathname.startsWith('/wiki/')) ||
      (['www.gnu.org', 'gnu.org'].includes(license.hostname) && license.pathname.startsWith('/licenses/')))
  );
}
