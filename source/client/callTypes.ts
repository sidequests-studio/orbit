import type { ScreenPreset } from './mediaPreferences';

/** Participant key used for yourself in `participants` and `speaking`. */
export const LOCAL_PARTICIPANT_KEY = 'local';

/**
 * One person in the current call, independent of which tracks they publish.
 * Muted people and people without a camera are still listed.
 */
export type CallParticipant = {
  /** Transport key: 'local' for you, the socket id (mesh) or LiveKit identity (SFU) for others. Matches keys of `remote`. */
  key: string;
  /** Orbit user id; '' while a mesh peer is not identified yet. */
  userId: string;
  local: boolean;
  muted: boolean;
  /** null when the transport cannot know (UI may fill it from server voice state). */
  deafened: boolean | null;
  cameraOn: boolean;
  screenSharing: boolean;
  /**
   * Microphone (+ camera) tracks. The object stays the same for the participant's whole stay;
   * tracks are added/removed in place. The microphone track is kept while muted (it is silent).
   */
  media: MediaStream | null;
  /** Screen video (+ screen audio) tracks. Same stability rule as `media`. */
  screen: MediaStream | null;
};

/** Extra members both call transports (mesh and SFU) return, passed through by useHybridCall. */
export type CallExtras = {
  /** You first, then others in join order. Includes people with no tracks at all. */
  participants: CallParticipant[];
  /** Participant keys (including 'local') currently speaking. A new Set object whenever it changes. */
  speaking: ReadonlySet<string>;
  /** Push-to-talk gate. true = your mic may transmit (normal voice activity). */
  transmitGate: boolean;
  /** Push-to-talk: close the gate to send silence without changing `muted`. Never emits server events. */
  setTransmitGate: (open: boolean) => void;
  /** Re-read media preferences and apply microphone/camera device and processing changes mid-call. */
  switchDevices: () => Promise<void>;
  /** Change the quality of the share in progress without picking the screen again (best effort). */
  updateScreenQuality: (preset: ScreenPreset) => Promise<void>;
  /** 0.57 (#3): the participant key you whisper to (only they hear you), or null. */
  whispering: string | null;
  setWhisper: (key: string | null) => void;
  /** 0.58.2: who gets your screen share — Orbit user ids of the people who pressed Watch (null = everyone, for hosts
   *  that don't report watching). Direct calls send the share only to them. */
  setShareAudience: (userIds: string[] | null) => void;
  /** 0.58.2: the Orbit user whose share you watch (null = none). LiveKit calls pause every other share for you. */
  setWatchedShare: (userId: string | null) => void;
  /** 0.68.3: the 8-digit code everyone in an end-to-end encrypted call sees; null when the call isn't encrypted. */
  e2eeCode: string | null;
};
