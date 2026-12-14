import type { ShareStats } from './sfuStats';
import {
  LOCAL_SPEAKING_LEVEL,
  REMOTE_SPEAKING_LEVEL,
  SPEAKING_HOLD_MS,
  SPEAKING_POLL_MS,
} from './speakingDetector';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { LOCAL_PARTICIPANT_KEY, type CallExtras, type CallParticipant } from './callTypes';
import {
  cameraConstraints,
  displayConstraints,
  limitScreenSenders,
  directCallLostError,
  mediaError,
  microphoneConstraints,
  readMediaPreferences,
  SCREEN_PRESETS,
  type ScreenPreset,
} from './mediaPreferences';
import { cleanMicrophone } from './noiseRemoval';
import { callKeys, prepareCall } from './e2ee';
import { logProblem } from './problemLog';
import { checkDescription, proveDescription } from '../shared/e2ee';

type CallRoom = { type: 'channel' | 'conversation'; id: string; video: boolean };
export type CallPeerStats = {
  peerId: string;
  connectionState: RTCPeerConnectionState;
  transport?: 'sfu';
  quality?: 'excellent' | 'good' | 'poor' | 'lost' | 'unknown';
  sampledAt: number | null;
  rttMs: number | null;
  incomingKbps: number | null;
  outgoingKbps: number | null;
  incomingLossPercent: number | null;
  unavailable: boolean;
};

type CounterSample = {
  timestamp: number;
  bytes: number | null;
  packetsReceived: number | null;
  packetsLost: number | null;
};

type MediaStats = RTCStats & {
  bytesReceived?: number;
  bytesSent?: number;
  packetsReceived?: number;
  packetsLost?: number;
  currentRoundTripTime?: number;
  roundTripTime?: number;
  selectedCandidatePairId?: string;
  nominated?: boolean;
  selected?: boolean;
  state?: string;
};

const numberOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const hasLocalOffer = (pc: RTCPeerConnection) => pc.signalingState === 'have-local-offer';

function emptyPeerStats(peerId: string, pc: RTCPeerConnection): CallPeerStats {
  return {
    peerId,
    connectionState: pc.connectionState,
    sampledAt: null,
    rttMs: null,
    incomingKbps: null,
    outgoingKbps: null,
    incomingLossPercent: null,
    unavailable: false,
  };
}

function summarizePeerStats(
  peerId: string,
  pc: RTCPeerConnection,
  report: RTCStatsReport,
  previous: Map<string, CounterSample>,
): { stats: CallPeerStats; counters: Map<string, CounterSample> } {
  const counters = new Map<string, CounterSample>();
  const entries: MediaStats[] = [];
  report.forEach((value) => entries.push(value as MediaStats));
  let incomingBitsPerSecond = 0;
  let outgoingBitsPerSecond = 0;
  let incomingRateSamples = 0;
  let outgoingRateSamples = 0;
  let receivedDelta = 0;
  let lostDelta = 0;
  let lossSamples = 0;

  for (const entry of entries) {
    if (entry.type !== 'inbound-rtp' && entry.type !== 'outbound-rtp') continue;
    const inbound = entry.type === 'inbound-rtp';
    const current: CounterSample = {
      timestamp: entry.timestamp,
      bytes: numberOrNull(inbound ? entry.bytesReceived : entry.bytesSent),
      packetsReceived: inbound ? numberOrNull(entry.packetsReceived) : null,
      packetsLost: inbound ? numberOrNull(entry.packetsLost) : null,
    };
    counters.set(entry.id, current);
    const before = previous.get(entry.id);
    if (!before || !Number.isFinite(current.timestamp)) continue;
    const seconds = (current.timestamp - before.timestamp) / 1000;
    if (seconds <= 0) continue;
    if (current.bytes !== null && before.bytes !== null && current.bytes >= before.bytes) {
      const bitsPerSecond = ((current.bytes - before.bytes) * 8) / seconds;
      if (inbound) {
        incomingBitsPerSecond += bitsPerSecond;
        incomingRateSamples++;
      } else {
        outgoingBitsPerSecond += bitsPerSecond;
        outgoingRateSamples++;
      }
    }
    if (
      inbound &&
      current.packetsReceived !== null &&
      before.packetsReceived !== null &&
      current.packetsLost !== null &&
      before.packetsLost !== null
    ) {
      const received = current.packetsReceived - before.packetsReceived;
      const lost = current.packetsLost - before.packetsLost;
      if (received >= 0 && lost >= 0 && received + lost > 0) {
        receivedDelta += received;
        lostDelta += lost;
        lossSamples++;
      }
    }
  }

  const selectedPairIds = new Set(
    entries
      .filter((entry) => entry.type === 'transport' && entry.selectedCandidatePairId)
      .map((entry) => entry.selectedCandidatePairId),
  );
  const candidatePair =
    entries.find((entry) => entry.type === 'candidate-pair' && selectedPairIds.has(entry.id)) ??
    entries.find(
      (entry) =>
        entry.type === 'candidate-pair' &&
        entry.state === 'succeeded' &&
        (entry.selected === true || entry.nominated === true),
    );
  const pairRtt = numberOrNull(candidatePair?.currentRoundTripTime);
  const remoteRtt = entries
    .filter((entry) => entry.type === 'remote-inbound-rtp')
    .map((entry) => numberOrNull(entry.roundTripTime))
    .find((value) => value !== null && value >= 0);
  const rttSeconds = pairRtt !== null && pairRtt >= 0 ? pairRtt : (remoteRtt ?? null);

  return {
    stats: {
      peerId,
      connectionState: pc.connectionState,
      sampledAt: Date.now(),
      rttMs: rttSeconds !== null ? Math.round(rttSeconds * 1000) : null,
      incomingKbps: incomingRateSamples ? Math.round(incomingBitsPerSecond / 100) / 10 : null,
      outgoingKbps: outgoingRateSamples ? Math.round(outgoingBitsPerSecond / 100) / 10 : null,
      incomingLossPercent:
        lossSamples && receivedDelta + lostDelta > 0
          ? Math.round((lostDelta / (receivedDelta + lostDelta)) * 1000) / 10
          : null,
      unavailable: false,
    },
    counters,
  };
}

/** Flags a peer reports about itself over the call:signal relay. Old clients ignore it. */
type PeerState = {
  userId: string;
  muted: boolean;
  deafened: boolean;
  cameraOn: boolean;
  screenSharing: boolean;
};

type Signal = {
  from: string;
  signal: {
    description?: RTCSessionDescriptionInit;
    candidate?: RTCIceCandidateInit;
    screenStopped?: string;
    restartRequested?: true;
    state?: PeerState;
    /** 0.68.3: in an encrypted call, proves `description`'s fingerprints came from someone holding the call's key. */
    proof?: string;
  };
};

/** 0.68.3: an encrypted call's connection setups carry a proof of their fingerprints (see shared/e2ee.ts). */
async function withProof(proof: CryptoKey | null | false, description: RTCSessionDescriptionInit | undefined) {
  return proof && description
    ? { description, proof: await proveDescription(proof, description) }
    : { description };
}

/** Validate a peer state signal; it comes from another client, so trust nothing. */
function readPeerState(value: unknown): PeerState | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  return {
    userId: typeof raw.userId === 'string' && raw.userId.length <= 128 ? raw.userId : '',
    muted: raw.muted === true,
    deafened: raw.deafened === true,
    cameraOn: raw.cameraOn === true,
    screenSharing: raw.screenSharing === true,
  };
}

const samePeerState = (a: PeerState | undefined, b: PeerState) =>
  !!a &&
  a.userId === b.userId &&
  a.muted === b.muted &&
  a.deafened === b.deafened &&
  a.cameraOn === b.cameraOn &&
  a.screenSharing === b.screenSharing;

/** Socket id → user id pairs from the call:join ack (newer servers only). */
function readServerParticipants(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!Array.isArray(value)) return result;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const { peerId, userId } = entry as Record<string, unknown>;
    if (typeof peerId === 'string' && typeof userId === 'string' && peerId && userId) result[peerId] = userId;
  }
  return result;
}

const hasLiveVideo = (stream: MediaStream | null) =>
  !!stream &&
  typeof stream.getVideoTracks === 'function' &&
  stream.getVideoTracks().some((track) => track.readyState === 'live');

/** Local tracks added after the last offer/answer have no m-line yet and need our own offer. */
const hasUnnegotiatedSenders = (pc: RTCPeerConnection) =>
  typeof pc.getTransceivers === 'function' &&
  pc.getTransceivers().some((transceiver) => transceiver.mid === null && !!transceiver.sender.track);

const sameKeys = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((key) => b.has(key));

const NO_SPEAKERS: ReadonlySet<string> = new Set();

const CALL_JOIN_TIMEOUT_MS = 8_000;
// The server disconnects sockets that send more than 128 call:signal events per 10 s,
// so state updates are batched: at most one batch per 250 ms and 10 batches per 10 s.
const STATE_SIGNAL_INTERVAL_MS = 250;
const STATE_SIGNAL_WINDOW_MS = 10_000;
const STATE_SIGNAL_MAX_PER_WINDOW = 10;
// getSynchronizationSources keeps the last packet's level; ignore sources that went quiet.
const SPEAKING_SOURCE_MAX_AGE_MS = 1_000;
const CALL_RECOVERY_WINDOW_MS = 30_000;
const CALL_RECOVERY_RETRY_MS = 2_000;
const OFFER_SETTLE_TIMEOUT_MS = 10_000;
const MEDIA_REPAIR_WINDOW_MS = 20_000;
const MEDIA_REPAIR_RETRY_MS = 5_000;
const MEDIA_REPAIRING_ERROR = 'Media connection interrupted. Repairing…';
const MEDIA_REPAIR_FAILED_ERROR = 'Media connection could not recover. Leave and rejoin the call.';

type PeerMediaRepair = {
  pc: RTCPeerConnection;
  attempts: number;
  inFlight: boolean;
  failed: boolean;
  retryTimer: number | null;
  deadlineTimer: number;
};

type OfferRequest = {
  resolve: (sent: boolean) => void;
  timeout: number;
  active: boolean;
  iceRestart: boolean;
};

type PeerNegotiation = {
  pc: RTCPeerConnection;
  requests: OfferRequest[];
  activeBatch: OfferRequest[];
  processing: boolean;
  makingOffer: boolean;
  settingRemoteAnswer: boolean;
  applyingRemoteDescriptions: number;
  ignoreOffer: boolean;
  localOfferIceRestart: boolean;
};

class CallJoinDeniedError extends Error {}

/** `statsWanted`: 0.52 — connection statistics are only sampled while someone looks at them. */
export function useCall(socket: Socket | null, userId: string, statsWanted = true) {
  const [room, setRoom] = useState<CallRoom | null>(null);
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
  const [e2eeCode, setE2eeCode] = useState<string | null>(null);
  // 0.68.3: whether this app asked to encrypt the call, and the key that proves its connection setups.
  const callSealing = useRef(false);
  // The proof key settles once the join answer is read: null = the call isn't encrypted, false = no call (yet).
  const callProof = useRef<Promise<CryptoKey | null | false>>(Promise.resolve(false));
  const [error, setError] = useState<string | null>(null);
  const [peerStats, setPeerStats] = useState<Record<string, CallPeerStats>>({});
  // Remote peers (socket ids) in the order their connections were created.
  const [peerOrder, setPeerOrder] = useState<string[]>([]);
  // Socket id → user id as reported by the server (call:join ack, call:peer-joined).
  const [peerUsers, setPeerUsers] = useState<Record<string, string>>({});
  // Flags each peer reported in its state signal.
  const [peerStates, setPeerStates] = useState<Record<string, PeerState>>({});
  // Bumped when tracks are added to or removed from a stream in place.
  const [trackVersion, setTrackVersion] = useState(0);
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(NO_SPEAKERS);
  const [transmitGate, setTransmitGateState] = useState(true);
  const mutedRef = useRef(false);
  const deafenedRef = useRef(false);
  const gateRef = useRef(true);
  const speakingRef = useRef<ReadonlySet<string>>(NO_SPEAKERS);
  const lastLoud = useRef(new Map<string, number>());
  const localMeter = useRef<{ analyser: AnalyserNode; samples: Float32Array<ArrayBuffer> } | null>(null);
  const watchedStreams = useRef(new WeakSet<MediaStream>());
  const sentStates = useRef(new WeakMap<RTCPeerConnection, string>());
  const stateThrottle = useRef<{ timer: number | null; sentAt: number[] }>({ timer: null, sentAt: [] });
  const broadcastStateRef = useRef<() => void>(() => undefined);
  const sendPeerStateRef = useRef<(peerId: string, pc: RTCPeerConnection) => boolean>(() => false);
  const appliedMicrophone = useRef('');
  const appliedCamera = useRef('');
  const deviceSwitch = useRef<Promise<void>>(Promise.resolve());
  const roomRef = useRef<CallRoom | null>(null);
  const localRef = useRef<MediaStream | null>(null);
  const screenRef = useRef<MediaStream | null>(null);
  const screenRequest = useRef(0);
  const screenBusy = useRef(false);
  const screenPresetRef = useRef<ScreenPreset>('balanced');
  const cameraWanted = useRef(false);
  const cameraOnRef = useRef(false);
  const cameraBusy = useRef(false);
  const pcs = useRef(new Map<string, RTCPeerConnection>());
  // 0.57 (#3): whisper — only this peer gets your microphone; the senders silenced for everyone else.
  const [whispering, setWhispering] = useState<string | null>(null);
  const whisperTo = useRef<string | null>(null);
  const whisperSilenced = useRef(new Set<RTCRtpSender>());
  /** Mutes the microphone sender toward every peer except the whisper target (replaceTrack, no renegotiation). */
  function applyWhisper() {
    const target = whisperTo.current;
    const microphone = localRef.current?.getAudioTracks()[0] ?? null;
    for (const [peerId, pc] of pcs.current)
      for (const sender of pc.getSenders()) {
        const silenced = whisperSilenced.current.has(sender);
        if (target && peerId !== target && microphone && sender.track === microphone) {
          whisperSilenced.current.add(sender);
          void sender.replaceTrack(null).catch(() => {});
        } else if (silenced && (!target || peerId === target)) {
          whisperSilenced.current.delete(sender);
          void sender.replaceTrack(microphone).catch(() => {});
        }
      }
  }
  const setWhisper = useCallback((target: string | null) => {
    whisperTo.current = target;
    setWhispering(target);
    applyWhisper();
  }, []);
  // 0.58.2: your screen share goes only to the people who pressed Watch (null = everyone: the host can't tell).
  const shareAudience = useRef<Set<string> | null>(null);
  const peerUsersRef = useRef(peerUsers);
  peerUsersRef.current = peerUsers;
  const peerStatesRef = useRef(peerStates);
  peerStatesRef.current = peerStates;
  const screenGoesTo = (peerId: string) =>
    !shareAudience.current ||
    shareAudience.current.has(peerUsersRef.current[peerId] || peerStatesRef.current[peerId]?.userId || '');
  const setShareAudience = useCallback((userIds: string[] | null) => {
    const next = userIds ? new Set(userIds) : null;
    const before = shareAudience.current;
    if (before === next || (before && next && before.size === next.size && [...next].every((id) => before.has(id))))
      return;
    shareAudience.current = next;
    const stream = screenRef.current;
    if (!stream) return;
    for (const [peerId, pc] of pcs.current)
      void limitScreenSenders(pc, stream, screenPresetRef.current, screenGoesTo(peerId)).catch(() => {});
  }, []);
  // The sharer decides who gets a share in direct calls; nothing to do on the watching side.
  const setWatchedShare = useCallback(() => {}, []);
  const negotiations = useRef(new Map<string, PeerNegotiation>());
  const flushOffersRef = useRef<(peerId: string, pc: RTCPeerConnection) => void>(() => undefined);
  const pendingIce = useRef(new Map<string, RTCIceCandidateInit[]>());
  const previousStats = useRef(new Map<string, Map<string, CounterSample>>());
  const statsGeneration = useRef(0);
  const callGeneration = useRef(0);
  const recoveryTimer = useRef<number | null>(null);
  const recoveryRetryTimer = useRef<number | null>(null);
  const recoveryInFlight = useRef<number | null>(null);
  const mediaRepairs = useRef(new Map<string, PeerMediaRepair>());
  const beginMediaRepairRef = useRef<(peerId: string, pc: RTCPeerConnection) => void>(() => undefined);

  const clearMediaRepair = useCallback((peerId: string, pc?: RTCPeerConnection) => {
    const repair = mediaRepairs.current.get(peerId);
    if (!repair || (pc && repair.pc !== pc)) return;
    window.clearTimeout(repair.deadlineTimer);
    if (repair.retryTimer !== null) window.clearTimeout(repair.retryTimer);
    mediaRepairs.current.delete(peerId);
    setError((current) => {
      if (current !== MEDIA_REPAIRING_ERROR && current !== MEDIA_REPAIR_FAILED_ERROR) return current;
      if ([...mediaRepairs.current.values()].some((remaining) => remaining.failed))
        return MEDIA_REPAIR_FAILED_ERROR;
      return mediaRepairs.current.size ? MEDIA_REPAIRING_ERROR : null;
    });
  }, []);

  const clearAllMediaRepairs = useCallback(() => {
    for (const repair of mediaRepairs.current.values()) {
      window.clearTimeout(repair.deadlineTimer);
      if (repair.retryTimer !== null) window.clearTimeout(repair.retryTimer);
    }
    mediaRepairs.current.clear();
  }, []);

  const clearRecoveryTimers = useCallback(() => {
    if (recoveryTimer.current !== null) window.clearTimeout(recoveryTimer.current);
    if (recoveryRetryTimer.current !== null) window.clearTimeout(recoveryRetryTimer.current);
    recoveryTimer.current = null;
    recoveryRetryTimer.current = null;
  }, []);

  const clearNegotiation = useCallback((peerId: string, pc?: RTCPeerConnection) => {
    const state = negotiations.current.get(peerId);
    if (!state || (pc && state.pc !== pc)) return;
    negotiations.current.delete(peerId);
    for (const request of [...state.requests, ...state.activeBatch]) {
      if (!request.active) continue;
      request.active = false;
      window.clearTimeout(request.timeout);
      request.resolve(false);
    }
    state.requests.length = 0;
    state.activeBatch.length = 0;
  }, []);

  const bumpTracks = useCallback(() => setTrackVersion((version) => version + 1), []);

  const publishSpeaking = useCallback((next: ReadonlySet<string>) => {
    if (sameKeys(speakingRef.current, next)) return;
    speakingRef.current = next;
    setSpeaking(next);
  }, []);

  /** A disabled track sends silence: muted or push-to-talk gate closed. Neither renegotiates. */
  const applyMicrophoneEnabled = useCallback(() => {
    localRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !mutedRef.current && gateRef.current;
    });
  }, []);

  const clearPeers = useCallback(() => {
    clearAllMediaRepairs();
    const stalePeers = [...pcs.current.values()];
    pcs.current.clear();
    for (const peerId of negotiations.current.keys()) clearNegotiation(peerId);
    for (const pc of stalePeers) pc.close();
    pendingIce.current.clear();
    previousStats.current.clear();
    for (const key of [...lastLoud.current.keys()])
      if (key !== LOCAL_PARTICIPANT_KEY) lastLoud.current.delete(key);
    setPeerStats({});
    setRemote({});
    setPeerOrder([]);
    setPeerUsers({});
    setPeerStates({});
  }, [clearAllMediaRepairs, clearNegotiation]);

  const signal = useCallback(
    (target: string, value: Signal['signal']) => {
      const current = roomRef.current;
      if (current && socket?.connected)
        socket.emit('call:signal', { type: current.type, id: current.id, target, signal: value });
    },
    [socket],
  );
  const makePeer = useCallback(
    (peerId: string) => {
      const existing = pcs.current.get(peerId);
      if (existing) return existing;
      let iceServers: RTCIceServer[] = [];
      try {
        iceServers = JSON.parse(
          localStorage.getItem(`nexus-ice-servers:${userId}`) ?? '[]',
        ) as RTCIceServer[];
      } catch {
        /* Keep LAN-only default. */
      }
      const pc = new RTCPeerConnection({ iceServers });
      pcs.current.set(peerId, pc);
      negotiations.current.set(peerId, {
        pc,
        requests: [],
        activeBatch: [],
        processing: false,
        makingOffer: false,
        settingRemoteAnswer: false,
        applyingRemoteDescriptions: 0,
        ignoreOffer: false,
        localOfferIceRestart: false,
      });
      setPeerStats((current) => ({ ...current, [peerId]: emptyPeerStats(peerId, pc) }));
      // The peer is a participant from now on, even before any of its tracks arrive.
      setPeerOrder((current) => (current.includes(peerId) ? current : [...current, peerId]));
      for (const track of localRef.current?.getTracks() ?? []) pc.addTrack(track, localRef.current!);
      for (const track of screenRef.current?.getTracks() ?? []) pc.addTrack(track, screenRef.current!);
      if (whisperTo.current) applyWhisper();
      pc.onicecandidate = (event) => {
        if (event.candidate && pcs.current.get(peerId) === pc)
          signal(peerId, { candidate: event.candidate.toJSON() });
      };
      pc.onsignalingstatechange = () => {
        if (pc.signalingState === 'stable' && pcs.current.get(peerId) === pc) {
          flushOffersRef.current(peerId, pc);
          // A newly added screen sender can have no encodings until renegotiation completes.
          if (pc.connectionState === 'connected' && screenRef.current)
            void limitScreenSenders(pc, screenRef.current, screenPresetRef.current, screenGoesTo(peerId)).catch(() => {
              if (pcs.current.get(peerId) === pc && screenRef.current)
                setError('Screen video is sharing, but its upload limit could not be applied.');
            });
        }
      };
      // The browser keeps one MediaStream object per remote stream and adds or removes
      // tracks in place (camera on/off), so the objects stay stable. Index 0 is the
      // peer's microphone (+ camera) stream: it is always negotiated first. Screen streams follow.
      pc.ontrack = (event) => {
        if (pcs.current.get(peerId) !== pc) return;
        const stream = event.streams[0] ?? new MediaStream([event.track]);
        if (!watchedStreams.current.has(stream) && typeof stream.addEventListener === 'function') {
          watchedStreams.current.add(stream);
          stream.addEventListener('addtrack', bumpTracks);
          stream.addEventListener('removetrack', bumpTracks);
        }
        setRemote((previous) => {
          if (pcs.current.get(peerId) !== pc) return previous;
          const streams = previous[peerId] ?? [];
          if (streams.some((existing) => existing.id === stream.id)) return previous;
          return { ...previous, [peerId]: [...streams, stream] };
        });
        // A new track in a known stream (for example a camera) changes no stream list.
        bumpTracks();
      };
      pc.onconnectionstatechange = () => {
        if (pcs.current.get(peerId) !== pc) return;
        if (pc.connectionState === 'connected') sendPeerStateRef.current(peerId, pc);
        if (pc.connectionState === 'connected' && screenRef.current)
          void limitScreenSenders(pc, screenRef.current, screenPresetRef.current, screenGoesTo(peerId)).catch(() => {
            if (pcs.current.get(peerId) === pc && screenRef.current)
              setError('Screen video is sharing, but its upload limit could not be applied.');
          });
        setPeerStats((current) =>
          current[peerId]
            ? { ...current, [peerId]: { ...current[peerId], connectionState: pc.connectionState } }
            : current,
        );
        // A transient ICE interruption does not fire ontrack again when media
        // resumes. Keep the stream references until the peer actually leaves
        // or the connection is replaced during call recovery.
        if (pc.connectionState === 'failed') beginMediaRepairRef.current(peerId, pc);
        if (pc.connectionState === 'connected') clearMediaRepair(peerId, pc);
      };
      return pc;
    },
    [signal, userId, clearMediaRepair, bumpTracks],
  );

  /** Tell one connected peer our flags, unless it already has exactly these. */
  const sendPeerState = useCallback(
    (peerId: string, pc: RTCPeerConnection) => {
      if (pcs.current.get(peerId) !== pc || pc.connectionState !== 'connected') return false;
      if (!roomRef.current || !socket?.connected) return false;
      const state: PeerState = {
        userId,
        muted: mutedRef.current,
        deafened: deafenedRef.current,
        cameraOn: cameraOnRef.current,
        screenSharing: !!screenRef.current,
      };
      const serialized = JSON.stringify(state);
      if (sentStates.current.get(pc) === serialized) return false;
      sentStates.current.set(pc, serialized);
      signal(peerId, { state });
      return true;
    },
    [signal, socket, userId],
  );

  useEffect(() => {
    sendPeerStateRef.current = sendPeerState;
    broadcastStateRef.current = () => {
      stateThrottle.current.timer = null;
      let sent = false;
      for (const [peerId, pc] of pcs.current) if (sendPeerState(peerId, pc)) sent = true;
      if (sent) stateThrottle.current.sentAt.push(Date.now());
    };
  }, [sendPeerState]);

  /** Send changed flags to every peer, batched so it can never trip the server's rate limit. */
  const scheduleStateBroadcast = useCallback(() => {
    const throttle = stateThrottle.current;
    if (throttle.timer !== null) return;
    const now = Date.now();
    throttle.sentAt = throttle.sentAt.filter((at) => now - at < STATE_SIGNAL_WINDOW_MS);
    const last = throttle.sentAt.at(-1);
    let delay = last === undefined ? 0 : Math.max(0, last + STATE_SIGNAL_INTERVAL_MS - now);
    if (throttle.sentAt.length >= STATE_SIGNAL_MAX_PER_WINDOW)
      delay = Math.max(delay, throttle.sentAt[0] + STATE_SIGNAL_WINDOW_MS - now);
    throttle.timer = window.setTimeout(() => broadcastStateRef.current(), delay);
  }, []);

  const cancelStateBroadcast = useCallback(() => {
    if (stateThrottle.current.timer !== null) window.clearTimeout(stateThrottle.current.timer);
    stateThrottle.current.timer = null;
  }, []);
  const flushOffers = useCallback(
    async (peerId: string, pc: RTCPeerConnection) => {
      const state = negotiations.current.get(peerId);
      if (
        !state ||
        state.pc !== pc ||
        state.processing ||
        pc.signalingState !== 'stable' ||
        !state.requests.length ||
        !socket?.connected ||
        !roomRef.current
      )
        return;
      state.processing = true;
      state.makingOffer = true;
      const batch = state.requests.splice(0).filter((request) => request.active);
      state.activeBatch = batch;
      const iceRestart = batch.some((request) => request.iceRestart);
      const stillCurrent = () =>
        negotiations.current.get(peerId) === state &&
        pcs.current.get(peerId) === pc &&
        socket.connected &&
        !!roomRef.current;
      const settle = (request: OfferRequest, sent: boolean) => {
        if (!request.active) return;
        request.active = false;
        window.clearTimeout(request.timeout);
        request.resolve(sent);
      };
      try {
        const description = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        if (!stillCurrent() || !batch.some((request) => request.active)) return;
        if (pc.signalingState !== 'stable') {
          state.requests.unshift(...batch.filter((request) => request.active));
          return;
        }
        state.localOfferIceRestart = iceRestart;
        await pc.setLocalDescription(description);
        if (!stillCurrent()) return;
        if (!batch.some((request) => request.active)) {
          // The deadline may expire while setLocalDescription is pending. Do
          // not strand an unsignaled local offer in have-local-offer.
          if (hasLocalOffer(pc)) await pc.setLocalDescription({ type: 'rollback' });
          return;
        }
        if (!hasLocalOffer(pc) || !pc.localDescription) {
          state.requests.unshift(...batch.filter((request) => request.active));
          return;
        }
        const sealed = await withProof(await callProof.current, pc.localDescription.toJSON());
        if (!stillCurrent()) return;
        signal(peerId, sealed);
        batch.forEach((request) => settle(request, true));
      } catch (cause) {
        if (!stillCurrent()) return;
        if (pc.signalingState !== 'stable') {
          state.requests.unshift(...batch.filter((request) => request.active));
        } else {
          batch.forEach((request) => settle(request, false));
          setError(cause instanceof Error ? cause.message : 'Call negotiation failed');
        }
      } finally {
        state.activeBatch = [];
        state.makingOffer = false;
        state.processing = false;
        if (stillCurrent() && pc.signalingState === 'stable' && state.requests.length)
          queueMicrotask(() => flushOffersRef.current(peerId, pc));
      }
    },
    [signal, socket],
  );

  useEffect(() => {
    flushOffersRef.current = (peerId, pc) => {
      void flushOffers(peerId, pc);
    };
  }, [flushOffers]);

  const offer = useCallback(
    (peerId: string, iceRestart = false): Promise<boolean> => {
      if (!socket?.connected || !roomRef.current) return Promise.resolve(false);
      const pc = makePeer(peerId);
      const state = negotiations.current.get(peerId);
      if (!state || state.pc !== pc) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const request: OfferRequest = {
          resolve,
          active: true,
          iceRestart,
          timeout: window.setTimeout(() => {
            if (!request.active) return;
            request.active = false;
            state.requests = state.requests.filter((queued) => queued !== request);
            resolve(false);
            if (negotiations.current.get(peerId) === state)
              setError((current) => current ?? 'Call negotiation timed out. Try the change again.');
          }, OFFER_SETTLE_TIMEOUT_MS),
        };
        state.requests.push(request);
        flushOffersRef.current(peerId, pc);
      });
    },
    [makePeer, socket],
  );

  const applyCamera = useCallback(async () => {
    const currentRoom = roomRef.current;
    const stream = localRef.current;
    if (!currentRoom || !stream || cameraBusy.current) return;
    const generation = callGeneration.current;
    const stillCurrent = () =>
      callGeneration.current === generation && roomRef.current === currentRoom && localRef.current === stream;
    cameraBusy.current = true;
    setCameraUpdating(true);
    try {
      while (stillCurrent() && cameraWanted.current !== cameraOnRef.current) {
        if (cameraWanted.current) {
          const constraints = cameraConstraints(readMediaPreferences(userId));
          const captured = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: constraints,
          });
          if (!stillCurrent() || !cameraWanted.current) {
            captured.getTracks().forEach((track) => track.stop());
            continue;
          }
          const tracks = captured.getVideoTracks().filter((track) => track.readyState !== 'ended');
          captured.getAudioTracks().forEach((track) => track.stop());
          if (!tracks.length) {
            captured.getTracks().forEach((track) => track.stop());
            throw new Error('Camera did not provide a video track');
          }
          const peers = [...pcs.current];
          try {
            for (const track of tracks) {
              stream.addTrack(track);
              track.addEventListener(
                'ended',
                () => {
                  if (localRef.current !== stream || !stream.getVideoTracks().includes(track)) return;
                  cameraWanted.current = false;
                  void applyCamera();
                },
                { once: true },
              );
            }
            for (const [, pc] of peers) for (const track of tracks) pc.addTrack(track, stream);
          } catch (cause) {
            for (const [, pc] of peers)
              for (const sender of pc.getSenders())
                if (sender.track && tracks.includes(sender.track)) pc.removeTrack(sender);
            for (const track of tracks) {
              if (stream.getVideoTracks().includes(track)) stream.removeTrack(track);
              track.stop();
            }
            throw cause;
          }
          appliedCamera.current = JSON.stringify(constraints);
          cameraOnRef.current = true;
          setCameraOn(true);
          if (socket?.connected) {
            const results = await Promise.all(peers.map(([peerId]) => offer(peerId)));
            if (stillCurrent() && results.some((sent) => !sent))
              setError('Camera change could not reach every peer. Try again.');
          }
        } else {
          const tracks = stream.getVideoTracks();
          const peers = [...pcs.current];
          for (const [, pc] of peers)
            for (const sender of pc.getSenders())
              if (sender.track && tracks.includes(sender.track)) pc.removeTrack(sender);
          for (const track of tracks) {
            stream.removeTrack(track);
            track.stop();
          }
          appliedCamera.current = '';
          cameraOnRef.current = false;
          setCameraOn(false);
          if (socket?.connected) {
            const results = await Promise.all(peers.map(([peerId]) => offer(peerId)));
            if (stillCurrent() && results.some((sent) => !sent))
              setError('Camera change could not reach every peer. Try again.');
          }
        }
      }
    } catch (cause) {
      if (stillCurrent()) {
        cameraWanted.current = cameraOnRef.current;
        setError(mediaError(cause));
      }
    } finally {
      // Still the same call (a signaling reconnect changes the generation but keeps capture):
      // release the camera controls so they do not stay stuck for the rest of the call.
      if (roomRef.current === currentRoom && localRef.current === stream) {
        if (!stillCurrent()) cameraWanted.current = cameraOnRef.current;
        cameraBusy.current = false;
        setCameraUpdating(false);
      }
    }
  }, [offer, socket, userId]);

  const runMediaRepair = useCallback(
    async (peerId: string, repair: PeerMediaRepair) => {
      const pc = repair.pc;
      if (
        mediaRepairs.current.get(peerId) !== repair ||
        repair.failed ||
        repair.inFlight ||
        repair.attempts >= 3 ||
        pcs.current.get(peerId) !== pc ||
        !socket?.connected ||
        !roomRef.current
      )
        return;
      const schedule = (delay: number) => {
        if (mediaRepairs.current.get(peerId) !== repair || repair.failed || repair.retryTimer !== null)
          return;
        repair.retryTimer = window.setTimeout(() => {
          repair.retryTimer = null;
          void runMediaRepair(peerId, repair);
        }, delay);
      };
      if (pc.signalingState !== 'stable') {
        schedule(1_000);
        return;
      }
      repair.inFlight = true;
      repair.attempts++;
      try {
        // One side creates the restart offer. The other asks it to do so,
        // avoiding two simultaneous restart offers after the same outage.
        if (socket.id && socket.id > peerId) signal(peerId, { restartRequested: true });
        else await offer(peerId, true);
      } catch {
        // A fresh attempt may succeed after signaling settles.
      } finally {
        repair.inFlight = false;
        if (repair.attempts < 3) schedule(MEDIA_REPAIR_RETRY_MS);
      }
    },
    [socket, signal, offer],
  );

  const beginMediaRepair = useCallback(
    (peerId: string, pc: RTCPeerConnection) => {
      if (!socket?.connected || !roomRef.current || pcs.current.get(peerId) !== pc) return;
      if (mediaRepairs.current.has(peerId)) return;
      const repair: PeerMediaRepair = {
        pc,
        attempts: 0,
        inFlight: false,
        failed: false,
        retryTimer: null,
        deadlineTimer: 0,
      };
      repair.deadlineTimer = window.setTimeout(() => {
        if (mediaRepairs.current.get(peerId) !== repair || pcs.current.get(peerId) !== pc) return;
        repair.failed = true;
        if (repair.retryTimer !== null) window.clearTimeout(repair.retryTimer);
        repair.retryTimer = null;
        setError(MEDIA_REPAIR_FAILED_ERROR);
      }, MEDIA_REPAIR_WINDOW_MS);
      mediaRepairs.current.set(peerId, repair);
      setError((current) => (current && current !== MEDIA_REPAIRING_ERROR ? current : MEDIA_REPAIRING_ERROR));
      void runMediaRepair(peerId, repair);
    },
    [socket, runMediaRepair],
  );

  useEffect(() => {
    beginMediaRepairRef.current = beginMediaRepair;
  }, [beginMediaRepair]);

  const leave = useCallback(() => {
    whisperTo.current = null;
    whisperSilenced.current.clear();
    setWhispering(null);
    statsGeneration.current++;
    callGeneration.current++;
    screenRequest.current++;
    screenBusy.current = false;
    cameraWanted.current = false;
    cameraOnRef.current = false;
    cameraBusy.current = false;
    recoveryInFlight.current = null;
    clearRecoveryTimers();
    cancelStateBroadcast();
    const current = roomRef.current;
    if (current && socket?.connected) socket.emit('call:leave', { type: current.type, id: current.id });
    roomRef.current = null;
    setRoom(null);
    callSealing.current = false;
    callProof.current = Promise.resolve(false);
    setE2eeCode(null);
    setReconnecting(false);
    clearPeers();
    lastLoud.current.clear();
    publishSpeaking(NO_SPEAKERS);
    appliedMicrophone.current = '';
    appliedCamera.current = '';
    localRef.current?.getTracks().forEach((track) => track.stop());
    screenRef.current?.getTracks().forEach((track) => track.stop());
    localRef.current = null;
    screenRef.current = null;
    setLocal(null);
    setScreen(null);
    setScreenSharing(false);
    setScreenUpdating(false);
    setScreenPreset(null);
    setScreenAudioRequested(false);
    setCameraOn(false);
    setCameraUpdating(false);
  }, [socket, clearPeers, clearRecoveryTimers, cancelStateBroadcast, publishSpeaking]);

  const joinOnSocket = useCallback(
    async (current: CallRoom, generation: number) => {
      if (!socket?.connected) throw new Error('Call signaling is unavailable');
      // 0.68.3: setups that arrive before the call's key is known wait for it; if it never comes they're dropped.
      let proofKnown: (proof: CryptoKey | null | false) => void = () => undefined;
      callProof.current = new Promise((resolve) => (proofKnown = resolve));
      try {
        const response = (await socket
          .timeout(CALL_JOIN_TIMEOUT_MS)
          .emitWithAck('call:join', {
            type: current.type,
            id: current.id,
            ...(callSealing.current && { e2ee: true }),
          })) as {
          peers?: string[];
          participants?: { peerId: string; userId: string }[];
          error?: string;
          e2eeEpoch?: number;
          e2eeNonce?: string;
        };
        if (callGeneration.current !== generation || roomRef.current !== current || !socket.connected)
          return false;
        if (response.error) throw new CallJoinDeniedError(response.error);
        // An encrypted call's keys come from the chat key and random value the host pinned the call to.
        // A call that can't be opened ends (like a refused join) rather than being retried as a lost connection.
        const secrets = await callKeys(current.id, response, callSealing.current).catch((cause: unknown) => {
          throw new CallJoinDeniedError(cause instanceof Error ? cause.message : 'The call couldn’t be opened.');
        });
        if (callGeneration.current !== generation || roomRef.current !== current) return false;
        proofKnown(secrets?.proof ?? null);
        setE2eeCode(secrets?.code ?? null);
        // Newer servers say who is behind each socket; older ones only send call:peer-joined later.
        const known = readServerParticipants(response.participants);
        if (Object.keys(known).length) setPeerUsers((users) => ({ ...users, ...known }));
        for (const peerId of response.peers ?? []) {
          if (callGeneration.current !== generation || roomRef.current !== current || !socket.connected)
            return false;
          if (!(await offer(peerId))) throw new Error('Could not negotiate the media connection');
        }
        return callGeneration.current === generation && roomRef.current === current && socket.connected;
      } finally {
        proofKnown(false);
      }
    },
    [socket, offer],
  );

  const attemptRecovery = useCallback(async () => {
    const current = roomRef.current;
    if (!current || !socket?.connected || recoveryTimer.current === null) return;
    const generation = callGeneration.current;
    if (recoveryInFlight.current === generation) return;
    recoveryInFlight.current = generation;
    try {
      const joined = await joinOnSocket(current, generation);
      if (!joined) return;
      clearRecoveryTimers();
      setReconnecting(false);
      setError(null);
    } catch (cause) {
      if (callGeneration.current !== generation || roomRef.current !== current) return;
      if (cause instanceof CallJoinDeniedError) {
        leave();
        setError(`Could not rejoin call: ${cause.message}`);
        return;
      }
      clearPeers();
      setError('Call connection lost. Reconnecting…');
      if (socket.connected && recoveryRetryTimer.current === null)
        recoveryRetryTimer.current = window.setTimeout(() => {
          recoveryRetryTimer.current = null;
          void attemptRecovery();
        }, CALL_RECOVERY_RETRY_MS);
    } finally {
      if (recoveryInFlight.current === generation) recoveryInFlight.current = null;
    }
  }, [socket, joinOnSocket, clearRecoveryTimers, clearPeers, leave]);

  useEffect(() => () => leave(), [leave]);

  useEffect(() => {
    if (!room || !statsWanted) return;
    const generation = statsGeneration.current;
    // Rates from a sample taken before a pause would be averaged over the whole pause.
    previousStats.current.clear();
    const inFlight = new Set<string>();
    let active = true;
    const poll = () => {
      for (const [peerId, pc] of pcs.current) {
        if (inFlight.has(peerId)) continue;
        if (typeof pc.getStats !== 'function') {
          setPeerStats((current) => ({
            ...current,
            [peerId]: { ...emptyPeerStats(peerId, pc), unavailable: true },
          }));
          continue;
        }
        inFlight.add(peerId);
        void pc
          .getStats()
          .then((report) => {
            if (!active || statsGeneration.current !== generation || pcs.current.get(peerId) !== pc) return;
            const result = summarizePeerStats(
              peerId,
              pc,
              report,
              previousStats.current.get(peerId) ?? new Map(),
            );
            previousStats.current.set(peerId, result.counters);
            setPeerStats((current) => ({ ...current, [peerId]: result.stats }));
          })
          .catch(() => {
            if (!active || statsGeneration.current !== generation || pcs.current.get(peerId) !== pc) return;
            previousStats.current.delete(peerId);
            setPeerStats((current) => ({
              ...current,
              [peerId]: { ...emptyPeerStats(peerId, pc), unavailable: true },
            }));
          })
          .finally(() => inFlight.delete(peerId));
      }
    };
    poll();
    const timer = window.setInterval(poll, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [room, statsWanted]);

  useEffect(() => {
    if (!socket) return;
    const onSignal = async ({ from, signal: payload }: Signal) => {
      const currentRoom = roomRef.current;
      if (!currentRoom || !socket.connected) return;
      // Signals come from other clients: ignore anything malformed or unknown.
      if (typeof from !== 'string' || !payload || typeof payload !== 'object') return;
      const generation = callGeneration.current;
      let peer: RTCPeerConnection | null = null;
      const stillCurrent = () =>
        roomRef.current === currentRoom &&
        callGeneration.current === generation &&
        socket.connected &&
        (!peer || pcs.current.get(from) === peer);
      try {
        if (payload.state !== undefined) {
          // Handled before descriptions and candidates; it never creates a connection.
          const state = readPeerState(payload.state);
          if (!state || !pcs.current.has(from)) return;
          setPeerStates((current) =>
            samePeerState(current[from], state) ? current : { ...current, [from]: state },
          );
        } else if (payload.screenStopped) {
          setRemote((previous) =>
            stillCurrent()
              ? {
                  ...previous,
                  [from]: (previous[from] ?? []).filter((stream) => stream.id !== payload.screenStopped),
                }
              : previous,
          );
        } else if (payload.restartRequested) {
          const pc = pcs.current.get(from);
          if (pc && (!socket.id || socket.id < from)) beginMediaRepairRef.current(from, pc);
        } else if (payload.description) {
          // 0.68.3: in an encrypted call a setup without a valid proof may carry the host's own fingerprint: refuse it.
          const proof = await callProof.current;
          if (proof === false || !stillCurrent()) return;
          if (proof && !(await checkDescription(proof, payload.description, payload.proof))) {
            if (!stillCurrent()) return;
            logProblem('call', 'refused a connection setup without a valid encryption proof');
            setError('Someone’s connection to this call couldn’t be verified as encrypted, so it was refused.');
            return;
          }
          const pc = (peer = makePeer(from));
          const negotiation = negotiations.current.get(from);
          if (!negotiation || negotiation.pc !== pc) return;
          if (payload.description.type === 'answer' && pc.signalingState !== 'have-local-offer') return;
          const isOffer = payload.description.type === 'offer';
          const collision =
            isOffer &&
            (negotiation.makingOffer || (pc.signalingState !== 'stable' && !negotiation.settingRemoteAnswer));
          const polite = !socket.id || socket.id > from;
          negotiation.ignoreOffer = !!collision && !polite;
          if (negotiation.ignoreOffer) return;
          const retryRolledBackOffer = !!collision && pc.signalingState === 'have-local-offer';
          const retryIceRestart = retryRolledBackOffer && negotiation.localOfferIceRestart;
          negotiation.settingRemoteAnswer = payload.description.type === 'answer';
          negotiation.applyingRemoteDescriptions++;
          try {
            // Modern WebRTC rolls back a local offer when a polite peer accepts
            // a colliding remote offer. The abandoned local changes need a new
            // offer after the answer, especially for a newly added screen track.
            await pc.setRemoteDescription(payload.description);
          } finally {
            negotiation.settingRemoteAnswer = false;
            negotiation.applyingRemoteDescriptions--;
          }
          if (!stillCurrent()) return;
          negotiation.ignoreOffer = false;
          if (payload.description.type === 'answer') negotiation.localOfferIceRestart = false;
          if (payload.description.type === 'answer' && pc.connectionState === 'connected')
            clearMediaRepair(from, pc);
          const candidates = pendingIce.current.get(from) ?? [];
          pendingIce.current.delete(from);
          for (const candidate of candidates) {
            try {
              await pc.addIceCandidate(candidate);
            } catch {
              // A candidate may belong to an offer rolled back during glare.
              // Connection state and the bounded repair path report real ICE failure.
            }
            if (!stillCurrent()) return;
          }
          if (payload.description.type === 'offer') {
            const answer = await pc.createAnswer();
            if (!stillCurrent()) return;
            await pc.setLocalDescription(answer);
            if (!stillCurrent()) return;
            const sealed = await withProof(await callProof.current, pc.localDescription?.toJSON());
            if (!stillCurrent()) return;
            signal(from, sealed);
            if (retryRolledBackOffer) void offer(from, retryIceRestart);
            // An answer cannot add m-lines. Tracks we already had when the peer offered
            // (camera on, screen shared before it joined) need an offer of our own.
            else if (hasUnnegotiatedSenders(pc)) void offer(from);
          }
          flushOffersRef.current(from, pc);
        } else if (payload.candidate) {
          const pc = (peer = makePeer(from));
          const negotiation = negotiations.current.get(from);
          if (
            pc.remoteDescription &&
            pc.signalingState !== 'have-local-offer' &&
            !negotiation?.applyingRemoteDescriptions &&
            !negotiation?.makingOffer &&
            !negotiation?.ignoreOffer
          ) {
            try {
              await pc.addIceCandidate(payload.candidate);
            } catch {
              // An ignored or rolled-back offer can leave stale ICE candidates.
            }
          } else {
            const queued = pendingIce.current.get(from) ?? [];
            pendingIce.current.set(from, [...queued, payload.candidate].slice(-64));
          }
        }
      } catch (cause) {
        if (!stillCurrent()) return;
        setError(cause instanceof Error ? cause.message : 'Call signaling failed');
      }
    };
    const onPeerLeft = ({ peerId }: { peerId: string }) => {
      const peer = pcs.current.get(peerId);
      pcs.current.delete(peerId);
      if (whisperTo.current === peerId) setWhisper(null);
      clearNegotiation(peerId, peer);
      clearMediaRepair(peerId, peer);
      peer?.close();
      pendingIce.current.delete(peerId);
      previousStats.current.delete(peerId);
      setPeerStats((current) => {
        const next = { ...current };
        delete next[peerId];
        return next;
      });
      setRemote((previous) => {
        const next = { ...previous };
        delete next[peerId];
        return next;
      });
      setPeerOrder((current) => (current.includes(peerId) ? current.filter((id) => id !== peerId) : current));
      setPeerUsers((current) => {
        if (!(peerId in current)) return current;
        const next = { ...current };
        delete next[peerId];
        return next;
      });
      setPeerStates((current) => {
        if (!(peerId in current)) return current;
        const next = { ...current };
        delete next[peerId];
        return next;
      });
      lastLoud.current.delete(peerId);
    };
    const onPeerJoined = (payload: { peerId?: unknown; userId?: unknown }) => {
      if (!roomRef.current || !payload || typeof payload !== 'object') return;
      const { peerId, userId: peerUserId } = payload;
      if (typeof peerId !== 'string' || typeof peerUserId !== 'string' || !peerId || !peerUserId) return;
      setPeerUsers((current) =>
        current[peerId] === peerUserId ? current : { ...current, [peerId]: peerUserId },
      );
    };
    const onRemoved = ({ type, id }: { type: CallRoom['type']; id: string }) => {
      if (roomRef.current?.type !== type || roomRef.current.id !== id) return;
      leave();
      setError('You no longer have access to this call');
    };
    const onDisconnect = () => {
      callGeneration.current++;
      recoveryInFlight.current = null;
      if (recoveryRetryTimer.current !== null) window.clearTimeout(recoveryRetryTimer.current);
      recoveryRetryTimer.current = null;
      const current = roomRef.current;
      if (!current) return;
      clearPeers();
      setReconnecting(true);
      setError('Lost the connection to the Orbit server. Reconnecting the call…');
      if (recoveryTimer.current === null)
        recoveryTimer.current = window.setTimeout(() => {
          if (roomRef.current !== current) return;
          leave();
          setError(directCallLostError());
        }, CALL_RECOVERY_WINDOW_MS);
    };
    const onConnect = () => {
      if (recoveryTimer.current !== null) void attemptRecovery();
    };
    socket.on('call:signal', onSignal);
    socket.on('call:peer-joined', onPeerJoined);
    socket.on('call:peer-left', onPeerLeft);
    socket.on('call:removed', onRemoved);
    socket.on('disconnect', onDisconnect);
    socket.on('connect', onConnect);
    return () => {
      socket.off('call:signal', onSignal);
      socket.off('call:peer-joined', onPeerJoined);
      socket.off('call:peer-left', onPeerLeft);
      socket.off('call:removed', onRemoved);
      socket.off('disconnect', onDisconnect);
      socket.off('connect', onConnect);
    };
  }, [
    socket,
    makePeer,
    setWhisper,
    signal,
    offer,
    leave,
    clearPeers,
    clearNegotiation,
    clearMediaRepair,
    attemptRecovery,
  ]);

  const join = useCallback(
    async (type: CallRoom['type'], id: string, video = false) => {
      if (!socket?.connected) {
        setError('Connect to the host before joining a call');
        return false;
      }
      leave();
      const generation = callGeneration.current;
      setError(null);
      try {
        // 0.68.3: a call in a chat is end-to-end encrypted when this app can (the chat gets a fresh key first).
        callSealing.current = await prepareCall(type, id);
        if (callGeneration.current !== generation) return false;
        const preferences = readMediaPreferences(userId);
        const microphone = microphoneConstraints(preferences);
        const camera = cameraConstraints(preferences);
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: microphone,
          video: video ? camera : false,
        });
        if (callGeneration.current !== generation) {
          stream.getTracks().forEach((track) => track.stop());
          return false;
        }
        const videoTracks = stream.getVideoTracks().filter((track) => track.readyState !== 'ended');
        if (video && !videoTracks.length) {
          stream.getTracks().forEach((track) => track.stop());
          throw new Error('Camera did not provide a video track');
        }
        // 0.58 (session 2 #13): the microphone goes out through Orbit's noise removal.
        const raw = stream.getAudioTracks()[0];
        if (raw) {
          const cleaned = await cleanMicrophone(raw, preferences.noiseRemoval);
          if (callGeneration.current !== generation) {
            cleaned.stop();
            stream.getTracks().forEach((track) => track.stop());
            return false;
          }
          if (cleaned !== raw) {
            stream.removeTrack(raw);
            stream.addTrack(cleaned);
          }
        }
        localRef.current = stream;
        applyMicrophoneEnabled();
        appliedMicrophone.current = JSON.stringify([microphone, preferences.noiseRemoval]);
        appliedCamera.current = videoTracks.length ? JSON.stringify(camera) : '';
        setLocal(stream);
        cameraOnRef.current = videoTracks.length > 0;
        cameraWanted.current = cameraOnRef.current;
        setCameraOn(cameraOnRef.current);
        for (const track of videoTracks) {
          track.addEventListener(
            'ended',
            () => {
              if (localRef.current !== stream || !stream.getVideoTracks().includes(track)) return;
              cameraWanted.current = false;
              void applyCamera();
            },
            { once: true },
          );
        }
        const current = { type, id, video };
        roomRef.current = current;
        setRoom(current);
        return await joinOnSocket(current, generation);
      } catch (cause) {
        if (callGeneration.current !== generation) return false;
        setError(mediaError(cause));
        leave();
        return false;
      }
    },
    [socket, leave, joinOnSocket, applyCamera, applyMicrophoneEnabled, userId],
  );

  const toggleMute = useCallback(() => {
    mutedRef.current = !mutedRef.current;
    applyMicrophoneEnabled();
    setMuted(mutedRef.current);
  }, [applyMicrophoneEnabled]);
  // A ref, so two toggles in one event (Discord rules in useHybridCall) see each other.
  const toggleDeafen = useCallback(() => {
    deafenedRef.current = !deafenedRef.current;
    setDeafened(deafenedRef.current);
  }, []);
  /** Push-to-talk: silence the microphone without muting. Local only, no signaling at all. */
  const setTransmitGate = useCallback(
    (open: boolean) => {
      gateRef.current = open;
      applyMicrophoneEnabled();
      setTransmitGateState(open);
    },
    [applyMicrophoneEnabled],
  );

  /** Swap one kind of local track everywhere it is sent, without renegotiation. */
  const replaceLocalTracks = useCallback(
    async (stream: MediaStream, previous: MediaStreamTrack[], next: MediaStreamTrack) => {
      // Swap the stable stream first so peers created meanwhile pick up the new track.
      for (const track of previous) stream.removeTrack(track);
      stream.addTrack(next);
      const senders = [...pcs.current.values()].flatMap((pc) =>
        pc.getSenders().filter((sender) => sender.track && previous.includes(sender.track)),
      );
      const results = await Promise.allSettled(
        senders.map((sender) =>
          typeof sender.replaceTrack === 'function' ? sender.replaceTrack(next) : Promise.resolve(),
        ),
      );
      previous.forEach((track) => track.stop());
      bumpTracks();
      return results.every((result) => result.status === 'fulfilled');
    },
    [bumpTracks],
  );

  const applyDevices = useCallback(async () => {
    const stream = localRef.current;
    const currentRoom = roomRef.current;
    if (!stream || !currentRoom) return;
    // Local capture survives signaling reconnects, so only leaving the call cancels a switch.
    const stillCurrent = () => roomRef.current === currentRoom && localRef.current === stream;
    const preferences = readMediaPreferences(userId);
    let reachedEveryone = true;
    try {
      const microphone = microphoneConstraints(preferences);
      const microphoneKey = JSON.stringify([microphone, preferences.noiseRemoval]);
      if (microphoneKey !== appliedMicrophone.current) {
        const captured = await navigator.mediaDevices.getUserMedia({ audio: microphone, video: false });
        const found = captured.getAudioTracks().find((track) => track.readyState !== 'ended');
        captured.getTracks().forEach((track) => {
          if (track !== found) track.stop();
        });
        // 0.58: a new microphone (or a new noise-removal setting) goes through the noise removal too.
        const next = found && (await cleanMicrophone(found, preferences.noiseRemoval));
        if (!stillCurrent()) {
          next?.stop();
          return;
        }
        if (!next) throw new Error('The microphone did not provide an audio track.');
        next.enabled = !mutedRef.current && gateRef.current;
        appliedMicrophone.current = microphoneKey;
        if (!(await replaceLocalTracks(stream, stream.getAudioTracks(), next))) reachedEveryone = false;
        // The gate may have changed while the device was opening.
        if (stillCurrent()) applyMicrophoneEnabled();
      }
      const camera = cameraConstraints(preferences);
      const cameraKey = JSON.stringify(camera);
      if (
        stillCurrent() &&
        cameraOnRef.current &&
        !cameraBusy.current &&
        cameraKey !== appliedCamera.current
      ) {
        cameraBusy.current = true;
        setCameraUpdating(true);
        try {
          const captured = await navigator.mediaDevices.getUserMedia({ audio: false, video: camera });
          const next = captured.getVideoTracks().find((track) => track.readyState !== 'ended');
          captured.getTracks().forEach((track) => {
            if (track !== next) track.stop();
          });
          if (!stillCurrent() || !cameraOnRef.current) {
            next?.stop();
            return;
          }
          if (!next) throw new Error('Camera did not provide a video track');
          appliedCamera.current = cameraKey;
          next.addEventListener(
            'ended',
            () => {
              if (localRef.current !== stream || !stream.getVideoTracks().includes(next)) return;
              cameraWanted.current = false;
              void applyCamera();
            },
            { once: true },
          );
          if (!(await replaceLocalTracks(stream, stream.getVideoTracks(), next))) reachedEveryone = false;
        } finally {
          if (stillCurrent()) {
            cameraBusy.current = false;
            setCameraUpdating(false);
            // A camera toggle during the switch waited for it.
            if (cameraWanted.current !== cameraOnRef.current) void applyCamera();
          }
        }
      }
      if (!reachedEveryone && stillCurrent())
        setError('The new device could not reach every peer. Leave and rejoin the call.');
    } catch (cause) {
      if (stillCurrent()) setError(mediaError(cause));
    }
  }, [userId, replaceLocalTracks, applyMicrophoneEnabled, applyCamera]);

  /** Re-read device preferences and apply them mid-call. Calls are serialized. */
  const switchDevices = useCallback(() => {
    const run = deviceSwitch.current.then(applyDevices);
    deviceSwitch.current = run.catch(() => undefined);
    return run;
  }, [applyDevices]);

  /** Change the running share's quality without opening the picker again. */
  const updateScreenQuality = useCallback(async (preset: ScreenPreset) => {
    const stream = screenRef.current;
    if (!stream) return;
    const limits = SCREEN_PRESETS[preset];
    const video = stream.getVideoTracks()[0];
    if (video) {
      try {
        await video.applyConstraints({
          width: { ideal: limits.width, max: limits.width },
          height: { ideal: limits.height, max: limits.height },
          frameRate: { ideal: limits.frameRate, max: limits.frameRate },
        });
      } catch {
        // Some capture sources reject new constraints; the encoder limits below still apply.
      }
      if (screenRef.current !== stream) return;
      video.contentHint = limits.contentHint;
    }
    screenPresetRef.current = preset;
    setScreenPreset(preset);
    await Promise.all(
      [...pcs.current].map(([peerId, pc]) => limitScreenSenders(pc, stream, preset, screenGoesTo(peerId))),
    ).catch(
      () => {
        if (screenRef.current === stream)
          setError('Screen video is sharing, but its upload limit could not be applied.');
      },
    );
  }, []);

  const toggleCamera = () => {
    if (!roomRef.current || !localRef.current) return;
    cameraWanted.current = !cameraWanted.current;
    setError(null);
    return applyCamera();
  };
  const toggleScreen = async () => {
    const currentRoom = roomRef.current;
    if (!currentRoom) return;
    const generation = callGeneration.current;
    if (screenRef.current) {
      screenRequest.current++;
      screenBusy.current = false;
      setScreenUpdating(false);
      const current = screenRef.current;
      const peers = [...pcs.current];
      for (const [peerId] of peers) signal(peerId, { screenStopped: current.id });
      for (const [, pc] of peers)
        for (const sender of pc.getSenders())
          if (sender.track && current.getTracks().includes(sender.track)) pc.removeTrack(sender);
      current.getTracks().forEach((track) => track.stop());
      screenRef.current = null;
      setScreen(null);
      setScreenSharing(false);
      setScreenPreset(null);
      setScreenAudioRequested(false);
      const results = await Promise.all(peers.map(([peerId]) => offer(peerId)));
      if (socket?.connected && roomRef.current === currentRoom && results.some((sent) => !sent))
        setError('Screen sharing change could not reach every peer. Try again.');
      return;
    }
    if (screenBusy.current) return;
    screenBusy.current = true;
    setScreenUpdating(true);
    const request = ++screenRequest.current;
    try {
      const preferences = readMediaPreferences(userId);
      const stream = await navigator.mediaDevices.getDisplayMedia(displayConstraints(preferences));
      if (
        callGeneration.current !== generation ||
        roomRef.current !== currentRoom ||
        screenRequest.current !== request
      ) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      if (!stream.getVideoTracks().some((track) => track.readyState !== 'ended')) {
        stream.getTracks().forEach((track) => track.stop());
        throw new Error('Screen capture did not provide a video track.');
      }
      screenRef.current = stream;
      screenPresetRef.current = preferences.screenPreset;
      setScreenPreset(preferences.screenPreset);
      setScreenAudioRequested(preferences.systemAudio);
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) videoTrack.contentHint = SCREEN_PRESETS[preferences.screenPreset].contentHint;
      setScreen(stream);
      setScreenSharing(true);
      stream.getVideoTracks()[0]?.addEventListener(
        'ended',
        () => {
          if (screenRef.current === stream) void toggleScreen();
        },
        { once: true },
      );
      const peers = [...pcs.current];
      for (const [, pc] of peers) for (const track of stream.getTracks()) pc.addTrack(track, stream);
      const results = await Promise.all(peers.map(([peerId]) => offer(peerId)));
      await Promise.all(
        peers.map(([peerId, pc]) => limitScreenSenders(pc, stream, preferences.screenPreset, screenGoesTo(peerId))),
      ).catch(() => {
        if (screenRef.current === stream)
          setError('Screen video is sharing, but its upload limit could not be applied.');
      });
      if (
        socket?.connected &&
        roomRef.current === currentRoom &&
        screenRef.current === stream &&
        results.some((sent) => !sent)
      )
        setError('Screen sharing could not reach every peer. Toggle sharing to retry.');
    } catch (cause) {
      if (callGeneration.current !== generation || roomRef.current !== currentRoom) return;
      setError(mediaError(cause));
    } finally {
      if (screenRequest.current === request) {
        screenBusy.current = false;
        setScreenUpdating(false);
      }
    }
  };

  // Tell peers about mute/deafen/camera/screen changes. The push-to-talk gate is not a flag.
  useEffect(() => {
    if (room) scheduleStateBroadcast();
  }, [room, muted, deafened, cameraOn, screenSharing, scheduleStateBroadcast]);

  // Local speaking: measure the microphone itself (remote levels come from RTP below).
  const microphoneTrack = room && local ? (local.getAudioTracks()[0] ?? null) : null;
  useEffect(() => {
    if (!microphoneTrack || typeof AudioContext !== 'function' || typeof MediaStream !== 'function') return;
    let context: AudioContext | null = null;
    try {
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(new MediaStream([microphoneTrack])).connect(analyser);
      void context.resume().catch(() => undefined);
      localMeter.current = { analyser, samples: new Float32Array(analyser.fftSize) };
    } catch {
      void context?.close().catch(() => undefined);
      return;
    }
    const meterContext = context;
    return () => {
      localMeter.current = null;
      void meterContext.close().catch(() => undefined);
    };
  }, [microphoneTrack]);

  useEffect(() => {
    if (!room) return;
    const fresh = (timestamp: unknown) =>
      typeof timestamp !== 'number' ||
      // Browsers disagree on the clock behind this timestamp; accept either.
      Math.min(Math.abs(performance.now() - timestamp), Math.abs(Date.now() - timestamp)) <=
        SPEAKING_SOURCE_MAX_AGE_MS;
    const poll = () => {
      const now = Date.now();
      const loud = lastLoud.current;
      for (const [peerId, pc] of pcs.current) {
        if (typeof pc.getReceivers !== 'function') continue;
        // Only the person's microphone counts, not the sound of a shared screen.
        const primary = remote[peerId]?.[0];
        const voice = new Set(
          typeof primary?.getAudioTracks === 'function'
            ? primary.getAudioTracks().map((track) => track.id)
            : [],
        );
        if (!voice.size) continue;
        let level = 0;
        for (const receiver of pc.getReceivers()) {
          if (receiver.track?.kind !== 'audio' || !voice.has(receiver.track.id)) continue;
          if (typeof receiver.getSynchronizationSources !== 'function') continue;
          for (const source of receiver.getSynchronizationSources())
            if (fresh(source.timestamp)) level = Math.max(level, source.audioLevel ?? 0);
        }
        if (level > REMOTE_SPEAKING_LEVEL) loud.set(peerId, now);
      }
      const meter = localMeter.current;
      if (!meter || mutedRef.current || !gateRef.current) loud.delete(LOCAL_PARTICIPANT_KEY);
      else {
        meter.analyser.getFloatTimeDomainData(meter.samples);
        let sum = 0;
        for (const sample of meter.samples) sum += sample * sample;
        if (Math.sqrt(sum / meter.samples.length) > LOCAL_SPEAKING_LEVEL)
          loud.set(LOCAL_PARTICIPANT_KEY, now);
      }
      const next = new Set<string>();
      for (const [key, at] of loud) {
        if (now - at > SPEAKING_HOLD_MS || (key !== LOCAL_PARTICIPANT_KEY && !pcs.current.has(key)))
          loud.delete(key);
        else next.add(key);
      }
      publishSpeaking(next);
    };
    const timer = window.setInterval(poll, SPEAKING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [room, remote, publishSpeaking]);

  const participants = useMemo<CallParticipant[]>(() => {
    if (!room) return [];
    // Remote tracks are added and removed inside the same stream objects; re-read them when they change.
    void trackVersion;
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
    const others = peerOrder.map((key): CallParticipant => {
      const streams = remote[key] ?? [];
      const media = streams[0] ?? null;
      const shared = streams[1] ?? null;
      const state = peerStates[key];
      const video = hasLiveVideo(media);
      return {
        key,
        // The server's mapping wins; the peer's own claim only fills the gap on old servers.
        userId: peerUsers[key] || state?.userId || '',
        local: false,
        muted: state?.muted ?? false,
        deafened: state ? state.deafened : null,
        cameraOn: state ? state.cameraOn && video : video,
        screenSharing: !!shared && (state ? state.screenSharing : true),
        media,
        screen: shared,
      };
    });
    return [self, ...others];
  }, [
    room,
    userId,
    muted,
    deafened,
    cameraOn,
    screenSharing,
    local,
    screen,
    peerOrder,
    remote,
    peerStates,
    peerUsers,
    trackVersion,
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
    // Direct calls don't show your share's numbers yet (0.61 reads them for LiveKit calls only).
    shareStats: null as ShareStats | null,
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
    // Direct calls show the call as soon as you join (only LiveKit calls wait for a connection).
    joining: false,
    error,
    join,
    leave,
    toggleMute,
    toggleDeafen,
    toggleScreen,
    toggleCamera,
    setError,
    ...extras,
  };
}
