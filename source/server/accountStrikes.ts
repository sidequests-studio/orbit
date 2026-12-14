// 0.81.1 (security): sign-in tries counted per account, from every address together — bots that switch addresses
// get the same few tries as one person would (the per-address limit stays too). Unknown usernames are counted the
// same way, so the answer doesn't tell which accounts exist. Kept in memory: a restart forgets the counts.

export const SIGN_IN_TRIES = 10;
export const SIGN_IN_WINDOW_MS = 15 * 60_000;
/** Spraying many names can't grow the table without end; the oldest count makes room. */
const MAX_TRACKED = 50_000;
/** 0.81.1 (security): devices remembered per account (the latest ones) that a lock doesn't stop. */
export const TRUSTED_DEVICES = 10;

type Strike = { count: number; since: number };

export function accountStrikes(limit = SIGN_IN_TRIES, windowMs = SIGN_IN_WINDOW_MS) {
  const strikes = new Map<string, Strike>();
  // 0.81.1 (security): account id -> devices that signed in to it with the right password. Strangers who know only
  // the name can still lock it, but not for these devices (they keep the per-address limit). Kept per account, so
  // signing in to many other accounts can't push one account's devices out. In memory: a restart forgets them, and
  // a device that hasn't signed in since then waits out a lock like anyone else.
  const devices = new Map<string, string[]>();
  const current = (key: string, now: number): Strike | undefined => {
    const strike = strikes.get(key);
    if (strike && now - strike.since < windowMs) return strike;
    strikes.delete(key);
    return undefined;
  };
  return {
    /** Milliseconds until `key` may try again; 0 when it may try now. */
    waitFor(key: string, now = Date.now()): number {
      const strike = current(key, now);
      return strike && strike.count >= limit ? strike.since + windowMs - now : 0;
    },
    /** A wrong try for `key`. */
    fail(key: string, now = Date.now()) {
      const strike = current(key, now);
      if (!strike && strikes.size >= MAX_TRACKED) {
        const oldest = strikes.keys().next().value;
        if (oldest !== undefined) strikes.delete(oldest);
      }
      strikes.set(key, strike ? { ...strike, count: strike.count + 1 } : { count: 1, since: now });
    },
    /** A right try: the count starts over. */
    clear(key: string) {
      strikes.delete(key);
    },
    /** `device` signed in to `account` with the right password. */
    trust(account: string, device: string | undefined) {
      if (!device) return;
      const known = (devices.get(account) ?? []).filter((id) => id !== device);
      devices.delete(account); // re-added last, so the account least recently signed in to goes first when full
      if (devices.size >= MAX_TRACKED) {
        const oldest = devices.keys().next().value;
        if (oldest !== undefined) devices.delete(oldest);
      }
      devices.set(account, [...known, device].slice(-TRUSTED_DEVICES));
    },
    /** `device` signed in to `account` before, so the account's lock doesn't stop it. */
    trusted(account: string, device: string | undefined) {
      return !!device && !!devices.get(account)?.includes(device);
    },
  };
}
