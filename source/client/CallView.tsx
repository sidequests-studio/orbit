// The call interface: CallRuntime (hidden audio, sounds, recording; mounted for the whole
// call), CallView (tiles and controls, docked above a DM or filling a voice channel) and
// VoiceConnectedPanel (the compact status in the sidebar).
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { Socket } from 'socket.io-client';
import { create } from 'zustand';
import {
  Activity,
  CircleDot,
  Ear,
  Eye,
  EyeOff,
  Hand,
  HeadphoneOff,
  Headphones,
  Maximize,
  Mic,
  MicOff,
  Minimize,
  MonitorOff,
  MonitorUp,
  MoreHorizontal,
  Pencil,
  PhoneCall,
  PhoneOff,
  Pin,
  PinOff,
  Settings,
  Square,
  UserRound,
  Video,
  VideoOff,
  Volume2,
  Film,
  ExternalLink,
  MessageSquare,
  Scissors,
  Download,
  Send,
  Lock,
} from 'lucide-react';
import type { User, VoiceMemberState } from '../shared/types';
import { focusBoxes, gridBoxes, TILE_ASPECT, type Box } from './callLayout';
import { LOCAL_PARTICIPANT_KEY, type CallParticipant } from './callTypes';
import { playCallSound } from './callSounds';
import { CallStatsPanel } from './CallStatsPanel';
import {
  readMediaPreferences,
  saveMediaPreferences,
  SCREEN_PRESETS,
  useMediaOutput,
  useMediaPreferences,
  type ScreenPreset,
} from './mediaPreferences';
import { openContextMenu, openMenuAt, openMenuAtPointer, openProfile, useOverlays, type MenuItem } from './overlays';
import { toggleScreenShare } from './ScreenPicker';
import {
  ScreenDrawLayer,
  SoundboardBadge,
  SoundboardButton,
  useDrawRequests,
  useSoundboardPlayer,
} from './CallExtras';
import { useUI } from './store';
import { Avatar, initials } from './ui/Avatar';
import { IconButton } from './ui/IconButton';
import { Modal } from './ui/Modal';
import type { RecordingOutput } from './recordingOutput';
import { TOUCH_ONLY } from './desktop';
import { useCallRecording } from './useCallRecording';
import type { HybridCall } from './useHybridCall';
import { useVoiceMenus } from './voiceMenus';
import { appSharesScreen, useAppAudio } from './androidApp';

/** 0.71.3: takes the file chosen for a recording out of its ref — to record into, or (drop) to let it go. */
function takePicked(ref: { current: RecordingOutput | null }, drop = false) {
  const picked = ref.current;
  ref.current = null;
  if (drop) void picked?.abort().catch(() => null);
  return picked ?? undefined;
}

// 0.71: a phone's call screen picks where the call plays (speaker, earpiece, headphones); phones can't share a screen.
const TOUCH_SCREEN = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
// 0.74.1 (feedback: "i can only see the options for screen share"): a phone's browser can't share a screen; 0.75.0:
// Orbit's Android app can (it captures the screen itself — client/androidApp.ts).
const canShareScreen = () =>
  appSharesScreen() ||
  (!TOUCH_ONLY &&
    (!!window.nexusDesktop?.screenShare || typeof navigator.mediaDevices?.getDisplayMedia === 'function'));
import { useWatching } from './watching';
import { askForVideoLink, CallChat, WatchTogether } from './CallTogether';
import { clipOf, useClipRecorders } from './clips';
import { saveClip, sendClip } from './clipActions';
import { onThisDevice } from './device';

// ───────────────────────── Shared helpers ─────────────────────────

type CallRoom = { type: 'channel' | 'conversation'; id: string };
/** 0.59 (#25): what the drawing layer on a shared screen needs (one context, so tiles stay memoised). */
const DrawContext = createContext<{ room: CallRoom; me: User; users: User[] } | null>(null);
function TileDrawing({ sharerId, ratio }: { sharerId: string; ratio: number }) {
  const context = useContext(DrawContext);
  return context ? (
    <ScreenDrawLayer room={context.room} sharerId={sharerId} me={context.me} users={context.users} ratio={ratio} />
  ) : null;
}
type TileModel = {
  /** Stable for the participant's whole stay: `${key}:media` or `${key}:screen`. */
  id: string;
  kind: 'media' | 'screen';
  participant: CallParticipant;
  user: User;
  /** False for a mesh peer we cannot name yet. */
  known: boolean;
  label: string;
  stream: MediaStream | null;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
};

const SFU_IDENTITY_PREFIX = 'nexus-user-';
const placeholderUser = (id: string): User => ({
  id,
  username: '',
  displayName: 'Participant',
  bio: '',
  avatarUrl: null,
  bannerUrl: null,
  status: 'online',
  activityText: '',
  activityExpiresAt: null,
  createdAt: 0,
});

function useUserIndex(users: User[]) {
  return useMemo(() => new Map(users.map((user) => [user.id, user])), [users]);
}

function resolveUser(participant: CallParticipant, me: User, index: Map<string, User>) {
  if (participant.local) return { user: me, known: true };
  const found =
    (participant.userId && index.get(participant.userId)) ||
    (participant.key.startsWith(SFU_IDENTITY_PREFIX)
      ? index.get(participant.key.slice(SFU_IDENTITY_PREFIX.length))
      : undefined);
  return found
    ? { user: found, known: true }
    : { user: placeholderUser(participant.userId || participant.key), known: false };
}

/** You first, then everyone else. Synthesizes your own entry if the transport has none yet. */
function participantsOf(call: HybridCall, me: User): CallParticipant[] {
  const list: CallParticipant[] = Array.isArray(call.participants) ? call.participants : [];
  if (list.some((participant) => participant.local)) return list;
  return [
    {
      key: LOCAL_PARTICIPANT_KEY,
      userId: me.id,
      local: true,
      muted: call.muted,
      deafened: call.deafened,
      cameraOn: call.cameraOn,
      screenSharing: call.screenSharing,
      media: call.local,
      screen: call.screen,
    },
    ...list,
  ];
}

/** Changes whenever tracks are added to or removed from a (stable) stream. */
function trackSignature(stream: MediaStream | null) {
  if (!stream) return '';
  try {
    return stream
      .getTracks()
      .map((track) => `${track.kind}:${track.id}`)
      .join(',');
  } catch {
    return '';
  }
}
const liveTracks = (stream: MediaStream | null) =>
  stream?.getTracks().filter((track) => track.readyState === 'live') ?? [];
const hasLiveVideo = (stream: MediaStream | null) =>
  !!stream?.getVideoTracks().some((track) => track.readyState === 'live');
const isRealStream = (stream: MediaStream | null): stream is MediaStream =>
  !!stream && typeof MediaStream !== 'undefined' && stream instanceof MediaStream;

/** Restart playback if a media element stalled (e.g. after its stream gained a track). */
function kick(element: HTMLMediaElement | null) {
  if (!element || !element.paused || !isRealStream(element.srcObject as MediaStream | null)) return;
  try {
    const playing = element.play();
    if (playing && typeof playing.catch === 'function') playing.catch(() => {});
  } catch {
    // Autoplay can be refused; the element retries on the next change.
  }
}

const formatElapsed = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** 'Ctrl+Shift+KeyM' → 'Ctrl+Shift+M'. */
function formatShortcut(value: string) {
  if (!value) return '';
  return value
    .split('+')
    .map((part) => part.replace(/^Key(?=[A-Z]$)/, '').replace(/^Digit(?=\d$)/, ''))
    .join('+');
}

// ───────────────────────── Runtime store ─────────────────────────

type RecordingView = {
  phase: 'idle' | 'starting' | 'recording' | 'stopping';
  /** Waiting for everyone else in the call to allow recording. */
  asking: boolean;
  /** Recording needs the host's consent support (session 5). */
  consentAvailable: boolean;
  elapsed: number;
  bytes: number;
  error: string;
  saved: { name: string; previousBackup?: string; reveal?: () => Promise<void> } | null;
  supported: boolean;
  canStart: boolean;
  notices: { userId: string; recordingId: string }[];
  noticesError: boolean;
  start: () => void;
  stop: () => void;
  retryNotices: () => void;
};
/** Published by CallRuntime, read by CallView (which mounts and unmounts as you navigate). */
export const useCallRuntimeStore = create<{ recording: RecordingView | null; outputError: string }>(() => ({
  recording: null,
  outputError: '',
}));

// ───────────────────────── Volume boost (above 100%) ─────────────────────────

type SinkContext = AudioContext & { setSinkId?: (sinkId: string) => Promise<void> };
let boostContext: { context: SinkContext; users: number; sinkId: string } | null = null;

/** Above 100% needs Web Audio, which must be routable to the chosen speakers. */
function boostSupported(speakerId: string) {
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') return false;
  return !speakerId || typeof (window.AudioContext.prototype as SinkContext).setSinkId === 'function';
}

function acquireBoostContext(speakerId: string) {
  if (!boostSupported(speakerId)) return null;
  if (!boostContext || boostContext.context.state === 'closed') {
    try {
      boostContext = { context: new window.AudioContext() as SinkContext, users: 0, sinkId: '' };
    } catch {
      return null;
    }
  }
  const shared = boostContext;
  shared.users++;
  if (shared.sinkId !== speakerId && typeof shared.context.setSinkId === 'function') {
    shared.sinkId = speakerId;
    void shared.context.setSinkId(speakerId).catch(() => shared.context.setSinkId?.('').catch(() => {}));
  }
  void shared.context.resume().catch(() => {});
  let released = false;
  return {
    context: shared.context,
    release() {
      if (released) return;
      released = true;
      shared.users--;
      if (shared.users <= 0 && boostContext === shared) {
        boostContext = null;
        void shared.context.close().catch(() => {});
      }
    },
  };
}

function useVolumeBoost(
  stream: MediaStream | null,
  signature: string,
  enabled: boolean,
  gain: number,
  speakerId: string,
  level = false,
) {
  const node = useRef<GainNode | null>(null);
  const levelerNode = useRef<DynamicsCompressorNode | null>(null);
  const gainRef = useRef(gain);
  gainRef.current = gain;
  useEffect(() => {
    if (!enabled || !isRealStream(stream)) return;
    const tracks = stream.getAudioTracks().filter((track) => track.readyState === 'live');
    if (!tracks.length) return;
    const handle = acquireBoostContext(speakerId);
    if (!handle) return;
    let sources: MediaStreamAudioSourceNode[] = [];
    let amplifier: GainNode | null = null;
    try {
      amplifier = handle.context.createGain();
      amplifier.gain.value = gainRef.current * (level ? LEVEL_MAKEUP : 1);
      amplifier.connect(handle.context.destination);
      // 0.62 (#20): a speech compressor before the volume, then the quiet parts brought back up.
      const leveler = level ? voiceLeveler(handle.context) : null;
      leveler?.connect(amplifier);
      levelerNode.current = leveler;
      const output = leveler ?? amplifier;
      sources = tracks.map((track) => {
        const source = handle.context.createMediaStreamSource(new MediaStream([track]));
        source.connect(output);
        return source;
      });
      node.current = amplifier;
    } catch {
      // Falls back to silence on this path; the element volume path is chosen next render.
    }
    return () => {
      for (const source of sources) source.disconnect();
      levelerNode.current?.disconnect();
      levelerNode.current = null;
      amplifier?.disconnect();
      node.current = null;
      handle.release();
    };
  }, [enabled, stream, signature, speakerId, level]);
  useEffect(() => {
    if (node.current) node.current.gain.value = gain * (level ? LEVEL_MAKEUP : 1);
  }, [gain, level]);
}
/** How much the levelled voice is raised after compressing (about +6 dB). */
const LEVEL_MAKEUP = 2;
function voiceLeveler(context: BaseAudioContext) {
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -42;
  compressor.knee.value = 12;
  compressor.ratio.value = 5;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.3;
  return compressor;
}

// ───────────────────────── CallRuntime ─────────────────────────

function RemoteAudio({
  id,
  stream,
  deafened,
  speakerId,
  volume,
  level = false,
  onError,
}: {
  id: string;
  stream: MediaStream;
  deafened: boolean;
  speakerId: string;
  /** 0.62 (#20): even out this voice. */
  level?: boolean;
  /** Effective volume in percent: output volume × this person's volume, 0-200. */
  volume: number;
  onError: (id: string, error: string) => void;
}) {
  const element = useRef<HTMLAudioElement>(null);
  const signature = trackSignature(stream);
  // 0% (or "Mute for me") mutes the element outright instead of relying on a zero volume.
  const silent = volume <= 0;
  const boost = !silent && (volume > 100 || level) && boostSupported(speakerId);
  // While boosting, Web Audio plays the sound and the element stays attached but muted
  // (Chromium only delivers remote WebRTC audio to Web Audio while an element plays it).
  const error = useMediaOutput(element, speakerId, boost ? 100 : Math.min(100, volume));
  useVolumeBoost(stream, signature, boost && !deafened, volume / 100, speakerId, level);
  useEffect(() => {
    const target = element.current;
    if (target && target.srcObject !== stream) target.srcObject = stream;
    kick(target);
  }, [stream, signature]);
  useEffect(() => {
    onError(id, error);
  }, [id, error, onError]);
  useEffect(() => () => onError(id, ''), [id, onError]);
  return <audio ref={element} autoPlay muted={deafened || boost || silent} data-call-audio={id} />;
}

/**
 * Everything that must live for the whole call, whichever screen is open: remote audio,
 * join/leave sounds and recording. Rendered by Workspace while `call.room` is set.
 */
export function CallRuntime({
  call,
  socket,
  me,
  users,
  recordingConsent = false,
}: {
  call: HybridCall;
  socket: Socket | null;
  me: User;
  users: User[];
  /** The host asks everyone in the call before anyone records. */
  recordingConsent?: boolean;
}) {
  const preferences = useMediaPreferences(me.id);
  // 0.59 (#13): sounds played in this call.
  useSoundboardPlayer(me, call.room, call.deafened);
  const watchingUserId = useWatching((state) => state.userId);
  const index = useUserIndex(users);
  const participants = participantsOf(call, me);
  // The component is keyed by room, so the first room is the call's scope for its whole life.
  const [scope] = useState<CallRoom>(() => call.room ?? { type: 'conversation', id: '' });

  // Recording: every stream with tracks, labelled like the tiles.
  const sources = participants.flatMap((participant) => {
    const name = participant.local
      ? `${me.displayName} (you)`
      : resolveUser(participant, me, index).user.displayName;
    const media = participant.media ?? (participant.local ? call.local : null);
    const screen = participant.screen ?? (participant.local ? call.screen : null);
    return [
      liveTracks(media).length > 0 && {
        key: participant.local ? 'local' : `${participant.key}:media`,
        label: name,
        stream: media,
        local: participant.local,
        screen: false,
      },
      liveTracks(screen).length > 0 && {
        key: participant.local ? 'local-screen' : `${participant.key}:screen`,
        label: participant.local ? 'Your shared screen' : `${name} screen`,
        stream: screen,
        local: participant.local,
        screen: true,
      },
    ].filter((source) => !!source);
  });
  const recording = useCallRecording(
    scope,
    me.id,
    socket,
    {
      muted: call.muted,
      deafened: call.deafened,
      outputVolume: preferences.outputVolume,
      sources,
    },
    call.screenPreset ?? preferences.screenPreset,
  );
  const recordingRef = useRef(recording);
  recordingRef.current = recording;
  // Recording starts only after everyone else in the call said yes (asked through the host).
  const [asking, setAsking] = useState<string | null>(null);
  const askingRef = useRef(asking);
  askingRef.current = asking;
  // 0.71.3 (the browser check-up): a browser opens its save dialog only straight after a click, and the others answer
  // later — so in a browser the file is chosen first, then everyone's asked.
  const pickedRef = useRef<RecordingOutput | null>(null);
  const choosingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const usersRef = useRef(users);
  usersRef.current = users;
  const say = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
  useEffect(() => {
    if (!socket) return;
    const decided = (event: { requestId: string; approved: boolean; declinedBy?: string }) => {
      if (askingRef.current !== event.requestId) return;
      setAsking(null);
      if (event.approved) {
        void recordingRef.current.start(takePicked(pickedRef));
        return;
      }
      takePicked(pickedRef, true);
      const name = event.declinedBy
        ? (usersRef.current.find((user) => user.id === event.declinedBy)?.displayName ?? 'Someone')
        : null;
      say(
        name
          ? `${name} said no to recording.`
          : 'Not everyone answered within a minute, so recording did not start. Everyone needs a recent Orbit to be asked — check that they have updated.',
      );
    };
    socket.on('recording:decision', decided);
    return () => {
      socket.off('recording:decision', decided);
    };
  }, [socket]);
  useEffect(
    () => () => {
      if (askingRef.current) socket?.emit('recording:cancel', { requestId: askingRef.current });
      takePicked(pickedRef, true);
    },
    [socket],
  );
  const start = useCallback(() => {
    if (askingRef.current) {
      socket?.emit('recording:cancel', { requestId: askingRef.current });
      setAsking(null);
      takePicked(pickedRef, true);
      return;
    }
    if (!recordingConsent || !socket) {
      say(
        'Recording needs everyone in the call to agree, and your online server needs the latest update for that.',
      );
      return;
    }
    const ask = () =>
      socket
        .timeout(8000)
        .emit(
          'recording:request',
          // 0.58 (session 2 #14): only type and id. The call's room also says whether it has video, and the server
          // (strict about what it's sent) answered every request with "Invalid request".
          { type: scope.type, id: scope.id },
          (
            error: Error | null,
            result?: { ok: boolean; approved?: boolean; requestId?: string; error?: string },
          ) => {
            if (error || !result?.ok) {
              takePicked(pickedRef, true);
              say(result?.error ?? 'Could not ask the others to record.');
              return;
            }
            if (result.approved) {
              void recordingRef.current.start(takePicked(pickedRef));
              return;
            }
            if (result.requestId) {
              setAsking(result.requestId);
              say('Asking everyone in the call to allow recording…');
            } else takePicked(pickedRef, true);
          },
        );
    if (window.nexusDesktop?.recordings) {
      ask();
      return;
    }
    // One save dialog at a time.
    if (choosingRef.current) return;
    choosingRef.current = true;
    recordingRef.current.choose().then(
      (picked) => {
        choosingRef.current = false;
        if (!picked) return;
        if (!mountedRef.current) {
          void picked.abort().catch(() => null);
          return;
        }
        takePicked(pickedRef, true);
        pickedRef.current = picked;
        ask();
      },
      (cause: unknown) => {
        choosingRef.current = false;
        say(cause instanceof Error ? cause.message : 'Could not choose where to save the recording.');
      },
    );
  }, [socket, scope, recordingConsent]);
  const stop = useCallback(() => void recordingRef.current.stop(), []);
  const retryNotices = useCallback(() => void recordingRef.current.notices.refetch(), []);
  const canStart =
    recording.phase === 'idle' &&
    recording.supported &&
    !recording.notices.isError &&
    !call.reconnecting &&
    !!socket?.connected;
  const notices = recording.notices.data;
  const noticesError = recording.notices.isError;
  useEffect(() => {
    useCallRuntimeStore.setState({
      recording: {
        phase: recording.phase,
        asking: !!asking,
        consentAvailable: recordingConsent,
        elapsed: recording.elapsed,
        bytes: recording.bytes,
        error: recording.error,
        saved: recording.saved,
        supported: recording.supported,
        canStart,
        notices: notices ?? [],
        noticesError,
        start,
        stop,
        retryNotices,
      },
    });
  }, [
    recording.phase,
    recording.elapsed,
    recording.bytes,
    recording.error,
    recording.saved,
    recording.supported,
    asking,
    recordingConsent,
    canStart,
    notices,
    noticesError,
    start,
    stop,
    retryNotices,
  ]);
  useEffect(() => () => useCallRuntimeStore.setState({ recording: null, outputError: '' }), []);

  // Speaker errors from the hidden players; the first one is shown in the call view.
  const outputErrors = useRef(new Map<string, string>());
  const reportOutputError = useCallback((id: string, error: string) => {
    if (error) outputErrors.current.set(id, error);
    else outputErrors.current.delete(id);
    const first = outputErrors.current.values().next().value ?? '';
    if (useCallRuntimeStore.getState().outputError !== first)
      useCallRuntimeStore.setState({ outputError: first });
  }, []);

  // Join/leave sounds for other people. Quiet right after you join or reconnect, because the
  // transports report everyone already present as new at that moment.
  const quietUntil = useRef(performance.now() + 1500);
  const wasReconnecting = useRef(call.reconnecting);
  useEffect(() => {
    if (wasReconnecting.current && !call.reconnecting) quietUntil.current = performance.now() + 1500;
    wasReconnecting.current = call.reconnecting;
  }, [call.reconnecting]);
  const remote = participants.filter((participant) => !participant.local);
  const presence = remote.map((participant) => `${participant.key}|${participant.userId}`).join(',');
  const soundState = useRef({ preferences, deafened: call.deafened, reconnecting: call.reconnecting });
  soundState.current = { preferences, deafened: call.deafened, reconnecting: call.reconnecting };
  const previousPresence = useRef<{ key: string; userId: string }[] | null>(null);
  useEffect(() => {
    const current = presence
      ? presence.split(',').map((entry) => {
          const [key, userId = ''] = entry.split('|');
          return { key, userId };
        })
      : [];
    const before = previousPresence.current;
    previousPresence.current = current;
    const state = soundState.current;
    if (!before || state.reconnecting || performance.now() < quietUntil.current) return;
    // A person counts as the same while either their transport key or their user id matches.
    const present = (list: { key: string; userId: string }[], person: { key: string; userId: string }) =>
      list.some((other) => other.key === person.key || (!!person.userId && other.userId === person.userId));
    const joined = current.some((person) => !present(before, person));
    const left = before.some((person) => !present(current, person));
    if (!state.preferences.callSounds || state.deafened || (!joined && !left)) return;
    playCallSound(joined ? 'join' : 'leave', {
      speakerId: state.preferences.speakerId,
      volume: state.preferences.outputVolume,
    });
  }, [presence]);

  // 0.50: a sound when anyone (you too) starts or stops sharing their screen.
  const sharing = participants
    .filter((participant) => (participant.local ? call.screenSharing : participant.screenSharing))
    .map((participant) => participant.key)
    .sort()
    .join(',');
  const previousSharing = useRef<string | null>(null);
  useEffect(() => {
    const before = previousSharing.current;
    previousSharing.current = sharing;
    if (before === null) return;
    const now = new Set(sharing ? sharing.split(',') : []);
    const was = new Set(before ? before.split(',') : []);
    const started = [...now].some((key) => !was.has(key));
    const stopped = [...was].some((key) => !now.has(key));
    const state = soundState.current;
    if (!state.preferences.callSounds || state.deafened || state.reconnecting || (!started && !stopped))
      return;
    playCallSound(started ? 'share-start' : 'share-stop', {
      speakerId: state.preferences.speakerId,
      volume: state.preferences.outputVolume,
    });
  }, [sharing]);

  return (
    <div className="call-audio" hidden aria-hidden="true">
      {remote.flatMap((participant) => {
        const userVolume = participant.userId
          ? preferences.mutedUsers.includes(participant.userId)
            ? 0
            : (preferences.userVolumes[participant.userId] ?? 100)
          : 100;
        const volume = (preferences.outputVolume * userVolume) / 100;
        // Session-1 fix (#26): a share's sound only plays while you watch that share (Watch screen).
        const shareVolume = participant.userId && participant.userId === watchingUserId ? volume : 0;
        return (
          [
            ['media', participant.media],
            ['screen', participant.screen],
          ] as const
        ).map(
          ([kind, stream]) =>
            stream && (
              <RemoteAudio
                key={`${participant.key}:${kind}`}
                id={`${participant.key}:${kind}`}
                stream={stream}
                deafened={call.deafened}
                speakerId={preferences.speakerId}
                volume={kind === 'screen' ? shareVolume : volume}
                level={kind !== 'screen' && preferences.levelVoices}
                onError={reportOutputError}
              />
            ),
        );
      })}
    </div>
  );
}

// ───────────────────────── Tiles ─────────────────────────

/** True while the stream has a live video track that is delivering frames. */
function useLiveVideo(stream: MediaStream | null, signature: string) {
  const [live, setLive] = useState(false);
  useEffect(() => {
    const check = () =>
      setLive(!!stream?.getVideoTracks().some((track) => track.readyState === 'live' && !track.muted));
    check();
    if (!stream) return;
    const tracks = stream.getVideoTracks();
    for (const track of tracks) {
      track.addEventListener?.('mute', check);
      track.addEventListener?.('unmute', check);
      track.addEventListener?.('ended', check);
    }
    stream.addEventListener?.('addtrack', check);
    stream.addEventListener?.('removetrack', check);
    return () => {
      for (const track of tracks) {
        track.removeEventListener?.('mute', check);
        track.removeEventListener?.('unmute', check);
        track.removeEventListener?.('ended', check);
      }
      stream.removeEventListener?.('addtrack', check);
      stream.removeEventListener?.('removetrack', check);
    };
  }, [stream, signature]);
  return live;
}

type TileActions = {
  /** A single click: focus the tile (or switch the spotlight to it). */
  click: (id: string) => void;
  /** The pin button: focus or stop focusing, also in fullscreen. */
  focus: (id: string) => void;
  fullscreen: (id: string) => void;
  menu: (tile: TileModel) => MenuItem[];
  /** The picture's real shape, so the spotlight can match it without black bars. */
  aspect: (id: string, ratio: number) => void;
  /** "Watch screen" on someone else's blurred share. */
  watch: (tile: TileModel) => void;
};

/** The person sharing a screen tile (LiveKit participants only carry their user in the identity). */
/** Session-1 fix (#4): someone being rung shows like anyone in the call (their picture in a tile), with the
 *  ringing animation inside the tile instead of a pill floating over the others. */
function RingingTile({ user, box }: { user: User; box?: { x: number; y: number; w: number; h: number } }) {
  const shape = user.avatarShape && user.avatarShape !== 'rounded' ? user.avatarShape : undefined;
  return (
    <div
      className="video-tile call-tile call-tile-ringing"
      role="status"
      aria-label={`Ringing ${user.displayName}`}
      data-kind="media"
      data-video={false}
      style={box ? { width: box.w, height: box.h, translate: `${box.x}px ${box.y}px` } : undefined}
    >
      <span className="call-tile-name">
        <PhoneCall size={13} aria-hidden="true" />
        {user.displayName}
      </span>
      <div className="call-tile-placeholder" aria-hidden="true">
        {user.avatarUrl && <img className="call-tile-backdrop" src={user.avatarUrl} alt="" />}
        <div className="call-tile-avatar-ring" data-shape={shape}>
          <span className="avatar avatar-xl call-tile-avatar" data-initials={initials(user.displayName)} data-shape={shape}>
            {user.avatarUrl && <img src={user.avatarUrl} alt="" draggable={false} />}
          </span>
        </div>
        <span className="call-tile-ringing-state">Ringing…</span>
      </div>
    </div>
  );
}

function shareOwnerId(tile: TileModel) {
  return tile.participant.userId ?? (tile.known ? tile.user.id : null);
}

/** Double-clicks must not also count as two single clicks (that made the layout jump). */
const CLICK_DELAY_MS = 220;

/**
 * 0.53 (#15): who is watching your screen — their pictures at the bottom right of your share, "+N" when
 * there are many; click for the full list.
 */
const MAX_WATCHER_FACES = 4;
function ShareWatchers({ watchers }: { watchers: User[] }) {
  const button = useRef<HTMLButtonElement>(null);
  const shown = watchers.length > MAX_WATCHER_FACES ? watchers.slice(0, MAX_WATCHER_FACES - 1) : watchers;
  const more = watchers.length - shown.length;
  const list = (): MenuItem[] => [
    {
      type: 'label',
      label: watchers.length ? `Watching your screen · ${watchers.length}` : 'Nobody is watching yet',
    },
    ...watchers.map((user): MenuItem => ({
      label: user.displayName,
      icon: <Avatar user={user} size="small" />,
      onSelect: () => openProfile(user),
    })),
  ];
  return (
    <button
      ref={button}
      type="button"
      className="call-tile-watchers"
      data-count={watchers.length}
      aria-label={
        watchers.length
          ? `${watchers.length} watching: ${watchers.map((user) => user.displayName).join(', ')}`
          : 'Nobody has your screen open yet'
      }
      onClick={(event) => {
        event.stopPropagation();
        if (button.current) openMenuAt(button.current, list());
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <Eye size={13} aria-hidden="true" />
      {watchers.length ? (
        <span className="call-tile-watcher-faces" aria-hidden="true">
          {shown.map((user) => (
            <Avatar key={user.id} user={user} size="small" />
          ))}
          {more > 0 && <span className="call-tile-watcher-more">+{more}</span>}
        </span>
      ) : (
        <span>No one watching</span>
      )}
    </button>
  );
}

const CallTile = memo(function CallTile({
  tile,
  focused,
  inFullscreen,
  actions,
  box,
  watchers,
  blurred = false,
}: {
  tile: TileModel;
  focused: boolean;
  inFullscreen: boolean;
  actions: TileActions;
  box?: Box;
  /** Your own share on 0.40 hosts: the people watching it (empty = nobody yet). */
  watchers?: User[];
  /** 0.57: someone else's share you haven't chosen to watch. */
  blurred?: boolean;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const signature = trackSignature(tile.stream);
  const live = useLiveVideo(tile.stream, signature);
  const showVideo = live && (tile.kind === 'screen' || tile.participant.cameraOn !== false);
  // 0.53 (#4): the picture's shape, so the speaking outline can wrap a letterboxed picture.
  const [ratio, setRatio] = useState(0);
  useEffect(() => {
    const element = video.current;
    if (element && element.srcObject !== tile.stream) element.srcObject = tile.stream;
  }, [tile.stream]);
  useEffect(() => {
    const element = video.current;
    if (!showVideo || !element) return;
    if (!blurred) return kick(element);
    // Day 3 (0.58.1): a share you haven't chosen to watch shows one still frame under its blur; playing it redrew
    // the blur on every frame (~2% CPU per viewer).
    const still = () => element.pause();
    if (element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return still();
    element.addEventListener('loadeddata', still, { once: true });
    kick(element);
    return () => element.removeEventListener('loadeddata', still);
  }, [showVideo, signature, blurred]);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const report = () => {
      if (element.videoWidth > 0 && element.videoHeight > 0) {
        actions.aspect(tile.id, element.videoWidth / element.videoHeight);
        setRatio(element.videoWidth / element.videoHeight);
      }
    };
    report();
    element.addEventListener('loadedmetadata', report);
    element.addEventListener('resize', report);
    return () => {
      element.removeEventListener('loadedmetadata', report);
      element.removeEventListener('resize', report);
    };
  }, [actions, tile.id]);
  useEffect(() => () => clearTimeout(clickTimer.current), []);
  const name = tile.user.displayName;
  // A focused camera is letterboxed (object-fit: contain): the outline wraps the picture, not the tile.
  const fit =
    box && focused && ratio > 0
      ? box.w / box.h > ratio
        ? { w: Math.round(box.h * ratio), h: Math.round(box.h) }
        : { w: Math.round(box.w), h: Math.round(box.w / ratio) }
      : null;
  const style: CSSProperties | undefined = box
    ? ({
        width: box.w,
        height: box.h,
        translate: `${box.x}px ${box.y}px`,
        ...(fit ? { '--fit-w': `${fit.w}px`, '--fit-h': `${fit.h}px` } : {}),
      } as CSSProperties)
    : undefined;
  return (
    <div
      className="video-tile call-tile"
      role="group"
      aria-label={tile.label}
      data-kind={tile.kind}
      data-video={showVideo}
      data-speaking={tile.speaking}
      data-focused={focused}
      data-self={tile.participant.local}
      data-blurred={blurred || undefined}
      style={style}
      onClick={(event) => {
        if (event.detail > 1) return;
        clearTimeout(clickTimer.current);
        clickTimer.current = setTimeout(() => actions.click(tile.id), CLICK_DELAY_MS);
      }}
      onDoubleClick={() => {
        clearTimeout(clickTimer.current);
        actions.fullscreen(tile.id);
      }}
      onContextMenu={(event) => openContextMenu(event, actions.menu(tile))}
    >
      {/* The name comes first: end-to-end tests read a tile's first span and its text. */}
      <span className="call-tile-name">
        {tile.kind === 'screen' ? (
          <MonitorUp size={13} aria-hidden="true" />
        ) : (
          tile.muted && <MicOff size={13} role="img" aria-label="Muted" />
        )}
        {tile.kind === 'media' && tile.deafened && (
          <HeadphoneOff size={13} role="img" aria-label="Deafened" />
        )}
        {tile.label}
      </span>
      {tile.kind === 'media' && <SoundboardBadge userId={shareOwnerId(tile)} />}
      {watchers !== undefined && <ShareWatchers watchers={watchers} />}
      {tile.kind === 'screen' && !blurred && showVideo && <TileDrawing sharerId={shareOwnerId(tile)} ratio={ratio} />}
      {blurred && (
        <div className="call-tile-watch">
          <button
            type="button"
            className="call-tile-watch-button"
            onClick={(event) => {
              event.stopPropagation();
              actions.watch(tile);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <Eye size={16} aria-hidden="true" /> Watch screen
          </button>
        </div>
      )}
      <video
        ref={video}
        autoPlay
        playsInline
        muted
        className={tile.participant.local && tile.kind === 'media' ? 'mirrored' : undefined}
      />
      {!showVideo && (
        <div className="call-tile-placeholder" aria-hidden="true">
          {tile.user.avatarUrl && <img className="call-tile-backdrop" src={tile.user.avatarUrl} alt="" />}
          <div
            className="call-tile-avatar-ring"
            data-shape={
              tile.user.avatarShape && tile.user.avatarShape !== 'rounded' ? tile.user.avatarShape : undefined
            }
          >
            <span
              className="avatar avatar-xl call-tile-avatar"
              data-initials={initials(name)}
              data-shape={
                tile.user.avatarShape && tile.user.avatarShape !== 'rounded'
                  ? tile.user.avatarShape
                  : undefined
              }
            >
              {tile.user.avatarUrl && <img src={tile.user.avatarUrl} alt="" draggable={false} />}
            </span>
          </div>
          {tile.kind === 'screen' && <span className="call-tile-waiting" data-text="Connecting to stream…" />}
        </div>
      )}
      <div
        className="call-tile-actions"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <IconButton
          title={focused ? 'Stop focusing' : `Focus ${tile.label}`}
          onClick={() => actions.focus(tile.id)}
        >
          {focused ? <PinOff size={15} /> : <Pin size={15} />}
        </IconButton>
        <IconButton
          title={inFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          onClick={() => actions.fullscreen(tile.id)}
        >
          {inFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
        </IconButton>
        <IconButton
          ref={more}
          title={`Options for ${tile.label}`}
          aria-haspopup="menu"
          onClick={() => more.current && openMenuAt(more.current, actions.menu(tile))}
        >
          <MoreHorizontal size={15} />
        </IconButton>
      </div>
    </div>
  );
});

function useElementSize(ref: { current: HTMLElement | null }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const width = Math.round(element.clientWidth);
      const height = Math.round(element.clientHeight);
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver !== 'function') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    // The pop-out call window has its own ResizeObserver (its own document).
    const View = (element.ownerDocument.defaultView ?? window) as typeof window;
    const observer = new View.ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

// ───────────────────────── Docked height ─────────────────────────

const MIN_DOCKED_HEIGHT = 230;
/** Room left below the call for the message list and composer. */
const MESSAGES_RESERVE = 250;
const heightKey = (userId: string) => `nexus-call-height:${userId}`;
function readHeight(userId: string): number | null {
  try {
    const saved = Number(localStorage.getItem(heightKey(userId)));
    return Number.isFinite(saved) && saved > 0 ? saved : null;
  } catch {
    return null;
  }
}
function writeHeight(userId: string, value: number | null) {
  try {
    if (value === null) localStorage.removeItem(heightKey(userId));
    else localStorage.setItem(heightKey(userId), String(Math.round(value)));
  } catch {
    // The size still applies for this session.
  }
}

/** How long a focused share that drops out stays on screen before the layout gives up on it. */
const SHARE_GRACE_MS = 5000;
// The focused tile (and which shares were already seen) survive navigating away and back.
const focusMemory = new Map<string, string | null>();
const shareMemory = new Map<string, Set<string>>();

// ───────────────────────── CallView ─────────────────────────

/** A live broadcast shown in this call view (session 5). */
export type CallBroadcast = {
  /** You are the host or a server owner/admin. */
  staff: boolean;
  canSpeak: boolean;
  speakerIds: string[];
  hostId: string;
  onEnd: () => void;
  onSetSpeaker: (userId: string, speak: boolean) => void;
  /** 0.59 (#15): raised hands (0.59 hosts); raise or lower yours, or lower someone's (staff). */
  hands?: string[];
  onHand?: (raised: boolean, userId?: string) => void;
};
/** 0.59: the call extras this host has (soundboard, drawing on shares) and the voice channel's server. */
export type CallExtrasSupport = {
  soundboard: boolean;
  draw: boolean;
  /** 0.62 (#11, #1): the call's own chat; watching a video together. */
  chat?: boolean;
  watch?: boolean;
  /** 0.62 (#3): where "Send the clip to chat" posts (the call's chat, or the chat you have open). */
  clipChat?: { type: 'channel' | 'conversation'; id: string } | null;
  serverId: string | null;
  canManageServer: boolean;
};

export function CallView({
  call,
  me,
  users,
  layout,
  title,
  voiceMembers,
  onLeave,
  broadcast,
  ringing = [],
  ringCandidates,
  onRing,
  whisperSupported = false,
  whisperingToYou = [],
  extras,
  popout,
}: {
  /** 0.62 (#19): the call in its own window, or back here. */
  popout?: { popped: boolean; toggle: () => void };
  call: HybridCall;
  me: User;
  users: User[];
  layout: 'docked' | 'stage';
  /** 0.59 (#13, #25) */
  extras?: CallExtrasSupport;
  title: string;
  voiceMembers?: VoiceMemberState[];
  onLeave: () => void;
  broadcast?: CallBroadcast;
  /** 0.53 (#39): people being rung right now (their pictures show until they answer). */
  ringing?: User[];
  /** People in the chat who aren't in the call; undefined when the host can't ring one person. */
  ringCandidates?: User[];
  onRing?: (userIds: string[]) => void;
  /** 0.57 (#3): the host can pass whispers on (voice channels and group calls). */
  whisperSupported?: boolean;
  /** 0.57 (#3): people whispering to you right now. */
  whisperingToYou?: User[];
}) {
  const broadcastRef = useRef(broadcast);
  const extrasRef = useRef(extras);
  extrasRef.current = extras;
  const whisperAllowed = useRef(false);
  // Session-1 fix (#29): group calls too — anywhere there are at least two other people to keep it from.
  whisperAllowed.current =
    whisperSupported &&
    (call.room?.type === 'channel' ||
      (call.participants ?? []).filter((participant) => !participant.local).length >= 2);
  broadcastRef.current = broadcast;
  // 0.59 (#25): people asking to draw on your share.
  const drawRequests = useDrawRequests(extras?.draw ? call.room : null);
  const drawContext = useMemo(
    () => (extras?.draw && call.room ? { room: call.room, me, users } : null),
    [extras?.draw, call.room, me, users],
  );
  const preferences = useMediaPreferences(me.id);
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const recording = useCallRuntimeStore((state) => state.recording);
  const outputError = useCallRuntimeStore((state) => state.outputError);
  const menuOpen = useOverlays((state) => !!state.menu);
  const index = useUserIndex(users);
  const root = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const ringButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const audioButton = useRef<HTMLButtonElement>(null);
  const appAudio = useAppAudio();
  const speakerOn = appAudio.routes.find((route) => route.id === appAudio.current)?.kind === 'speaker';
  const [statsOpen, setStatsOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const callRef = useRef(call);
  callRef.current = call;
  // 0.52: statistics are only sampled while "Connection details" is open.
  const watchStats = call.watchStats as HybridCall['watchStats'] | undefined;
  useEffect(() => (statsOpen && watchStats ? watchStats() : undefined), [statsOpen, watchStats]);

  // 0.82.1: an iPhone has no fullscreen for a page's elements, so there the call fills the screen within the page.
  const inPageRef = useRef(false);
  const [inPage, setInPage] = useState(false);
  const fullscreenNow = useCallback(
    () => !!root.current && (document.fullscreenElement === root.current || inPageRef.current),
    [],
  );
  const exitFullscreen = useCallback(() => {
    if (inPageRef.current) {
      inPageRef.current = false;
      setInPage(false);
      setFullscreen(false);
      return;
    }
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }, []);
  const openVoiceSettings = useCallback(() => {
    exitFullscreen();
    useUI.getState().openSettingsAt('Microphone, camera, and speakers');
  }, [exitFullscreen]);
  const voiceMenus = useVoiceMenus(me.id, call, openVoiceSettings);

  // ── Participants and tiles ──
  const participants = participantsOf(call, me);
  useClipRecorders(
    participants.map((participant) => participant.screen),
    preferences.clips,
  );
  const memberFlags = useMemo(
    () => new Map((voiceMembers ?? []).map((member) => [member.userId, member])),
    [voiceMembers],
  );
  const tiles: TileModel[] = [];
  for (const participant of participants) {
    const { user, known } = resolveUser(participant, me, index);
    const name = known ? user.displayName : 'Participant';
    const muted = participant.local ? call.muted : participant.muted;
    const deafened = participant.local
      ? call.deafened
      : (participant.deafened ?? memberFlags.get(participant.userId)?.deafened ?? false);
    const media = participant.media ?? (participant.local ? call.local : null);
    tiles.push({
      id: `${participant.key}:media`,
      kind: 'media',
      participant,
      user,
      known,
      label: participant.local ? `${me.displayName} (you)` : name,
      stream: media,
      muted,
      deafened,
      speaking: !muted && !!call.speaking?.has(participant.key),
    });
    const screen = participant.screen ?? (participant.local ? call.screen : null);
    const sharing = participant.local
      ? call.screenSharing && hasLiveVideo(screen)
      : participant.screenSharing || hasLiveVideo(screen);
    if (sharing)
      tiles.push({
        id: `${participant.key}:screen`,
        kind: 'screen',
        participant,
        user,
        known,
        label: participant.local ? 'Your screen' : `${name} screen`,
        stream: screen,
        muted: false,
        deafened: false,
        speaking: false,
      });
  }

  // ── Focus (spotlight) ──
  const memoryKey = `${me.id}:${call.room?.type ?? ''}:${call.room?.id ?? ''}`;
  const [focusedId, setFocusedState] = useState<string | null>(() => focusMemory.get(memoryKey) ?? null);
  const setFocusedId = useCallback(
    (value: string | null) => {
      focusMemory.set(memoryKey, value);
      setFocusedState(value);
    },
    [memoryKey],
  );
  // A focused share that drops out for a moment (a network hiccup, a renegotiation) keeps its
  // place for a few seconds instead of collapsing the spotlight or fullscreen.
  const seenShares = useRef(new Map<string, { tile: TileModel; at: number }>());
  const renderedAt = Date.now();
  for (const [id, entry] of seenShares.current)
    if (renderedAt - entry.at > SHARE_GRACE_MS * 2) seenShares.current.delete(id);
  for (const tile of tiles)
    if (tile.kind === 'screen') seenShares.current.set(tile.id, { tile, at: renderedAt });
  const held =
    focusedId && !tiles.some((tile) => tile.id === focusedId) ? seenShares.current.get(focusedId) : undefined;
  const heldUntil =
    held &&
    renderedAt - held.at < SHARE_GRACE_MS &&
    participants.some((participant) => participant.key === held.tile.participant.key)
      ? held.at + SHARE_GRACE_MS
      : 0;
  if (held && heldUntil) tiles.push(held.tile);
  const [, setHoldTick] = useState(0);
  useEffect(() => {
    if (!heldUntil) return;
    const timer = setTimeout(() => setHoldTick((tick) => tick + 1), Math.max(0, heldUntil - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [heldUntil]);
  const focused = focusedId && tiles.some((tile) => tile.id === focusedId) ? focusedId : null;
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  // 0.62.1 (report 3): what the Clip button and shortcut clip — the share in focus, else the first one (yours too).
  const shareToClip =
    tiles.find((tile) => tile.kind === 'screen' && tile.id === focused) ?? tiles.find((tile) => tile.kind === 'screen');
  const shareToClipRef = useRef(shareToClip);
  shareToClipRef.current = shareToClip;
  /** Clips a share: from the shortcut (`quiet`) it goes straight to the PC; otherwise a menu asks where to. */
  const clipShare = useCallback(
    async (tile: TileModel | undefined, quiet: boolean, anchor?: HTMLElement | null) => {
      if (!tile) return setNotice('Nothing to clip: nobody is sharing their screen.');
      if (!preferencesRef.current.clips) {
        saveMediaPreferences(me.id, { ...readMediaPreferences(me.id), clips: true });
        return setNotice('Clips are on: from now on Orbit keeps the last 30 seconds of shares you see. Clip again in a moment.');
      }
      const clip = await clipOf(tile.participant.screen);
      if (!clip) return setNotice('Nothing to clip yet — clips start once the share is on screen.');
      // 0.62.3 (report 3): you hear that it clipped (also in a game, where nothing on screen shows it).
      const sound = preferencesRef.current;
      if (sound.callSounds) playCallSound('clip', { speakerId: sound.speakerId, volume: sound.outputVolume });
      const extension = clip.type === 'video/mp4' ? 'mp4' : 'webm';
      const name = `${tile.user.displayName} clip ${new Date().toLocaleString().replace(/[/:]/g, '-')}.${extension}`;
      const saveQuietly = window.nexusDesktop?.clips?.save;
      if (quiet && saveQuietly) {
        try {
          const folder = await saveQuietly(new Uint8Array(await clip.arrayBuffer()), name);
          window.dispatchEvent(new CustomEvent('nexus:notify', { detail: `Clip saved in ${folder}` }));
        } catch (error) {
          setNotice(error instanceof Error ? error.message : 'Could not save the clip');
        }
        return;
      }
      if (quiet) return saveClip(clip, name);
      const chat = extrasRef.current?.clipChat;
      const items: (MenuItem | false)[] = [
        { type: 'label', label: `Clip ready (${(clip.size / 1024 / 1024).toFixed(1)} MB)` },
        { label: onThisDevice('Save to this PC'), icon: <Download size={16} />, onSelect: () => saveClip(clip, name) },
        !!chat && { label: 'Send to the chat', icon: <Send size={16} />, onSelect: () => void sendClip(clip, name, chat) },
        !!chat && {
          label: 'Both',
          onSelect: () => {
            saveClip(clip, name);
            void sendClip(clip, name, chat);
          },
        },
      ];
      if (anchor) openMenuAt(anchor, items);
      else openMenuAtPointer(items);
    },
    [me.id],
  );
  useEffect(() => {
    const fromShortcut = (event: Event) => {
      event.preventDefault();
      void clipShare(shareToClipRef.current, true);
    };
    window.addEventListener('orbit:clip-now', fromShortcut);
    return () => window.removeEventListener('orbit:clip-now', fromShortcut);
  }, [clipShare]);
  // 0.57: watching is a choice — someone else's share stays blurred until you press "Watch screen"
  // (before, having it in the big spot counted). The server tells the sharer who is watching.
  const watchingUserId = useWatching((state) => state.userId);
  const setWatching = useWatching((state) => state.set);
  // 0.62.3 (report 6): stopping watching (they stopped sharing, the call ended) and telling the call whose share to
  // send and get are in Workspace, so they go on while this screen is closed (the small call window).
  // Who has your own share open.
  const watchSupported = (voiceMembers ?? []).some((member) => 'watching' in member);
  // 0.53 (#15): the people themselves (pictures), not just their names.
  const watcherKey = (voiceMembers ?? [])
    .filter((member) => member.watching === me.id && member.userId !== me.id)
    .map((member) => member.userId)
    .join(',');
  const watcherUsers = useMemo(
    () =>
      watcherKey
        ? watcherKey
            .split(',')
            .map((userId) => index.get(userId))
            .filter((user): user is User => !!user)
        : [],
    [watcherKey, index],
  );
  // Someone starting to share takes the spotlight unless you already chose a tile.
  const remoteShares = tiles
    .filter((tile) => tile.kind === 'screen' && !tile.participant.local)
    .map((tile) => tile.id)
    .join(',');
  useEffect(() => {
    const current = new Set(remoteShares ? remoteShares.split(',') : []);
    const before = shareMemory.get(memoryKey);
    shareMemory.set(memoryKey, current);
    if (focusedRef.current) return;
    const fresh = [...current].find((id) => !before?.has(id));
    if (fresh) setFocusedId(fresh);
  }, [remoteShares, memoryKey, setFocusedId]);

  // ── Fullscreen (the whole call view, so the controls stay inside) ──
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const changed = () => setFullscreen(fullscreenNow());
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, [fullscreenNow]);
  useEffect(() => {
    const element = root.current;
    return () => {
      if (element && document.fullscreenElement === element) void document.exitFullscreen().catch(() => {});
    };
  }, []);
  const enterFullscreen = useCallback(() => {
    const element = root.current;
    if (!element) return;
    const fillPage = () => {
      inPageRef.current = true;
      setInPage(true);
      setFullscreen(true);
    };
    setNotice('');
    if (!element.requestFullscreen) fillPage();
    else void element.requestFullscreen().catch(fillPage);
  }, []);
  const toggleFullscreen = useCallback(() => {
    if (fullscreenNow()) exitFullscreen();
    else enterFullscreen();
  }, [enterFullscreen, exitFullscreen, fullscreenNow]);
  useEffect(() => {
    if (!fullscreen) return;
    // Capture phase: runs before the message list's Esc handling, which skips prevented events.
    const keyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (useOverlays.getState().menu) return; // An open menu closes first.
      event.preventDefault();
      exitFullscreen();
    };
    window.addEventListener('keydown', keyDown, true);
    return () => window.removeEventListener('keydown', keyDown, true);
  }, [fullscreen, exitFullscreen]);
  // Controls fade out after a few still seconds in fullscreen.
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!fullscreen || !element) {
      setIdle(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), 2800);
    };
    wake();
    element.addEventListener('pointermove', wake);
    element.addEventListener('pointerdown', wake);
    element.addEventListener('keydown', wake);
    return () => {
      clearTimeout(timer);
      element.removeEventListener('pointermove', wake);
      element.removeEventListener('pointerdown', wake);
      element.removeEventListener('keydown', wake);
    };
  }, [fullscreen]);

  // ── Tile menu ──
  const saveUserVolume = useCallback(
    (userId: string, value: number) => {
      try {
        const current = readMediaPreferences(me.id);
        const userVolumes = { ...current.userVolumes };
        if (value === 100) delete userVolumes[userId];
        else userVolumes[userId] = value;
        saveMediaPreferences(me.id, { ...current, userVolumes });
      } catch (error) {
        callRef.current.setError(error instanceof Error ? error.message : 'Could not save the volume.');
      }
    },
    [me.id],
  );
  const toggleUserMute = useCallback(
    (userId: string, list: 'mutedUsers' | 'soundboardMutedUsers' = 'mutedUsers') => {
      try {
        const current = readMediaPreferences(me.id);
        const muted = current[list].includes(userId)
          ? current[list].filter((id) => id !== userId)
          : [...current[list], userId];
        saveMediaPreferences(me.id, { ...current, [list]: muted });
      } catch (error) {
        callRef.current.setError(error instanceof Error ? error.message : 'Could not save that.');
      }
    },
    [me.id],
  );
  const toggleFocus = useCallback(
    (id: string) => setFocusedId(focusedRef.current === id ? null : id),
    [setFocusedId],
  );
  const speakerId = preferences.speakerId;
  const userVolumes = preferences.userVolumes;
  const mutedUsers = preferences.mutedUsers;
  const soundboardMutedUsers = preferences.soundboardMutedUsers;
  const [aspects, setAspects] = useState<Record<string, number>>({});
  const reportAspect = useCallback(
    (id: string, ratio: number) =>
      setAspects((current) =>
        Math.abs((current[id] ?? 0) - ratio) < 0.01 ? current : { ...current, [id]: ratio },
      ),
    [],
  );
  const stopWatching = useCallback(() => {
    setWatching(null);
    if (focusedRef.current?.endsWith(':screen')) setFocusedId(null);
  }, [setWatching, setFocusedId]);
  const tileActions = useMemo<TileActions>(
    () => ({
      watch: (tile) => {
        setWatching(shareOwnerId(tile));
        setFocusedId(tile.id);
      },
      click: (id) => {
        // In fullscreen the picture you are watching stays put; clicking another tile switches to it.
        if (fullscreenNow() && focusedRef.current === id) return;
        toggleFocus(id);
      },
      focus: toggleFocus,
      aspect: reportAspect,
      fullscreen: (id) => {
        if (fullscreenNow()) {
          exitFullscreen();
          return;
        }
        setFocusedId(id);
        enterFullscreen();
      },
      menu: (tile) => {
        const { userId, local } = tile.participant;
        const isFocused = focusedRef.current === tile.id;
        return [
          { type: 'label', label: tile.label },
          !local &&
            !!userId && {
              type: 'slider',
              label: 'User volume',
              value: userVolumes[userId] ?? 100,
              min: 0,
              max: boostSupported(speakerId) ? 200 : 100,
              step: 5,
              format: (value: number) => `${value}%`,
              onChange: (value: number) => saveUserVolume(userId, value),
            },
          !local &&
            !!userId && {
              type: 'check',
              label: 'Mute for me',
              checked: mutedUsers.includes(userId),
              onSelect: () => toggleUserMute(userId),
            },
          // 0.59 bugs (#8): their soundboard sounds, apart from their voice.
          !local &&
            !!userId && {
              type: 'check',
              label: 'Mute their soundboard',
              checked: soundboardMutedUsers.includes(userId),
              onSelect: () => toggleUserMute(userId, 'soundboardMutedUsers'),
            },
          // 0.57 (#3): only they hear you until you stop (or one of you leaves).
          !local &&
            !!userId &&
            whisperAllowed.current &&
            tile.kind === 'media' && {
              label:
                callRef.current.whispering === tile.participant.key
                  ? 'Stop whispering'
                  : `Whisper to ${tile.user.displayName}`,
              icon: <Ear size={16} />,
              onSelect: () =>
                callRef.current.setWhisper(
                  callRef.current.whispering === tile.participant.key ? null : tile.participant.key,
                ),
            },
          { type: 'separator' },
          ...(() => {
            const live = broadcastRef.current;
            if (!live?.staff || local || !userId || userId === live.hostId || tile.kind !== 'media')
              return [];
            const speaking = live.speakerIds.includes(userId);
            return [
              {
                label: speaking ? 'Stop them speaking' : 'Let them speak',
                icon: speaking ? <MicOff size={16} /> : <Mic size={16} />,
                onSelect: () => live.onSetSpeaker(userId, !speaking),
              } as MenuItem,
            ];
          })(),
          tile.known && {
            label: 'View profile',
            icon: <UserRound size={16} />,
            onSelect: () => {
              exitFullscreen();
              openProfile(tile.user);
            },
          },
          // 0.62 (#3): the last half minute of this share, to this PC and/or the chat.
          tile.kind === 'screen' && {
            label: 'Clip the last 30 seconds',
            icon: <Scissors size={16} />,
            onSelect: () => void clipShare(tile, false),
          },
          {
            label: isFocused ? 'Stop focusing' : 'Focus',
            icon: isFocused ? <PinOff size={16} /> : <Pin size={16} />,
            onSelect: () => toggleFocus(tile.id),
          },
          {
            label: fullscreenNow() ? 'Exit fullscreen' : 'Fullscreen',
            icon: fullscreenNow() ? <Minimize size={16} /> : <Maximize size={16} />,
            onSelect: () => {
              if (fullscreenNow()) exitFullscreen();
              else {
                setFocusedId(tile.id);
                enterFullscreen();
              }
            },
          },
        ].filter(Boolean) as MenuItem[];
      },
    }),
    [
      clipShare,
      toggleFocus,
      reportAspect,
      setFocusedId,
      setWatching,
      enterFullscreen,
      exitFullscreen,
      fullscreenNow,
      saveUserVolume,
      speakerId,
      userVolumes,
      mutedUsers,
      soundboardMutedUsers,
      toggleUserMute,
    ],
  );

  // ── Layout ──
  const tilesBox = useRef<HTMLDivElement>(null);
  const size = useElementSize(tilesBox);
  const gap = fullscreen ? 8 : 10;
  const focusIndex = focused ? tiles.findIndex((tile) => tile.id === focused) : -1;
  // Session-1 fix (#4): people being rung get a place in the grid after everyone in the call.
  const placed = tiles.length + ringing.length;
  const boxes =
    size.width > 0 && size.height > 0
      ? focusIndex >= 0
        ? focusBoxes(
            placed,
            focusIndex,
            aspects[tiles[focusIndex].id] ?? TILE_ASPECT,
            size.width,
            size.height,
            gap,
          )
        : gridBoxes(placed, size.width, size.height, gap)
      : [];

  // ── Docked height ──
  const [savedHeight, setSavedHeight] = useState<number | null>(() => readHeight(me.id));
  const [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    if (layout !== 'docked') return;
    const parent = root.current?.parentElement;
    if (!parent) return;
    const measure = () => setAvailable(parent.clientHeight);
    measure();
    if (typeof ResizeObserver !== 'function') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [layout]);
  const maxHeight = Math.max(MIN_DOCKED_HEIGHT, (available || 900) - MESSAGES_RESERVE);
  const defaultHeight = Math.round((available || 900) * 0.5);
  const clampHeight = (value: number) => Math.round(Math.min(maxHeight, Math.max(MIN_DOCKED_HEIGHT, value)));
  const height = clampHeight(savedHeight ?? defaultHeight);
  const drag = useRef<{ pointerId: number; y: number; height: number } | null>(null);
  // Tiles follow the edge directly while you drag it (their glide would lag behind the pointer).
  const [resizing, setResizing] = useState(false);
  const setHeight = (value: number | null, persist: boolean) => {
    const next = value === null ? null : clampHeight(value);
    setSavedHeight(next);
    if (persist) writeHeight(me.id, next);
  };
  const gripKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === 'ArrowUp') setHeight(height - step, true);
    else if (event.key === 'ArrowDown') setHeight(height + step, true);
    else if (event.key === 'Home') setHeight(MIN_DOCKED_HEIGHT, true);
    else if (event.key === 'End') setHeight(maxHeight, true);
    else return;
    event.preventDefault();
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    setResizing(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    writeHeight(me.id, height);
  };

  // ── Menus ──
  const shareMenu = (): MenuItem[] => {
    const current = readMediaPreferences(me.id);
    const activePreset = callRef.current.screenPreset ?? current.screenPreset;
    const windows = /Windows/i.test(navigator.userAgent);
    const soundShareable = windows || !window.nexusDesktop?.screenShare;
    return [
      { type: 'label', label: 'Stream quality' },
      ...(Object.keys(SCREEN_PRESETS) as ScreenPreset[]).map((preset): MenuItem => ({
        type: 'check',
        label: SCREEN_PRESETS[preset].label,
        checked: preset === activePreset,
        onSelect: () => {
          try {
            saveMediaPreferences(me.id, { ...readMediaPreferences(me.id), screenPreset: preset });
          } catch (error) {
            callRef.current.setError(
              error instanceof Error ? error.message : 'Could not save screen settings.',
            );
            return;
          }
          const live = callRef.current;
          if (live.screenSharing && typeof live.updateScreenQuality === 'function')
            void live.updateScreenQuality(preset);
        },
      })),
      // 0.80: the desktop app shares a computer's sound only on Windows (the Mac app shares video only); a browser
      // offers it in its own picker everywhere.
      soundShareable && { type: 'separator' },
      soundShareable && {
        type: 'check',
        label: windows ? 'Share sound from this PC' : 'Share sound too',
        checked: current.systemAudio,
        keepOpen: true,
        hint: callRef.current.screenSharing ? 'Next share' : undefined,
        onSelect: () => {
          try {
            const latest = readMediaPreferences(me.id);
            saveMediaPreferences(me.id, { ...latest, systemAudio: !latest.systemAudio });
          } catch (error) {
            callRef.current.setError(
              error instanceof Error ? error.message : 'Could not save screen settings.',
            );
          }
        },
      },
      callRef.current.screenSharing && { type: 'separator' },
      callRef.current.screenSharing && {
        label: 'Stop sharing',
        icon: <MonitorOff size={16} />,
        danger: true,
        onSelect: () => toggleScreenShare(callRef.current),
      },
    ].filter(Boolean) as MenuItem[];
  };
  const moreMenu = (): MenuItem[] => {
    const callChat = !!extras?.chat && !!call.room;
    // 0.67.3 (report 5): Clip and Call chat live here, not on the bar (the bar keeps what a call needs).
    // 0.67.4 (design choice): so do the device menus that were the little ^ arrows on the bar; each opens beside
    // this menu. Right-clicking mic, headset, camera or share still opens its own.
    const items: (MenuItem | false | null)[] = [
      { type: 'label', label: 'Devices' },
      { type: 'group', label: 'Microphone', icon: <Mic size={16} />, items: voiceMenus.inputMenu() },
      { type: 'group', label: 'Audio output', icon: <Headphones size={16} />, items: voiceMenus.outputMenu() },
      { type: 'group', label: 'Camera', icon: <Video size={16} />, items: voiceMenus.cameraMenu() },
      // 1.0.1 (feedback: on the iPhone "i cant share my screen ... it just shows screen quality"): only where it works.
      (canShareScreen() || call.screenSharing) && {
        type: 'group',
        label: 'Screen share',
        icon: <MonitorUp size={16} />,
        items: shareMenu(),
      },
      { type: 'separator' },
    ];
    // Then what you can do in the call, then how it's shown.
    const activitiesFrom = items.length;
    items.push(
      !!shareToClip && {
        label: 'Clip the last 30 seconds',
        hint: clipHint || undefined,
        icon: <Scissors size={16} />,
        onSelect: () => void clipShare(shareToClip, false, moreButton.current),
      },
      callChat && {
        label: chatOpen ? 'Close call chat' : 'Call chat',
        icon: <MessageSquare size={16} />,
        onSelect: () => setChatOpen((open) => !open),
      },
      !!extras?.watch &&
        !!call.room && {
          label: 'Watch a video together…',
          icon: <Film size={16} />,
          onSelect: () => call.room && void askForVideoLink(call.room),
        },
    );
    if (recording) {
      if (recording.phase === 'recording')
        items.push({
          label: `Stop recording · ${formatElapsed(recording.elapsed)}`,
          icon: <Square size={15} />,
          danger: true,
          onSelect: recording.stop,
        });
      else
        items.push({
          label: recording.asking
            ? 'Waiting for everyone to agree… (cancel)'
            : recording.phase === 'starting'
              ? 'Starting recording…'
              : recording.phase === 'stopping'
                ? 'Saving recording…'
                : !recording.supported
                  ? 'Recording needs the desktop app'
                  : !recording.consentAvailable
                    ? 'Recording needs a server update'
                    : broadcast
                      ? broadcast.staff
                        ? 'Record the broadcast (everyone is told)'
                        : 'Only admins can record a broadcast'
                      : 'Ask everyone to record',
          icon: <CircleDot size={16} />,
          disabled:
            !recording.asking &&
            (!recording.canStart || !recording.consentAvailable || (!!broadcast && !broadcast.staff)),
          onSelect: recording.start,
        });
    }
    if (items.slice(activitiesFrom).some(Boolean)) {
      items.splice(activitiesFrom, 0, { type: 'label', label: 'In this call' });
      items.push({ type: 'separator' });
    }
    items.push(
      { type: 'label', label: 'View' },
      {
        label: 'Connection details',
        icon: <Activity size={16} />,
        onSelect: () => {
          exitFullscreen();
          setStatsOpen(true);
        },
      },
      // 0.71.3: not on a phone (a phone's browser opens a tab, not a window).
      !!popout && !TOUCH_ONLY && {
        label: popout.popped ? 'Put the call back in Orbit' : 'Pop out the call',
        icon: <ExternalLink size={16} />,
        onSelect: popout.toggle,
      },
      {
        label: fullscreenNow() ? 'Exit fullscreen' : 'Fullscreen',
        icon: fullscreenNow() ? <Minimize size={16} /> : <Maximize size={16} />,
        onSelect: toggleFullscreen,
      },
      { type: 'separator' },
      { label: 'Voice settings…', icon: <Settings size={16} />, onSelect: openVoiceSettings },
    );
    return items.filter(Boolean) as MenuItem[];
  };

  // ── Labels ──
  const peerLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const user of users) {
      labels[user.id] = user.displayName;
      labels[`${SFU_IDENTITY_PREFIX}${user.id}`] = user.displayName;
    }
    return labels;
  }, [users]);
  const statsLabels = { ...peerLabels };
  for (const tile of tiles)
    if (tile.kind === 'media' && !tile.participant.local && tile.known)
      statsLabels[tile.participant.key] = tile.user.displayName;

  const screen = participants.find((participant) => participant.local)?.screen ?? call.screen;
  // 0.75.0: a phone's share never has sound (the app sends only the picture): no note about it every time.
  const screenAudioUnavailable =
    !appSharesScreen() &&
    call.screenAudioRequested &&
    call.screenSharing &&
    !!screen?.getVideoTracks().some((track) => track.readyState === 'live') &&
    !screen.getAudioTracks().some((track) => track.readyState === 'live');
  const recordingNotices = recording?.notices ?? [];
  const muteHint = formatShortcut(preferences.muteShortcut);
  const deafenHint = formatShortcut(preferences.deafenShortcut);
  const clipHint = formatShortcut(preferences.clipShortcut);
  const docked = layout === 'docked' && !fullscreen;

  return (
    <section
      ref={root}
      className="call-view"
      aria-label={`Call: ${title}`}
      data-layout={layout}
      data-mode={focused ? 'focus' : 'grid'}
      data-fullscreen={fullscreen}
      data-in-page={(fullscreen && inPage) || undefined}
      data-resizing={resizing}
      data-idle={fullscreen && idle && !menuOpen}
      style={docked ? { height } : undefined}
    >
      <header className="call-view-head">
        <div className="call-view-heading">
          <h2 className="call-view-title" title={title}>
            {title}
          </h2>
          {broadcast && (
            <span className="broadcast-live" aria-label="Live broadcast">
              <i /> LIVE
            </span>
          )}
          <div className={call.reconnecting ? 'call-summary reconnecting' : 'call-summary'}>
            <span className="live-dot" aria-hidden="true" />
            <strong>{call.reconnecting ? 'Reconnecting…' : 'Connected to call'}</strong>
            <span>{Math.max(1, participants.length)} participant(s)</span>
            {/* 0.68.3: everyone in an encrypted call sees the same code; a different one means a different key. */}
            {call.e2eeCode && (
              <span
                className="call-e2ee"
                title="End-to-end encrypted: only the people in this call can hear and see it. Everyone in the call sees the same code — compare it to be sure."
              >
                <Lock size={12} aria-hidden="true" />
                <span className="visually-hidden">End-to-end encrypted, code </span>
                {call.e2eeCode}
              </span>
            )}
          </div>
        </div>
        {broadcast?.staff && (
          <button type="button" className="call-rec-stop broadcast-end" onClick={broadcast.onEnd}>
            End broadcast
          </button>
        )}
        {!!ringCandidates?.length && onRing && (
          <button
            ref={ringButton}
            type="button"
            className="call-ring-button"
            aria-haspopup="menu"
            onClick={() => {
              if (ringCandidates.length === 1) return onRing([ringCandidates[0].id]);
              if (!ringButton.current) return;
              openMenuAt(ringButton.current, [
                { type: 'label', label: 'Ring someone' },
                ...ringCandidates.map((user): MenuItem => ({
                  label: user.displayName,
                  icon: <Avatar user={user} size="small" />,
                  onSelect: () => onRing([user.id]),
                })),
                { type: 'separator' },
                {
                  label: 'Ring everyone',
                  icon: <PhoneCall size={16} />,
                  onSelect: () => onRing(ringCandidates.map((user) => user.id)),
                },
              ]);
            }}
          >
            <PhoneCall size={14} aria-hidden="true" />
            {ringCandidates.length === 1 ? `Ring ${ringCandidates[0].displayName}` : 'Ring…'}
          </button>
        )}
        <section className="call-recording" aria-label="Call recording">
          {/* Consent notice: stays visible whenever anyone records, even in fullscreen. */}
          <div className="call-recording-notices" role="status">
            {recordingNotices.map((entry) => (
              <span key={entry.recordingId} className="call-rec-chip">
                <span className="call-rec-dot" aria-hidden="true" />
                {entry.userId === me.id
                  ? 'You are recording this call.'
                  : `${index.get(entry.userId)?.displayName ?? 'A participant'} is recording this call.`}
              </span>
            ))}
          </div>
          {recording?.phase === 'recording' && (
            <button type="button" className="call-rec-stop recording-active" onClick={recording.stop}>
              <Square size={12} aria-hidden="true" />
              Stop recording · {formatElapsed(recording.elapsed)} ·{' '}
              {(recording.bytes / 1024 / 1024).toFixed(1)} MiB
            </button>
          )}
        </section>
      </header>

      <DrawContext.Provider value={drawContext}>
      <div ref={stage} className="call-stage">
        {extras?.watch && call.room && <WatchTogether room={call.room} users={users} />}
        {chatOpen && call.room && (
          <CallChat room={call.room} me={me} users={users} onClose={() => setChatOpen(false)} />
        )}
        <div ref={tilesBox} className="call-tiles" data-mode={focused ? 'focus' : 'grid'}>
          {tiles.map((tile, position) => (
            <CallTile
              key={tile.id}
              tile={tile}
              focused={tile.id === focused}
              inFullscreen={fullscreen}
              actions={tileActions}
              box={boxes[position]}
              watchers={
                watchSupported && tile.kind === 'screen' && tile.participant.local ? watcherUsers : undefined
              }
              blurred={
                tile.kind === 'screen' && !tile.participant.local && shareOwnerId(tile) !== watchingUserId
              }
            />
          ))}
          {ringing.map((user, position) => (
            <RingingTile key={`ringing:${user.id}`} user={user} box={boxes[tiles.length + position]} />
          ))}
        </div>
      </div>
      </DrawContext.Provider>

      <div className="call-bottom">
        <div className="call-notes">
          {broadcast && !broadcast.canSpeak && (
            <p className="call-note" role="status">
              You're watching. Only speakers can talk — the host can let you speak.
              {/* 0.59 (#15): raise a hand to ask. */}
              {broadcast.onHand && (
                <button
                  type="button"
                  className="call-note-action raise-hand"
                  aria-pressed={!!broadcast.hands?.includes(me.id)}
                  onClick={() => broadcast.onHand?.(!broadcast.hands?.includes(me.id))}
                >
                  <Hand size={13} aria-hidden="true" />{' '}
                  {broadcast.hands?.includes(me.id) ? 'Lower your hand' : 'Raise your hand'}
                </button>
              )}
            </p>
          )}
          {broadcast?.staff && !!broadcast.hands?.length && (
            <div className="call-note raised-hands" role="status">
              <Hand size={14} aria-hidden="true" />
              {broadcast.hands.map((userId) => (
                <span key={userId} className="raised-hand">
                  {index.get(userId)?.displayName ?? 'Someone'}
                  <button type="button" className="call-note-action" onClick={() => broadcast.onSetSpeaker(userId, true)}>
                    Let them speak
                  </button>
                  <button type="button" className="call-note-action" onClick={() => broadcast.onHand?.(false, userId)}>
                    Lower
                  </button>
                </span>
              ))}
            </div>
          )}
          {drawRequests.requests.map((userId) => (
            <p key={userId} className="call-note draw-request" role="status">
              <Pencil size={14} aria-hidden="true" /> {index.get(userId)?.displayName ?? 'Someone'} wants to draw on your
              screen.{' '}
              <button type="button" className="call-note-action" onClick={() => drawRequests.answer(userId, true)}>
                Allow
              </button>
              <button type="button" className="call-note-action" onClick={() => drawRequests.answer(userId, false)}>
                Not now
              </button>
            </p>
          ))}
          {screenAudioUnavailable && (
            <p className="call-screen-audio-note" role="status">
              No screen audio was captured. Your screen video is still sharing.
            </p>
          )}
          {call.screenSharing && !call.screenAudioRequested && !appSharesScreen() && (
            <p className="call-screen-audio-note" role="status">
              Screen audio is off for this share.
            </p>
          )}
          {call.whispering && (
            <p className="call-note call-whisper" role="status">
              <Ear size={14} aria-hidden="true" />
              Whispering to{' '}
              {tiles.find((tile) => tile.participant.key === call.whispering)?.user.displayName ?? 'someone'}.
              Only they hear you.{' '}
              <button type="button" className="call-note-action" onClick={() => call.setWhisper(null)}>
                Stop whispering
              </button>
            </p>
          )}
          {whisperingToYou.length > 0 && (
            <p className="call-note call-whisper incoming" role="status">
              <Ear size={14} aria-hidden="true" />
              {whisperingToYou.map((user) => user.displayName).join(', ')}{' '}
              {whisperingToYou.length === 1 ? 'is' : 'are'} whispering to you. Only you hear them.
            </p>
          )}
          {notice && (
            <p className="call-note" role="status">
              {notice}
            </p>
          )}
          {outputError && (
            <p className="call-note" role="status">
              {outputError}
            </p>
          )}
          {recording?.noticesError && (
            <p className="call-error" role="alert">
              Recording notices could not be loaded.{' '}
              <button type="button" className="call-note-action" onClick={recording.retryNotices}>
                Retry notices
              </button>
            </p>
          )}
          {recording?.error && (
            <p className="call-error" role="alert">
              {recording.error}
            </p>
          )}
          {recording?.saved && (
            <p className="call-note" role="status">
              Saved recording: {recording.saved.name}
              {recording.saved.previousBackup && (
                <span> · Previous file kept: {recording.saved.previousBackup}</span>
              )}
              {recording.saved.reveal && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="call-note-action"
                    onClick={() =>
                      void recording.saved
                        ?.reveal?.()
                        .catch(() => callRef.current.setError('Could not open the recording folder'))
                    }
                  >
                    Show in folder
                  </button>
                </>
              )}
            </p>
          )}
        </div>

        <div className="call-controls" role="toolbar" aria-label="Call controls">
          <IconButton
            title={`${call.muted ? 'Unmute' : 'Mute'}${muteHint ? ` (${muteHint})` : ''}`}
            aria-label={call.muted ? 'Unmute' : 'Mute'}
            className={`call-control${call.muted ? ' control-off' : ''}`}
            onClick={() => callRef.current.toggleMute()}
            onContextMenu={(event) => openContextMenu(event, voiceMenus.inputMenu())}
          >
            {call.muted ? <MicOff size={20} /> : <Mic size={20} />}
          </IconButton>
          <IconButton
            title={`${call.deafened ? 'Undeafen' : 'Deafen'}${deafenHint ? ` (${deafenHint})` : ''}`}
            aria-label={call.deafened ? 'Undeafen' : 'Deafen'}
            className={`call-control${call.deafened ? ' control-off' : ''}`}
            onClick={() => callRef.current.toggleDeafen()}
            onContextMenu={(event) => openContextMenu(event, voiceMenus.outputMenu())}
          >
            {call.deafened ? <HeadphoneOff size={20} /> : <Headphones size={20} />}
          </IconButton>
          {TOUCH_SCREEN && (
            <IconButton
              title="Audio: speaker, earpiece or headphones"
              aria-label="Audio"
              aria-haspopup="menu"
              className={`call-control audio-route${speakerOn ? ' speaker-on' : ''}`}
              aria-pressed={speakerOn}
              ref={audioButton}
              onClick={() => audioButton.current && openMenuAt(audioButton.current, voiceMenus.routeMenu())}
            >
              <Volume2 size={20} />
            </IconButton>
          )}
          <IconButton
            title={
              call.cameraUpdating
                ? 'Updating camera…'
                : call.cameraOn
                  ? 'Turn camera off'
                  : 'Turn camera on'
            }
            aria-label={call.cameraOn ? 'Turn camera off' : 'Turn camera on'}
            className={`call-control${call.cameraOn ? ' active' : ''}`}
            disabled={call.cameraUpdating}
            onClick={() => void callRef.current.toggleCamera()}
            onContextMenu={(event) => openContextMenu(event, voiceMenus.cameraMenu())}
          >
            {call.cameraOn ? <Video size={20} /> : <VideoOff size={20} />}
          </IconButton>
          {(canShareScreen() || call.screenSharing) && <IconButton
            title={
              call.screenUpdating
                ? 'Updating screen…'
                : call.screenSharing
                  ? 'Stop sharing'
                  : 'Share screen'
            }
            aria-label={call.screenSharing ? 'Stop sharing' : 'Share screen'}
            className={`call-control${call.screenSharing ? ' active' : ''}`}
            disabled={call.screenUpdating}
            onClick={() => toggleScreenShare(callRef.current)}
            // A phone's long press: its share has no quality or PC-sound choices.
            onContextMenu={(event) => !TOUCH_ONLY && openContextMenu(event, shareMenu())}
          >
            {call.screenSharing ? <MonitorOff size={20} /> : <MonitorUp size={20} />}
          </IconButton>}
          {extras?.soundboard && call.room && (
            <SoundboardButton
              me={me}
              room={call.room}
              serverId={extras.serverId}
              canManageServer={extras.canManageServer}
            />
          )}
          <IconButton
            ref={moreButton}
            title="More options"
            aria-haspopup="menu"
            className={`call-control${recording?.phase === 'recording' ? ' recording' : ''}`}
            onClick={() => moreButton.current && openMenuAt(moreButton.current, moreMenu())}
          >
            <MoreHorizontal size={20} />
          </IconButton>
          {/* 0.57: while you watch a screen the first click only stops watching; the next one leaves. */}
          {watchingUserId ? (
            <IconButton
              title="Stop watching"
              className="call-control leave-call stop-watching"
              onClick={stopWatching}
            >
              <EyeOff size={18} aria-hidden="true" />
              <span>Stop watching</span>
            </IconButton>
          ) : (
            <IconButton title="Leave" className="call-control leave-call" onClick={onLeave}>
              <PhoneOff size={20} />
            </IconButton>
          )}
        </div>
      </div>

      {docked && (
        <div
          className="call-resize-grip"
          role="separator"
          aria-label="Resize call"
          aria-orientation="horizontal"
          aria-valuemin={MIN_DOCKED_HEIGHT}
          aria-valuemax={maxHeight}
          aria-valuenow={height}
          tabIndex={0}
          title="Drag to resize. Double-click to reset."
          onKeyDown={gripKeyDown}
          onDoubleClick={() => setHeight(null, true)}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            drag.current = { pointerId: event.pointerId, y: event.clientY, height };
            setResizing(true);
            event.currentTarget.setPointerCapture?.(event.pointerId);
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            if (!drag.current || drag.current.pointerId !== event.pointerId) return;
            setHeight(drag.current.height + event.clientY - drag.current.y, false);
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        />
      )}

      <Modal
        open={statsOpen}
        onOpenChange={setStatsOpen}
        title="Connection details"
        className="call-stats-dialog"
      >
        <CallStatsPanel peerStats={call.peerStats} peerLabels={statsLabels} shareStats={call.shareStats} defaultOpen />
      </Modal>
    </section>
  );
}

// ───────────────────────── Sidebar status ─────────────────────────

/** Compact "you are in a call" island at the bottom of the sidebar. */
export function VoiceConnectedPanel({
  call,
  title,
  onOpen,
  onLeave,
}: {
  call: HybridCall;
  me: User;
  title: string;
  onOpen: () => void;
  onLeave: () => void;
}) {
  const speaking = !call.muted && !!call.speaking?.has(LOCAL_PARTICIPANT_KEY);
  const watchingUserId = useWatching((state) => state.userId);
  const setWatching = useWatching((state) => state.set);
  const status = call.reconnecting
    ? 'Reconnecting…'
    : call.room?.type === 'channel'
      ? 'Connected to voice channel'
      : 'Connected to call';
  return (
    <div
      className={call.reconnecting ? 'voice-status voice-panel reconnecting' : 'voice-status voice-panel'}
      data-speaking={speaking}
    >
      <div className="voice-panel-main">
        <span className="live-dot" aria-hidden="true" />
        <div className="voice-panel-text">
          <strong>{status}</strong>
          <button
            type="button"
            className="voice-panel-title"
            title={`Open ${title}`}
            aria-label={`Open call: ${title}`}
            onClick={onOpen}
          >
            {title}
          </button>
        </div>
        {watchingUserId ? (
          <IconButton title="Stop watching" className="voice-panel-leave" onClick={() => setWatching(null)}>
            <EyeOff size={17} />
          </IconButton>
        ) : (
          <IconButton title="Leave" className="voice-panel-leave" onClick={onLeave}>
            <PhoneOff size={17} />
          </IconButton>
        )}
      </div>
      <div className="voice-panel-actions">
        <IconButton
          title={call.muted ? 'Unmute' : 'Mute'}
          aria-label="Microphone"
          aria-pressed={call.muted}
          className={call.muted ? 'control-off' : undefined}
          onClick={() => call.toggleMute()}
        >
          {call.muted ? <MicOff size={17} /> : <Mic size={17} />}
        </IconButton>
        {/* 0.53 (#44): deafen right here too. */}
        <IconButton
          title={call.deafened ? 'Undeafen' : 'Deafen'}
          aria-label="Headphones"
          aria-pressed={call.deafened}
          className={call.deafened ? 'control-off' : undefined}
          onClick={() => call.toggleDeafen()}
        >
          {call.deafened ? <HeadphoneOff size={17} /> : <Headphones size={17} />}
        </IconButton>
        <IconButton
          title={call.cameraOn ? 'Turn camera off' : 'Turn camera on'}
          // Distinct names from the call bar's buttons, so both can be on screen together.
          aria-label="Camera"
          aria-pressed={call.cameraOn}
          className={call.cameraOn ? 'active' : undefined}
          disabled={call.cameraUpdating}
          onClick={() => void call.toggleCamera()}
        >
          {call.cameraOn ? <Video size={17} /> : <VideoOff size={17} />}
        </IconButton>
        {(canShareScreen() || call.screenSharing) && <IconButton
          title={call.screenSharing ? 'Stop sharing' : 'Share screen'}
          aria-label="Screen share"
          aria-pressed={call.screenSharing}
          className={call.screenSharing ? 'active' : undefined}
          disabled={call.screenUpdating}
          onClick={() => toggleScreenShare(call)}
        >
          {call.screenSharing ? <MonitorOff size={17} /> : <MonitorUp size={17} />}
        </IconButton>}
      </div>
    </div>
  );
}
