// 0.68.5: this device's key, which seals Orbit's local encryption keys and offline copy of messages (localSeal.ts).
import { afterEach, expect, test, vi } from 'vitest';

type Module = typeof import('./localSeal');
/** Orbit starting fresh in a new window (module state and the device key slot are per load). */
async function freshOrbit(): Promise<Module> {
  vi.resetModules();
  return import('./localSeal');
}
/** Like DPAPI: what one "Windows account" locked, only it opens. */
function windowsAccount(name: string) {
  return {
    protectSecret: async (text: string) => btoa(`${name}|${text}`),
    unprotectSecret: async (blob: string) => {
      const text = atob(blob);
      return text.startsWith(`${name}|`) ? text.slice(name.length + 1) : null;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

test('a sealed value opens again where it is kept, and carries nothing readable', async () => {
  const { sealLocal, openLocal, isSealedLocal, LOST } = await freshOrbit();
  const value = { text: 'the spare key is under the third flowerpot' };
  const sealed = await sealLocal(value, 'chatKeys|amy|c1|1');
  expect(isSealedLocal(sealed)).toBe(true);
  expect(JSON.stringify(sealed)).not.toContain('flowerpot');
  expect(await openLocal(sealed, 'chatKeys|amy|c1|1')).toEqual(value);
  // Changed on disk, or moved to another place (another chat's slot): never opened.
  const changed = { ...sealed, data: sealed.data.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) };
  expect(await openLocal(changed, 'chatKeys|amy|c1|1')).toBe(LOST);
  expect(await openLocal(sealed, 'chatKeys|amy|c2|1')).toBe(LOST);
});

test('in the desktop app the key is locked by Windows: it opens after a restart, not on another Windows account', async () => {
  vi.stubGlobal('nexusDesktop', windowsAccount('me'));
  const orbit = await freshOrbit();
  const sealed = await orbit.sealLocal({ text: 'locked by Windows' }, 'accounts|amy');
  // Restart: the key is loaded again through Windows.
  orbit.resetDeviceKeyForTests();
  expect(await orbit.openLocal(sealed, 'accounts|amy')).toEqual({ text: 'locked by Windows' });
  expect(orbit.deviceKeyReplaced()).toBe(false);

  // The same files under another Windows account (or on another PC): the key can't be opened, a new one is made,
  // and what the old one sealed is lost rather than readable.
  vi.stubGlobal('nexusDesktop', windowsAccount('someone else'));
  orbit.resetDeviceKeyForTests();
  expect(await orbit.openLocal(sealed, 'accounts|amy')).toBe(orbit.LOST);
  expect(orbit.deviceKeyReplaced()).toBe(true);
  const again = await orbit.sealLocal({ text: 'new' }, 'accounts|amy');
  expect(await orbit.openLocal(again, 'accounts|amy')).toEqual({ text: 'new' });
});

test('when Windows can’t be asked for a moment, nothing is lost: it opens once Windows answers again', async () => {
  const me = windowsAccount('me');
  vi.stubGlobal('nexusDesktop', me);
  const orbit = await freshOrbit();
  const sealed = await orbit.sealLocal({ text: 'my keys' }, 'accounts|amy');
  orbit.resetDeviceKeyForTests();
  vi.stubGlobal('nexusDesktop', {
    ...me,
    unprotectSecret: async () => {
      throw new Error('Windows protection isn’t available right now');
    },
  });
  await expect(orbit.openLocal(sealed, 'accounts|amy')).rejects.toThrow();
  await expect(orbit.sealLocal({ text: 'anything' }, 'accounts|amy')).rejects.toThrow();
  expect(orbit.deviceKeyReplaced()).toBe(false);

  vi.stubGlobal('nexusDesktop', me);
  expect(await orbit.openLocal(sealed, 'accounts|amy')).toEqual({ text: 'my keys' });
});

test('without the desktop app (a browser) a key that can never be read out is used instead', async () => {
  const { deviceKey } = await freshOrbit();
  const { key } = await deviceKey();
  expect(key.extractable).toBe(false);
  await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
});
