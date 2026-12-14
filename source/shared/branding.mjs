import configuration from '../branding.json' with { type: 'json' };

export function resolveBranding(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Branding must be an object.');
  const raw = { ...configuration, ...value };
  const text = (key, maximum, minimum = 1) => {
    if (typeof raw[key] !== 'string') throw new Error(`Branding ${key} must be text.`);
    const trimmed = raw[key].trim();
    const length = Array.from(trimmed).length;
    if (
      length < minimum ||
      length > maximum ||
      Array.from(trimmed).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    )
      throw new Error(
        `Branding ${key} must contain ${minimum}–${maximum} characters without control characters.`,
      );
    return trimmed;
  };
  if (typeof raw.accent !== 'string' || !/^#[0-9a-f]{6}$/i.test(raw.accent))
    throw new Error('Branding accent must be a six-digit hex color, such as #8B7CF6.');
  return {
    name: text('name', 40),
    mark: text('mark', 3),
    tagline: text('tagline', 140, 0),
    accent: raw.accent.toUpperCase(),
  };
}
export const DEFAULT_BRANDING = resolveBranding();
export function brandingFromEnv(env) {
  const overrides = {};
  for (const [field, variable] of [
    ['name', 'NEXUS_BRAND_NAME'],
    ['mark', 'NEXUS_BRAND_MARK'],
    ['tagline', 'NEXUS_BRAND_TAGLINE'],
    ['accent', 'NEXUS_BRAND_ACCENT'],
  ])
    if (env[variable] !== undefined) overrides[field] = env[variable];
  return resolveBranding(overrides);
}
