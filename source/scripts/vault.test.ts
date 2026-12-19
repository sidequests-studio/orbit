// 0.68.5: the desktop app's Windows-protected secret (electron/vault.cjs), with a stand-in for safeStorage.
import { createRequire } from 'node:module';
import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { protectSecret, systemProtection, unprotectSecret } = require('../electron/vault.cjs') as {
  systemProtection: (storage: unknown, platform: string) => { isEncryptionAvailable(): boolean };
  protectSecret: (storage: unknown, origin: string, text: string) => string | null;
  unprotectSecret: (storage: unknown, origin: string, blob: string) => string | null;
};

/** Like DPAPI: only this "Windows account" opens what it locked. */
const account = (name: string, available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: (text: string) => Buffer.from(`${name}|${text}`),
  decryptString: (data: Buffer) => {
    const text = data.toString();
    if (!text.startsWith(`${name}|`)) throw new Error('Wrong account');
    return text.slice(name.length + 1);
  },
});

test('a secret comes back only for the same Windows account and the same server address', () => {
  const mine = account('me');
  const blob = protectSecret(mine, 'https://orbit.example', 'the device key')!;
  expect(Buffer.from(blob, 'base64').toString()).toBe('me|https://orbit.example\nthe device key');
  expect(unprotectSecret(mine, 'https://orbit.example', blob)).toBe('the device key');
  expect(unprotectSecret(mine, 'https://other.example', blob)).toBeNull();
  expect(unprotectSecret(account('someone else'), 'https://orbit.example', blob)).toBeNull();
  expect(unprotectSecret(mine, 'https://orbit.example', 'not base64 of anything')).toBeNull();
});

test('without Windows protection nothing is locked, and odd input is refused', () => {
  expect(protectSecret(account('me', false), 'https://orbit.example', 'secret')).toBeNull();
  // Opening while Windows can't be asked is an error, not "refused": the key isn't lost.
  const blob = protectSecret(account('me'), 'https://orbit.example', 'secret')!;
  expect(() => unprotectSecret(account('me', false), 'https://orbit.example', blob)).toThrow();
  expect(() => protectSecret(account('me'), 'https://orbit.example', '')).toThrow();
  expect(() => protectSecret(account('me'), 'https://orbit.example', 'x'.repeat(5000))).toThrow();
  expect(() => unprotectSecret(account('me'), 'https://orbit.example', 42 as unknown as string)).toThrow();
});

test("1.1 (Linux app): without a keyring (Electron's built-in password) nothing counts as locked", () => {
  const plain = { ...account('me'), getSelectedStorageBackend: () => 'basic_text' };
  const keyring = { ...account('me'), getSelectedStorageBackend: () => 'gnome_libsecret' };
  expect(protectSecret(systemProtection(plain, 'linux'), 'https://orbit.example', 'secret')).toBeNull();
  expect(systemProtection(keyring, 'linux').isEncryptionAvailable()).toBe(true);
  expect(protectSecret(systemProtection(keyring, 'linux'), 'https://orbit.example', 'secret')).toBeTruthy();
  // Windows and macOS keep their own protection as it is.
  expect(systemProtection(plain, 'win32')).toBe(plain);
});
