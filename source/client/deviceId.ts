// 0.59 (#9): an id for this device (the desktop app keeps it in its own folder; a browser in its storage), sent
// with sign-ups so that a refused one (under 13) can't simply be tried again with another date. 0.81.1 (security): and
// with sign-ins, so the host lets a device that signed in to an account before through that account's lock.
const KEY = 'orbit-device-id';
const VALID = /^[A-Za-z0-9_-]{16,128}$/;
const fresh = () => crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');

export async function deviceId(): Promise<string> {
  try {
    const desktop = await window.nexusDesktop?.deviceId?.();
    if (desktop && VALID.test(desktop)) return desktop;
  } catch {
    // Fall back to this window's storage.
  }
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && VALID.test(saved)) return saved;
    const id = fresh();
    localStorage.setItem(KEY, id);
    return id;
  } catch {
    return fresh();
  }
}

/** This device was refused for being under 13 (until that date); kept so the form says so at once. */
const BLOCK_KEY = 'orbit-age-block';
export function ageBlockedUntil() {
  try {
    const until = Number(localStorage.getItem(BLOCK_KEY) ?? 0);
    return until > Date.now() ? until : 0;
  } catch {
    return 0;
  }
}
export function rememberAgeBlock(until: number) {
  try {
    localStorage.setItem(BLOCK_KEY, String(until));
  } catch {
    // The host remembers it too.
  }
}
