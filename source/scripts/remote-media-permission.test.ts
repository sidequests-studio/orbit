import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRemoteMediaPermissionPrompt } = require('../electron/remote-media-permission.cjs');
const origin = 'https://nexus.example:8443';
const sameOrigin = (value: string, expected: string) => {
  try {
    return new URL(value).origin === expected;
  } catch {
    return false;
  }
};

function fixture() {
  let pageUrl = `${origin}/`;
  let destroyed = false;
  let remembered = false;
  const remember = vi.fn(() => (remembered = true));
  const webContents = { getURL: () => pageUrl };
  const win = { isDestroyed: () => destroyed };
  const showMessageBox = vi.fn(async () => ({ response: 1 }));
  const request = createRemoteMediaPermissionPrompt({
    win,
    webContents,
    origin,
    dialog: { showMessageBox },
    sameOrigin,
    isRemembered: () => remembered,
    remember,
  });
  const details = {
    isMainFrame: true,
    requestingUrl: `${origin}/call`,
    securityOrigin: origin,
    mediaTypes: ['audio', 'video'],
  };
  return {
    webContents,
    win,
    request,
    details,
    showMessageBox,
    remember,
    navigate: (url: string) => (pageUrl = url),
    destroy: () => (destroyed = true),
  };
}

describe('remote desktop media permission', () => {
  it('denies by default and grants only after an explicit native approval', async () => {
    const f = fixture();
    const result = vi.fn();
    await f.request(f.webContents, result, f.details);
    expect(result).toHaveBeenCalledExactlyOnceWith(false);
    expect(f.showMessageBox).toHaveBeenCalledWith(
      f.win,
      expect.objectContaining({
        message: `Allow ${origin} to use your microphone and camera?`,
        defaultId: 1,
        cancelId: 1,
        buttons: ['Allow', 'Deny'],
      }),
    );

    f.showMessageBox.mockResolvedValueOnce({ response: 0 });
    const approved = vi.fn();
    await f.request(f.webContents, approved, { ...f.details, mediaTypes: ['audio'] });
    expect(approved).toHaveBeenCalledExactlyOnceWith(true);
    expect(f.showMessageBox).toHaveBeenCalledTimes(2);
    expect(f.showMessageBox.mock.calls[1][1].message).toContain('your microphone?');
    expect(f.remember).toHaveBeenCalledTimes(1);
  });

  it('asks only once per server after an approval, but never for untrusted frames', async () => {
    const f = fixture();
    f.showMessageBox.mockResolvedValueOnce({ response: 0 });
    const first = vi.fn();
    await f.request(f.webContents, first, f.details);
    expect(first).toHaveBeenCalledExactlyOnceWith(true);
    const again = vi.fn();
    await f.request(f.webContents, again, { ...f.details, mediaTypes: ['video'] });
    expect(again).toHaveBeenCalledExactlyOnceWith(true);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    const foreign = vi.fn();
    await f.request(f.webContents, foreign, { ...f.details, requestingUrl: 'https://attacker.example/' });
    expect(foreign).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('rejects foreign frames, cross-origin requests, and requests after navigation', async () => {
    const f = fixture();
    for (const [contents, details] of [
      [{ getURL: f.webContents.getURL }, f.details],
      [f.webContents, { ...f.details, isMainFrame: false }],
      [f.webContents, { ...f.details, requestingUrl: 'https://attacker.example/' }],
      [f.webContents, { ...f.details, securityOrigin: 'https://attacker.example' }],
    ] as const) {
      const result = vi.fn();
      await f.request(contents, result, details);
      expect(result).toHaveBeenCalledExactlyOnceWith(false);
    }
    f.navigate('https://attacker.example/');
    const navigated = vi.fn();
    await f.request(f.webContents, navigated, f.details);
    expect(navigated).toHaveBeenCalledExactlyOnceWith(false);
    expect(f.showMessageBox).not.toHaveBeenCalled();
  });

  it('denies overlapping prompts and an approval after the window closes', async () => {
    const f = fixture();
    let finishPrompt!: (response: { response: number }) => void;
    f.showMessageBox.mockImplementationOnce(() => new Promise((resolve) => (finishPrompt = resolve)));
    const first = vi.fn();
    const pending = f.request(f.webContents, first, f.details);
    const second = vi.fn();
    await f.request(f.webContents, second, f.details);
    expect(second).toHaveBeenCalledExactlyOnceWith(false);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
    f.destroy();
    finishPrompt({ response: 0 });
    await pending;
    expect(first).toHaveBeenCalledExactlyOnceWith(false);
  });
});
