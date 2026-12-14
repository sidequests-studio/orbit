// "… is typing": who is typing where (from the host's 'typing' events), and telling others when
// you type. Entries expire on their own, so a closed app or lost event never sticks.
import { useEffect, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { create } from 'zustand';

type Scope = { type: 'channel' | 'conversation'; id: string };
const scopeKey = (scope: Scope) => `${scope.type}:${scope.id}`;
/** How long someone shows as typing after their last signal. */
const TYPING_TTL_MS = 6000;
/** How often to resend "still typing" while you keep typing. */
const RESEND_MS = 3000;

const useTypingStore = create<{ byScope: Record<string, Record<string, number>> }>(() => ({ byScope: {} }));
let activeSocket: Socket | null = null;

/** Listens for typing events on the app's live connection. Returns the cleanup. */
export function listenForTyping(socket: Socket, meId: string) {
  activeSocket = socket;
  const onTyping = (event: {
    type: 'channel' | 'conversation';
    id: string;
    userId: string;
    typing: boolean;
  }) => {
    if (!event || event.userId === meId) return;
    const key = scopeKey(event);
    useTypingStore.setState((state) => {
      const scope = { ...(state.byScope[key] ?? {}) };
      if (event.typing) scope[event.userId] = Date.now() + TYPING_TTL_MS;
      else delete scope[event.userId];
      return { byScope: { ...state.byScope, [key]: scope } };
    });
  };
  // A new message from someone means they stopped typing.
  const onMessage = (event: {
    type: 'channel' | 'conversation';
    id: string;
    authorId?: string;
    kind?: string;
  }) => {
    if (event?.kind !== 'created' || !event.authorId) return;
    const key = scopeKey(event);
    useTypingStore.setState((state) => {
      if (!state.byScope[key]?.[event.authorId!]) return state;
      const scope = { ...state.byScope[key] };
      delete scope[event.authorId!];
      return { byScope: { ...state.byScope, [key]: scope } };
    });
  };
  socket.on('typing', onTyping);
  socket.on('message:changed', onMessage);
  return () => {
    socket.off('typing', onTyping);
    socket.off('message:changed', onMessage);
    if (activeSocket === socket) activeSocket = null;
  };
}

/** Who is typing in this chat right now (user ids), refreshed as entries expire. */
export function useTypingUsers(scope: Scope) {
  const entries = useTypingStore((state) => state.byScope[scopeKey(scope)]);
  const [now, setNow] = useState(() => Date.now());
  const active = Object.entries(entries ?? {}).filter(([, until]) => until > now);
  useEffect(() => {
    if (!active.length) return;
    const soonest = Math.min(...active.map(([, until]) => until));
    const timer = setTimeout(() => setNow(Date.now()), Math.max(50, soonest - Date.now() + 20));
    return () => clearTimeout(timer);
  });
  useEffect(() => {
    setNow(Date.now());
  }, [entries]);
  return active.map(([userId]) => userId);
}

/** Tells the others you're typing (throttled) or stopped. */
export function createTypingSignal(scope: Scope) {
  let lastSent = 0;
  let typing = false;
  return {
    input(hasText: boolean) {
      if (!activeSocket?.connected) return;
      if (!hasText) {
        this.stop();
        return;
      }
      const now = Date.now();
      if (typing && now - lastSent < RESEND_MS) return;
      typing = true;
      lastSent = now;
      activeSocket.emit('typing', { type: scope.type, id: scope.id, typing: true });
    },
    stop() {
      if (!typing) return;
      typing = false;
      lastSent = 0;
      activeSocket?.emit('typing', { type: scope.type, id: scope.id, typing: false });
    },
  };
}
