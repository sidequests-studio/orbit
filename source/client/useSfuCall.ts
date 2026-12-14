import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AudioCaptureOptions,
  LocalAudioTrack,
  Participant,
  RemoteParticipant,
  Room,
  TrackPublication,
} from 'livekit-client';
import { post } from './api';
import { callKeys, prepareCall } from './e2ee';
import type { CallPeerStats } from './useCall';
import { LOCAL_PARTICIPANT_KEY, type CallExtras, type CallParticipant } from './callTypes';
import {
  readShareRoom,
  readShareStats,
  sampleSfuInbound,
  SHARE_SMALL_CHECKS,
  SHARE_STUCK_CHECKS,
  shareStuck,
  type ShareStats,
} from './sfuStats';
import {
  noiseContext,
  noiseProcessor,
  noiseProcessorName,
  noiseRemovalHere,
  type NoiseRemoval,
} from './noiseRemoval';
import { logProblem } from './problemLog';
import {
  createMicMeter,
  createTrackMeters,
  LOCAL_SPEAKING_LEVEL,
  receiverLevel,
  REMOTE_SPEAKING_LEVEL,
  SPEAKING_POLL_MS,
  SpeakingTracker,
} from './speakingDetector';
import {
  DEFAULT_MEDIA_PREFERENCES,
  callEndedError,
  mediaError,
  microphoneConstraints,
  readMediaPreferences,
  SCREEN_PRESETS,
  screenAudioConstraints,
  type MediaPreferences,
  type ScreenPreset,
} from './mediaPreferences';

type SfuRoom = { type: 'channel' | 'conversation'; id: string; video: boolean };
/** 0.68.3: `e2eeEpoch` names the chat key an encrypted call is sealed with (0 or missing: not encrypted). */
type Ticket = { url: string; relayUrl?: string; token: string; e2eeEpoch?: number; e2eeNonce?: string };
/** LiveKit couldn't open its websocket to the call server (the Android app, 0.70.5's reports). */
const signalFailed = (cause: unknown) =>
  cause instanceof Error && /could not establish signal connection/i.test(cause.message);
type LiveKit = typeof import('livekit-client');

/** One line per LiveKit context: errors by name and message, objects left out (no message text, no media). */
const describeLiveKitContext = (context?: object) =>
  Object.entries(context ?? {})
    .map(([key, value]) => {
      if (value instanceof Error) return `${key}=${value.name}: ${value.message}`;
      return value !== null && typeof value === 'object' ? `${key}=…` : `${key}=${String(value)}`;
    })
    .join(' ');
const liveKitLogHooked = new WeakSet<object>();
/**
 * 0.70.5: LiveKit's own log goes into "Report a problem". Why a call didn't connect (or why the call server ended it)
 * is only logged there, at "info" — below the warnings the problem log catches from the console.
 */
export function hookLiveKitLog(livekit: Pick<LiveKit, 'setLogExtension' | 'LogLevel'>) {
  if (liveKitLogHooked.has(livekit) || typeof livekit.setLogExtension !== 'function') return;
  liveKitLogHooked.add(livekit);
  livekit.setLogExtension((level, message, context) => {
    if (level >= livekit.LogLevel.info) logProblem('livekit', message, describeLiveKitContext(context));
  });
}
type StreamPair = { media: MediaStream; screen: MediaStream };
type MicrophoneSettings = Pick<
  MediaPreferences,
  'microphoneId' | 'echoCancellation' | 'noiseSuppression' | 'autoGainControl'
>;
type CameraSettings = Pick<MediaPreferences, 'cameraId' | 'cameraQuality'>;
/** Media state of one joined room. A new object per join, so late work for an old room cannot touch it. */
type MediaSession = {
  room: Room;
  livekit: LiveKit;
  /** Stable streams: created once, then tracks are added and removed in place. */
  local: StreamPair;
  remote: Map<string, StreamPair>;
  /** Remote entries last published to React. */
  published: CallParticipant[];
  /** Settings the live microphone / camera track was captured with (null = no track yet). */
  microphone: MicrophoneSettings | null;
  camera: CameraSettings | null;
  /** A device change arrived while joining; apply it once startup finishes. */
  devicesPending: boolean;
  /** Serializes device switches. */
  devices: Promise<void>;
};

const NO_SPEAKERS: ReadonlySet<string> = new Set();
const USER_IDENTITY_PREFIX = 'nexus-user-';

/** Orbit user id of a LiveKit participant: identity `nexus-user-<id>`, else metadata, else the raw identity. */
function sfuUserId(participant: Pick<Participant, 'identity' | 'metadata'>) {
  const identity = participant.identity ?? '';
  if (identity.startsWith(USER_IDENTITY_PREFIX) && identity.length > USER_IDENTITY_PREFIX.length)
    return identity.slice(USER_IDENTITY_PREFIX.length);
  if (participant.metadata) {
    try {
      const metadata: unknown = JSON.parse(participant.metadata);
      if (metadata && typeof metadata === 'object') {
        const id = (metadata as { nexusUserId?: unknown }).nexusUserId;
        if (typeof id === 'string' && id) return id;
      }
    } catch {
      // Metadata is optional and may not be JSON.
    }
  }
  return identity;
}

const microphoneSettings = (preferences: MediaPreferences): MicrophoneSettings => ({
  microphoneId: preferences.microphoneId,
  echoCancellation: preferences.echoCancellation,
  noiseSuppression: preferences.noiseSuppression,
  autoGainControl: preferences.autoGainControl,
});
const sameProcessing = (a: MicrophoneSettings, b: MicrophoneSettings) =>
  a.echoCancellation === b.echoCancellation &&
  a.noiseSuppression === b.noiseSuppression &&
  a.autoGainControl === b.autoGainControl;
const sameMicrophone = (a: MicrophoneSettings, b: MicrophoneSettings) =>
  a.microphoneId === b.microphoneId && sameProcessing(a, b);
/** 0.58 (session 2 #13): the microphone's noise removal follows the setting; LiveKit then sends the cleaned track. */
async function syncNoiseRemoval(track: LocalAudioTrack | undefined, wanted: NoiseRemoval) {
  if (typeof track?.getProcessor !== 'function') return;
  const mode = noiseRemovalHere(wanted);
  const running = track.getProcessor()?.name;
  if (running === noiseProcessorName(mode) || (!running && mode === 'off')) return;
  try {
    if (mode === 'off') await track.stopProcessor();
    else {
      track.setAudioContext(noiseContext());
      await track.setProcessor(noiseProcessor(mode));
    }
  } catch (error) {
    logProblem('noise', 'Could not change the noise removal', error);
  }
}
const cameraSettings = (preferences: MediaPreferences): CameraSettings => ({
  cameraId: preferences.cameraId,
  cameraQuality: preferences.cameraQuality,
});
const sameCamera = (a: CameraSettings, b: CameraSettings) =>
  a.cameraId === b.cameraId && a.cameraQuality === b.cameraQuality;
const cameraOptions = (preferences: MediaPreferences) => ({
  ...(preferences.cameraId ? { deviceId: { exact: preferences.cameraId } } : {}),
  resolution: {
    width: preferences.cameraQuality === '1080p' ? 1920 : 1280,
    height: preferences.cameraQuality === '1080p' ? 1080 : 720,
    frameRate: 30,
  },
});

/**
 * Split publications into the person's media (microphone + camera) and screen (video + audio).
 * The microphone stays while muted: it is silent, and the person must not disappear.
 * Camera video and screen tracks are dropped while muted (off).
 */
/**
 * 0.61.2: screen shares in AV1 on the graphics card where this PC says its AV1 encoder is hardware (RTX 40/50, Intel
 * Arc, Radeon RX 7000 …): on the user's RTX 5060 Ti a 1080p game frame took ~10 ms, VP8 in software 17–31 ms, so only
 * AV1 can reach 1080p / 60 while playing. Everywhere else VP8, as before. After a fallback to software AV1 (it happened
 * once in a test), this session sticks to VP8.
 */
let av1FellBack = false;
async function hardwareAv1() {
  if (av1FellBack || !navigator.mediaCapabilities?.encodingInfo) return false;
  try {
    const info = await navigator.mediaCapabilities.encodingInfo({
      type: 'webrtc',
      video: { contentType: 'video/AV1', width: 1920, height: 1080, bitrate: 6_000_000, framerate: 60 },
    });
    return info.supported && info.powerEfficient;
  } catch {
    return false;
  }
}
/**
 * 0.68.2: clears WebRTC's limits on the share's size, as restarting the share does. Switching the sender's
 * degradation preference to 'balanced' and back drops them (measured: 320×180 back to 1280×720 at once); if the
 * connection or processor is still short, WebRTC lowers it again by itself.
 */
async function unstickShare(sender: RTCRtpSender | undefined, preference: RTCDegradationPreference) {
  if (!sender) return;
  for (const next of ['balanced', preference] as const) {
    const parameters = sender.getParameters();
    parameters.degradationPreference = next;
    await sender.setParameters(parameters);
  }
}
/** The share's encode in `mime`: frames encoded so far and whether the graphics card does it (null: not sent). */
function shareEncoder(report: RTCStatsReport | undefined, mime: string) {
  let found: { frames: number; hardware: boolean } | null = null;
  report?.forEach(
    (
      entry: RTCStats & {
        kind?: string;
        codecId?: string;
        framesEncoded?: number;
        powerEfficientEncoder?: boolean;
      },
    ) => {
      if (entry.type !== 'outbound-rtp' || entry.kind !== 'video' || !entry.codecId) return;
      const codec = report.get(entry.codecId) as { mimeType?: string } | undefined;
      if (codec?.mimeType?.toLowerCase() !== mime) return;
      found = { frames: entry.framesEncoded ?? 0, hardware: entry.powerEfficientEncoder === true };
    },
  );
  return found as { frames: number; hardware: boolean } | null;
}
/**
 * LiveKit always sends a shared screen's AV1 in three time layers (L1T3), which Chromium only encodes in software; one
 * layer (L1T1) set on the running sender puts it on the graphics card (measured: libaom → NVIDIA AV1 Encoder MFT).
 * LiveKit's later layer changes keep it (they only switch `active`).
 */
async function oneAv1Layer(sender: RTCRtpSender | undefined) {
  if (!sender) return;
  const parameters = sender.getParameters();
  if (!parameters.encodings?.length) return;
  parameters.encodings = parameters.encodings.map((encoding) => ({ ...encoding, scalabilityMode: 'L1T1' }));
  await sender.setParameters(parameters);
}
/**
 * 0.67: H.264 on the graphics card, for the many cards without an AV1 encoder. Chromium's software H.264 is Baseline
 * only, so a "High" profile among the send codecs means the card has an encoder. (mediaCapabilities, which answers for
 * AV1, says "not power efficient" for every H.264 here although the card encodes it at 60 fps — measured.) After a
 * fallback to software this session sticks to VP8, as with AV1.
 */
let h264FellBack = false;
const isH264 = (codec: { mimeType: string }) => codec.mimeType.toLowerCase() === 'video/h264';
const isH264High = (codec: { mimeType: string; sdpFmtpLine?: string }) =>
  isH264(codec) && /profile-level-id=64/i.test(codec.sdpFmtpLine ?? '');
function hardwareH264() {
  if (h264FellBack || typeof RTCRtpSender === 'undefined' || typeof RTCPeerConnection === 'undefined')
    return false;
  return RTCRtpSender.getCapabilities?.('video')?.codecs.some(isH264High) ?? false;
}
/**
 * LiveKit's server lists Constrained Baseline first in its answer, and Chromium encodes that one in software
 * (OpenH264). While `publish` runs, a new video sender offers High as its only H.264, so the graphics card encodes
 * (measured through the bundled LiveKit: NVIDIA H.264 Encoder MFT, 1916×1080 at 60 fps, viewers and a late joiner
 * decode it). Other codecs keep their place: a camera started in the same moment still gets VP8.
 */
async function withH264High<T>(publish: () => Promise<T>) {
  const original = RTCPeerConnection.prototype.addTransceiver;
  RTCPeerConnection.prototype.addTransceiver = function (this: RTCPeerConnection, trackOrKind, init) {
    const transceiver = original.call(this, trackOrKind, init);
    try {
      if ((typeof trackOrKind === 'string' ? trackOrKind : trackOrKind.kind) === 'video') {
        const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? [];
        const high = codecs.filter(isH264High);
        if (high.length)
          transceiver.setCodecPreferences([...high, ...codecs.filter((codec) => !isH264(codec))]);
      }
    } catch {
      // Without the preference the share still starts, in software; the watcher then moves it to VP8.
    }
    return transceiver;
  };
  try {
    return await publish();
  } finally {
    RTCPeerConnection.prototype.addTransceiver = original;
  }
}

function sortTracks(publications: Iterable<TrackPublication>, livekit: LiveKit, encrypted = false) {
  const { Source } = livekit.Track;
  const media: MediaStreamTrack[] = [];
  const screen: MediaStreamTrack[] = [];
  for (const publication of publications) {
    const track = publication.track?.mediaStreamTrack;
    // 0.68.3: LiveKit plays a track the call server calls unencrypted as it is: in an encrypted call that could only be
    // the server's own media, so it isn't played.
    if (!track || (encrypted && !publication.isEncrypted)) continue;
    if (publication.source === Source.ScreenShare || publication.source === Source.ScreenShareAudio) {
      if (!publication.isMuted) screen.push(track);
      continue;
    }
    const audio =
      publication.source === Source.Microphone || publication.kind === 'audio' || track.kind === 'audio';
    if (audio || !publication.isMuted) media.push(track);
  }
  return { media, screen };
}

/** Make a stable stream hold exactly `wanted`. Returns whether anything changed. */
function syncTracks(stream: MediaStream, wanted: MediaStreamTrack[]) {
  let changed = false;
  for (const track of stream.getTracks()) {
    if (wanted.includes(track)) continue;
    stream.removeTrack(track);
    changed = true;
  }
  for (const track of wanted) {
    if (stream.getTracks().includes(track)) continue;
    stream.addTrack(track);
    changed = true;
  }
  return changed;
}

const sameEntry = (a: CallParticipant, b: CallParticipant) =>
  a.key === b.key &&
  a.userId === b.userId &&
  a.muted === b.muted &&
  a.deafened === b.deafened &&
  a.cameraOn === b.cameraOn &&
  a.screenSharing === b.screenSharing &&
  a.media === b.media &&
  a.screen === b.screen;

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((key) => b.has(key));

function connectionStateOf(participant: RemoteParticipant, roomState: Room['state']): RTCPeerConnectionState {
  if (participant.connectionQuality === 'lost' || roomState === 'disconnected') return 'disconnected';
  return roomState === 'connected' ? 'connected' : 'connecting';
}

/** `statsWanted`: 0.52 — connection statistics are only sampled while someone looks at them. */
export function useSfuCall(userId = '', statsWanted = true) {
  const [room, setRoom] = useState<SfuRoom | null>(null);
  const [local, setLocal] = useState<MediaStream | null>(null);
  const [remote, setRemote] = useState<Record<string, MediaStream[]>>({});
  const [screen, setScreen] = useState<MediaStream | null>(null);
  const [muted, setMuted] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [screenUpdating, setScreenUpdating] = useState(false);
  const [screenPreset, setScreenPreset] = useState<ScreenPreset | null>(null);
  const [screenAudioRequested, setScreenAudioRequested] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraUpdating, setCameraUpdating] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  /** 0.61.3: from clicking Join until the room is up (the call view only appears then). */
  const [joining, setJoining] = useState(false);
  const [e2eeCode, setE2eeCode] = useState<string | null>(null);
  // LiveKit leaves its encryption worker running after a call; leave() ends it.
  const e2eeWorker = useRef<Worker | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [peerStats, setPeerStats] = useState<Record<string, CallPeerStats>>({});
  const [shareStats, setShareStats] = useState<ShareStats | null>(null);
  const [remoteEntries, setRemoteEntries] = useState<CallParticipant[]>([]);
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(NO_SPEAKERS);
  const [transmitGate, setTransmitGateState] = useState(true);
  // Bumped when the stable local streams gain or lose tracks (the objects themselves never change).
  const [localTracksVersion, setLocalTracksVersion] = useState(0);
  // 0.57 (#3): whisper — only this participant (LiveKit identity) may receive your microphone.
  const [whispering, setWhispering] = useState<string | null>(null);
  const whisperTo = useRef<string | null>(null);
  const sdkRoom = useRef<Room | null>(null);
  const session = useRef<MediaSession | null>(null);
  const mutedRef = useRef(false);
  // Push-to-talk gate. Survives leave() like mutedRef, so the next join starts with it.
  const gateOpen = useRef(true);
  const muteUpdate = useRef<{ room: Room; busy: boolean } | null>(null);
  const cameraWanted = useRef(false);
  const mediaInitializing = useRef(false);
  const cameraUpdate = useRef<{ room: Room; busy: boolean } | null>(null);
  const generation = useRef(0);
  // Counts the shares started: a share's watcher stops when a newer share has begun.
  const shareRun = useRef(0);
  const screenUpdate = useRef<Room | null>(null);
  const capturePreferences = useRef({ ...DEFAULT_MEDIA_PREFERENCES });
  const localSpeaking = useRef(false);

  const leave = useCallback(() => {
    generation.current++;
    setJoining(false);
    const current = sdkRoom.current;
    sdkRoom.current = null;
    session.current = null;
    muteUpdate.current = null;
    cameraUpdate.current = null;
    cameraWanted.current = false;
    mediaInitializing.current = false;
    screenUpdate.current = null;
    whisperTo.current = null;
    setWhispering(null);
    if (current) void current.disconnect();
    e2eeWorker.current?.terminate();
    e2eeWorker.current = null;
    setE2eeCode(null);
    setRoom(null);
    setLocal(null);
    setRemote({});
    setRemoteEntries([]);
    setSpeaking(NO_SPEAKERS);
    setScreen(null);
    setScreenSharing(false);
    setScreenUpdating(false);
    setScreenPreset(null);
    setScreenAudioRequested(false);
    setCameraOn(false);
    setCameraUpdating(false);
    setReconnecting(false);
    setPeerStats({});
    setMuted(mutedRef.current);
  }, []);

  useEffect(() => () => leave(), [leave]);

  /**
   * Push-to-talk: a closed gate sends silence by disabling the microphone track. It never uses
   * LiveKit's mute (no TrackMuted events, no server signal), so others do not see a mute icon flicker.
   */
  const applyGate = useCallback((current: Room) => {
    const state = session.current;
    if (!state || state.room !== current) return;
    const publication = current.localParticipant.getTrackPublication(state.livekit.Track.Source.Microphone);
    const track = publication?.track?.mediaStreamTrack;
    if (!track) return;
    // LiveKit's mute disables the track too; the gate only ever adds silence on top of it.
    const enabled = gateOpen.current && current.localParticipant.isMicrophoneEnabled;
    if (track.enabled !== enabled) track.enabled = enabled;
  }, []);

  const refreshLocal = useCallback(
    (current: Room) => {
      const state = session.current;
      if (!state || state.room !== current || sdkRoom.current !== current) return;
      const participant = current.localParticipant;
      const tracks = sortTracks(participant.trackPublications.values(), state.livekit);
      const mediaChanged = syncTracks(state.local.media, tracks.media);
      const screenChanged = syncTracks(state.local.screen, tracks.screen);
      if (mediaChanged || screenChanged) setLocalTracksVersion((version) => version + 1);
      setLocal(state.local.media);
      setScreen(state.local.screen.getTracks().length ? state.local.screen : null);
      setScreenSharing(participant.isScreenShareEnabled);
      if (!participant.isScreenShareEnabled) {
        setScreenPreset(null);
        setScreenAudioRequested(false);
      }
      const activeCamera = participant.isCameraEnabled;
      setCameraOn(activeCamera);
      if (!mediaInitializing.current && !cameraUpdate.current?.busy) cameraWanted.current = activeCamera;
      // LiveKit re-enables the track on unmute, publish and restart. Keep a closed gate closed.
      applyGate(current);
    },
    [applyGate],
  );

  const refreshRemote = useCallback((current: Room) => {
    const state = session.current;
    if (!state || state.room !== current || sdkRoom.current !== current) return;
    const previous = state.published;
    const entries: CallParticipant[] = [];
    const streams: Record<string, MediaStream[]> = {};
    let changed = false;
    for (const participant of current.remoteParticipants.values()) {
      let pair = state.remote.get(participant.identity);
      if (!pair) {
        pair = { media: new MediaStream(), screen: new MediaStream() };
        state.remote.set(participant.identity, pair);
      }
      const tracks = sortTracks(participant.trackPublications.values(), state.livekit, current.isE2EEEnabled);
      if (syncTracks(pair.media, tracks.media)) changed = true;
      if (syncTracks(pair.screen, tracks.screen)) changed = true;
      const sharing = pair.screen.getTracks().length > 0;
      const entry: CallParticipant = {
        key: participant.identity,
        userId: sfuUserId(participant),
        local: false,
        muted: !participant.isMicrophoneEnabled,
        // LiveKit cannot know this; the UI fills it from server voice state.
        deafened: null,
        cameraOn: Boolean(participant.isCameraEnabled),
        screenSharing: Boolean(participant.isScreenShareEnabled),
        media: pair.media,
        screen: sharing ? pair.screen : null,
      };
      const before = previous[entries.length];
      if (!before || !sameEntry(before, entry)) changed = true;
      entries.push(entry);
      // Index 0 is always the person's media stream, even with no tracks; index 1 is the screen.
      streams[participant.identity] = sharing ? [pair.media, pair.screen] : [pair.media];
    }
    if (entries.length !== previous.length) changed = true;
    for (const identity of state.remote.keys()) {
      if (!current.remoteParticipants.has(identity)) state.remote.delete(identity);
    }
    // Room events are frequent (connection quality, mutes). Only publish real changes, so
    // tiles do not re-render, and never rebuild streams (that remounted every <video>).
    if (changed) {
      state.published = entries;
      setRemoteEntries(entries);
      setRemote(streams);
    }
    setPeerStats((stats) => {
      const next: Record<string, CallPeerStats> = {};
      for (const participant of current.remoteParticipants.values()) {
        const connectionState = connectionStateOf(participant, current.state);
        next[participant.identity] = {
          ...(stats[participant.identity] ?? {
            peerId: participant.identity,
            transport: 'sfu',
            sampledAt: null,
            rttMs: null,
            incomingKbps: null,
            outgoingKbps: null,
            incomingLossPercent: null,
            unavailable: false,
          }),
          connectionState,
          quality: participant.connectionQuality,
        };
      }
      return next;
    });
    setSpeaking((speakers) => {
      let next: Set<string> | null = null;
      for (const key of speakers) {
        if (key === LOCAL_PARTICIPANT_KEY || current.remoteParticipants.has(key)) continue;
        next ??= new Set(speakers);
        next.delete(key);
      }
      return next ?? speakers;
    });
  }, []);

  const applyCamera = useCallback(async (current: Room) => {
    const update = cameraUpdate.current;
    if (!update || update.room !== current || update.busy) return;
    update.busy = true;
    setCameraUpdating(true);
    const live = () => sdkRoom.current === current && cameraUpdate.current === update;
    try {
      while (live()) {
        const state = session.current;
        const source = state?.livekit.Track.Source.Camera;
        const wanted = cameraWanted.current;
        const actual = current.localParticipant.isCameraEnabled;
        setCameraOn(actual);
        const preferences = capturePreferences.current;
        const desired = cameraSettings(preferences);
        const outdated = Boolean(state?.camera && !sameCamera(state.camera, desired));
        if (wanted === actual) {
          if (!actual || !outdated || !state || !source) return;
          // The camera or its quality changed in Settings while the camera was on.
          const track = current.localParticipant.getTrackPublication(source)?.videoTrack;
          const before = state.camera;
          state.camera = desired;
          if (!track) continue;
          try {
            await track.restartTrack(cameraOptions(preferences));
          } catch (cause) {
            if (!live()) return;
            setError(mediaError(cause));
            if (before) {
              // Keep the camera that worked; the person can pick another one.
              state.camera = before;
              capturePreferences.current = { ...capturePreferences.current, ...before };
              const restored = await track
                .restartTrack(cameraOptions(capturePreferences.current))
                .then(() => true)
                .catch(() => false);
              if (!live()) return;
              if (!restored) cameraWanted.current = false;
            } else cameraWanted.current = false;
          }
          continue;
        }
        try {
          const existing = source ? current.localParticipant.getTrackPublication(source) : undefined;
          if (wanted && outdated && state && existing?.track && existing.isMuted) {
            // A stopped camera would come back with the old device. Publish a fresh one instead.
            await current.localParticipant.unpublishTrack(existing.track, true);
            if (!live()) return;
            state.camera = null;
          }
          const created = wanted && !!source && !current.localParticipant.getTrackPublication(source);
          await current.localParticipant.setCameraEnabled(wanted, cameraOptions(preferences));
          if (created && state && session.current === state && current.localParticipant.isCameraEnabled)
            state.camera = desired;
        } catch (cause) {
          if (!live()) return;
          const confirmed = current.localParticipant.isCameraEnabled;
          cameraWanted.current = confirmed;
          setCameraOn(confirmed);
          setError(mediaError(cause));
          return;
        }
        if (!live()) {
          if (current.localParticipant.isCameraEnabled)
            await current.localParticipant.setCameraEnabled(false).catch(() => undefined);
          return;
        }
        const confirmed = current.localParticipant.isCameraEnabled;
        setCameraOn(confirmed);
        if (confirmed !== wanted) {
          cameraWanted.current = confirmed;
          setError('Camera state did not change. Try again.');
          return;
        }
      }
    } finally {
      if (cameraUpdate.current === update) {
        update.busy = false;
        setCameraUpdating(false);
      }
    }
  }, []);

  /** Apply saved microphone and camera choices to the live tracks. Errors are shown, never thrown. */
  const applyDevices = useCallback(
    async (current: Room) => {
      const state = session.current;
      if (!state || state.room !== current || sdkRoom.current !== current) return;
      if (mediaInitializing.current) {
        state.devicesPending = true;
        return;
      }
      const previous = capturePreferences.current;
      const preferences = readMediaPreferences(userId);
      capturePreferences.current = preferences;
      const microphone = current.localParticipant.getTrackPublication(
        state.livekit.Track.Source.Microphone,
      )?.audioTrack;
      const applied = state.microphone ?? (microphone ? microphoneSettings(previous) : null);
      const desired = microphoneSettings(preferences);
      if (microphone && applied && !sameMicrophone(applied, desired)) {
        state.microphone = desired;
        try {
          if (sameProcessing(applied, desired))
            // Only the device changed. LiveKit defers this while muted and restarts the track otherwise.
            await current.switchActiveDevice(
              'audioinput',
              desired.microphoneId || 'default',
              Boolean(desired.microphoneId),
            );
          else await microphone.restartTrack(microphoneConstraints(preferences));
        } catch (cause) {
          if (session.current !== state) return;
          // Keep the microphone that worked; the person can pick another one.
          state.microphone = applied;
          capturePreferences.current = { ...capturePreferences.current, ...applied };
          if (microphone.mediaStreamTrack.readyState === 'ended')
            await microphone
              .restartTrack(microphoneConstraints(capturePreferences.current))
              .catch(() => undefined);
          if (session.current !== state) return;
          setError(mediaError(cause));
        }
        if (session.current !== state) return;
        // A restart replaces the MediaStreamTrack: swap it into the stable stream and re-apply the gate.
        refreshLocal(current);
      }
      const runningNoise = microphone?.getProcessor?.()?.name ?? noiseProcessorName('off');
      if (microphone && runningNoise !== noiseProcessorName(noiseRemovalHere(preferences.noiseRemoval))) {
        await syncNoiseRemoval(microphone, preferences.noiseRemoval);
        if (session.current !== state) return;
        refreshLocal(current);
      }
      if (state.camera && !sameCamera(state.camera, cameraSettings(capturePreferences.current))) {
        await applyCamera(current);
        // A camera restart also replaces the track; keep the stable stream current.
        if (session.current === state) refreshLocal(current);
      }
    },
    [userId, refreshLocal, applyCamera],
  );

  const queueDevices = useCallback(
    (current: Room) => {
      const state = session.current;
      if (!state || state.room !== current) return Promise.resolve();
      const job = state.devices.then(() => applyDevices(current)).catch(() => undefined);
      state.devices = job;
      return job;
    },
    [applyDevices],
  );

  const applyMute = useCallback(
    async (current: Room) => {
      const update = muteUpdate.current;
      if (!update || update.room !== current || update.busy) return;
      update.busy = true;
      try {
        while (sdkRoom.current === current && muteUpdate.current === update) {
          const requestedMuted = mutedRef.current;
          const actualMuted = !current.localParticipant.isMicrophoneEnabled;
          if (requestedMuted === actualMuted) {
            setMuted(actualMuted);
            return;
          }
          const state = session.current;
          const source = state?.livekit.Track.Source.Microphone;
          const creating =
            !requestedMuted && !!source && !current.localParticipant.getTrackPublication(source);
          const preferences = capturePreferences.current;
          try {
            await current.localParticipant.setMicrophoneEnabled(
              !requestedMuted,
              microphoneConstraints(preferences),
            );
          } catch (cause) {
            if (sdkRoom.current !== current || muteUpdate.current !== update) return;
            const confirmedMuted = !current.localParticipant.isMicrophoneEnabled;
            mutedRef.current = confirmedMuted;
            setMuted(confirmedMuted);
            setError(mediaError(cause));
            applyGate(current);
            return;
          }
          if (sdkRoom.current !== current || muteUpdate.current !== update) return;
          if (creating && source)
            await syncNoiseRemoval(
              current.localParticipant.getTrackPublication(source)?.audioTrack,
              preferences.noiseRemoval,
            );
          // LiveKit's unmute enables the track again; a closed push-to-talk gate must stay closed.
          applyGate(current);
          if (creating && state && source && current.localParticipant.getTrackPublication(source)) {
            state.microphone = microphoneSettings(preferences);
            // The device choice changed while the microphone was being created.
            if (!sameMicrophone(state.microphone, microphoneSettings(capturePreferences.current)))
              void queueDevices(current);
          }
          const confirmedMuted = !current.localParticipant.isMicrophoneEnabled;
          setMuted(confirmedMuted);
          if (confirmedMuted !== requestedMuted) {
            mutedRef.current = confirmedMuted;
            setError('Microphone state did not change. Try again.');
            return;
          }
        }
      } finally {
        update.busy = false;
      }
    },
    [applyGate, queueDevices],
  );

  // 0.57 (#3): while whispering, everyone else may still receive your camera and screen, not your microphone.
  // LiveKit enforces it on the server side, so the others' apps never get the sound.
  function applyWhisper(current: Room) {
    const target = whisperTo.current;
    const self = current.localParticipant;
    if (!target) {
      self.setTrackSubscriptionPermissions(true);
      return;
    }
    const notMicrophone = [...self.trackPublications.values()]
      .filter((publication) => publication.source !== 'microphone')
      .map((publication) => publication.trackSid);
    self.setTrackSubscriptionPermissions(false, [
      { participantIdentity: target, allowAll: true },
      ...[...current.remoteParticipants.keys()]
        .filter((identity) => identity !== target)
        .map((identity) => ({ participantIdentity: identity, allowedTrackSids: notMicrophone })),
    ]);
  }
  const setWhisper = useCallback((target: string | null) => {
    whisperTo.current = target;
    setWhispering(target);
    const current = sdkRoom.current;
    if (current) applyWhisper(current);
  }, []);
  // 0.58.2: only the share you pressed Watch on comes to you. LiveKit stops forwarding the others (and with dynacast
  // the sharer stops encoding a share nobody watches).
  const watchedShare = useRef<string | null>(null);
  function applyWatchedShare(current: Room) {
    for (const participant of current.remoteParticipants.values())
      for (const publication of participant.trackPublications.values())
        if (publication.source === 'screen_share' || publication.source === 'screen_share_audio')
          publication.setEnabled(sfuUserId(participant) === watchedShare.current);
  }
  const setWatchedShare = useCallback((userId: string | null) => {
    watchedShare.current = userId;
    const current = sdkRoom.current;
    if (current) applyWatchedShare(current);
  }, []);
  // LiveKit decides per viewer; nothing to do on the sharing side.
  const setShareAudience = useCallback(() => {}, []);

  const join = useCallback(
    async (type: 'channel' | 'conversation', id: string, video = false) => {
      leave();
      setError(null);
      setJoining(true);
      mediaInitializing.current = true;
      cameraWanted.current = video;
      capturePreferences.current = readMediaPreferences(userId);
      const currentGeneration = generation.current;
      let next: Room | null = null;
      try {
        // 0.68.3: a call in a chat is end-to-end encrypted when this app can (the chat gets a fresh key first).
        const encrypting = await prepareCall(type, id);
        if (generation.current !== currentGeneration) return false;
        // Voice channels are optional: the media SDK loads only when a member joins one — 0.61.3: together with the
        // ticket instead of after it.
        const [ticket, livekit] = await Promise.all([
          post<Ticket>(`/calls/${type}/${id}/token`, encrypting ? { e2ee: true } : {}),
          import('livekit-client'),
        ]);
        if (generation.current !== currentGeneration) return false;
        hookLiveKitLog(livekit);
        const { Room, RoomEvent, Track } = livekit;
        // Every frame is sealed with a key from the chat key the host pinned the call to; LiveKit only relays them.
        const secrets = await callKeys(id, ticket, encrypting);
        const e2eeModule = secrets ? await import('livekit-client/e2ee-worker?worker') : null;
        if (generation.current !== currentGeneration) return false;
        let encryption: {
          keyProvider: InstanceType<LiveKit['ExternalE2EEKeyProvider']>;
          worker: Worker;
        } | null = null;
        if (secrets && e2eeModule) {
          e2eeWorker.current = new e2eeModule.default();
          encryption = { keyProvider: new livekit.ExternalE2EEKeyProvider(), worker: e2eeWorker.current };
          await encryption.keyProvider.setKey(secrets.media);
        }
        // Media is rendered from MediaStream objects rather than RemoteTrack.attach(),
        // so LiveKit cannot observe tile visibility for adaptive subscriptions.
        next = new Room({ adaptiveStream: false, dynacast: true, ...(encryption && { encryption }) });
        sdkRoom.current = next;
        const activeRoom = next;
        // While the first connection is made, a failure is handled at connect() (which may retry through the relay).
        let connecting = true;
        const state: MediaSession = {
          room: activeRoom,
          livekit,
          local: { media: new MediaStream(), screen: new MediaStream() },
          remote: new Map(),
          published: [],
          microphone: null,
          camera: null,
          devicesPending: false,
          devices: Promise.resolve(),
        };
        session.current = state;
        muteUpdate.current = { room: activeRoom, busy: false };
        cameraUpdate.current = { room: activeRoom, busy: false };
        const onLocalChange = () => refreshLocal(activeRoom);
        const onRemoteChange = () => refreshRemote(activeRoom);
        const onAnyChange = () => {
          refreshRemote(activeRoom);
          refreshLocal(activeRoom);
        };
        activeRoom
          .on(RoomEvent.ParticipantConnected, onRemoteChange)
          .on(RoomEvent.ParticipantDisconnected, onRemoteChange)
          .on(RoomEvent.ParticipantMetadataChanged, onRemoteChange)
          // Published/unpublished keep flags right before (or without) a subscription.
          .on(RoomEvent.TrackPublished, onRemoteChange)
          .on(RoomEvent.TrackUnpublished, onRemoteChange)
          .on(RoomEvent.TrackSubscribed, onRemoteChange)
          .on(RoomEvent.TrackUnsubscribed, onRemoteChange)
          .on(RoomEvent.TrackMuted, onAnyChange)
          .on(RoomEvent.TrackUnmuted, onAnyChange)
          .on(RoomEvent.ConnectionQualityChanged, onRemoteChange)
          .on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
            // Only a fallback: speaking is normally measured locally (faster).
            if (sdkRoom.current !== activeRoom || localSpeaking.current) return;
            const keys = new Set<string>();
            const self = activeRoom.localParticipant;
            for (const speaker of speakers ?? []) {
              if (speaker === self || (self.identity && speaker.identity === self.identity))
                keys.add(LOCAL_PARTICIPANT_KEY);
              else if (activeRoom.remoteParticipants.has(speaker.identity)) keys.add(speaker.identity);
            }
            setSpeaking((current) => (sameSet(current, keys) ? current : keys.size ? keys : NO_SPEAKERS));
          })
          .on(RoomEvent.Reconnecting, () => {
            if (sdkRoom.current !== activeRoom) return;
            setReconnecting(true);
            refreshRemote(activeRoom);
          })
          .on(RoomEvent.Reconnected, () => {
            if (sdkRoom.current !== activeRoom) return;
            setReconnecting(false);
            onAnyChange();
          })
          .on(RoomEvent.LocalTrackPublished, onLocalChange)
          .on(RoomEvent.LocalTrackUnpublished, onLocalChange)
          // A whisper's "who may hear you" list has to cover new people and newly shared tracks.
          .on(RoomEvent.ParticipantConnected, () => whisperTo.current && applyWhisper(activeRoom))
          .on(RoomEvent.TrackSubscribed, () => applyWatchedShare(activeRoom))
          .on(RoomEvent.LocalTrackPublished, () => whisperTo.current && applyWhisper(activeRoom))
          .on(RoomEvent.ParticipantDisconnected, (participant?: Participant) => {
            if (whisperTo.current && participant?.identity === whisperTo.current) setWhisper(null);
          })
          // LiveKit restarts the microphone when the system default device changes.
          .on(RoomEvent.ActiveDeviceChanged, onLocalChange)
          .on(RoomEvent.Disconnected, (reason?: number) => {
            if (sdkRoom.current === activeRoom) {
              // 0.70.3: the reason number, for "Report a problem" (the message alone hid it).
              logProblem('call', `ended by the call server, reason ${reason ?? 'unknown'}`);
              if (connecting) return;
              leave();
              setError(callEndedError(reason));
            }
          });
        if (encryption) {
          // Frames that don't open (someone on another key): in the problem log once per call, not every frame.
          activeRoom.once(RoomEvent.EncryptionError, (cause: Error) =>
            logProblem('call', 'encryption error', cause),
          );
          await activeRoom.setE2EEEnabled(true);
        }
        try {
          await activeRoom.connect(ticket.url, ticket.token);
        } catch (cause) {
          // 0.70.6: the Android app couldn't open its websocket to the call server while it reached Orbit's server
          // fine — so a call that can't connect directly tries once more through Orbit's server (the relay).
          if (!ticket.relayUrl || !signalFailed(cause) || generation.current !== currentGeneration)
            throw cause;
          logProblem(
            'call',
            'the call server could not be reached directly; trying through the Orbit server',
            cause,
          );
          await activeRoom.connect(ticket.relayUrl, ticket.token);
        }
        connecting = false;
        if (generation.current !== currentGeneration) {
          await activeRoom.disconnect();
          return false;
        }
        setRoom({ type, id, video });
        setE2eeCode(secrets?.code ?? null);
        setJoining(false);
        refreshLocal(activeRoom);
        const initialMuteUpdate = muteUpdate.current;
        // Push-to-talk: the microphone is published even while the gate is closed (it stays silent),
        // so pressing the key never waits for a publish.
        if (!mutedRef.current && initialMuteUpdate) {
          initialMuteUpdate.busy = true;
          try {
            const preferences = capturePreferences.current;
            await activeRoom.localParticipant.setMicrophoneEnabled(true, microphoneConstraints(preferences));
            await syncNoiseRemoval(
              activeRoom.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack,
              preferences.noiseRemoval,
            );
            if (
              session.current === state &&
              activeRoom.localParticipant.getTrackPublication(Track.Source.Microphone)
            )
              state.microphone = microphoneSettings(preferences);
            refreshLocal(activeRoom);
            applyGate(activeRoom);
          } catch (cause) {
            // 0.80 (found by the Mac tour): no microphone (a Mac mini, a PC without a headset), or not allowed —
            // you stay in the call muted and can listen, instead of not getting in at all. Unmute tries again.
            if (!microphoneUnavailable(cause)) throw cause;
            mutedRef.current = true;
            setMuted(true);
            setError(`${mediaError(cause)} You joined muted, so you can still listen.`);
          } finally {
            initialMuteUpdate.busy = false;
          }
        }
        if (generation.current !== currentGeneration) {
          await activeRoom.disconnect();
          return false;
        }
        await applyMute(activeRoom);
        const requestedCamera = cameraWanted.current;
        await applyCamera(activeRoom);
        if (generation.current !== currentGeneration) {
          await activeRoom.disconnect();
          return false;
        }
        if (video && requestedCamera && !activeRoom.localParticipant.isCameraEnabled)
          throw new Error('Camera could not start');
        refreshLocal(activeRoom);
        refreshRemote(activeRoom);
        mediaInitializing.current = false;
        if (state.devicesPending) {
          state.devicesPending = false;
          void queueDevices(activeRoom);
        }
        return true;
      } catch (cause) {
        // 0.70.5: logged first — when LiveKit's Disconnected came before this (the call already ended), it was lost.
        logProblem('call', 'could not join', cause);
        if (generation.current !== currentGeneration) {
          if (next) await next.disconnect();
          return false;
        }
        if (next && sdkRoom.current === next) leave();
        setError(mediaError(cause));
        return false;
      } finally {
        if (generation.current === currentGeneration) {
          mediaInitializing.current = false;
          setJoining(false);
        }
      }
    },
    [leave, applyMute, applyCamera, applyGate, refreshLocal, refreshRemote, queueDevices, userId, setWhisper],
  );

  useEffect(() => {
    const activeRoom = sdkRoom.current;
    if (!room || !activeRoom || !statsWanted) return;
    let stopped = false;
    let sampling = false;
    const previousByParticipant = new Map<string, ReturnType<typeof sampleSfuInbound>['counters']>();
    const missingInboundSamples = new Map<string, number>();
    const sample = async () => {
      if (stopped || sampling || sdkRoom.current !== activeRoom) return;
      sampling = true;
      try {
        const participants = [...activeRoom.remoteParticipants.values()];
        const reports = await Promise.all(
          participants.map(async (participant) => {
            const tracks = await Promise.all(
              [...participant.trackPublications.values()].map(async (publication) => {
                if (!publication.track) return null;
                try {
                  const report = await publication.track.getRTCStatsReport();
                  return report ? { trackSid: publication.trackSid, report } : null;
                } catch {
                  return null;
                }
              }),
            );
            return {
              participant,
              tracks: tracks.filter(
                (track): track is { trackSid: string; report: RTCStatsReport } => track !== null,
              ),
            };
          }),
        );
        // 0.61: your own screen share as it leaves this PC (Connection details → "Your screen share").
        const screenTrack = [...activeRoom.localParticipant.trackPublications.values()].find(
          (publication) => publication.source === session.current?.livekit.Track.Source.ScreenShare,
        )?.track;
        const shareReport = screenTrack
          ? await screenTrack.getRTCStatsReport().catch(() => undefined)
          : undefined;
        if (stopped || sdkRoom.current !== activeRoom) return;
        setShareStats(shareReport ? readShareStats(shareReport) : null);
        const nextCounters = new Map<string, ReturnType<typeof sampleSfuInbound>['counters']>();
        const readings = new Map<string, ReturnType<typeof sampleSfuInbound>>();
        for (const { participant, tracks } of reports) {
          if (activeRoom.remoteParticipants.get(participant.identity) !== participant) continue;
          const reading = sampleSfuInbound(
            tracks,
            previousByParticipant.get(participant.identity) ?? new Map(),
          );
          nextCounters.set(participant.identity, reading.counters);
          readings.set(participant.identity, reading);
          missingInboundSamples.set(
            participant.identity,
            reading.hasInbound ? 0 : Math.min(3, (missingInboundSamples.get(participant.identity) ?? 0) + 1),
          );
        }
        previousByParticipant.clear();
        for (const [identity, counters] of nextCounters) previousByParticipant.set(identity, counters);
        for (const identity of missingInboundSamples.keys()) {
          if (!readings.has(identity)) missingInboundSamples.delete(identity);
        }
        setPeerStats((current) => {
          const next: Record<string, CallPeerStats> = {};
          for (const participant of activeRoom.remoteParticipants.values()) {
            const reading = readings.get(participant.identity);
            const before = current[participant.identity];
            next[participant.identity] = {
              peerId: participant.identity,
              transport: 'sfu',
              connectionState: connectionStateOf(participant, activeRoom.state),
              quality: participant.connectionQuality,
              sampledAt: reading?.hasRate ? Date.now() : (before?.sampledAt ?? null),
              rttMs: null,
              incomingKbps: reading?.incomingKbps ?? null,
              outgoingKbps: null,
              incomingLossPercent: reading?.incomingLossPercent ?? null,
              unavailable: (missingInboundSamples.get(participant.identity) ?? 0) >= 3,
            };
          }
          return next;
        });
      } catch {
        // A failed stats sample must not interrupt the call. A later sample can recover.
      } finally {
        sampling = false;
      }
    };
    void sample();
    const timer = window.setInterval(() => void sample(), 2000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      setShareStats(null);
    };
  }, [room, statsWanted]);

  const toggleMute = () => {
    mutedRef.current = !mutedRef.current;
    setError(null);
    const current = sdkRoom.current;
    if (current) void applyMute(current);
    else setMuted(mutedRef.current);
  };
  const toggleDeafen = () => setDeafened((value) => !value);
  const toggleCamera = () => {
    const current = sdkRoom.current;
    if (!current || !room) return;
    cameraWanted.current = !cameraWanted.current;
    setError(null);
    // A room can receive remote media before its first microphone publication finishes.
    // Queue the intent until startup completes instead of racing the initial publish/reset.
    if (mediaInitializing.current) {
      setCameraUpdating(true);
      return;
    }
    return applyCamera(current);
  };
  /**
   * While a share runs, every 4 s: the problem log gets a line when the share's codec, encoder or limit changes, and
   * an AV1 or H.264 share is checked: is the graphics card encoding it? Judged only while frames flow (nobody watching
   * = nothing encoded). AV1's first software sample re-applies the one layer; a second one sends the same capture
   * again as VP8 — no new pick of the screen — and this session stays off that codec (in software it's slower than
   * VP8). Measured for 0.67: when the graphics process dies the capture carries on, but the card's encoder doesn't
   * come back, not even for a new sender — so there is no second try on the card.
   */
  const watchShare = async (
    current: Room,
    currentGeneration: number,
    run: number,
    preset: ScreenPreset,
    systemAudio: boolean,
    codec: 'av1' | 'h264' | 'vp8',
  ) => {
    const state = session.current;
    if (!state) return;
    let previous = -1;
    let strikes = 0;
    let noted = '';
    let notedAt = 0;
    let stuckChecks = 0;
    let smallChecks = 0;
    let unstuckAt = 0;
    for (;;) {
      await new Promise((resolve) => window.setTimeout(resolve, 4000));
      if (sdkRoom.current !== current || generation.current !== currentGeneration || shareRun.current !== run)
        return;
      const track = current.localParticipant.getTrackPublication(
        state.livekit.Track.Source.ScreenShare,
      )?.videoTrack;
      if (!track) return;
      const report = await Promise.resolve()
        .then(() => track.getRTCStatsReport())
        .catch(() => undefined);
      const stats = report ? readShareStats(report) : null;
      if (stats) {
        // A new codec or encoder is always noted; a limit that flickers at most twice a minute.
        const encoder = `${stats.codec ?? '?'}${stats.hardware ? ' on the graphics card' : ''}`;
        const line = `${encoder}, held back by ${stats.limit}`;
        if (line !== noted && (!noted.startsWith(`${encoder},`) || Date.now() - notedAt > 30_000)) {
          noted = line;
          notedAt = Date.now();
          logProblem('share', `${stats.width}×${stats.height} at ${stats.fps ?? '?'} fps, ${line}`);
        }
      }
      // 0.68.2: a share Chromium shrank and never grew back (bug list) — reset it, at most once a minute.
      if (report) {
        const room = readShareRoom(report);
        const verdict = shareStuck(stats, room, SCREEN_PRESETS[preset].maxBitrate);
        stuckChecks = verdict === 'stuck' ? stuckChecks + 1 : 0;
        smallChecks = verdict === 'fine' ? 0 : smallChecks + 1;
        if (
          stats &&
          (stuckChecks >= SHARE_STUCK_CHECKS || smallChecks >= SHARE_SMALL_CHECKS) &&
          Date.now() - unstuckAt > 60_000
        ) {
          unstuckAt = Date.now();
          stuckChecks = smallChecks = 0;
          const free = room.availableBps === null ? '?' : `${Math.round(room.availableBps / 1000)} kbps`;
          logProblem(
            'share',
            `stayed small (${stats.width}×${stats.height} of ${room.capturedWidth} wide, held back by ${stats.limit}, ${free} free): reset to full size`,
          );
          await unstickShare(track.sender, SCREEN_PRESETS[preset].degradationPreference).catch(
            (cause: unknown) =>
              logProblem('share', `reset failed: ${cause instanceof Error ? cause.message : String(cause)}`),
          );
        }
      }
      if (codec === 'vp8') continue;
      const encoder = shareEncoder(report, `video/${codec}`);
      if (!encoder) continue;
      const flowing = previous >= 0 && encoder.frames > previous;
      previous = encoder.frames;
      if (!flowing) continue;
      strikes = encoder.hardware ? 0 : strikes + 1;
      if (strikes === 1 && codec === 'av1') await oneAv1Layer(track.sender).catch(() => undefined);
      if (strikes < 2) continue;
      if (codec === 'av1') av1FellBack = true;
      else h264FellBack = true;
      logProblem('share', `${codec === 'av1' ? 'AV1' : 'H.264'} ran in software, switched to VP8`);
      try {
        const options = {
          ...track.publishOptions,
          videoCodec: 'vp8' as const,
          scalabilityMode: undefined,
          backupCodec: false,
        };
        await current.localParticipant.unpublishTrack(track, false);
        if (sdkRoom.current !== current || generation.current !== currentGeneration) return track.stop();
        await current.localParticipant.publishTrack(track, {
          ...options,
          source: state.livekit.Track.Source.ScreenShare,
        });
        // The moment without a published video cleared these (see onLocalChange).
        setScreenPreset(preset);
        setScreenAudioRequested(systemAudio && current.localParticipant.isScreenShareEnabled);
      } catch (cause) {
        if (sdkRoom.current === current && generation.current === currentGeneration)
          setError(mediaError(cause));
        return;
      }
      codec = 'vp8';
    }
  };
  const toggleScreen = async () => {
    const current = sdkRoom.current;
    const state = session.current;
    if (!current || !state || state.room !== current || screenUpdate.current) return;
    screenUpdate.current = current;
    setScreenUpdating(true);
    const currentGeneration = generation.current;
    try {
      const preferences = readMediaPreferences(userId);
      const preset = SCREEN_PRESETS[preferences.screenPreset];
      const stopping = current.localParticipant.isScreenShareEnabled;
      // 0.67: AV1 where the card encodes it, else H.264 on the card, else VP8 on the processor. 0.68.3: LiveKit can't
      // encrypt AV1 end to end, so encrypted calls start at H.264.
      const av1 = !current.isE2EEEnabled && (await hardwareAv1());
      const codec = stopping ? null : av1 ? 'av1' : hardwareH264() ? 'h264' : null;
      const start = () =>
        current.localParticipant.setScreenShareEnabled(
          true,
          {
            // PC sound without voice processing, which would chop music and game audio.
            audio: preferences.systemAudio ? (screenAudioConstraints() as AudioCaptureOptions) : false,
            systemAudio: preferences.systemAudio ? 'include' : 'exclude',
            resolution: { width: preset.width, height: preset.height, frameRate: preset.frameRate },
            contentHint: preset.contentHint,
          },
          {
            // Both screen tracks get these options. Video ignores the audio fields and vice versa.
            screenShareEncoding: { maxBitrate: preset.maxBitrate, maxFramerate: preset.frameRate },
            // Rooms are small: one encode is much cheaper than simulcast layers and keeps the share smooth.
            simulcast: false,
            degradationPreference: preset.degradationPreference,
            // Shared sound is music/game audio: no DTX gaps, no RED, full stereo quality.
            audioPreset: state.livekit.AudioPresets.musicHighQualityStereo,
            dtx: false,
            red: false,
            forceStereo: true,
            // Friends whose Orbit or browser can't play the codec make LiveKit switch the share to the VP8 backup.
            ...(codec && {
              videoCodec: codec,
              backupCodec: {
                codec: 'vp8' as const,
                encoding: { maxBitrate: preset.maxBitrate, maxFramerate: preset.frameRate },
              },
            }),
          },
        );
      if (stopping) {
        await current.localParticipant.setScreenShareEnabled(false);
        logProblem('share', 'stopped');
      } else await (codec === 'h264' ? withH264High(start) : start());
      if (!stopping && current.localParticipant.isScreenShareEnabled) {
        const video = current.localParticipant.getTrackPublication(
          state.livekit.Track.Source.ScreenShare,
        )?.videoTrack;
        if (codec === 'av1') await oneAv1Layer(video?.sender).catch(() => undefined);
        logProblem(
          'share',
          `started: ${preferences.screenPreset}, ${codec ?? 'vp8'}, PC sound ${preferences.systemAudio ? 'on' : 'off'}`,
        );
        // Stop sharing doesn't fire this; a closed window or a capture that died does.
        video?.mediaStreamTrack?.addEventListener?.(
          'ended',
          () => logProblem('share', 'ended by itself: the shared window closed or its capture stopped'),
          { once: true },
        );
        void watchShare(
          current,
          currentGeneration,
          ++shareRun.current,
          preferences.screenPreset,
          preferences.systemAudio,
          codec ?? 'vp8',
        );
      }
      if (sdkRoom.current !== current || generation.current !== currentGeneration) {
        if (current.localParticipant.isScreenShareEnabled)
          await current.localParticipant.setScreenShareEnabled(false).catch(() => undefined);
        return;
      }
      setScreenSharing(current.localParticipant.isScreenShareEnabled);
      setScreenPreset(current.localParticipant.isScreenShareEnabled ? preferences.screenPreset : null);
      setScreenAudioRequested(current.localParticipant.isScreenShareEnabled && preferences.systemAudio);
    } catch (cause) {
      if (sdkRoom.current !== current || generation.current !== currentGeneration) return;
      setError(mediaError(cause));
    } finally {
      if (screenUpdate.current === current) {
        screenUpdate.current = null;
        setScreenUpdating(false);
      }
    }
  };

  /** Change the running share's resolution, frame rate and bitrate without picking the screen again. */
  const updateScreenQuality = async (preset: ScreenPreset) => {
    const current = sdkRoom.current;
    const state = session.current;
    if (!current || !state || state.room !== current || screenUpdate.current) return;
    if (!current.localParticipant.isScreenShareEnabled) return;
    const track = current.localParticipant.getTrackPublication(
      state.livekit.Track.Source.ScreenShare,
    )?.videoTrack;
    if (!track) return;
    const limits = SCREEN_PRESETS[preset];
    screenUpdate.current = current;
    setScreenUpdating(true);
    const currentGeneration = generation.current;
    try {
      const video = track.mediaStreamTrack;
      await video.applyConstraints({
        width: { ideal: limits.width, max: limits.width },
        height: { ideal: limits.height, max: limits.height },
        frameRate: { ideal: limits.frameRate, max: limits.frameRate },
      });
      video.contentHint = limits.contentHint;
      const encoding = { maxBitrate: limits.maxBitrate, maxFramerate: limits.frameRate };
      // LiveKit recomputes encodings from these options if the track is ever restarted.
      if (track.publishOptions)
        track.publishOptions = {
          ...track.publishOptions,
          screenShareEncoding: encoding,
          degradationPreference: limits.degradationPreference,
          // 0.61.2: an AV1 share's VP8 backup follows the new quality too (when LiveKit starts it later).
          ...(typeof track.publishOptions.backupCodec === 'object' && {
            backupCodec: { ...track.publishOptions.backupCodec, encoding },
          }),
        };
      const sender = track.sender;
      if (
        sender &&
        typeof sender.getParameters === 'function' &&
        typeof sender.setParameters === 'function'
      ) {
        const parameters = sender.getParameters();
        if (parameters.encodings?.length) {
          const top = parameters.encodings.length - 1;
          // One encoding without simulcast. With layers, only the top one gets the full bitrate.
          parameters.encodings = parameters.encodings.map((layer, index) =>
            index === top ? { ...layer, ...encoding } : { ...layer, maxFramerate: limits.frameRate },
          );
          parameters.degradationPreference = limits.degradationPreference;
          await sender.setParameters(parameters);
        }
      }
      // Keeps LiveKit's own copy in sync (it re-applies it to new senders).
      await track.setDegradationPreference(limits.degradationPreference);
      if (sdkRoom.current !== current || generation.current !== currentGeneration) return;
      setScreenPreset(preset);
    } catch (cause) {
      if (sdkRoom.current !== current || generation.current !== currentGeneration) return;
      setError(mediaError(cause));
    } finally {
      if (screenUpdate.current === current) {
        screenUpdate.current = null;
        setScreenUpdating(false);
      }
    }
  };

  const setTransmitGate = useCallback(
    (open: boolean) => {
      gateOpen.current = open;
      setTransmitGateState(open);
      const current = sdkRoom.current;
      if (current) applyGate(current);
    },
    [applyGate],
  );

  const switchDevices = useCallback(async () => {
    const current = sdkRoom.current;
    // Not in a call: the next join reads the saved choices.
    if (!current) return;
    await queueDevices(current);
  }, [queueDevices]);

  // Speaking, measured here: the server's active-speaker updates arrive too late for the ring.
  const microphoneTrack = room && local ? (local.getAudioTracks()[0] ?? null) : null;
  void localTracksVersion;
  useEffect(() => {
    const activeRoom = sdkRoom.current;
    if (!room || !activeRoom || typeof RTCRtpReceiver === 'undefined') return;
    localSpeaking.current = true;
    const meter = microphoneTrack ? createMicMeter(microphoneTrack) : null;
    const remoteMeters = createTrackMeters();
    const tracker = new SpeakingTracker();
    const timer = window.setInterval(() => {
      if (sdkRoom.current !== activeRoom) return;
      const source = session.current?.livekit.Track.Source.Microphone;
      const measured = new Set<string>();
      for (const participant of activeRoom.remoteParticipants.values()) {
        const track = source ? participant.getTrackPublication(source)?.track : undefined;
        const receiver = (track as { receiver?: RTCRtpReceiver } | undefined)?.receiver;
        const packetLevel = receiver ? receiverLevel([receiver]) : 0;
        // 0.53: the received voice measured here, straight away (the SFU doesn't pass on packet levels).
        const audio = (track as { mediaStreamTrack?: MediaStreamTrack } | undefined)?.mediaStreamTrack;
        const heard = audio && remoteMeters && audio.readyState === 'live' ? remoteMeters.level(audio) : null;
        if (audio && heard !== null) measured.add(audio.id);
        if (packetLevel > REMOTE_SPEAKING_LEVEL || (heard ?? 0) > LOCAL_SPEAKING_LEVEL)
          tracker.mark(participant.identity, 1, 0);
        // LiveKit's own detection only when nothing could be measured here (it arrives late).
        else if (heard === null && participant.isSpeaking) tracker.mark(participant.identity, 1, 0);
      }
      remoteMeters?.keep(measured);
      if (mutedRef.current || !gateOpen.current) tracker.clear(LOCAL_PARTICIPANT_KEY);
      // 0.71: the call server's "is speaking" too — a phone's own outline never showed from its meter alone.
      else
        tracker.mark(
          LOCAL_PARTICIPANT_KEY,
          Math.max(meter?.level() ?? 0, activeRoom.localParticipant.isSpeaking ? 1 : 0),
          LOCAL_SPEAKING_LEVEL,
        );
      const next = tracker.current(
        (key) => key === LOCAL_PARTICIPANT_KEY || activeRoom.remoteParticipants.has(key),
      );
      setSpeaking((current) => (sameSet(current, next) ? current : next.size ? next : NO_SPEAKERS));
    }, SPEAKING_POLL_MS);
    return () => {
      window.clearInterval(timer);
      meter?.close();
      remoteMeters?.close();
      localSpeaking.current = false;
    };
  }, [room, microphoneTrack]);

  const participants = useMemo<CallParticipant[]>(() => {
    if (!room) return [];
    // The local streams change in place; the version gives a new self entry when their tracks change.
    void localTracksVersion;
    const self: CallParticipant = {
      key: LOCAL_PARTICIPANT_KEY,
      userId,
      local: true,
      muted,
      deafened,
      cameraOn,
      screenSharing,
      media: local,
      screen,
    };
    return [self, ...remoteEntries];
  }, [
    room,
    userId,
    muted,
    deafened,
    cameraOn,
    screenSharing,
    local,
    screen,
    remoteEntries,
    localTracksVersion,
  ]);

  const extras: CallExtras = {
    participants,
    speaking,
    transmitGate,
    setTransmitGate,
    switchDevices,
    updateScreenQuality,
    whispering,
    setWhisper,
    setShareAudience,
    setWatchedShare,
    e2eeCode,
  };

  return {
    room,
    local,
    remote,
    peerStats,
    shareStats,
    screen,
    muted,
    deafened,
    screenSharing,
    screenUpdating,
    screenPreset,
    screenAudioRequested,
    cameraOn,
    cameraUpdating,
    reconnecting,
    joining,
    error,
    ...extras,
    join,
    leave,
    toggleMute,
    toggleDeafen,
    toggleScreen,
    toggleCamera,
    setError,
  };
}

/** The microphone is missing, refused or busy — not a problem with the call itself. */
function microphoneUnavailable(cause: unknown) {
  return (
    cause instanceof Error &&
    [
      'NotFoundError',
      'OverconstrainedError',
      'NotAllowedError',
      'SecurityError',
      'NotReadableError',
      'TrackStartError',
    ].includes(cause.name)
  );
}
