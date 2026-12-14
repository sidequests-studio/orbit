// 0.59: the workspace's live connection, for parts that listen to their own events (countdowns, reminders,
// soundboard, games, screen drawing) without passing it down through every component.
import { useSyncExternalStore } from 'react';
import type { Socket } from 'socket.io-client';

let current: Socket | null = null;
const listeners = new Set<() => void>();

export function setLiveSocket(socket: Socket | null) {
  current = socket;
  for (const listener of listeners) listener();
}
export const liveSocket = () => current;
export function useLiveSocket() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
