// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { hookLiveKitLog, useSfuCall } from './useSfuCall';
import { DEFAULT_MEDIA_PREFERENCES, saveMediaPreferences } from './mediaPreferences';
import { problemLog } from './problemLog';
import { post } from './api';

type FakeMediaTrack = {
  kind?: string;
  id?: string;
  enabled?: boolean;
  readyState?: string;
  contentHint?: string;
  applyConstraints?: ReturnType<typeof vi.fn>;
};

type FakeSender = {
  getParameters: ReturnType<typeof vi.fn>;
  setParameters: ReturnType<typeof vi.fn>;
};

type FakeTrack = {
  mediaStreamTrack: FakeMediaTrack;
  getRTCStatsReport: ReturnType<typeof vi.fn>;
  restartTrack?: ReturnType<typeof vi.fn>;
  setDegradationPreference?: ReturnType<typeof vi.fn>;
  sender?: FakeSender;
  publishOptions?: Record<string, unknown>;
};

type FakePublication = {
  trackSid: string;
  source: string;
  isMuted?: boolean;
  track?: FakeTrack;
  audioTrack?: FakeTrack;
  videoTrack?: FakeTrack;
};

type FakeParticipant = {
  identity: string;
  metadata?: string;
  connectionQuality: 'good';
  trackPublications: Map<string, FakePublication>;
  readonly isMicrophoneEnabled?: boolean;
  readonly isCameraEnabled?: boolean;
  readonly isScreenShareEnabled?: boolean;
};

type FakeLocalParticipant = {
  identity: string;
  isMicrophoneEnabled: boolean;
  setMicrophoneEnabled: ReturnType<typeof vi.fn>;
  isCameraEnabled: boolean;
  setCameraEnabled: Mock<(enabled: boolean, options?: unknown) => Promise<void>>;
  isScreenShareEnabled: boolean;
  setScreenShareEnabled: ReturnType<typeof vi.fn>;
  unpublishTrack: ReturnType<typeof vi.fn>;
  publishTrack: ReturnType<typeof vi.fn>;
  trackPublications: Map<string, FakePublication>;
  getTrackPublication: (source: string) => FakePublication | undefined;
};

type FakeRoomHandle = {
  fire: (event: string, ...args: unknown[]) => void;
  disconnect: ReturnType<typeof vi.fn>;
  switchActiveDevice: ReturnType<typeof vi.fn>;
  remoteParticipants: Map<string, FakeParticipant>;
  localParticipant: FakeLocalParticipant;
};

const sdk = vi.hoisted(() => {
  let serial = 0;
  const mediaTrack = (kind: 'audio' | 'video', id = `${kind}-${++serial}`): FakeMediaTrack => ({
    kind,
    id,
    enabled: true,
    readyState: 'live',
    contentHint: '',
    applyConstraints: vi.fn(async () => undefined),
  });
  /** A LocalTrack-like fake. Like LiveKit, a restart replaces the MediaStreamTrack. */
  const localTrack = (kind: 'audio' | 'video'): FakeTrack => {
    const track: FakeTrack = {
      mediaStreamTrack: mediaTrack(kind),
      getRTCStatsReport: vi.fn(),
      setDegradationPreference: vi.fn(async () => undefined),
    };
    track.restartTrack = vi.fn(async () => {
      track.mediaStreamTrack.readyState = 'ended';
      track.mediaStreamTrack = mediaTrack(kind);
    });
    return track;
  };
  const publication = (source: string, kind: 'audio' | 'video'): FakePublication => {
    const track = localTrack(kind);
    return {
      trackSid: `${source}-${++serial}`,
      source,
      isMuted: false,
      track,
      ...(kind === 'audio' ? { audioTrack: track } : { videoTrack: track }),
    };
  };
  return {
    rooms: [] as FakeRoomHandle[],
    microphoneStartup: null as null | (() => Promise<void>),
    mediaTrack,
    publication,
  };
});

vi.mock('./api', () => ({ post: vi.fn(async () => ({ url: 'wss://media.example', token: 'token' })) }));
// 0.68.3: call encryption has its own tests (server/e2ee-calls.test.ts); these calls aren't encrypted.
vi.mock('./e2ee', () => ({ prepareCall: vi.fn(async () => false), callKeys: vi.fn() }));

vi.mock('livekit-client', () => {
  class FakeRoom {
    state = 'connected';
    remoteParticipants = new Map<string, FakeParticipant>();
    localParticipant: FakeLocalParticipant;
    listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    disconnect = vi.fn(async () => undefined);
    switchActiveDevice = vi.fn(async () => true);

    constructor() {
      const participant: FakeLocalParticipant = {
        identity: 'nexus-user-me',
        trackPublications: new Map(),
        isScreenShareEnabled: false,
        isMicrophoneEnabled: false,
        isCameraEnabled: false,
        getTrackPublication: (source: string) =>
          [...participant.trackPublications.values()].find((publication) => publication.source === source),
        // Like LiveKit: the first enable publishes a track, later calls mute/unmute it.
        setMicrophoneEnabled: vi.fn(async (enabled: boolean) => {
          if (sdk.microphoneStartup) await sdk.microphoneStartup();
          let publication = participant.getTrackPublication('microphone');
          if (enabled && !publication) {
            publication = sdk.publication('microphone', 'audio');
            participant.trackPublications.set(publication.trackSid, publication);
          }
          if (publication?.track) {
            publication.isMuted = !enabled;
            publication.track.mediaStreamTrack.enabled = enabled;
          }
          participant.isMicrophoneEnabled = enabled;
        }),
        setCameraEnabled: vi.fn(async (enabled: boolean) => {
          let publication = participant.getTrackPublication('camera');
          if (enabled && !publication) {
            publication = sdk.publication('camera', 'video');
            participant.trackPublications.set(publication.trackSid, publication);
          }
          if (publication) publication.isMuted = !enabled;
          participant.isCameraEnabled = enabled;
        }),
        setScreenShareEnabled: vi.fn(async (enabled: boolean) => {
          if (enabled && !participant.getTrackPublication('screen')) {
            const publication = sdk.publication('screen', 'video');
            publication.track!.sender = {
              getParameters: vi.fn(() => ({
                transactionId: 't1',
                encodings: [{ maxBitrate: 1, maxFramerate: 1 }],
              })),
              setParameters: vi.fn(async () => undefined),
            };
            publication.track!.publishOptions = { simulcast: false };
            participant.trackPublications.set(publication.trackSid, publication);
          }
          if (!enabled) {
            for (const [sid, publication] of participant.trackPublications)
              if (publication.source === 'screen' || publication.source === 'screen-audio')
                participant.trackPublications.delete(sid);
          }
          participant.isScreenShareEnabled = enabled;
        }),
        unpublishTrack: vi.fn(async (track: FakeTrack) => {
          for (const [sid, publication] of participant.trackPublications)
            if (publication.track === track) participant.trackPublications.delete(sid);
        }),
        publishTrack: vi.fn(async (track: FakeTrack, options: { source: string }) => {
          const publication = {
            trackSid: `${options.source}-again`,
            source: options.source,
            isMuted: false,
            track,
            videoTrack: track,
          };
          participant.trackPublications.set(publication.trackSid, publication);
        }),
      };
      this.localParticipant = participant;
      sdk.rooms.push(this);
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      const listeners = this.listeners.get(event) ?? new Set();
      listeners.add(listener);
      this.listeners.set(event, listeners);
      return this;
    }

    async connect() {}

    fire(event: string, ...args: unknown[]) {
      for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }
  }

  return {
    Room: FakeRoom,
    setLogExtension: vi.fn(),
    LogLevel: { info: 2 },
    RoomEvent: {
      ParticipantConnected: 'ParticipantConnected',
      ParticipantDisconnected: 'ParticipantDisconnected',
      ParticipantMetadataChanged: 'ParticipantMetadataChanged',
      TrackPublished: 'TrackPublished',
      TrackUnpublished: 'TrackUnpublished',
      TrackSubscribed: 'TrackSubscribed',
      TrackUnsubscribed: 'TrackUnsubscribed',
      TrackMuted: 'TrackMuted',
      TrackUnmuted: 'TrackUnmuted',
      ConnectionQualityChanged: 'ConnectionQualityChanged',
      ActiveSpeakersChanged: 'ActiveSpeakersChanged',
      ActiveDeviceChanged: 'ActiveDeviceChanged',
      Reconnecting: 'Reconnecting',
      Reconnected: 'Reconnected',
      LocalTrackPublished: 'LocalTrackPublished',
      LocalTrackUnpublished: 'LocalTrackUnpublished',
      Disconnected: 'Disconnected',
    },
    Track: {
      Source: {
        Microphone: 'microphone',
        Camera: 'camera',
        ScreenShare: 'screen',
        ScreenShareAudio: 'screen-audio',
      },
    },
    AudioPresets: { musicHighQualityStereo: { maxBitrate: 128_000 } },
    ConnectionState: { Connected: 'connected', Disconnected: 'disconnected' },
  };
});

class FakeMediaStream {
  static created = 0;
  id = `stream-${++FakeMediaStream.created}`;
  tracks: FakeMediaTrack[] = [];
  addTrack(track: FakeMediaTrack) {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  }
  removeTrack(track: FakeMediaTrack) {
    this.tracks = this.tracks.filter((item) => item !== track);
  }
  getTracks() {
    return [...this.tracks];
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === 'video');
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === 'audio');
  }
}

/** A remote participant whose flags follow its publications, like LiveKit's getters. */
function remoteParticipant(
  identity: string,
  publications: FakePublication[] = [],
  metadata?: string,
): FakeParticipant {
  const trackPublications = new Map(publications.map((publication) => [publication.trackSid, publication]));
  const enabled = (source: string) => {
    const publication = [...trackPublications.values()].find((item) => item.source === source);
    return !!publication && !publication.isMuted;
  };
  return {
    identity,
    metadata,
    connectionQuality: 'good',
    trackPublications,
    get isMicrophoneEnabled() {
      return enabled('microphone');
    },
    get isCameraEnabled() {
      return enabled('camera');
    },
    get isScreenShareEnabled() {
      return [...trackPublications.values()].some((item) => item.source === 'screen');
    },
  };
}

function remotePublication(source: string, kind: 'audio' | 'video', isMuted = false): FakePublication {
  return {
    trackSid: `${source}-${kind}-${Math.random()}`,
    source,
    isMuted,
    track: { mediaStreamTrack: sdk.mediaTrack(kind), getRTCStatsReport: vi.fn() },
  };
}

afterEach(() => {
  cleanup();
  sdk.rooms.length = 0;
  sdk.microphoneStartup = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

function report(timestamp: number, bytesReceived: number, packetsReceived: number, packetsLost: number) {
  return new Map([
    [
      'inbound',
      { id: 'inbound', type: 'inbound-rtp', timestamp, bytesReceived, packetsReceived, packetsLost },
    ],
  ]) as unknown as RTCStatsReport;
}

describe('LiveKit call connection status', () => {
  it('queues a camera request while the initial microphone publishes and keeps the requested camera on', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    let finishMicrophone!: () => void;
    const microphone = new Promise<void>((resolve) => {
      finishMicrophone = resolve;
    });
    sdk.microphoneStartup = () => microphone;
    const { result } = renderHook(() => useSfuCall());
    let joining!: Promise<boolean>;
    act(() => {
      joining = result.current.join('channel', 'voice-startup', false);
    });
    await waitFor(() => expect(result.current.room?.id).toBe('voice-startup'));
    act(() => {
      result.current.toggleCamera();
    });
    expect(result.current.cameraUpdating).toBe(true);
    expect(sdk.rooms[0].localParticipant.setCameraEnabled).not.toHaveBeenCalled();
    act(() => sdk.rooms[0].fire('LocalTrackPublished'));
    await act(async () => {
      finishMicrophone();
      await joining;
    });
    expect(result.current.cameraOn).toBe(true);
    expect(result.current.cameraUpdating).toBe(false);
    expect(sdk.rooms[0].localParticipant.setCameraEnabled.mock.calls.map(([enabled]) => enabled)).toEqual([
      true,
    ]);
  });
  it('0.61.3: says it is connecting from Join until the room is up', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    let joined!: Promise<boolean>;
    act(() => {
      joined = result.current.join('channel', 'voice-1');
    });
    expect(result.current.joining).toBe(true);
    expect(result.current.room).toBeNull();
    await act(async () => {
      await joined;
    });
    expect(result.current.joining).toBe(false);
    expect(result.current.room).toMatchObject({ type: 'channel', id: 'voice-1' });
    act(() => result.current.leave());
    expect(result.current.joining).toBe(false);
  });

  it('uses account device choices and the requested screen quality through LiveKit', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    saveMediaPreferences('media-user', {
      ...DEFAULT_MEDIA_PREFERENCES,
      microphoneId: 'usb-mic',
      cameraId: 'usb-camera',
      cameraQuality: '1080p',
      screenPreset: 'sharp',
      systemAudio: false,
      noiseSuppression: false,
    });
    const { result } = renderHook(() => useSfuCall('media-user'));
    await act(async () => result.current.join('conversation', 'dm-1', true));
    const participant = sdk.rooms[0].localParticipant;
    expect(participant.setMicrophoneEnabled).toHaveBeenCalledWith(true, {
      deviceId: { exact: 'usb-mic' },
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
    });
    expect(participant.setCameraEnabled).toHaveBeenCalledWith(true, {
      deviceId: { exact: 'usb-camera' },
      resolution: { width: 1920, height: 1080, frameRate: 30 },
    });
    await act(async () => result.current.toggleScreen());
    expect(result.current.screenSharing).toBe(true);
    expect(result.current.screenAudioRequested).toBe(false);
    expect(result.current.screenPreset).toBe('sharp');
    expect(participant.setScreenShareEnabled).toHaveBeenCalledWith(
      true,
      {
        audio: false,
        systemAudio: 'exclude',
        resolution: { width: 1920, height: 1080, frameRate: 15 },
        contentHint: 'detail',
      },
      {
        screenShareEncoding: { maxBitrate: 3_500_000, maxFramerate: 15 },
        simulcast: false,
        degradationPreference: 'maintain-resolution',
        audioPreset: { maxBitrate: 128_000 },
        dtx: false,
        red: false,
        forceStereo: true,
      },
    );
  });

  it('shares PC sound without voice processing and keeps motion presets smooth', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    saveMediaPreferences('media-user', {
      ...DEFAULT_MEDIA_PREFERENCES,
      screenPreset: 'motion',
      systemAudio: true,
    });
    const { result } = renderHook(() => useSfuCall('media-user'));
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;
    await act(async () => result.current.toggleScreen());
    expect(result.current.screenAudioRequested).toBe(true);
    const [enabled, capture, publish] = participant.setScreenShareEnabled.mock.calls[0];
    expect(enabled).toBe(true);
    expect(capture).toEqual({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        restrictOwnAudio: true,
      },
      systemAudio: 'include',
      resolution: { width: 1920, height: 1080, frameRate: 60 },
      contentHint: 'motion',
    });
    expect(publish).toMatchObject({
      screenShareEncoding: { maxBitrate: 6_000_000, maxFramerate: 60 },
      simulcast: false,
      degradationPreference: 'maintain-framerate',
      dtx: false,
      red: false,
      forceStereo: true,
    });

    await act(async () => result.current.toggleScreen());
    expect(participant.setScreenShareEnabled).toHaveBeenLastCalledWith(false);
    expect(result.current.screenSharing).toBe(false);
    expect(result.current.screenPreset).toBeNull();
  });

  it('0.61.2: shares in one AV1 layer with a VP8 backup where the graphics card encodes AV1', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const encodingInfo = vi.fn(async () => ({ supported: true, smooth: true, powerEfficient: true }));
    vi.stubGlobal('navigator', { ...navigator, mediaCapabilities: { encodingInfo } });
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;
    await act(async () => result.current.toggleScreen());
    expect(encodingInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'webrtc',
        video: expect.objectContaining({ contentType: 'video/AV1' }),
      }),
    );
    expect(participant.setScreenShareEnabled.mock.calls[0][2]).toMatchObject({
      videoCodec: 'av1',
      backupCodec: { codec: 'vp8', encoding: { maxBitrate: 2_500_000, maxFramerate: 30 } },
      simulcast: false,
    });
    // LiveKit forces L1T3 for shared screens (software in Chromium): Orbit sets one layer on the running sender.
    const sender = participant.getTrackPublication('screen')!.videoTrack!.sender!;
    expect(sender.setParameters).toHaveBeenCalledWith(
      expect.objectContaining({ encodings: [expect.objectContaining({ scalabilityMode: 'L1T1' })] }),
    );
    await act(async () => result.current.toggleScreen());
    vi.unstubAllGlobals();
  });

  /** A stats report with the share's AV1 encode; `frames` grows on every call while `flowing`. */
  const av1Report = (hardware: boolean, flowing = true) => {
    let frames = 0;
    return () =>
      Promise.resolve(
        new Map<string, unknown>([
          [
            'o',
            {
              type: 'outbound-rtp',
              kind: 'video',
              codecId: 'c',
              framesEncoded: flowing ? (frames += 200) : 0,
              powerEfficientEncoder: hardware,
            },
          ],
          ['c', { type: 'codec', mimeType: 'video/AV1' }],
        ]),
      );
  };

  it('0.61.2: never judges a share nobody receives (no frames), and keeps a hardware AV1 share', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const encodingInfo = vi.fn(async () => ({ supported: true, smooth: true, powerEfficient: true }));
    vi.stubGlobal('navigator', { ...navigator, mediaCapabilities: { encodingInfo } });
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await act(async () => result.current.toggleScreen());
    const track = participant.getTrackPublication('screen')!.videoTrack!;
    track.getRTCStatsReport.mockImplementation(av1Report(false, false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    track.getRTCStatsReport.mockImplementation(av1Report(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    vi.useRealTimers();
    expect(participant.unpublishTrack).not.toHaveBeenCalled();
    await act(async () => result.current.toggleScreen());
    vi.unstubAllGlobals();
  });

  it('0.61.2: switches a share whose AV1 runs in software to VP8 without a new pick, then stays on VP8', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const encodingInfo = vi.fn(async () => ({ supported: true, smooth: true, powerEfficient: true }));
    vi.stubGlobal('navigator', { ...navigator, mediaCapabilities: { encodingInfo } });
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await act(async () => result.current.toggleScreen());
    const track = participant.getTrackPublication('screen')!.videoTrack!;
    track.getRTCStatsReport.mockImplementation(av1Report(false));
    const layerCalls = track.sender!.setParameters.mock.calls.length;
    // 1st sample: baseline; 2nd: software → one layer again; 3rd: still software → VP8.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(participant.unpublishTrack).not.toHaveBeenCalled();
    expect(track.sender!.setParameters.mock.calls.length).toBe(layerCalls + 1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    vi.useRealTimers();
    expect(participant.unpublishTrack).toHaveBeenCalledWith(track, false);
    expect(participant.publishTrack).toHaveBeenCalledWith(
      track,
      expect.objectContaining({
        videoCodec: 'vp8',
        backupCodec: false,
        scalabilityMode: undefined,
        source: 'screen',
      }),
    );
    expect(participant.setScreenShareEnabled).toHaveBeenCalledTimes(1);
    expect(result.current.screenPreset).toBe('balanced');
    // The next share in this session doesn't try AV1 again.
    await act(async () => result.current.toggleScreen());
    await act(async () => result.current.toggleScreen());
    expect(participant.setScreenShareEnabled.mock.calls.at(-1)![2]).not.toHaveProperty('videoCodec');
    vi.unstubAllGlobals();
  });

  /** A PC whose graphics card encodes H.264: "High" is among the send codecs (software H.264 is Baseline only). */
  const stubH264Card = () => {
    const codecs = [
      { mimeType: 'video/VP8' },
      { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=42e01f' },
      { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=640032' },
    ];
    const setCodecPreferences = vi.fn();
    class FakeConnection {
      addTransceiver(kind: string) {
        return { kind, setCodecPreferences };
      }
    }
    vi.stubGlobal('RTCRtpSender', { getCapabilities: () => ({ codecs }) });
    vi.stubGlobal('RTCPeerConnection', FakeConnection);
    return { FakeConnection, setCodecPreferences, codecs };
  };
  const h264Report = (hardware: boolean) => {
    let frames = 0;
    return () =>
      Promise.resolve(
        new Map<string, unknown>([
          [
            'o',
            {
              type: 'outbound-rtp',
              kind: 'video',
              codecId: 'c',
              framesEncoded: (frames += 200),
              powerEfficientEncoder: hardware,
              frameWidth: 1920,
              frameHeight: 1080,
              framesPerSecond: 60,
              qualityLimitationReason: 'none',
            },
          ],
          ['c', { type: 'codec', mimeType: 'video/H264' }],
        ]),
      );
  };

  it('0.67: shares in H.264 High where the graphics card encodes it, and keeps a hardware share', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { FakeConnection, setCodecPreferences, codecs } = stubH264Card();
    const { problemLog } = await import('./problemLog');
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;
    // LiveKit adds the share's sender while it publishes.
    const publish = participant.setScreenShareEnabled.getMockImplementation() as (
      ...values: unknown[]
    ) => Promise<void>;
    participant.setScreenShareEnabled.mockImplementation(async (...values: unknown[]) => {
      if (values[0]) new FakeConnection().addTransceiver('video');
      return publish(...values);
    });
    const untouched = FakeConnection.prototype.addTransceiver;
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await act(async () => result.current.toggleScreen());
    expect(participant.setScreenShareEnabled.mock.calls[0][2]).toMatchObject({
      videoCodec: 'h264',
      backupCodec: { codec: 'vp8' },
      simulcast: false,
    });
    // High is the only H.264 offered, so the server can't pick the software one; the patch is gone afterwards.
    expect(setCodecPreferences).toHaveBeenCalledWith([codecs[2], codecs[0]]);
    expect(FakeConnection.prototype.addTransceiver).toBe(untouched);
    const track = participant.getTrackPublication('screen')!.videoTrack!;
    track.getRTCStatsReport.mockImplementation(h264Report(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    vi.useRealTimers();
    expect(participant.unpublishTrack).not.toHaveBeenCalled();
    expect(problemLog()).toContain('share: started: balanced, h264, PC sound on');
    expect(problemLog()).toContain(
      'share: 1920×1080 at 60 fps, H.264 on the graphics card, held back by none',
    );
    await act(async () => result.current.toggleScreen());
    expect(problemLog()).toContain('share: stopped');
    vi.unstubAllGlobals();
  });

  it('0.67: switches a share whose H.264 runs in software to VP8, then stays on VP8', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    stubH264Card();
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await act(async () => result.current.toggleScreen());
    const track = participant.getTrackPublication('screen')!.videoTrack!;
    track.getRTCStatsReport.mockImplementation(h264Report(false));
    // 1st sample: baseline; 2nd and 3rd: software → VP8.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    vi.useRealTimers();
    expect(participant.publishTrack).toHaveBeenCalledWith(
      track,
      expect.objectContaining({ videoCodec: 'vp8', backupCodec: false, source: 'screen' }),
    );
    expect(participant.setScreenShareEnabled).toHaveBeenCalledTimes(1);
    await act(async () => result.current.toggleScreen());
    await act(async () => result.current.toggleScreen());
    expect(participant.setScreenShareEnabled.mock.calls.at(-1)![2]).not.toHaveProperty('videoCodec');
    vi.unstubAllGlobals();
  });

  it('changes the quality of a running share without picking the screen again', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;

    // Not sharing: nothing happens.
    await act(async () => result.current.updateScreenQuality('motion'));
    expect(participant.setScreenShareEnabled).not.toHaveBeenCalled();
    expect(result.current.screenPreset).toBeNull();

    await act(async () => result.current.toggleScreen());
    expect(result.current.screenPreset).toBe('balanced');
    const track = participant.getTrackPublication('screen')!.videoTrack!;
    await act(async () => result.current.updateScreenQuality('motion'));

    expect(participant.setScreenShareEnabled).toHaveBeenCalledTimes(1);
    expect(track.mediaStreamTrack.applyConstraints).toHaveBeenCalledWith({
      width: { ideal: 1920, max: 1920 },
      height: { ideal: 1080, max: 1080 },
      frameRate: { ideal: 60, max: 60 },
    });
    expect(track.mediaStreamTrack.contentHint).toBe('motion');
    expect(track.sender!.setParameters).toHaveBeenCalledWith({
      transactionId: 't1',
      encodings: [{ maxBitrate: 6_000_000, maxFramerate: 60 }],
      degradationPreference: 'maintain-framerate',
    });
    expect(track.setDegradationPreference).toHaveBeenCalledWith('maintain-framerate');
    expect(track.publishOptions).toMatchObject({
      screenShareEncoding: { maxBitrate: 6_000_000, maxFramerate: 60 },
      degradationPreference: 'maintain-framerate',
    });
    expect(result.current.screenPreset).toBe('motion');
    expect(result.current.screenUpdating).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('blocks overlapping screen requests and disables an old capture that resolves after leaving', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const participant = sdk.rooms[0].localParticipant;
    let finish!: () => void;
    participant.setScreenShareEnabled.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            participant.isScreenShareEnabled = true;
            resolve();
          };
        }),
    );
    let request!: Promise<void>;
    act(() => {
      request = result.current.toggleScreen();
    });
    expect(result.current.screenUpdating).toBe(true);
    await act(async () => result.current.toggleScreen());
    expect(participant.setScreenShareEnabled).toHaveBeenCalledTimes(1);
    act(() => result.current.leave());
    await act(async () => {
      finish();
      await request;
    });
    expect(participant.setScreenShareEnabled).toHaveBeenLastCalledWith(false);
    expect(result.current.screenSharing).toBe(false);
    expect(result.current.screenUpdating).toBe(false);
  });

  it('reports a successful video join and toggles the camera through LiveKit', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    let joined = false;
    await act(async () => {
      joined = await result.current.join('conversation', 'dm-1', true);
    });
    const participant = sdk.rooms[0].localParticipant;
    expect(joined).toBe(true);
    expect(result.current.cameraOn).toBe(true);
    expect(participant.setCameraEnabled).toHaveBeenCalledWith(true, {
      resolution: { width: 1280, height: 720, frameRate: 30 },
    });

    await act(async () => result.current.toggleCamera());
    expect(result.current.cameraOn).toBe(false);
    expect(result.current.cameraUpdating).toBe(false);
    expect(participant.setCameraEnabled).toHaveBeenLastCalledWith(false, expect.any(Object));

    await act(async () => result.current.toggleCamera());
    expect(result.current.cameraOn).toBe(true);
    expect(participant.setCameraEnabled).toHaveBeenLastCalledWith(true, expect.any(Object));
  });

  it('0.80: joins muted (to listen) when there is no microphone, and still fails on other problems', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    sdk.microphoneStartup = async () => {
      throw Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    };
    const { result } = renderHook(() => useSfuCall());
    let joined = false;
    await act(async () => {
      joined = await result.current.join('channel', 'voice-1');
    });
    expect(joined).toBe(true);
    expect(result.current.room).toMatchObject({ type: 'channel', id: 'voice-1' });
    expect(result.current.muted).toBe(true);
    expect(result.current.error).toMatch(/You joined muted, so you can still listen/);
    act(() => result.current.leave());
    // Muted carries over to the next join (as always): unmute, so the next join publishes the microphone.
    act(() => result.current.toggleMute());

    sdk.microphoneStartup = async () => {
      throw new Error('The call server went away');
    };
    await act(async () => {
      joined = await result.current.join('channel', 'voice-1');
    });
    expect(joined).toBe(false);
    expect(result.current.room).toBeNull();
  });

  it('keeps the camera indicator truthful after a rejected change', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const participant = sdk.rooms[0].localParticipant;
    participant.setCameraEnabled.mockRejectedValueOnce(new Error('Camera permission denied'));

    await act(async () => result.current.toggleCamera());
    expect(result.current.cameraOn).toBe(false);
    expect(result.current.cameraUpdating).toBe(false);
    expect(result.current.error).toBe('Camera permission denied');
    expect(participant.isCameraEnabled).toBe(false);
  });

  it('serializes rapid camera changes and ignores a stale failure after leave', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const participant = sdk.rooms[0].localParticipant;
    let finishEnable: (() => void) | undefined;
    participant.setCameraEnabled.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishEnable = () => {
            participant.isCameraEnabled = true;
            resolve();
          };
        }),
    );
    act(() => {
      void result.current.toggleCamera();
      void result.current.toggleCamera();
    });
    expect(result.current.cameraUpdating).toBe(true);
    await act(async () => finishEnable?.());
    expect(participant.setCameraEnabled.mock.calls.map(([enabled]) => enabled)).toEqual([true, false]);
    expect(result.current.cameraOn).toBe(false);

    let rejectEnable: ((cause: Error) => void) | undefined;
    participant.setCameraEnabled.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectEnable = reject;
        }),
    );
    act(() => {
      void result.current.toggleCamera();
      result.current.leave();
    });
    await act(async () => rejectEnable?.(new Error('Old room failed')));
    expect(result.current.room).toBeNull();
    expect(result.current.cameraOn).toBe(false);
    expect(result.current.cameraUpdating).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('turns off camera capture that completes after leaving', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const participant = sdk.rooms[0].localParticipant;
    let finishEnable: (() => void) | undefined;
    participant.setCameraEnabled.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishEnable = () => {
            participant.isCameraEnabled = true;
            resolve();
          };
        }),
    );

    act(() => {
      void result.current.toggleCamera();
      result.current.leave();
    });
    await act(async () => finishEnable?.());
    expect(participant.setCameraEnabled.mock.calls.map(([enabled]) => enabled)).toEqual([true, false]);
    expect(participant.isCameraEnabled).toBe(false);
    expect(result.current.cameraOn).toBe(false);
    expect(result.current.cameraUpdating).toBe(false);
  });

  it('updates the camera indicator when LiveKit changes a local publication', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const sdkRoom = sdk.rooms[0];
    act(() => {
      sdkRoom.localParticipant.isCameraEnabled = true;
      sdkRoom.fire('LocalTrackPublished');
    });
    expect(result.current.cameraOn).toBe(true);
    act(() => {
      sdkRoom.localParticipant.isCameraEnabled = false;
      sdkRoom.fire('LocalTrackUnpublished');
    });
    expect(result.current.cameraOn).toBe(false);
  });

  it('keeps muted people listed with their microphone and drops a camera that is off', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall('me'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const sdkRoom = sdk.rooms[0];
    const audio = remotePublication('microphone', 'audio');
    const camera = remotePublication('camera', 'video');
    sdkRoom.remoteParticipants.set('anna', remoteParticipant('anna', [audio, camera]));
    act(() => sdkRoom.fire('ParticipantConnected'));
    act(() => {
      sdkRoom.localParticipant.isCameraEnabled = true;
      void sdkRoom.localParticipant.setCameraEnabled(true);
    });
    act(() => sdkRoom.fire('LocalTrackPublished'));
    expect(result.current.remote.anna).toHaveLength(1);
    expect(result.current.remote.anna[0].getAudioTracks()).toHaveLength(1);
    expect(result.current.remote.anna[0].getVideoTracks()).toHaveLength(1);
    expect(result.current.local?.getAudioTracks()).toHaveLength(1);
    expect(result.current.local?.getVideoTracks()).toHaveLength(1);
    expect(result.current.participants[1]).toMatchObject({ key: 'anna', muted: false, cameraOn: true });

    // Anna mutes and turns her camera off; you turn your camera off and mute.
    audio.isMuted = true;
    camera.isMuted = true;
    await act(async () => {
      await sdkRoom.localParticipant.setCameraEnabled(false);
      sdkRoom.fire('TrackMuted');
    });
    await act(async () => result.current.toggleMute());
    act(() => sdkRoom.fire('TrackMuted'));

    expect(result.current.muted).toBe(true);
    expect(result.current.participants).toHaveLength(2);
    expect(result.current.participants[0]).toMatchObject({
      key: 'local',
      userId: 'me',
      local: true,
      muted: true,
    });
    expect(result.current.participants[1]).toMatchObject({
      key: 'anna',
      userId: 'anna',
      local: false,
      muted: true,
      deafened: null,
      cameraOn: false,
      screenSharing: false,
      screen: null,
    });
    expect(result.current.remote.anna).toHaveLength(1);
    expect(result.current.remote.anna[0].getAudioTracks()).toHaveLength(1);
    expect(result.current.remote.anna[0].getVideoTracks()).toHaveLength(0);
    expect(result.current.local?.getAudioTracks()).toHaveLength(1);
    expect(result.current.local?.getVideoTracks()).toHaveLength(0);

    camera.isMuted = false;
    act(() => sdkRoom.fire('TrackUnmuted'));
    expect(result.current.remote.anna[0].getVideoTracks()).toHaveLength(1);
    expect(result.current.participants[1].cameraOn).toBe(true);
  });

  it('keeps the same stream objects across mutes and connection quality changes', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const sdkRoom = sdk.rooms[0];
    const audio = remotePublication('microphone', 'audio');
    const camera = remotePublication('camera', 'video');
    sdkRoom.remoteParticipants.set('anna', remoteParticipant('anna', [audio, camera]));
    act(() => sdkRoom.fire('ParticipantConnected'));
    const media = result.current.remote.anna[0];
    const local = result.current.local;
    expect(local).not.toBeNull();
    expect(result.current.participants[0].media).toBe(local);
    expect(result.current.participants[1].media).toBe(media);

    const before = { remote: result.current.remote, participants: result.current.participants };
    act(() => sdkRoom.fire('ConnectionQualityChanged'));
    // Nothing changed: no new objects, so nothing re-renders or remounts.
    expect(result.current.remote).toBe(before.remote);
    expect(result.current.participants).toBe(before.participants);

    camera.isMuted = true;
    act(() => sdkRoom.fire('TrackMuted'));
    expect(result.current.remote.anna[0]).toBe(media);
    expect(media.getVideoTracks()).toHaveLength(0);
    // Flags changed: a new list with new entries, but the same streams.
    expect(result.current.participants).not.toBe(before.participants);
    expect(result.current.participants[1].media).toBe(media);

    await act(async () => result.current.toggleMute());
    act(() => sdkRoom.fire('TrackMuted'));
    camera.isMuted = false;
    act(() => sdkRoom.fire('TrackUnmuted'));
    await act(async () => result.current.toggleMute());
    act(() => sdkRoom.fire('TrackUnmuted'));
    expect(result.current.remote.anna[0]).toBe(media);
    expect(media.getVideoTracks()).toHaveLength(1);
    expect(result.current.local).toBe(local);
    expect(result.current.participants[0].media).toBe(local);
    expect(result.current.participants[1].media).toBe(media);
  });

  it('lists people without tracks in join order with their Orbit user ids', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall('me'));
    await act(async () => result.current.join('channel', 'voice-1'));
    const sdkRoom = sdk.rooms[0];
    sdkRoom.remoteParticipants.set('nexus-user-42', remoteParticipant('nexus-user-42'));
    sdkRoom.remoteParticipants.set(
      'phone-1',
      remoteParticipant('phone-1', [], JSON.stringify({ nexusUserId: 'bob', sessionNonce: 'x' })),
    );
    sdkRoom.remoteParticipants.set('carol', remoteParticipant('carol', [], 'not json'));
    act(() => sdkRoom.fire('ParticipantConnected'));

    expect(result.current.participants.map(({ key, userId, muted }) => ({ key, userId, muted }))).toEqual([
      { key: 'local', userId: 'me', muted: false },
      { key: 'nexus-user-42', userId: '42', muted: true },
      { key: 'phone-1', userId: 'bob', muted: true },
      { key: 'carol', userId: 'carol', muted: true },
    ]);
    expect(result.current.remote['nexus-user-42']).toHaveLength(1);
    expect(result.current.remote['nexus-user-42'][0].getTracks()).toHaveLength(0);
    expect(result.current.participants[1].media).toBe(result.current.remote['nexus-user-42'][0]);

    sdkRoom.remoteParticipants.delete('phone-1');
    act(() => sdkRoom.fire('ParticipantDisconnected'));
    expect(result.current.participants.map(({ key }) => key)).toEqual(['local', 'nexus-user-42', 'carol']);
    expect(result.current.remote['phone-1']).toBeUndefined();
  });

  it('keeps the media stream first when someone only shares a screen', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const sdkRoom = sdk.rooms[0];
    const screen = remotePublication('screen', 'video');
    const screenAudio = remotePublication('screen-audio', 'audio');
    sdkRoom.remoteParticipants.set('anna', remoteParticipant('anna', [screen, screenAudio]));
    act(() => sdkRoom.fire('TrackSubscribed'));

    const [media, display] = result.current.remote.anna;
    expect(result.current.remote.anna).toHaveLength(2);
    expect(media.getTracks()).toHaveLength(0);
    expect(display.getVideoTracks()).toHaveLength(1);
    expect(display.getAudioTracks()).toHaveLength(1);
    expect(result.current.participants[1]).toMatchObject({
      muted: true,
      screenSharing: true,
      cameraOn: false,
    });
    expect(result.current.participants[1].media).toBe(media);
    expect(result.current.participants[1].screen).toBe(display);

    sdkRoom.remoteParticipants.get('anna')!.trackPublications.clear();
    act(() => sdkRoom.fire('TrackUnpublished'));
    expect(result.current.remote.anna).toEqual([media]);
    expect(result.current.participants[1]).toMatchObject({ screenSharing: false, screen: null });
    expect(display.getTracks()).toHaveLength(0);
  });

  it('tracks who is speaking, including yourself', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const sdkRoom = sdk.rooms[0];
    const anna = remoteParticipant('anna');
    sdkRoom.remoteParticipants.set('anna', anna);
    act(() => sdkRoom.fire('ParticipantConnected'));
    expect(result.current.speaking.size).toBe(0);

    act(() => sdkRoom.fire('ActiveSpeakersChanged', [sdkRoom.localParticipant, anna]));
    expect([...result.current.speaking].sort()).toEqual(['anna', 'local']);
    const speaking = result.current.speaking;
    act(() => sdkRoom.fire('ActiveSpeakersChanged', [anna, sdkRoom.localParticipant]));
    expect(result.current.speaking).toBe(speaking);

    act(() => sdkRoom.fire('ActiveSpeakersChanged', [anna]));
    expect([...result.current.speaking]).toEqual(['anna']);
    sdkRoom.remoteParticipants.delete('anna');
    act(() => sdkRoom.fire('ParticipantDisconnected'));
    expect(result.current.speaking.size).toBe(0);

    act(() => sdkRoom.fire('ActiveSpeakersChanged', [sdkRoom.localParticipant]));
    expect([...result.current.speaking]).toEqual(['local']);
    act(() => result.current.leave());
    expect(result.current.speaking.size).toBe(0);
    expect(result.current.participants).toEqual([]);
  });

  it('closes the push-to-talk gate without muting in LiveKit', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;
    const microphone = participant.getTrackPublication('microphone')!.track!;
    expect(result.current.transmitGate).toBe(true);
    expect(microphone.mediaStreamTrack.enabled).toBe(true);

    act(() => result.current.setTransmitGate(false));
    expect(result.current.transmitGate).toBe(false);
    expect(microphone.mediaStreamTrack.enabled).toBe(false);
    expect(result.current.muted).toBe(false);
    expect(participant.isMicrophoneEnabled).toBe(true);
    expect(participant.setMicrophoneEnabled).toHaveBeenCalledTimes(1);

    // Mute and unmute while the gate is closed: LiveKit's unmute enables the track, the gate wins.
    await act(async () => result.current.toggleMute());
    expect(result.current.muted).toBe(true);
    await act(async () => result.current.toggleMute());
    expect(result.current.muted).toBe(false);
    expect(microphone.mediaStreamTrack.enabled).toBe(false);
    microphone.mediaStreamTrack.enabled = true;
    act(() => sdk.rooms[0].fire('TrackUnmuted'));
    expect(microphone.mediaStreamTrack.enabled).toBe(false);

    act(() => result.current.setTransmitGate(true));
    expect(microphone.mediaStreamTrack.enabled).toBe(true);

    // Opening the gate never unmutes.
    await act(async () => result.current.toggleMute());
    act(() => result.current.setTransmitGate(false));
    act(() => result.current.setTransmitGate(true));
    expect(result.current.muted).toBe(true);
    expect(microphone.mediaStreamTrack.enabled).toBe(false);
  });

  it('publishes a silent microphone when joining with the gate closed', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    act(() => result.current.setTransmitGate(false));
    await act(async () => result.current.join('channel', 'voice-1'));
    const participant = sdk.rooms[0].localParticipant;
    expect(participant.setMicrophoneEnabled).toHaveBeenCalledWith(true, expect.any(Object));
    expect(participant.getTrackPublication('microphone')!.track!.mediaStreamTrack.enabled).toBe(false);
    expect(result.current.muted).toBe(false);
    expect(result.current.local?.getAudioTracks()).toHaveLength(1);

    // The gate is remembered for the next call.
    act(() => result.current.leave());
    await act(async () => result.current.join('channel', 'voice-2'));
    expect(result.current.transmitGate).toBe(false);
    expect(
      sdk.rooms[1].localParticipant.getTrackPublication('microphone')!.track!.mediaStreamTrack.enabled,
    ).toBe(false);
  });

  it('switches microphone and camera devices during a call', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    saveMediaPreferences('media-user', DEFAULT_MEDIA_PREFERENCES);
    const { result } = renderHook(() => useSfuCall('media-user'));
    await act(async () => result.current.join('conversation', 'dm-1', true));
    const sdkRoom = sdk.rooms[0];
    const participant = sdkRoom.localParticipant;
    const microphone = participant.getTrackPublication('microphone')!.audioTrack!;
    const camera = participant.getTrackPublication('camera')!.videoTrack!;
    const local = result.current.local!;
    act(() => result.current.setTransmitGate(false));

    // Only the device changed: LiveKit switches it.
    saveMediaPreferences('media-user', { ...DEFAULT_MEDIA_PREFERENCES, microphoneId: 'usb-mic-2' });
    await act(async () => result.current.switchDevices());
    expect(sdkRoom.switchActiveDevice).toHaveBeenCalledWith('audioinput', 'usb-mic-2', true);
    expect(microphone.restartTrack).not.toHaveBeenCalled();
    expect(camera.restartTrack).not.toHaveBeenCalled();

    // Processing changed: the microphone restarts with the new constraints.
    const oldTrack = microphone.mediaStreamTrack;
    saveMediaPreferences('media-user', {
      ...DEFAULT_MEDIA_PREFERENCES,
      microphoneId: 'usb-mic-2',
      noiseSuppression: false,
    });
    await act(async () => result.current.switchDevices());
    expect(microphone.restartTrack).toHaveBeenCalledWith({
      deviceId: { exact: 'usb-mic-2' },
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: true,
    });
    expect(microphone.mediaStreamTrack).not.toBe(oldTrack);
    expect(result.current.local).toBe(local);
    expect(local.getAudioTracks()).toEqual([microphone.mediaStreamTrack]);
    // The new track still follows the closed push-to-talk gate.
    expect(microphone.mediaStreamTrack.enabled).toBe(false);

    // Camera device changed while the camera is on.
    saveMediaPreferences('media-user', {
      ...DEFAULT_MEDIA_PREFERENCES,
      microphoneId: 'usb-mic-2',
      noiseSuppression: false,
      cameraId: 'usb-camera-2',
    });
    await act(async () => result.current.switchDevices());
    expect(camera.restartTrack).toHaveBeenCalledWith({
      deviceId: { exact: 'usb-camera-2' },
      resolution: { width: 1280, height: 720, frameRate: 30 },
    });
    expect(microphone.restartTrack).toHaveBeenCalledTimes(1);
    expect(sdkRoom.switchActiveDevice).toHaveBeenCalledTimes(1);
    expect(local.getVideoTracks()).toEqual([camera.mediaStreamTrack]);
    expect(result.current.error).toBeNull();

    // Nothing changed: nothing restarts.
    await act(async () => result.current.switchDevices());
    expect(microphone.restartTrack).toHaveBeenCalledTimes(1);
    expect(camera.restartTrack).toHaveBeenCalledTimes(1);
  });

  it('captures a fresh camera when the device changed while the camera was off', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    saveMediaPreferences('media-user', DEFAULT_MEDIA_PREFERENCES);
    const { result } = renderHook(() => useSfuCall('media-user'));
    await act(async () => result.current.join('conversation', 'dm-1', true));
    const participant = sdk.rooms[0].localParticipant;
    const camera = participant.getTrackPublication('camera')!.videoTrack!;
    await act(async () => result.current.toggleCamera());
    expect(result.current.cameraOn).toBe(false);

    saveMediaPreferences('media-user', { ...DEFAULT_MEDIA_PREFERENCES, cameraId: 'usb-camera-2' });
    await act(async () => result.current.switchDevices());
    // The camera stays off; nothing is captured yet.
    expect(camera.restartTrack).not.toHaveBeenCalled();
    expect(participant.setCameraEnabled).toHaveBeenCalledTimes(2);

    await act(async () => result.current.toggleCamera());
    expect(participant.unpublishTrack).toHaveBeenCalledWith(camera, true);
    expect(participant.setCameraEnabled).toHaveBeenLastCalledWith(true, {
      deviceId: { exact: 'usb-camera-2' },
      resolution: { width: 1280, height: 720, frameRate: 30 },
    });
    expect(participant.getTrackPublication('camera')!.videoTrack).not.toBe(camera);
    expect(result.current.cameraOn).toBe(true);
  });

  it('keeps the working microphone when a device switch fails', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    saveMediaPreferences('media-user', { ...DEFAULT_MEDIA_PREFERENCES, microphoneId: 'usb-mic' });
    const { result } = renderHook(() => useSfuCall('media-user'));
    await act(async () => result.current.join('channel', 'voice-1'));
    const sdkRoom = sdk.rooms[0];
    const microphone = sdkRoom.localParticipant.getTrackPublication('microphone')!.audioTrack!;
    sdkRoom.switchActiveDevice.mockImplementationOnce(async () => {
      // LiveKit stops the old track before asking for the new device.
      microphone.mediaStreamTrack.readyState = 'ended';
      throw new Error('Device is busy');
    });

    saveMediaPreferences('media-user', { ...DEFAULT_MEDIA_PREFERENCES, microphoneId: 'broken-mic' });
    await act(async () => result.current.switchDevices());
    expect(result.current.error).toBe('Device is busy');
    expect(microphone.restartTrack).toHaveBeenCalledWith({
      deviceId: { exact: 'usb-mic' },
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    });
    expect(result.current.local?.getAudioTracks()).toEqual([microphone.mediaStreamTrack]);
  });

  it('applies a device change made while joining once startup finishes', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    saveMediaPreferences('media-user', DEFAULT_MEDIA_PREFERENCES);
    let finishMicrophone!: () => void;
    sdk.microphoneStartup = () =>
      new Promise<void>((resolve) => {
        finishMicrophone = resolve;
      });
    const { result } = renderHook(() => useSfuCall('media-user'));
    let joining!: Promise<boolean>;
    act(() => {
      joining = result.current.join('channel', 'voice-1');
    });
    await waitFor(() => expect(result.current.room?.id).toBe('voice-1'));
    saveMediaPreferences('media-user', { ...DEFAULT_MEDIA_PREFERENCES, microphoneId: 'usb-mic-2' });
    await act(async () => result.current.switchDevices());
    expect(sdk.rooms[0].switchActiveDevice).not.toHaveBeenCalled();
    sdk.microphoneStartup = null;
    await act(async () => {
      finishMicrophone();
      await joining;
    });
    await waitFor(() =>
      expect(sdk.rooms[0].switchActiveDevice).toHaveBeenCalledWith('audioinput', 'usb-mic-2', true),
    );
  });

  it('keeps the mute indicator truthful when LiveKit rejects a mute request', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const participant = sdk.rooms[0].localParticipant;
    expect(participant.isMicrophoneEnabled).toBe(true);
    participant.setMicrophoneEnabled.mockRejectedValueOnce(new Error('Could not mute microphone'));

    await act(async () => result.current.toggleMute());
    expect(result.current.muted).toBe(false);
    expect(participant.isMicrophoneEnabled).toBe(true);
    expect(result.current.error).toBe('Could not mute microphone');

    await act(async () => result.current.toggleMute());
    expect(result.current.muted).toBe(true);
    expect(participant.isMicrophoneEnabled).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('serializes rapid mute changes and applies the latest requested state', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const participant = sdk.rooms[0].localParticipant;
    let finishMute: (() => void) | undefined;
    participant.setMicrophoneEnabled.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishMute = () => {
            participant.isMicrophoneEnabled = false;
            resolve();
          };
        }),
    );

    act(() => {
      result.current.toggleMute();
      result.current.toggleMute();
    });
    expect(participant.setMicrophoneEnabled.mock.calls.map(([enabled]) => enabled)).toEqual([true, false]);
    expect(result.current.muted).toBe(false);

    await act(async () => finishMute?.());
    expect(participant.setMicrophoneEnabled.mock.calls.map(([enabled]) => enabled)).toEqual([
      true,
      false,
      true,
    ]);
    expect(participant.isMicrophoneEnabled).toBe(true);
    expect(result.current.muted).toBe(false);
  });

  it('ignores a stale mute failure after leaving the call', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const participant = sdk.rooms[0].localParticipant;
    let failMute: ((cause: Error) => void) | undefined;
    participant.setMicrophoneEnabled.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          failMute = reject;
        }),
    );

    act(() => {
      result.current.toggleMute();
      result.current.leave();
    });
    await act(async () => failMute?.(new Error('Old room failed')));
    expect(result.current.room).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.muted).toBe(true);
  });

  it('shows SDK reconnection and clears it after recovery or leaving', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    expect(result.current.room?.id).toBe('dm-1');
    expect(result.current.reconnecting).toBe(false);
    const sdkRoom = sdk.rooms[0];

    act(() => sdkRoom.fire('Reconnecting'));
    expect(result.current.reconnecting).toBe(true);
    act(() => sdkRoom.fire('Reconnected'));
    expect(result.current.reconnecting).toBe(false);

    act(() => sdkRoom.fire('Reconnecting'));
    act(() => result.current.leave());
    expect(result.current.room).toBeNull();
    expect(result.current.reconnecting).toBe(false);
    expect(sdkRoom.disconnect).toHaveBeenCalledOnce();

    act(() => sdkRoom.fire('Reconnected'));
    expect(result.current.reconnecting).toBe(false);
  });

  it('measures received media through the SFU and stops sampling after leave', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const sdkRoom = sdk.rooms[0];
    const getRTCStatsReport = vi
      .fn()
      .mockResolvedValueOnce(report(1_000, 1_000, 100, 0))
      .mockResolvedValueOnce(report(3_000, 3_000, 190, 10));
    sdkRoom.remoteParticipants.set(
      'anna',
      remoteParticipant('anna', [
        {
          trackSid: 'audio',
          source: 'microphone',
          track: { mediaStreamTrack: { id: 'anna-audio' }, getRTCStatsReport },
        },
      ]),
    );
    act(() => sdkRoom.fire('ParticipantConnected'));

    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(result.current.peerStats.anna?.sampledAt).toBeNull();
    expect(result.current.peerStats.anna?.unavailable).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(result.current.peerStats.anna).toMatchObject({
      transport: 'sfu',
      connectionState: 'connected',
      quality: 'good',
      incomingKbps: 8,
      incomingLossPercent: 10,
      rttMs: null,
      outgoingKbps: null,
      unavailable: false,
    });

    act(() => result.current.leave());
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(getRTCStatsReport).toHaveBeenCalledTimes(2);
    expect(result.current.peerStats).toEqual({});
  });

  it('waits for media before marking measurements unavailable and recovers when a track starts', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { result } = renderHook(() => useSfuCall());
    await act(async () => result.current.join('conversation', 'dm-1'));
    const sdkRoom = sdk.rooms[0];
    const getRTCStatsReport = vi
      .fn()
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(new Map())
      .mockResolvedValueOnce(report(1_000, 1_000, 100, 0))
      .mockResolvedValueOnce(report(3_000, 3_000, 190, 10));
    sdkRoom.remoteParticipants.set(
      'anna',
      remoteParticipant('anna', [
        {
          trackSid: 'audio',
          source: 'microphone',
          track: { mediaStreamTrack: { id: 'anna-audio' }, getRTCStatsReport },
        },
      ]),
    );
    act(() => sdkRoom.fire('ParticipantConnected'));

    for (let attempt = 1; attempt <= 3; attempt++) {
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(result.current.peerStats.anna?.unavailable).toBe(attempt === 3);
    }
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(result.current.peerStats.anna?.unavailable).toBe(false);
    expect(result.current.peerStats.anna?.sampledAt).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(result.current.peerStats.anna?.incomingKbps).toBe(8);
  });
});

describe('0.70.5: LiveKit log in "Report a problem"', () => {
  it('keeps why a call failed (info and up, errors by message), hooks once, and skips debug lines', () => {
    const LogLevel = { trace: 0, debug: 1, info: 2, warn: 3, error: 4, silent: 5 };
    let extension: ((level: number, message: string, context?: object) => void) | undefined;
    const setLogExtension = vi.fn((next: typeof extension) => (extension = next));
    const livekit = { setLogExtension, LogLevel } as unknown as Parameters<typeof hookLiveKitLog>[0];
    hookLiveKitLog(livekit);
    hookLiveKitLog(livekit);
    expect(setLogExtension).toHaveBeenCalledTimes(1);

    extension?.(2, 'could not establish pc connection', {
      error: new Error('ICE failed'),
      room: 'nexus-conversation-1',
      info: { nested: true },
    });
    extension?.(1, 'a debug line that stays out');
    expect(problemLog()).toContain(
      'livekit: could not establish pc connection error=Error: ICE failed room=nexus-conversation-1 info=…',
    );
    expect(problemLog()).not.toContain('a debug line that stays out');
  });
});

describe('0.70.6: a call that cannot reach the call server directly goes through the Orbit server', () => {
  const signalError = () =>
    Object.assign(
      new Error(
        'could not establish signal connection: Encountered websocket error during connection establishment',
      ),
      { name: 'ConnectionError' },
    );

  it('retries once through the relay and joins', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { Room } = await import('livekit-client');
    const connect = vi
      .spyOn(Room.prototype, 'connect')
      .mockRejectedValueOnce(signalError())
      .mockResolvedValueOnce(undefined);
    vi.mocked(post).mockResolvedValueOnce({
      url: 'wss://media.example',
      relayUrl: 'wss://orbit.example/api/livekit',
      token: 'token',
    });
    const { result } = renderHook(() => useSfuCall());
    await act(async () => {
      expect(await result.current.join('channel', 'voice-relay')).toBe(true);
    });
    expect(connect.mock.calls).toEqual([
      ['wss://media.example', 'token'],
      ['wss://orbit.example/api/livekit', 'token'],
    ]);
    expect(result.current.room).toMatchObject({ type: 'channel', id: 'voice-relay' });
    expect(result.current.error).toBeNull();
    expect(problemLog()).toContain('trying through the Orbit server');
    act(() => result.current.leave());
    connect.mockRestore();
  });

  it('without a relay (or for another error) it stops after the first try and says why', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { Room } = await import('livekit-client');
    const connect = vi.spyOn(Room.prototype, 'connect').mockRejectedValueOnce(signalError());
    const { result } = renderHook(() => useSfuCall());
    await act(async () => {
      expect(await result.current.join('channel', 'voice-direct')).toBe(false);
    });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(result.current.room).toBeNull();
    expect(result.current.error).toBeTruthy();
    connect.mockRestore();
  });
});
