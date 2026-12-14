import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { expect, test } from 'vitest';
import { brandingFromEnv, DEFAULT_BRANDING, resolveBranding } from '../shared/branding';
import { createNexusServer } from './index';

const require = createRequire(import.meta.url);
const desktop = require('../electron/branding.cjs') as {
  resolveBranding: typeof resolveBranding;
  brandingFromEnv: typeof brandingFromEnv;
};

test('desktop and server use the same branding defaults, overrides, and validation', () => {
  const env = {
    NEXUS_BRAND_NAME: '  Gather  ',
    NEXUS_BRAND_MARK: 'GG',
    NEXUS_BRAND_TAGLINE: 'Friends, together.',
    NEXUS_BRAND_ACCENT: '#ffee00',
  };
  const expected = { name: 'Gather', mark: 'GG', tagline: 'Friends, together.', accent: '#FFEE00' };
  expect(brandingFromEnv(env)).toEqual(expected);
  expect(desktop.brandingFromEnv(env)).toEqual(expected);
  expect(desktop.resolveBranding()).toEqual(DEFAULT_BRANDING);
  for (const invalid of [
    { name: '' },
    { name: 'bad\nname' },
    { mark: 'four' },
    { accent: 'url(https://invalid.example)' },
    { tagline: 'x'.repeat(141) },
  ]) {
    expect(() => resolveBranding(invalid)).toThrow('Branding');
    expect(() => desktop.resolveBranding(invalid)).toThrow('Branding');
  }
});

test('the public branding endpoint reflects host configuration without bypassing host checks', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-branding-'));
  const branding = resolveBranding({ name: 'Gather', mark: 'G', accent: '#FFFFFF' });
  const server = await createNexusServer({ dataDir, publicOrigin: 'https://chat.example', branding });
  try {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/branding',
      headers: { host: 'chat.example' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(branding);
    expect(
      (await server.app.inject({ method: 'GET', url: '/api/branding', headers: { host: 'wrong.example' } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await server.app.inject({ method: 'GET', url: '/api/auth/config', headers: { host: 'chat.example' } })
      ).json(),
    ).toEqual({ registrationMode: 'invite' });
  } finally {
    await server.stop();
    expect(resolve(dataDir).startsWith(`${resolve(tmpdir())}${sep}`)).toBe(true);
    rmSync(dataDir, { recursive: true, force: true });
  }
});
