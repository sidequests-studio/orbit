// 0.59 (#13, #25): the soundboard (your own short sounds and the server's) and drawing or pointing on a shared
// screen, with the sharer's permission.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { create } from 'zustand';
import {
  Eraser,
  Hand,
  MousePointer2,
  Music,
  Pencil,
  Plus,
  Trash2,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { SoundItem, User } from '../shared/types';
import { api, post, remove } from './api';
import { useLiveSocket } from './liveSocket';
import {
  readMediaPreferences,
  saveMediaPreferences,
  useMediaPreferences,
  type MediaPreferences,
} from './mediaPreferences';
import { confirmAction, promptText } from './overlays';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';
import { Modal } from './ui/Modal';

type Room = { type: 'channel' | 'conversation'; id: string };
const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const MAX_SOUND_BYTES = 1024 * 1024;
/** 0.60 bugs (#8): a longer file is cut to 4 s, so it may start bigger than a sound can be. */
const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
/** Longer files aren't read at all: shortening means decoding the whole file first. */
const MAX_SOURCE_SECONDS = 5 * 60;

// ── #13 Soundboard ──
type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
/** One loaded copy per sound; every play is a fresh copy of it, so two plays never fight over one player. */
const soundCache = new Map<string, SinkAudio>();
/** 0.60 bugs (#8): every sound stops after this long (longer ones are cut to it when they're added). */
export const SOUND_SECONDS = 4;

/** 0.60 bugs (#8): who is playing a sound in your call right now (their call tile shows it). */
type SoundNow = { name: string; emoji: string; at: number };
export const useSoundboardNow = create<{ playing: Record<string, SoundNow> }>(() => ({ playing: {} }));

/** How loud `from`'s sounds play for you (0 = not at all). */
export function soundVolume(prefs: MediaPreferences, from: string) {
  if (prefs.soundboardMuted || prefs.soundboardMutedUsers.includes(from)) return 0;
  const personal = (prefs.userVolumes[from] ?? 100) / 100;
  return Math.max(0, Math.min(1, (prefs.soundboardVolume / 100) * personal));
}

/** Plays sounds others (and you) play in this call — at your soundboard volume, never from people whose sounds you muted. */
// 0.60 bugs (#8): the volume, the soundboard's mute and muting someone apply to sounds already playing too, and
// every sound stops after 4 seconds.
export function useSoundboardPlayer(me: User, room: Room | null, deafened: boolean) {
  const socket = useLiveSocket();
  const prefs = useMediaPreferences(me.id);
  const deafenedRef = useRef(deafened);
  deafenedRef.current = deafened;
  const playing = useRef(new Set<{ from: string; element: SinkAudio; timer: number }>());
  useEffect(() => {
    for (const entry of playing.current) {
      const volume = deafened ? 0 : soundVolume(prefs, entry.from);
      if (volume) entry.element.volume = volume;
      else {
        window.clearTimeout(entry.timer);
        entry.element.pause();
        playing.current.delete(entry);
      }
    }
  }, [prefs, deafened]);
  useEffect(() => {
    if (!socket || !room) return;
    const now = playing.current;
    const shown = new Map<string, number>();
    const played = (event: {
      type: string;
      id: string;
      soundId: string;
      from: string;
      name?: string;
      emoji?: string;
    }) => {
      if (event.type !== room.type || event.id !== room.id) return;
      // Their tile shows what they played, also when you don't hear it.
      useSoundboardNow.setState((state) => ({
        playing: {
          ...state.playing,
          [event.from]: { name: event.name ?? 'a sound', emoji: event.emoji || '🔊', at: Date.now() },
        },
      }));
      window.clearTimeout(shown.get(event.from));
      shown.set(
        event.from,
        window.setTimeout(() => {
          shown.delete(event.from);
          useSoundboardNow.setState((state) => {
            const rest = { ...state.playing };
            delete rest[event.from];
            return { playing: rest };
          });
        }, SOUND_SECONDS * 1000),
      );
      const prefs = readMediaPreferences(me.id);
      const volume = deafenedRef.current ? 0 : soundVolume(prefs, event.from);
      if (!volume) return;
      let template = soundCache.get(event.soundId);
      if (!template) {
        template = new Audio(`/api/sounds/${event.soundId}`) as SinkAudio;
        template.preload = 'auto';
        soundCache.set(event.soundId, template);
        if (soundCache.size > 40) soundCache.delete(soundCache.keys().next().value!);
      }
      const element = template.cloneNode() as SinkAudio;
      element.volume = volume;
      const entry = {
        from: event.from,
        element,
        timer: window.setTimeout(() => {
          element.pause();
          now.delete(entry);
        }, SOUND_SECONDS * 1000),
      };
      element.onended = () => {
        window.clearTimeout(entry.timer);
        now.delete(entry);
      };
      now.add(entry);
      // Left, deafened or muted while the speaker was being set: it's no longer in the list, so it stays quiet.
      const start = () =>
        now.has(entry) &&
        void element.play().catch(() => {
          window.clearTimeout(entry.timer);
          now.delete(entry);
        });
      if (prefs.speakerId && element.setSinkId) void element.setSinkId(prefs.speakerId).then(start, start);
      else start();
    };
    socket.on('soundboard:played', played);
    return () => {
      socket.off('soundboard:played', played);
      for (const entry of now) {
        window.clearTimeout(entry.timer);
        entry.element.pause();
      }
      now.clear();
      for (const timer of shown.values()) window.clearTimeout(timer);
      useSoundboardNow.setState({ playing: {} });
    };
  }, [socket, room, me.id]);
}

/** 0.60 bugs (#8): the sound someone is playing, on their call tile. */
export function SoundboardBadge({ userId }: { userId: string | null }) {
  const sound = useSoundboardNow((state) => (userId ? state.playing[userId] : undefined));
  if (!sound) return null;
  return (
    <div key={sound.at} className="call-tile-sound" role="status">
      <i aria-hidden="true">{sound.emoji}</i>
      {sound.name}
    </div>
  );
}

/** 16-bit PCM WAV of the given channels (each -1…1, all the same length). */
export function encodeWav(channels: Float32Array[], sampleRate: number) {
  const frames = channels[0]?.length ?? 0;
  const size = frames * channels.length * 2;
  const view = new DataView(new ArrayBuffer(44 + size));
  const text = (offset: number, value: string) =>
    [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels.length * 2, true);
  view.setUint16(32, channels.length * 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, size, true);
  for (let frame = 0; frame < frames; frame++)
    channels.forEach((channel, index) => {
      const sample = Math.max(-1, Math.min(1, channel[frame]!));
      view.setInt16(
        44 + (frame * channels.length + index) * 2,
        sample < 0 ? sample * 0x8000 : sample * 0x7fff,
        true,
      );
    });
  return view.buffer;
}

/** The first `seconds` of a sound file, as a WAV (44.1 kHz, at most two channels: about 700 KB for 4 s). */
async function cropSound(file: File, seconds: number) {
  const decoded = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(await file.arrayBuffer());
  const frames = Math.min(decoded.length, Math.round(seconds * decoded.sampleRate));
  const channels = Array.from({ length: Math.min(2, decoded.numberOfChannels) }, (_, index) =>
    decoded.getChannelData(index).slice(0, frames),
  );
  // A short fade at the cut, so it doesn't end with a click.
  const fade = Math.min(frames, Math.round(decoded.sampleRate * 0.05));
  for (const channel of channels)
    for (let index = 0; index < fade; index++) channel[frames - 1 - index]! *= index / fade;
  return new Blob([encodeWav(channels, decoded.sampleRate)], { type: 'audio/wav' });
}

async function soundFile(file: File) {
  const mime =
    file.type === 'audio/x-wav' || file.type === 'audio/wave'
      ? 'audio/wav'
      : file.type === 'audio/mp3'
        ? 'audio/mpeg'
        : file.type;
  if (!['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/mp4', 'audio/x-m4a'].includes(mime))
    throw new Error('Choose an MP3, OGG, WAV, WebM or M4A sound.');
  // Longer sounds are cut to 4 s (which makes them small), so here only a file too big to read is refused.
  if (file.size > MAX_SOURCE_BYTES) throw new Error('That file is too big (10 MB at most).');
  const url = URL.createObjectURL(file);
  let seconds: number;
  try {
    seconds = await new Promise<number>((resolve, reject) => {
      const probe = new Audio();
      probe.preload = 'metadata';
      probe.onloadedmetadata = () => resolve(probe.duration);
      probe.onerror = () => reject(new Error('Orbit can’t play that file.'));
      probe.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
  // 0.60 bugs (#8): a sound longer than 4 seconds is cut to its first 4 seconds (as a WAV, which also makes a
  // short sound that's too big small enough).
  const known = Number.isFinite(seconds);
  if (known && seconds > MAX_SOURCE_SECONDS)
    throw new Error('Pick a sound under 5 minutes long — Orbit keeps its first 4 seconds.');
  if (!known && file.size > 2 * 1024 * 1024)
    throw new Error('Orbit can’t tell how long that sound is. Try an MP3 or WAV.');
  const cut = !known || seconds > SOUND_SECONDS + 0.05;
  let blob: Blob = file;
  let type = mime === 'audio/x-m4a' ? 'audio/mp4' : mime;
  if (cut || file.size > MAX_SOUND_BYTES) {
    blob = await cropSound(file, SOUND_SECONDS).catch(() => {
      throw new Error('Orbit can’t read that sound to shorten it. Try an MP3 or WAV.');
    });
    type = 'audio/wav';
  }
  if (blob.size > MAX_SOUND_BYTES) throw new Error('A sound can be 1 MB at most.');
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsDataURL(blob);
  });
  return { sound: { mime: type, data }, cropped: cut };
}

/** The soundboard button in the call controls and its window. */
export function SoundboardButton({
  me,
  room,
  serverId,
  canManageServer,
}: {
  me: User;
  room: Room;
  /** The server of a voice channel call (its sounds play there too). */
  serverId: string | null;
  canManageServer: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton title="Soundboard" className="call-control" onClick={() => setOpen(true)}>
        <Music size={19} />
      </IconButton>
      {open && (
        <SoundboardWindow
          me={me}
          room={room}
          serverId={serverId}
          canManageServer={canManageServer}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SoundboardWindow({
  me,
  room,
  serverId,
  canManageServer,
  onClose,
}: {
  me: User;
  room: Room;
  serverId: string | null;
  canManageServer: boolean;
  onClose: () => void;
}) {
  const socket = useLiveSocket();
  const queryClient = useQueryClient();
  const prefs = useMediaPreferences(me.id);
  const key = ['sounds', serverId ?? 'personal'];
  const sounds = useQuery({
    queryKey: key,
    queryFn: () => api<SoundItem[]>(`/sounds${serverId ? `?serverId=${serverId}` : ''}`),
  });
  const input = useRef<HTMLInputElement>(null);
  const [addingTo, setAddingTo] = useState<'user' | 'server'>('user');
  const [busy, setBusy] = useState(false);
  const setSoundboard = (change: Partial<MediaPreferences>) => {
    try {
      saveMediaPreferences(me.id, { ...readMediaPreferences(me.id), ...change });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save that.');
    }
  };
  const mine = (sounds.data ?? []).filter((sound) => sound.owner === 'user');
  const server = (sounds.data ?? []).filter((sound) => sound.owner === 'server');
  function play(sound: SoundItem) {
    if (!socket) return notify('Not connected');
    socket.emit(
      'soundboard:play',
      { type: room.type, id: room.id, soundId: sound.id },
      (answer?: { ok?: boolean; error?: string }) => {
        if (answer && !answer.ok && answer.error) notify(answer.error);
      },
    );
  }
  async function add(file: File) {
    setBusy(true);
    try {
      const { sound, cropped } = await soundFile(file);
      const name = await promptText({
        title: 'Name the sound',
        label: 'Name',
        initial: file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 32),
        maxLength: 32,
        confirmLabel: 'Add',
        note:
          addingTo === 'server'
            ? 'Everyone in this server can play it in its voice channels.'
            : 'Only you can play it, in any call.',
      });
      if (!name?.trim()) return;
      await post('/sounds', {
        serverId: addingTo === 'server' ? serverId : null,
        name: name.trim(),
        emoji: '🔊',
        ...sound,
      });
      void queryClient.invalidateQueries({ queryKey: key });
      notify(`Added “${name.trim()}”${cropped ? ' (cut to its first 4 seconds)' : ''}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not add the sound');
    } finally {
      setBusy(false);
    }
  }
  async function drop(sound: SoundItem) {
    if (!(await confirmAction({ title: `Remove “${sound.name}”?`, confirmLabel: 'Remove', danger: true })))
      return;
    try {
      await remove(`/sounds/${sound.id}`);
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not remove it');
    }
  }
  const grid = (list: SoundItem[], owner: 'user' | 'server') => (
    <div className="soundboard-grid">
      {list.map((sound) => (
        <span key={sound.id} className="soundboard-sound">
          <button type="button" onClick={() => play(sound)} title={`Play ${sound.name}`}>
            <span aria-hidden="true">{sound.emoji || '🔊'}</span>
            {sound.name}
          </button>
          {(owner === 'user' || sound.createdBy === me.id || canManageServer) && (
            <IconButton title={`Remove ${sound.name}`} onClick={() => void drop(sound)}>
              <Trash2 size={12} />
            </IconButton>
          )}
        </span>
      ))}
      <button
        type="button"
        className="soundboard-add"
        disabled={busy}
        onClick={() => {
          setAddingTo(owner);
          input.current?.click();
        }}
      >
        <Plus size={15} /> Add sound
      </button>
    </div>
  );
  return (
    <Modal open onOpenChange={(next) => !next && onClose()} title="Soundboard" className="soundboard-dialog">
      <div className="modal-form">
        <input
          ref={input}
          type="file"
          hidden
          accept="audio/mpeg,audio/ogg,audio/wav,audio/webm,audio/mp4,audio/x-m4a,.mp3,.ogg,.wav,.webm,.m4a"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void add(file);
          }}
        />
        {/* 0.60 bugs (#8): what you hear — a mute button with its icon, then the volume, in one bar. */}
        <div className="soundboard-volume" data-muted={prefs.soundboardMuted || undefined}>
          <IconButton
            title="Mute the soundboard (for you)"
            aria-pressed={prefs.soundboardMuted}
            onClick={() => setSoundboard({ soundboardMuted: !prefs.soundboardMuted })}
          >
            {prefs.soundboardMuted || !prefs.soundboardVolume ? (
              <VolumeX size={18} />
            ) : prefs.soundboardVolume < 50 ? (
              <Volume1 size={18} />
            ) : (
              <Volume2 size={18} />
            )}
          </IconButton>
          <label>
            <span>What you hear</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={prefs.soundboardVolume}
              disabled={prefs.soundboardMuted}
              style={{ '--fill': `${prefs.soundboardVolume}%` } as CSSProperties}
              onChange={(event) => setSoundboard({ soundboardVolume: Number(event.target.value) })}
            />
          </label>
          <output>
            {prefs.soundboardMuted ? 'Muted' : prefs.soundboardVolume ? `${prefs.soundboardVolume}%` : 'Off'}
          </output>
        </div>
        {sounds.isError && (
          <p className="form-error">Could not load sounds (this needs the 0.59 server update).</p>
        )}
        <h4 className="appearance-subhead">Your sounds</h4>
        {grid(mine, 'user')}
        {serverId && (
          <>
            <h4 className="appearance-subhead">This server’s sounds</h4>
            {grid(server, 'server')}
          </>
        )}
        <p className="settings-help">
          Sounds play for {SOUND_SECONDS} seconds at most; longer ones are cut to their first {SOUND_SECONDS}{' '}
          seconds when you add them. Everyone in the call hears them, except people who muted the soundboard
          or your sounds for themselves. Their call tile shows who played what.
        </p>
      </div>
    </Modal>
  );
}

// ── #25 Drawing on a shared screen ──
type Point = [number, number];
type Mark = { tool: 'pen' | 'pointer'; color: string; points: Point[]; from: string; at: number };
const COLORS = ['#ff4d6d', '#ffd166', '#4cc9f0', '#80ed99'];
const PEN_FADE_MS = 6000;
const POINTER_MS = 1500;

/** Draw requests reach the sharer: who asked, to allow or not. */
export function useDrawRequests(room: Room | null) {
  const socket = useLiveSocket();
  const [requests, setRequests] = useState<string[]>([]);
  useEffect(() => {
    if (!socket || !room) return;
    const requested = (event: { type: string; id: string; from: string }) => {
      if (event.type !== room.type || event.id !== room.id) return;
      setRequests((current) => (current.includes(event.from) ? current : [...current, event.from].slice(-5)));
    };
    socket.on('draw:requested', requested);
    return () => {
      socket.off('draw:requested', requested);
    };
  }, [socket, room]);
  const answer = (userId: string, allow: boolean) => {
    socket?.emit('draw:allow', { type: room?.type, id: room?.id, userId, allow });
    setRequests((current) => current.filter((id) => id !== userId));
  };
  return { requests, answer };
}

/** Drawings and pointers over one shared screen (in Orbit, for everyone watching and the sharer's preview). */
export function ScreenDrawLayer({
  room,
  sharerId,
  me,
  users,
  ratio,
}: {
  room: Room;
  sharerId: string;
  me: User;
  users: User[];
  /** The shared picture's width / height (0 = not known yet). */
  ratio: number;
}) {
  const socket = useLiveSocket();
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const marks = useRef(new Map<string, Mark>());
  const frame = useRef(0);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [allowed, setAllowed] = useState<string[]>([]);
  const [mode, setMode] = useState<'off' | 'pen' | 'pointer'>('off');
  const [color, setColor] = useState(COLORS[0]);
  const [asked, setAsked] = useState(false);
  const isSharer = sharerId === me.id;
  const mayDraw = isSharer || allowed.includes(me.id);
  // The tile's size; the picture sits inside it at its own shape (letterboxed).
  useLayoutEffect(() => {
    const tile = host.current?.parentElement;
    if (!tile) return;
    const measure = () => setSize({ w: tile.clientWidth, h: tile.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(tile);
    return () => observer.disconnect();
  }, []);
  const content = (() => {
    if (!ratio || !size.w || !size.h) return { x: 0, y: 0, w: size.w, h: size.h };
    if (size.w / size.h > ratio) {
      const w = size.h * ratio;
      return { x: (size.w - w) / 2, y: 0, w, h: size.h };
    }
    const h = size.w / ratio;
    return { x: 0, y: (size.h - h) / 2, w: size.w, h };
  })();
  const contentRef = useRef(content);
  contentRef.current = content;
  // Only redraws while something is on it (fading strokes, a pointer); otherwise no frames at all.
  const paint = () => {
    frame.current = 0;
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const { w, h } = contentRef.current;
    const scale = window.devicePixelRatio || 1;
    if (element.width !== Math.round(w * scale) || element.height !== Math.round(h * scale)) {
      element.width = Math.round(w * scale);
      element.height = Math.round(h * scale);
    }
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, w, h);
    const now = Date.now();
    for (const [key, mark] of marks.current) {
      const age = now - mark.at;
      const life = mark.tool === 'pen' ? PEN_FADE_MS : POINTER_MS;
      if (age > life) {
        marks.current.delete(key);
        continue;
      }
      const alpha = age < life - 1000 ? 1 : (life - age) / 1000;
      context.globalAlpha = alpha;
      if (mark.tool === 'pointer') {
        const [x, y] = mark.points[mark.points.length - 1];
        context.fillStyle = mark.color;
        context.shadowColor = mark.color;
        context.shadowBlur = 12;
        context.beginPath();
        context.arc(x * w, y * h, 7, 0, Math.PI * 2);
        context.fill();
        context.shadowBlur = 0;
        const name = users.find((user) => user.id === mark.from)?.displayName ?? '';
        if (name) {
          context.font = '600 12px system-ui, sans-serif';
          context.fillStyle = '#fff';
          context.strokeStyle = 'rgba(0,0,0,0.65)';
          context.lineWidth = 3;
          context.strokeText(name, x * w + 11, y * h - 9);
          context.fillText(name, x * w + 11, y * h - 9);
        }
      } else {
        context.strokeStyle = mark.color;
        context.lineWidth = 4;
        context.lineCap = 'round';
        context.lineJoin = 'round';
        context.beginPath();
        mark.points.forEach(([x, y], index) =>
          index ? context.lineTo(x * w, y * h) : context.moveTo(x * w, y * h),
        );
        if (mark.points.length === 1) context.lineTo(mark.points[0][0] * w + 0.1, mark.points[0][1] * h);
        context.stroke();
      }
    }
    context.globalAlpha = 1;
    if (marks.current.size) frame.current = requestAnimationFrame(paint);
  };
  const schedule = () => {
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useEffect(schedule, [size.w, size.h, ratio]); // eslint-disable-line react-hooks/exhaustive-deps
  const addPoints = (key: string, from: string, tool: Mark['tool'], markColor: string, points: Point[]) => {
    const existing = marks.current.get(key);
    if (existing && tool === 'pen') {
      existing.points.push(...points);
      existing.at = Date.now();
      if (existing.points.length > 4000) existing.points.splice(0, existing.points.length - 4000);
    } else marks.current.set(key, { tool, color: markColor, points: [...points], from, at: Date.now() });
    schedule();
  };
  useEffect(() => {
    if (!socket) return;
    const same = (event: { type: string; id: string; sharerId: string }) =>
      event.type === room.type && event.id === room.id && event.sharerId === sharerId;
    const onPoints = (event: {
      type: string;
      id: string;
      sharerId: string;
      stroke: string;
      tool: 'pen' | 'pointer';
      color: string;
      points: Point[];
      from: string;
    }) => {
      if (!same(event)) return;
      addPoints(`${event.from}:${event.stroke}`, event.from, event.tool, event.color, event.points);
    };
    const onClear = (event: { type: string; id: string; sharerId: string }) => {
      if (!same(event)) return;
      marks.current.clear();
      schedule();
    };
    const onState = (event: { type: string; id: string; sharerId: string; allowed: string[] }) => {
      if (!same(event)) return;
      setAllowed(event.allowed);
      // "Not now" (or any answer that leaves you out) lets you ask again.
      if (!event.allowed.includes(me.id)) setAsked(false);
    };
    socket.on('draw:points', onPoints);
    socket.on('draw:clear', onClear);
    socket.on('draw:state', onState);
    socket.emit('draw:state', { type: room.type, id: room.id, sharerId });
    return () => {
      socket.off('draw:points', onPoints);
      socket.off('draw:clear', onClear);
      socket.off('draw:state', onState);
    };
    // Handlers read the latest refs; the listeners only change with the room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket, room.type, room.id, sharerId]);
  useEffect(() => {
    if (!mayDraw) setMode('off');
    if (allowed.includes(me.id)) setAsked(false);
  }, [mayDraw, allowed, me.id]);
  // Your own drawing: points go out in small batches, a few times a second.
  const stroke = useRef<{ id: string; pending: Point[]; timer: number } | null>(null);
  useEffect(
    () => () => {
      if (stroke.current) window.clearInterval(stroke.current.timer);
    },
    [],
  );
  const send = (points: Point[], strokeId: string, tool: 'pen' | 'pointer') =>
    socket?.emit('draw:points', {
      type: room.type,
      id: room.id,
      sharerId,
      stroke: strokeId,
      tool,
      color,
      points,
    });
  const flush = () => {
    const current = stroke.current;
    if (!current?.pending.length) return;
    for (let start = 0; start < current.pending.length; start += 64)
      send(current.pending.slice(start, start + 64), current.id, 'pen');
    current.pending = [];
  };
  const pointAt = (event: { clientX: number; clientY: number }): Point | null => {
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return null;
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    return x < 0 || x > 1 || y < 0 || y > 1
      ? null
      : [Math.round(x * 10_000) / 10_000, Math.round(y * 10_000) / 10_000];
  };
  const lastPointer = useRef(0);
  const pointerStroke = useRef(`p${Math.random().toString(36).slice(2, 10)}`);
  const drawing = mode !== 'off';
  return (
    <div
      ref={host}
      className="screen-draw"
      data-drawing={drawing || undefined}
      onClick={(event) => drawing && event.stopPropagation()}
      onDoubleClick={(event) => drawing && event.stopPropagation()}
    >
      <canvas
        ref={canvas}
        className="screen-draw-canvas"
        style={{ left: content.x, top: content.y, width: content.w, height: content.h }}
        onPointerDown={(event) => {
          if (mode !== 'pen') return;
          const point = pointAt(event);
          if (!point) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const id = `s${Math.random().toString(36).slice(2, 12)}`;
          stroke.current = { id, pending: [point], timer: window.setInterval(flush, 80) };
          addPoints(`${me.id}:${id}`, me.id, 'pen', color, [point]);
        }}
        onPointerMove={(event) => {
          const point = pointAt(event);
          if (!point) return;
          if (mode === 'pen' && stroke.current) {
            stroke.current.pending.push(point);
            addPoints(`${me.id}:${stroke.current.id}`, me.id, 'pen', color, [point]);
          } else if (mode === 'pointer') {
            const now = Date.now();
            if (now - lastPointer.current < 33) return;
            lastPointer.current = now;
            send([point], pointerStroke.current, 'pointer');
            addPoints(`${me.id}:${pointerStroke.current}`, me.id, 'pointer', color, [point]);
          }
        }}
        onPointerUp={() => {
          if (!stroke.current) return;
          flush();
          window.clearInterval(stroke.current.timer);
          stroke.current = null;
        }}
        onPointerCancel={() => {
          if (!stroke.current) return;
          window.clearInterval(stroke.current.timer);
          stroke.current = null;
        }}
      />
      <div
        className="screen-draw-tools"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {mayDraw ? (
          <>
            <IconButton
              title={mode === 'pen' ? 'Stop drawing' : 'Draw on the screen'}
              className={mode === 'pen' ? 'active' : ''}
              onClick={() => setMode(mode === 'pen' ? 'off' : 'pen')}
            >
              <Pencil size={14} />
            </IconButton>
            <IconButton
              title={mode === 'pointer' ? 'Stop pointing' : 'Point (a dot with your name)'}
              className={mode === 'pointer' ? 'active' : ''}
              onClick={() => setMode(mode === 'pointer' ? 'off' : 'pointer')}
            >
              <MousePointer2 size={14} />
            </IconButton>
            {drawing &&
              COLORS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="screen-draw-color"
                  aria-label={`Colour ${value}`}
                  aria-pressed={color === value}
                  style={{ background: value }}
                  onClick={() => setColor(value)}
                />
              ))}
            <IconButton
              title="Clear the drawings"
              onClick={() => {
                socket?.emit('draw:clear', { type: room.type, id: room.id, sharerId });
                marks.current.clear();
                schedule();
              }}
            >
              <Eraser size={14} />
            </IconButton>
            {isSharer && allowed.length > 0 && (
              <span className="screen-draw-people" title="People who may draw on your screen">
                {allowed.map((userId) => (
                  <button
                    key={userId}
                    type="button"
                    title="Stop them drawing"
                    onClick={() =>
                      socket?.emit('draw:allow', { type: room.type, id: room.id, userId, allow: false })
                    }
                  >
                    {users.find((user) => user.id === userId)?.displayName ?? 'Someone'} <X size={11} />
                  </button>
                ))}
              </span>
            )}
          </>
        ) : (
          <Button
            className="screen-draw-ask"
            disabled={asked}
            onClick={() => {
              socket?.emit('draw:request', { type: room.type, id: room.id, sharerId });
              setAsked(true);
              notify('Asked to draw — they’ll see your request.');
            }}
          >
            <Hand size={13} /> {asked ? 'Asked…' : 'Ask to draw'}
          </Button>
        )}
      </div>
    </div>
  );
}
