// 0.71.3 (the browser check-up): browser notifications. On Android's Chrome the plain constructor throws, so they go
// through the page's helper (service worker) when it runs; a call's notification closes when the ringing stops, even
// when that's before it has finished appearing; message notifications are left alone.
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a call notification closed before it finished appearing still closes (plain notifications)', async () => {
  const closed: string[] = [];
  class Shown {
    static permission = 'granted';
    onclick: (() => void) | null = null;
    constructor(public title: string) {}
    close() {
      closed.push(this.title);
    }
  }
  vi.stubGlobal('window', { Notification: Shown, focus: () => {} });
  vi.stubGlobal('Notification', Shown);
  vi.stubGlobal('navigator', {});
  const { desktopNotification, closeCallNotification } = await import('./desktop');

  desktopNotification('Ben', 'are you there?');
  desktopNotification('Anna is calling you', 'Incoming voice call', 'call');
  closeCallNotification();
  await tick();
  expect(closed).toEqual(['Anna is calling you']);
});

test("through the page's helper when it runs — never the constructor, which throws on Android", async () => {
  const shown: { title: string; tag?: string; requireInteraction?: boolean; close: () => void }[] = [];
  const closed: string[] = [];
  class Throws {
    static permission = 'granted';
    constructor() {
      throw new TypeError("Failed to construct 'Notification': Illegal constructor.");
    }
  }
  vi.stubGlobal('window', { Notification: Throws });
  vi.stubGlobal('Notification', Throws);
  const registration = {
    active: {},
    showNotification: async (title: string, options: NotificationOptions) => {
      shown.push({ title, ...options, close: () => closed.push(title) });
    },
    getNotifications: async ({ tag }: { tag: string }) => shown.filter((entry) => entry.tag === tag),
  };
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => registration } });
  const { desktopNotification, closeCallNotification } = await import('./desktop');

  desktopNotification('Ben', 'are you there?');
  desktopNotification('Anna is calling you', 'Incoming voice call', 'call');
  closeCallNotification();
  await tick();
  expect(shown.map((entry) => entry.title)).toEqual(['Ben', 'Anna is calling you']);
  expect(shown[1].requireInteraction).toBe(true);
  expect(closed).toEqual(['Anna is calling you']);
});
