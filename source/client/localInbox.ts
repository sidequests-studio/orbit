// 0.40: notes in your inbox that only you can see (kept on this PC), for example
// "Orbit hung up because you were alone in the call".
import { useSyncExternalStore } from 'react';

export type LocalNotice = { id: string; at: number; title: string; body: string };

const KEY = (userId: string) => `nexus-local-inbox:v1:${userId}`;
const EVENT = 'nexus:local-inbox';
const LIMIT = 50;

export function readLocalNotices(userId: string): LocalNotice[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY(userId)) ?? '[]') as unknown;
    return Array.isArray(raw)
      ? raw
          .filter(
            (item): item is LocalNotice =>
              !!item &&
              typeof item === 'object' &&
              typeof (item as LocalNotice).id === 'string' &&
              typeof (item as LocalNotice).at === 'number' &&
              typeof (item as LocalNotice).title === 'string' &&
              typeof (item as LocalNotice).body === 'string',
          )
          .slice(0, LIMIT)
      : [];
  } catch {
    return [];
  }
}

function write(userId: string, notices: LocalNotice[]) {
  try {
    localStorage.setItem(KEY(userId), JSON.stringify(notices.slice(0, LIMIT)));
  } catch {
    // Storage full or blocked: the pop-up already told you.
  }
  window.dispatchEvent(new Event(EVENT));
}

export function addLocalNotice(userId: string, title: string, body: string) {
  write(userId, [{ id: crypto.randomUUID(), at: Date.now(), title, body }, ...readLocalNotices(userId)]);
}

export function clearLocalNotices(userId: string) {
  write(userId, []);
}

const cache = new Map<string, { raw: string | null; value: LocalNotice[] }>();
export function useLocalNotices(userId: string) {
  return useSyncExternalStore(
    (changed) => {
      window.addEventListener(EVENT, changed);
      window.addEventListener('storage', changed);
      return () => {
        window.removeEventListener(EVENT, changed);
        window.removeEventListener('storage', changed);
      };
    },
    () => {
      let raw: string | null;
      try {
        raw = localStorage.getItem(KEY(userId));
      } catch {
        raw = null;
      }
      const hit = cache.get(userId);
      if (hit && hit.raw === raw) return hit.value;
      const value = readLocalNotices(userId);
      cache.set(userId, { raw, value });
      return value;
    },
  );
}

export function removeLocalNotice(userId: string, id: string) {
  write(
    userId,
    readLocalNotices(userId).filter((notice) => notice.id !== id),
  );
}
