// 0.62 (Day 1 #1, #11): a call's own text chat (gone when everyone leaves) and watching a video together —
// a video sent in Orbit or a direct .mp4/.webm link, kept in step for everyone in the call.
import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Film, Maximize, Send, X } from 'lucide-react';
import type { CallChatLine, User, WatchState } from '../shared/types';
import { youtubeId } from '../shared/youtube';
import { api, post, remove } from './api';
import { mustSeal, openCallLine, sealCallLine, settleBeforeSending, withFreshKey } from './e2ee';
import { useLiveSocket } from './liveSocket';
import { promptText } from './overlays';
import { IconButton } from './ui/IconButton';

type Room = { type: 'channel' | 'conversation'; id: string };
const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const nameOf = (users: User[], id: string) => users.find((user) => user.id === id)?.displayName ?? 'Someone';

/** The call you're in, while a call view is open (for "Watch together" on a video in chat). */
let activeRoom: Room | null = null;
export const watchRoom = () => activeRoom;

/** 0.81.1 (security): the video this app's user last started — it loads for them without asking. */
let ownPick: string | null = null;
/** Starts a video for everyone in the call. */
export async function watchTogether(room: Room, url: string, name: string) {
  ownPick = url;
  try {
    await post(`/watch/${room.type}/${room.id}`, { url, name, playing: true, time: 0 });
  } catch (error) {
    notify(error instanceof Error ? error.message : 'Could not start the video');
  }
}
export async function askForVideoLink(room: Room) {
  const url = await promptText({
    title: 'Watch together',
    label: 'A YouTube link, or a link to a video file (.mp4 or .webm)',
    confirmLabel: 'Play for everyone',
    // 0.81.1 (security): the link goes through the server like the rest of the call's shared state.
    note: 'Or right-click a video sent in chat and pick “Watch together in the call”. The link isn’t end-to-end encrypted: the server can see it.',
  });
  const link = url?.trim();
  if (link) await watchTogether(room, link, youtubeId(link) ? 'YouTube video' : link.split('/').pop()?.split('?')[0] || 'Video');
}

/**
 * 0.81.1 (security): in an encrypted call a line is sealed with the chat key, like a message (the host used to read and
 * keep the words); in other calls it goes as before.
 */
async function sendLine(room: Room, body: string) {
  const path = `/call-chat/${room.type}/${room.id}`;
  await settleBeforeSending();
  if (!mustSeal(room.type)) return post<CallChatLine>(path, { body });
  return withFreshKey(room.id, async (attempt) =>
    post<CallChatLine>(path, await sealCallLine(room.id, body, attempt)),
  );
}

export function CallChat({ room, me, users, onClose }: { room: Room; me: User; users: User[]; onClose: () => void }) {
  const socket = useLiveSocket();
  const [lines, setLines] = useState<CallChatLine[]>([]);
  const [text, setText] = useState('');
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    let active = true;
    api<CallChatLine[]>(`/call-chat/${room.type}/${room.id}`)
      .then((loaded) => Promise.all(loaded.map((line) => openCallLine(room.id, line))))
      .then((loaded) => active && setLines(loaded))
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [room.type, room.id]);
  useEffect(() => {
    if (!socket) return;
    const add = (event: { type: string; id: string; line: CallChatLine }) => {
      if (event.type !== room.type || event.id !== room.id) return;
      void openCallLine(room.id, event.line).then((opened) =>
        setLines((current) => (current.some((line) => line.id === opened.id) ? current : [...current, opened])),
      );
    };
    socket.on('call-chat:line', add);
    return () => {
      socket.off('call-chat:line', add);
    };
  }, [socket, room.type, room.id]);
  // 0.63.2 (report 2): braces — scrollIntoView now returns a Promise, and an effect that returns one crashes the
  // workspace when it cleans up ("Could not open your workspace" after a call chat message).
  useEffect(() => {
    list.current?.lastElementChild?.scrollIntoView({ block: 'end' });
  }, [lines.length]);
  function send(event: FormEvent) {
    event.preventDefault();
    const body = text.trim();
    if (!body) return;
    setText('');
    sendLine(room, body)
      .then((line) => openCallLine(room.id, line))
      .then((line) => setLines((current) => (current.some((item) => item.id === line.id) ? current : [...current, line])))
      .catch((error) => {
        setText(body);
        notify(error instanceof Error ? error.message : 'Could not send it');
      });
  }
  return (
    <aside className="call-chat" aria-label="Call chat">
      <header>
        <strong>Call chat</strong>
        <small>Cleared when everyone leaves</small>
        <IconButton title="Close call chat" onClick={onClose}>
          <X size={16} />
        </IconButton>
      </header>
      <ol ref={list}>
        {lines.map((line) => (
          <li key={line.id} data-mine={line.authorId === me.id || undefined}>
            <b>{nameOf(users, line.authorId)}</b> {line.body}
          </li>
        ))}
      </ol>
      <form onSubmit={send}>
        <input
          value={text}
          maxLength={1000}
          placeholder="Message the call"
          aria-label="Message the call"
          onChange={(event) => setText(event.target.value)}
        />
        <IconButton type="submit" title="Send" disabled={!text.trim()}>
          <Send size={16} />
        </IconButton>
      </form>
    </aside>
  );
}

/** Where a shared video should be now (`time` was its position at `at`). */
export const watchPosition = (state: WatchState, now = Date.now()) =>
  state.time + (state.playing ? Math.max(0, now - state.at) / 1000 : 0);

const YOUTUBE = 'https://www.youtube-nocookie.com';
const siteOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return 'another site';
  }
};
/**
 * 0.62.1 (report 1): a YouTube video, driven through the embed's own messages (no script from YouTube in Orbit):
 * it follows the shared state, and your own play / pause / skip is shared with the call.
 */
function YouTubeTogether({ id, state, share }: { id: string; state: WatchState; share: (playing: boolean, time: number) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const following = useRef(true);
  const followTimer = useRef(0);
  // Where the player was last reported, and whether it was moving then (buffering doesn't move).
  const seen = useRef({ time: 0, at: 0, playing: false });
  const latest = useRef({ state, share });
  latest.current = { state, share };
  const command = (func: string, args: unknown[] = []) =>
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), YOUTUBE);
  const follow = () => {
    const { state } = latest.current;
    following.current = true;
    const target = watchPosition(state);
    const now = seen.current.time + (seen.current.playing ? (Date.now() - seen.current.at) / 1000 : 0);
    if (Math.abs(now - target) > 1.5) command('seekTo', [target, true]);
    command(state.playing ? 'playVideo' : 'pauseVideo');
    window.clearTimeout(followTimer.current);
    followTimer.current = window.setTimeout(() => (following.current = false), 1500);
  };
  useEffect(() => {
    const message = (event: MessageEvent) => {
      if (event.origin !== YOUTUBE || event.source !== frame.current?.contentWindow) return;
      let data: { event?: string; info?: { currentTime?: number; playerState?: number } | number } | null;
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : null;
      } catch {
        return;
      }
      if (data?.event === 'onReady') return follow();
      const info = typeof data?.info === 'object' ? data.info : null;
      const playerState = data?.event === 'onStateChange' ? (data.info as number) : info?.playerState;
      const time = info?.currentTime ?? seen.current.time;
      const moving = playerState === undefined ? seen.current.playing : playerState === 1;
      // A jump of more than 2 s that the shared state didn't ask for is someone skipping (not a stall).
      const expected = seen.current.time + (seen.current.playing ? (Date.now() - seen.current.at) / 1000 : 0);
      const skipped =
        info?.currentTime !== undefined && seen.current.at > 0 && playerState !== 3 && Math.abs(time - expected) > 2;
      const changed = (playerState === 1 || playerState === 2) && moving !== latest.current.state.playing;
      const playing = playerState === 2 ? false : playerState === 1 || playerState === 3 ? true : latest.current.state.playing;
      seen.current = { time, at: Date.now(), playing: moving };
      if (!following.current && (changed || skipped)) latest.current.share(playing, time);
    };
    window.addEventListener('message', message);
    return () => {
      window.removeEventListener('message', message);
      window.clearTimeout(followTimer.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(follow, [state]);
  return (
    <iframe
      ref={frame}
      title={state.name}
      src={`${YOUTUBE}/embed/${id}?enablejsapi=1&playsinline=1&rel=0&origin=${encodeURIComponent(window.location.origin)}`}
      allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
      allowFullScreen
      // The page sends no referrer; YouTube's player refuses to start without the page's address.
      referrerPolicy="strict-origin-when-cross-origin"
      sandbox="allow-scripts allow-same-origin allow-presentation"
      // Asks the player to report its state ("listening") once it has loaded.
      onLoad={() =>
        frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), YOUTUBE)
      }
    />
  );
}

// shortcut: positions use each PC's own clock, so PCs whose clocks differ by seconds drift by that much.
export function WatchTogether({ room, users }: { room: Room; users: User[] }) {
  const socket = useLiveSocket();
  const [state, setState] = useState<WatchState | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLElement>(null);
  const [spot, setSpot] = useState<{ left: number; top: number } | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  // Changes made to follow someone else don't get sent back to everyone.
  const following = useRef(false);
  // 0.81.1 (security): a link to a video file on another site loads only once this viewer asks — it used to load (and
  // tell that site everyone's internet address) as soon as anyone in the call picked it.
  const [allowed, setAllowed] = useState<string | null>(null);
  const loadable =
    !!state &&
    (youtubeId(state.url) !== null ||
      state.url.startsWith('/api/attachments/') ||
      state.url === allowed ||
      state.url === ownPick);
  useEffect(() => {
    activeRoom = room;
    let active = true;
    api<WatchState | null>(`/watch/${room.type}/${room.id}`)
      .then((loaded) => active && setState(loaded))
      .catch(() => undefined);
    return () => {
      active = false;
      if (activeRoom?.id === room.id) activeRoom = null;
    };
  }, [room]);
  useEffect(() => {
    if (!socket) return;
    const change = (event: { type: string; id: string; state: WatchState | null }) =>
      event.type === room.type && event.id === room.id && setState(event.state);
    socket.on('watch:state', change);
    return () => {
      socket.off('watch:state', change);
    };
  }, [socket, room.type, room.id]);
  useEffect(() => {
    const element = video.current;
    if (!element || !state) return;
    following.current = true;
    const target = watchPosition(state);
    if (Math.abs(element.currentTime - target) > 1) element.currentTime = target;
    const done = () => window.setTimeout(() => (following.current = false), 400);
    if (state.playing) element.play().catch(() => undefined).finally(done);
    else {
      element.pause();
      done();
    }
  }, [state, loadable]);
  if (!state) return null;
  const send = (playing: boolean, time: number) =>
    void post(`/watch/${room.type}/${room.id}`, { url: state.url, name: state.name, playing, time }).catch(() => undefined);
  const share = (playing: boolean) => {
    const element = video.current;
    if (!element || following.current) return;
    send(playing, element.currentTime);
  };
  const youtube = youtubeId(state.url);
  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const element = box.current;
    if (!element || (event.target as HTMLElement).closest('button') || element.ownerDocument.fullscreenElement) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, left: element.offsetLeft, top: element.offsetTop };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const from = drag.current;
    const element = box.current;
    const area = element?.offsetParent as HTMLElement | null;
    if (!from || !element || !area) return;
    const within = (value: number, room: number) => Math.max(0, Math.min(room, value));
    setSpot({
      left: within(from.left + event.clientX - from.x, area.clientWidth - element.offsetWidth),
      top: within(from.top + event.clientY - from.y, area.clientHeight - element.offsetHeight),
    });
  };
  return (
    <figure ref={box} className="watch-together" style={spot ?? undefined} aria-label={`Watching together: ${state.name}`}>
      {/* 0.63.2 (report 2): drag the bar to move the video anywhere in the call; full screen from its button. */}
      <figcaption
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <Film size={14} aria-hidden="true" />
        <span>
          {state.name} · started by {nameOf(users, state.by)}
        </span>
        <IconButton
          title="Full screen (Esc to leave)"
          onClick={() => {
            const element = box.current;
            if (!element) return;
            const page = element.ownerDocument;
            void (page.fullscreenElement === element ? page.exitFullscreen() : element.requestFullscreen()).catch(
              () => undefined,
            );
          }}
        >
          <Maximize size={14} />
        </IconButton>
        <IconButton
          title="Stop the video for everyone"
          onClick={() => void remove(`/watch/${room.type}/${room.id}`).catch(() => undefined)}
        >
          <X size={14} />
        </IconButton>
      </figcaption>
      {youtube ? (
        <YouTubeTogether key={youtube} id={youtube} state={state} share={send} />
      ) : !loadable ? (
        <button type="button" className="watch-together-load" onClick={() => setAllowed(state.url)}>
          <strong>Load the video from {siteOf(state.url)}</strong>
          <small>That site will see your internet address.</small>
        </button>
      ) : (
        <video
          ref={video}
          src={state.url}
          controls
          playsInline
          onPlay={() => share(true)}
          onPause={() => share(false)}
          onSeeked={() => share(!video.current?.paused)}
        />
      )}
    </figure>
  );
}
