// 0.81 (release): two-step sign-in — setup, the sign-in's code step, backup codes, recovery, turning it off.
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';
import { base32Encode, hotp, totpStep } from './totp';

type Host = Awaited<ReturnType<typeof createNexusServer>>;
type Person = { id: string; cookie: string; username: string; password: string };

// Only the clock is fake, so each sign-in can move to the next 30 s step.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_800_000_000_000);
});
afterEach(() => vi.useRealTimers());
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

const kit = (host: Host) => {
  const send = (method: 'GET' | 'POST', url: string, cookie?: string, payload?: object) =>
    host.app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  const cookieOf = (reply: { headers: Record<string, unknown> }) =>
    String(reply.headers['set-cookie']).split(';')[0];
  const register = async (username: string): Promise<Person> => {
    const password = 'tester-password-1';
    const reply = await send('POST', '/api/auth/register', undefined, {
      username,
      displayName: username,
      password,
    });
    expect(reply.statusCode).toBe(200);
    return { id: reply.json().user.id, cookie: cookieOf(reply), username, password };
  };
  const login = (person: Person, password = person.password) =>
    send('POST', '/api/auth/login', undefined, { username: person.username, password, twoStep: true });
  const codeStep = (token: string, code: string) =>
    send('POST', '/api/auth/two-step', undefined, { token, code });
  /** Turns two-step sign-in on; `code()` is the app's code now (the clock moves only with later()). */
  const turnOn = async (person: Person) => {
    const setup = await send('POST', '/api/account/two-step/setup', person.cookie, {
      password: person.password,
    });
    expect(setup.statusCode).toBe(200);
    const { secret } = host.database.sqlite
      .prepare('SELECT secret FROM two_step WHERE user_id=?')
      .get(person.id) as { secret: string };
    const key = Buffer.from(secret, 'hex');
    expect(setup.json().secret).toBe(base32Encode(key));
    const code = (offset = 0) => hotp(key, totpStep(Date.now()) + offset);
    const enabled = await send('POST', '/api/account/two-step/enable', person.cookie, { code: code() });
    expect(enabled.statusCode).toBe(200);
    return { code, backupCodes: enabled.json().backupCodes as string[], setup: setup.json() };
  };
  return { send, cookieOf, register, login, codeStep, turnOn };
};
const withHost = async (run: (host: Host) => Promise<void>, owners?: string[]) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'orbit-two-step-'));
  const host = await createNexusServer({ dataDir, owners, registrationMode: 'open' });
  try {
    await run(host);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
};

test('setup needs the right password and a right code; then signing in needs a code, used once', () =>
  withHost(async (host) => {
    const { send, cookieOf, register, login, codeStep } = kit(host);
    const amy = await register('ts_amy');
    expect(
      (await send('POST', '/api/account/two-step/setup', amy.cookie, { password: 'wrong-password' }))
        .statusCode,
    ).toBe(401);
    const setup = await send('POST', '/api/account/two-step/setup', amy.cookie, { password: amy.password });
    expect(setup.statusCode).toBe(200);
    const { secret, uri } = setup.json();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(uri).toBe(`otpauth://totp/Orbit:ts_amy?secret=${secret}&issuer=Orbit`);
    const key = Buffer.from(
      (host.database.sqlite.prepare('SELECT secret FROM two_step').get() as { secret: string }).secret,
      'hex',
    );
    const code = (offset = 0) => hotp(key, totpStep(Date.now()) + offset);
    // Not on until a right code confirms it.
    expect((await send('GET', '/api/account/two-step', amy.cookie)).json()).toEqual({
      on: false,
      backupCodesLeft: 0,
    });
    expect((await login(amy)).json().user.id).toBe(amy.id);
    const wrong = code(5) === '000000' ? '111111' : code(5);
    expect((await send('POST', '/api/account/two-step/enable', amy.cookie, { code: wrong })).statusCode).toBe(
      401,
    );
    const enabled = await send('POST', '/api/account/two-step/enable', amy.cookie, { code: code() });
    expect(enabled.statusCode).toBe(200);
    const backupCodes: string[] = enabled.json().backupCodes;
    expect(backupCodes).toHaveLength(10);
    expect(new Set(backupCodes).size).toBe(10);
    for (const backup of backupCodes) expect(backup).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
    expect((await send('GET', '/api/account/two-step', amy.cookie)).json()).toEqual({
      on: true,
      backupCodesLeft: 10,
    });
    // Only hashes are kept; the secret is never sent again.
    const stored = JSON.stringify(host.database.sqlite.prepare('SELECT * FROM two_step_backup_codes').all());
    for (const backup of backupCodes) expect(stored).not.toContain(backup.replace('-', ''));
    for (const url of ['/api/account/two-step', '/api/bootstrap', '/api/account/security'])
      expect((await send('GET', url, amy.cookie)).body).not.toContain(secret);
    expect(
      (await send('POST', '/api/account/two-step/setup', amy.cookie, { password: amy.password })).statusCode,
    ).toBe(409);

    // An app that can't ask for a code is told why.
    const old = await send('POST', '/api/auth/login', undefined, {
      username: 'ts_amy',
      password: amy.password,
    });
    expect(old.statusCode).toBe(401);
    expect(old.json().error).toContain('two-step');
    // The password alone makes no session.
    const first = await login(amy);
    expect(first.statusCode).toBe(200);
    expect(first.headers['set-cookie']).toBeUndefined();
    const token: string = first.json().twoStepToken;
    expect(first.json().user).toBeUndefined();
    // The code that turned it on was used: not again.
    expect((await codeStep(token, code())).statusCode).toBe(401);
    expect((await codeStep(token, wrong)).statusCode).toBe(401);
    const signedIn = await codeStep(token, code(1));
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.json().user.id).toBe(amy.id);
    expect((await send('GET', '/api/bootstrap', cookieOf(signedIn))).statusCode).toBe(200);
    // That token is spent, and so is that code.
    expect((await codeStep(token, code(1))).statusCode).toBe(410);
    later(30_000);
    expect((await codeStep((await login(amy)).json().twoStepToken, code())).statusCode).toBe(401);
    // A token older than 5 minutes is refused.
    const slow = (await login(amy)).json().twoStepToken;
    later(5 * 60_000 + 1000);
    expect((await codeStep(slow, code())).statusCode).toBe(410);
  }));

test('wrong codes are counted: the fifth ends that sign-in', () =>
  withHost(async (host) => {
    const { register, login, codeStep, turnOn } = kit(host);
    const ben = await register('ts_ben');
    const { code } = await turnOn(ben);
    later(30_000);
    const token = (await login(ben)).json().twoStepToken;
    const wrong = code(4);
    for (let attempt = 1; attempt <= 4; attempt += 1)
      expect((await codeStep(token, wrong)).statusCode).toBe(401);
    const fifth = await codeStep(token, wrong);
    expect(fifth.statusCode).toBe(410);
    expect(fifth.json().error).toContain('Too many wrong codes');
    expect((await codeStep(token, code())).statusCode).toBe(410);
    // A new sign-in still works.
    expect((await codeStep((await login(ben)).json().twoStepToken, code())).statusCode).toBe(200);
  }));

test('ten wrong codes for one account, over any number of sign-ins, stop its codes for 15 minutes', () =>
  withHost(async (host) => {
    const { send, register, login, codeStep, turnOn } = kit(host);
    const fay = await register('ts_fay');
    const { code } = await turnOn(fay);
    later(30_000);
    for (const _round of [1, 2]) {
      const token = (await login(fay)).json().twoStepToken;
      for (let attempt = 1; attempt <= 5; attempt += 1) await codeStep(token, code(6));
    }
    const blocked = await codeStep((await login(fay)).json().twoStepToken, code());
    expect(blocked.statusCode).toBe(429);
    // Turning it off with a stolen session and the password counts too.
    const off = await send('POST', '/api/account/two-step/disable', fay.cookie, {
      password: fay.password,
      code: code(),
    });
    expect(off.statusCode).toBe(429);
    later(15 * 60_000);
    expect((await codeStep((await login(fay)).json().twoStepToken, code())).statusCode).toBe(200);
  }));

test('a backup code signs in once', () =>
  withHost(async (host) => {
    const { send, register, login, codeStep, turnOn } = kit(host);
    const cat = await register('ts_cat');
    const { backupCodes } = await turnOn(cat);
    const typed = ` ${backupCodes[0].toUpperCase().replace('-', ' ')} `;
    expect((await codeStep((await login(cat)).json().twoStepToken, typed)).statusCode).toBe(200);
    expect((await send('GET', '/api/account/two-step', cat.cookie)).json().backupCodesLeft).toBe(9);
    expect((await codeStep((await login(cat)).json().twoStepToken, backupCodes[0])).statusCode).toBe(401);
    expect((await codeStep((await login(cat)).json().twoStepToken, backupCodes[1])).statusCode).toBe(200);
  }));

test('resetting the password with a recovery code doesn’t skip two-step sign-in', () =>
  withHost(async (host) => {
    const { send, register, login, codeStep, turnOn } = kit(host);
    const dan = await register('ts_dan');
    const proof = randomBytes(32).toString('hex');
    expect(
      (await send('POST', '/api/account/recovery', dan.cookie, { currentPassword: dan.password, proof }))
        .statusCode,
    ).toBe(200);
    const { code } = await turnOn(dan);
    const before = (await login(dan)).json().twoStepToken;
    const newPassword = 'a-brand-new-password';
    const recovered = await send('POST', '/api/auth/recover', undefined, {
      username: 'ts_dan',
      proof,
      newPassword,
    });
    expect(recovered.statusCode).toBe(200);
    later(30_000);
    // The sign-in started with the old password ends; the new password still needs a code.
    expect((await codeStep(before, code())).statusCode).toBe(410);
    const after = await login(dan, newPassword);
    expect(after.json().user).toBeUndefined();
    expect((await codeStep(after.json().twoStepToken, code())).statusCode).toBe(200);
  }));

test('turning it off and making new backup codes take the password and a code', () =>
  withHost(async (host) => {
    const { send, register, login, codeStep, turnOn } = kit(host);
    const eve = await register('ts_eve');
    const { code, backupCodes } = await turnOn(eve);
    later(30_000);
    const off = (password: string, given: string) =>
      send('POST', '/api/account/two-step/disable', eve.cookie, { password, code: given });
    expect((await off(eve.password, code(5))).statusCode).toBe(401);
    expect((await off('wrong-password', code())).statusCode).toBe(401);
    const fresh = await send('POST', '/api/account/two-step/backup-codes', eve.cookie, {
      password: eve.password,
      code: code(),
    });
    expect(fresh.statusCode).toBe(200);
    const newCodes: string[] = fresh.json().backupCodes;
    expect(newCodes).toHaveLength(10);
    expect(newCodes).not.toContain(backupCodes[0]);
    // The old backup codes stopped working.
    expect((await codeStep((await login(eve)).json().twoStepToken, backupCodes[0])).statusCode).toBe(401);
    expect((await off(eve.password, newCodes[3])).statusCode).toBe(200);
    expect((await send('GET', '/api/account/two-step', eve.cookie)).json()).toEqual({
      on: false,
      backupCodesLeft: 0,
    });
    expect((await login(eve)).json().user.id).toBe(eve.id);
    expect(host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM two_step').get()).toEqual({ n: 0 });
  }));

test('whoever runs the server can turn it off for someone who lost their phone', () =>
  withHost(
    async (host) => {
      const { send, register, login, turnOn } = kit(host);
      const boss = await register('boss');
      const sam = await register('ts_sam');
      const kim = await register('ts_kim');
      await turnOn(sam);
      const listed = (await send('GET', '/api/owner/accounts', boss.cookie)).json().accounts;
      expect(listed.find((entry: { user: { id: string } }) => entry.user.id === sam.id).twoStep).toBe(true);
      expect(listed.find((entry: { user: { id: string } }) => entry.user.id === kim.id).twoStep).toBe(false);
      const turnOff = (by: Person) => send('POST', `/api/owner/accounts/${sam.id}/two-step-off`, by.cookie);
      expect((await turnOff(kim)).statusCode).toBe(403);
      expect((await turnOff(boss)).statusCode).toBe(200);
      expect((await turnOff(boss)).statusCode).toBe(409);
      expect((await login(sam)).json().user.id).toBe(sam.id);
      expect(host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM two_step_backup_codes').get()).toEqual({
        n: 0,
      });
    },
    ['boss'],
  ));
