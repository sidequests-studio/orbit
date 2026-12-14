// 0.62 (Day 1 #19, #10): the call in its own window, and a small see-through corner window that shows who is
// talking (over borderless or windowed games; exclusive fullscreen draws over everything, so it can't show there).
// Both are child windows of this page: the same call, the same streams, nothing joins twice.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MicOff } from 'lucide-react';
import type { CallChatLine, Message, User } from '../shared/types';
import { api } from './api';
import { openCallLine } from './e2ee';
import { useLiveSocket } from './liveSocket';
import type { HybridCall } from './useHybridCall';
import { Avatar } from './ui/Avatar';

/** Renders `children` in a window of its own (named so the desktop app knows how to make it). */
export function PopoutWindow({
  name,
  title,
  features,
  className,
  onClose,
  children,
}: {
  name: 'orbit-call' | 'orbit-overlay';
  title: string;
  features: string;
  className: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    const child = window.open('', name, features);
    if (!child) {
      // 0.71.3 (the browser check-up): it just didn't open before.
      window.dispatchEvent(
        new CustomEvent('nexus:notify', {
          detail: 'Your browser blocked the new window. Allow pop-ups for this site, then try again.',
        }),
      );
      closeRef.current();
      return;
    }
    const doc = child.document;
    doc.title = title;
    doc.head.replaceChildren(
      ...[...document.querySelectorAll('link[rel="stylesheet"], style')].map((node) => node.cloneNode(true)),
    );
    // The theme lives on the app's shell (its classes and colour variables).
    const shell = document.querySelector<HTMLElement>('.app-shell:not(.appearance-preview)');
    const root = doc.createElement('div');
    root.className = `${shell?.className ?? 'app-shell'} ${className}`;
    root.setAttribute('style', shell?.getAttribute('style') ?? '');
    doc.body.replaceChildren(root);
    doc.body.style.margin = '0';
    // 0.63.2 (report 2): never scroll bars around these windows, even before (or without) the copied styles.
    doc.documentElement.style.overflow = 'hidden';
    doc.body.style.overflow = 'hidden';
    setContainer(root);
    const closed = () => closeRef.current();
    child.addEventListener('pagehide', closed);
    return () => {
      child.removeEventListener('pagehide', closed);
      child.close();
      setContainer(null);
    };
    // The window is made once; its title follows below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);
  useEffect(() => {
    if (container) container.ownerDocument.title = title;
  }, [container, title]);
  return container ? createPortal(children, container) : null;
}

type OverlayPerson = { key: string; user?: User; speaking: boolean; muted?: boolean };
/** The overlay's list: picture and name side by side, lit up while talking. `opacity` is 20–100 (%). */
export function TalkOverlayList({ people, opacity }: { people: OverlayPerson[]; opacity: number }) {
  return (
    <ul className="talk-overlay" aria-label="Who is talking" style={{ opacity: opacity / 100 }}>
      {people.map(({ key, user, speaking, muted }) => (
        <li key={key} data-speaking={speaking || undefined}>
          {user && <Avatar user={user} />}
          <span>{user?.displayName ?? 'Someone'}</span>
          {muted && <MicOff size={13} aria-label="Muted" />}
        </li>
      ))}
    </ul>
  );
}

/** 0.67.3 (report 4): the places offered for the overlay (% from the left, % from the top); anything else is custom. */
export const OVERLAY_PLACES = [
  { label: 'Right', x: 100, y: 50 },
  { label: 'Top left', x: 0, y: 0 },
  { label: 'Top right', x: 100, y: 0 },
  { label: 'Bottom left', x: 0, y: 100 },
  { label: 'Bottom right', x: 100, y: 100 },
] as const;
/** Which edge of its window the overlay's list hugs, so it sits against the screen edge it was put at. */
export const overlaySide = (percent: number) => (percent < 34 ? 'start' : percent > 66 ? 'end' : 'center');

/** 0.62.3 (report 5): what people write, under the names; each line fades out after 5 s (`talk-overlay-chat`). */
export const OVERLAY_LINE_MS = 6000;
export type OverlayLine = { id: string; authorId: string; body: string; name?: string };

/** Who is in the call, the ones talking lit up (more than 8 people: only those talking), and the newest messages. */
export function TalkOverlay({
  call,
  users,
  me,
  opacity,
  x,
  y,
  lines = [],
}: {
  call: HybridCall;
  users: User[];
  me: User;
  opacity: number;
  /** Where the overlay's window is on the screen (0–100 %): the list hugs that side of it. */
  x: number;
  y: number;
  lines?: OverlayLine[];
}) {
  const people = (call.participants ?? []).map((participant) => ({
    key: participant.key,
    user: participant.local ? me : users.find((user) => user.id === participant.userId),
    speaking: call.speaking?.has(participant.key) ?? false,
    muted: participant.muted,
  }));
  return (
    <div className="talk-overlay-place" data-h={overlaySide(x)} data-v={overlaySide(y)}>
      <TalkOverlayList people={people.length > 8 ? people.filter((person) => person.speaking) : people} opacity={opacity} />
      {!!lines.length && (
        <ul className="talk-overlay-chat" aria-label="New messages" style={{ opacity: opacity / 100 }}>
          {lines.map((line) => (
            <li key={line.id}>
              <strong>{line.name ?? users.find((user) => user.id === line.authorId)?.displayName ?? 'Someone'}</strong>{' '}
              {line.body}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 0.62.3 (report 5): the overlay shows while a game runs and Orbit isn't the window in front — never over Orbit itself.
 * With game detection switched off it can't know about games, so it shows whenever Orbit isn't in front.
 */
export function useOverlayShown(enabled: boolean) {
  const [front, setFront] = useState(() => document.hasFocus());
  const [game, setGame] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled) return;
    // Checked after focus has moved: going into a frame inside Orbit (a video) still counts as Orbit.
    const update = () => window.setTimeout(() => setFront(document.hasFocus()), 0);
    update();
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    };
  }, [enabled]);
  useEffect(() => {
    const desktop = window.nexusDesktop;
    const games = desktop?.games;
    if (!enabled || !desktop || !games) return;
    let stopped = false;
    void desktop
      .getState()
      .then((state) => {
        if (stopped || state.games === false) return;
        return games.current().then((found) => {
          if (!stopped) setGame(!!found);
        });
      })
      .catch(() => undefined);
    const off = games.onChange((found) => {
      if (!stopped) setGame(!!found);
    });
    return () => {
      stopped = true;
      off();
    };
  }, [enabled]);
  return enabled && !front && game !== false;
}

/**
 * 0.62.3 (report 5): new messages for the overlay — the call's own chat, and in a direct or group call that chat too.
 * Your own messages, and people silenced by focus or quiet hours, don't show.
 */
export function useOverlayChat(
  room: { type: 'channel' | 'conversation'; id: string } | null,
  meId: string,
  allowed: (authorId: string) => boolean,
) {
  const socket = useLiveSocket();
  const [lines, setLines] = useState<OverlayLine[]>([]);
  const allowedRef = useRef(allowed);
  useEffect(() => {
    allowedRef.current = allowed;
  });
  const type = room?.type;
  const id = room?.id;
  useEffect(() => {
    if (!socket || !type || !id) return;
    let stopped = false;
    const timers = new Set<number>();
    const add = (line: OverlayLine) => {
      if (stopped || line.authorId === meId || !allowedRef.current(line.authorId)) return;
      setLines((current) => [...current.filter((entry) => entry.id !== line.id), line].slice(-4));
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        setLines((current) => current.filter((entry) => entry.id !== line.id));
      }, OVERLAY_LINE_MS);
      timers.add(timer);
    };
    const short = (text: string) => (text.length > 140 ? `${text.slice(0, 139)}…` : text);
    const onCallChat = (event: { type?: string; id?: string; line?: CallChatLine }) => {
      // 0.81.1 (security): a line of an encrypted call is sealed; it opens here first.
      if (event?.type === type && event.id === id && event.line)
        void openCallLine(id, event.line).then((line) =>
          add({ id: line.id, authorId: line.authorId, body: short(line.body) }),
        );
    };
    const onMessage = (event: { type?: string; id?: string; messageId?: string; kind?: string; authorId?: string }) => {
      if (type !== 'conversation' || event?.type !== type || event.id !== id || event.kind !== 'created') return;
      if (!event.messageId || !event.authorId || event.authorId === meId) return;
      const messageId = event.messageId;
      api<{ messages: Message[] }>(`/messages/conversation/${id}?around=${encodeURIComponent(messageId)}`)
        .then(({ messages }) => {
          const found = messages.find((message) => message.id === messageId);
          if (!found || found.kind === 'call') return;
          add({
            id: found.id,
            authorId: found.author.id,
            name: found.author.displayName,
            body: short(found.body.trim() || 'sent a file'),
          });
        })
        .catch(() => undefined);
    };
    socket.on('call-chat:line', onCallChat);
    socket.on('message:changed', onMessage);
    return () => {
      stopped = true;
      socket.off('call-chat:line', onCallChat);
      socket.off('message:changed', onMessage);
      timers.forEach((timer) => window.clearTimeout(timer));
      setLines([]);
    };
  }, [socket, type, id, meId]);
  return lines;
}
