// 0.72 (Day 2 item 8, step 4): phone notifications. This device's push subscription — made and kept current while
// "Desktop notifications" is on and the browser allows them, dropped when it's switched off. The server sends a push
// when you're not using Orbit anywhere (server/push.ts), with this device's own choices (focus mode, quiet hours, a
// chat's "mentions only") applied; public/sw.js shows it, also with Orbit closed. Not in the desktop app.
import { useEffect, useState } from 'react';
import { api } from './api';
import { appPushSubscription, inAndroidApp, onAppMessage } from './androidApp';
import { CHAT_NOTIFY_CHANGED, chatNotifyChoices } from './chatNotify';
import { FOCUS_CHANGED, readFocus } from './focus';
import type { PushRules } from '../shared/notifyRules';

let subscribed = false;
/** This device gets pushes and the page is in the background: they bring its notifications (none twice). */
export const pushCovers = () => subscribed && document.visibilityState === 'hidden';

export const pushSupported = () =>
  inAndroidApp() ||
  (!window.nexusDesktop &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window);

const rulesFor = (userId: string): PushRules => ({
  ...(Intl.DateTimeFormat().resolvedOptions().timeZone
    ? { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
    : {}),
  chats: chatNotifyChoices(userId),
  focus: readFocus(userId),
});
const keyBytes = (key: string) =>
  Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sameKey = (current: ArrayBuffer | null, key: string) => {
  if (!current) return false;
  const a = new Uint8Array(current);
  const b = keyBytes(key);
  return a.length === b.length && a.every((value, index) => value === b[index]);
};

/** Subscribes this device (or keeps its subscription and choices current), or unsubscribes it. */
export async function syncPush(userId: string, enabled: boolean) {
  subscribed = false;
  if (inAndroidApp()) return syncAppPush(userId, enabled);
  if (!pushSupported() || Notification.permission !== 'granted') return;
  // The helper starts after the page does (on a first visit, a moment later); where there's none (the development
  // build), this gives up after a while.
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<undefined>((done) => window.setTimeout(done, 20_000, undefined)),
  ]);
  if (!registration?.active) return;
  const existing = await registration.pushManager.getSubscription();
  if (!enabled) {
    if (existing)
      await api('/push/subscription', {
        method: 'DELETE',
        body: JSON.stringify({ endpoint: existing.endpoint }),
      });
    return;
  }
  const { key } = await api<{ key: string }>('/push/key');
  let subscription = existing;
  // Made for another server key (the server was set up again): it can't be used any more.
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(key),
  });
  await api('/push/subscription', {
    method: 'PUT',
    body: JSON.stringify({ ...subscription.toJSON(), rules: rulesFor(userId) }),
  });
  subscribed = true;
}

/** 0.74.0: the Android app — its Firebase address and keys, registered like a browser's. */
async function syncAppPush(userId: string, enabled: boolean) {
  const subscription = await appPushSubscription();
  if (!subscription) return;
  if (!enabled) {
    await api('/push/subscription', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    return;
  }
  await api('/push/subscription', {
    method: 'PUT',
    body: JSON.stringify({ ...subscription, rules: rulesFor(userId) }),
  });
  subscribed = true;
}

/** 0.77.0: before the phone app switches accounts — the next account registers the phone again if it wants pushes. */
export async function dropAppPush() {
  const subscription = await appPushSubscription();
  if (!subscription) return;
  await api('/push/subscription', { method: 'DELETE', body: JSON.stringify({ endpoint: subscription.endpoint }) });
}

/** Keeps this device's push subscription in step: at start, when the switch or the browser's permission changes,
 * and when focus mode, quiet hours or a chat's choice change. */
export function usePushSubscription(userId: string, enabled: boolean) {
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    if (!pushSupported()) return;
    let timer = 0;
    let live = true;
    let status: PermissionStatus | undefined;
    const again = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setChanges((count) => count + 1), 1000);
    };
    window.addEventListener(FOCUS_CHANGED, again);
    window.addEventListener(CHAT_NOTIFY_CHANGED, again);
    // The Android app got a new Firebase address.
    const stopApp = onAppMessage((message) => message.type === 'push-changed' && again());
    void navigator.permissions
      ?.query({ name: 'notifications' })
      .then((result) => {
        if (!live) return;
        status = result;
        result.onchange = again;
      })
      .catch(() => {});
    return () => {
      live = false;
      window.clearTimeout(timer);
      window.removeEventListener(FOCUS_CHANGED, again);
      window.removeEventListener(CHAT_NOTIFY_CHANGED, again);
      stopApp();
      if (status) status.onchange = null;
    };
  }, []);
  useEffect(() => {
    // A failure is logged by api() (Help → Report a problem); the page keeps showing its own notifications.
    void syncPush(userId, enabled).catch(() => {});
  }, [userId, enabled, changes]);
}
