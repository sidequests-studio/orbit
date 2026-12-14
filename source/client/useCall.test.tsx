// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCall } from './useCall';
import { DEFAULT_MEDIA_PREFERENCES, saveMediaPreferences } from './mediaPreferences';

type JoinReply = { peers?: string[]; participants?: { peerId: string; userId: string }[]; error?: string };

class FakeSocket {
  id = 'a-local';
  connected = true;
  replies: JoinReply[] = [];
  joins: { type: string; id: string }[] = [];
  emitted: { event: string; payload: unknown }[] = [];
  listeners = new Map<string, Set<(payload?: unknown) => void>>();
  outbound: { from: string; target: string; signal: unknown }[] | null = null;

  on(event: string, listener: (payload?: unknown) => void) {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  off(event: string, listener: (payload?: unknown) => void) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, payload: unknown) {
    this.emitted.push({ event, payload });
    if (event === 'call:signal' && this.outbound) {
      const sent = payload as { target: string; signal: unknown };
      this.outbound.push({ from: this.id, target: sent.target, signal: sent.signal });
    }
    return this;
  }

  timeout() {
    return {
      emitWithAck: async (event: string, payload: { type: string; id: string }) => {
        expect(event).toBe('call:join');
        this.joins.push(payload);
        return this.replies.shift() ?? { peers: [] };
      },
    };
  }

  fire(event: string, payload?: unknown) {
    if (event === 'disconnect') this.connected = false;
    if (event === 'connect') this.connected = true;
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }
}

class FakePeerConnection {
  static created: FakePeerConnection[] = [];
  static remoteDescriptionGate: Promise<void> | null = null;
  static localDescriptionGate: Promise<void> | null = null;
  static failNextOffer = false;
  /** Pretend local tracks were added that the last answer could not negotiate. */
  static unnegotiatedTracks = false;
  connectionState: RTCPeerConnectionState = 'new';
  signalingState: RTCSignalingState = 'stable';
  localDescription: { toJSON: () => RTCSessionDescriptionInit } | null = null;
  localDescriptionTypes: RTCSdpType[] = [];
  remoteDescription: RTCSessionDescriptionInit | null = null;
  offerOptions: (RTCOfferOptions | undefined)[] = [];
  offerTracks: unknown[][] = [];
  senders: { track: unknown | null }[] = [];
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onsignalingstatechange: (() => void) | null = null;
  addTrack = vi.fn((added: unknown) => {
    const sender = { track: added };
    this.senders.push(sender);
    return sender;
  });
  getSenders = vi.fn(() => this.senders);
  removeTrack = vi.fn((sender: { track: unknown | null }) => {
    sender.track = null;
  });
  close = vi.fn(() => {
    this.connectionState = 'closed';
  });
  getStats = vi.fn(async () => new Map());
  getTransceivers = vi.fn(() =>
    FakePeerConnection.unnegotiatedTracks ? [{ mid: null, sender: { track: { kind: 'video' } } }] : [],
  );

  constructor() {
    FakePeerConnection.created.push(this);
  }

  async createOffer(options?: RTCOfferOptions) {
    this.offerOptions.push(options);
    this.offerTracks.push(this.senders.map((sender) => sender.track).filter(Boolean));
    if (FakePeerConnection.failNextOffer) {
      FakePeerConnection.failNextOffer = false;
      throw new Error('Offer failed');
    }
    return { type: 'offer' as const, sdp: 'offer' };
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    await FakePeerConnection.remoteDescriptionGate;
    if (description.type === 'offer' && this.signalingState === 'have-local-offer')
      this.localDescription = null;
    this.remoteDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
    this.onsignalingstatechange?.();
  }

  addIceCandidate = vi.fn(async () => undefined);

  async createAnswer() {
    return { type: 'answer' as const, sdp: 'answer' };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit) {
    if (description.type === 'offer') await FakePeerConnection.localDescriptionGate;
    this.localDescription = description.type === 'rollback' ? null : { toJSON: () => description };
    this.localDescriptionTypes.push(description.type);
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
    this.onsignalingstatechange?.();
  }
}

const track = { enabled: true, stop: vi.fn() };
const localCameraTracks: object[] = [];
const stream = {
  id: 'local-media',
  getTracks: () => [track, ...localCameraTracks],
  getAudioTracks: () => [track],
  getVideoTracks: () => localCameraTracks,
  addTrack: (added: object) => localCameraTracks.push(added),
  removeTrack: (removed: object) => {
    const index = localCameraTracks.indexOf(removed);
    if (index >= 0) localCameraTracks.splice(index, 1);
  },
};
let originalMediaDevices: PropertyDescriptor | undefined;

beforeEach(() => {
  track.enabled = true;
  track.stop.mockClear();
  localCameraTracks.length = 0;
  FakePeerConnection.created = [];
  FakePeerConnection.remoteDescriptionGate = null;
  FakePeerConnection.localDescriptionGate = null;
  FakePeerConnection.failNextOffer = false;
  FakePeerConnection.unnegotiatedTracks = false;
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => stream) },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('mesh call signaling recovery', () => {
  it('uses the account microphone and screen limits without capturing unwanted system audio', async () => {
    const socket = new FakeSocket();
    saveMediaPreferences('media-user', {
      ...DEFAULT_MEDIA_PREFERENCES,
      microphoneId: 'usb-mic',
      noiseSuppression: false,
      screenPreset: 'low',
      systemAudio: false,
    });
    const displayTrack = {
      kind: 'video',
      readyState: 'live',
      stop: vi.fn(),
      addEventListener: vi.fn(),
      contentHint: '',
    };
    const capture = vi.fn(async () => ({
      getTracks: () => [displayTrack],
      getVideoTracks: () => [displayTrack],
    }));
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { configurable: true, value: capture });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'media-user'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({
      audio: {
        deviceId: { exact: 'usb-mic' },
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true,
      },
      video: false,
    });
    await act(async () => result.current.toggleScreen());
    expect(capture).toHaveBeenCalledWith({
      video: {
        width: { ideal: 1280, max: 1280 },
        height: { ideal: 720, max: 720 },
        frameRate: { ideal: 15, max: 15 },
      },
      audio: false,
    });
    expect(result.current.screenPreset).toBe('low');
    expect(result.current.screenAudioRequested).toBe(false);
    expect(displayTrack.contentHint).toBe('detail');
    act(() => result.current.leave());
    expect(displayTrack.stop).toHaveBeenCalledTimes(1);
    expect(result.current.screenPreset).toBeNull();
  });

  it('keeps the primary remote stream through a transient ICE interruption', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    const primary = { id: 'primary-stream' } as MediaStream;
    const screen = { id: 'screen-stream' } as MediaStream;
    act(() => peer.ontrack?.({ streams: [primary] } as unknown as RTCTrackEvent));
    expect(result.current.remote['z-peer']).toEqual([primary]);

    act(() => {
      peer.connectionState = 'disconnected';
      peer.onconnectionstatechange?.();
      peer.ontrack?.({ streams: [screen] } as unknown as RTCTrackEvent);
    });
    expect(result.current.remote['z-peer']).toEqual([primary, screen]);
    act(() => {
      peer.connectionState = 'connected';
      peer.onconnectionstatechange?.();
    });
    expect(result.current.remote['z-peer']).toEqual([primary, screen]);
  });

  it('adds and removes a camera track with renegotiation during a voice call', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const cameraTrack = { kind: 'video', readyState: 'live', stop: vi.fn(), addEventListener: vi.fn() };
    const cameraStream = {
      getTracks: () => [cameraTrack],
      getAudioTracks: () => [],
      getVideoTracks: () => [cameraTrack],
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: vi.fn(async (constraints: MediaStreamConstraints) =>
        constraints.video ? cameraStream : stream,
      ),
    });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    let joined = false;
    await act(async () => {
      joined = await result.current.join('conversation', 'dm-1');
    });
    expect(joined).toBe(true);
    const peer = FakePeerConnection.created[0];
    await act(async () => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'answer', sdp: 'initial-answer' } },
      });
      await Promise.resolve();
    });

    await act(async () => result.current.toggleCamera());
    expect(result.current.cameraOn).toBe(true);
    expect(result.current.cameraUpdating).toBe(false);
    expect(peer.addTrack).toHaveBeenCalledWith(cameraTrack, stream);
    expect(peer.offerTracks.at(-1)).toContain(cameraTrack);
    await act(async () => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'answer', sdp: 'camera-answer' } },
      });
      await Promise.resolve();
    });

    await act(async () => result.current.toggleCamera());
    expect(result.current.cameraOn).toBe(false);
    expect(localCameraTracks).toHaveLength(0);
    expect(cameraTrack.stop).toHaveBeenCalledOnce();
    expect(peer.removeTrack).toHaveBeenCalledOnce();
    expect(peer.offerTracks.at(-1)).not.toContain(cameraTrack);
  });

  it('cancels a pending camera capture when toggled again or leaving', async () => {
    const socket = new FakeSocket();
    const cameraTrack = { kind: 'video', readyState: 'live', stop: vi.fn(), addEventListener: vi.fn() };
    const cameraStream = {
      getTracks: () => [cameraTrack],
      getAudioTracks: () => [],
      getVideoTracks: () => [cameraTrack],
    };
    let release: (() => void) | undefined;
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: vi.fn((constraints: MediaStreamConstraints) =>
        constraints.video
          ? new Promise((resolve) => {
              release = () => resolve(cameraStream);
            })
          : Promise.resolve(stream),
      ),
    });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    act(() => {
      void result.current.toggleCamera();
      void result.current.toggleCamera();
    });
    expect(result.current.cameraUpdating).toBe(true);
    await act(async () => release?.());
    expect(cameraTrack.stop).toHaveBeenCalledOnce();
    expect(result.current.cameraOn).toBe(false);
    expect(result.current.cameraUpdating).toBe(false);

    act(() => {
      void result.current.toggleCamera();
      result.current.leave();
    });
    await act(async () => release?.());
    expect(cameraTrack.stop).toHaveBeenCalledTimes(2);
    expect(result.current.room).toBeNull();
    expect(result.current.cameraOn).toBe(false);
  });

  it('reports a failed initial media join without inviting peers', async () => {
    const socket = new FakeSocket();
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: vi.fn(async () => {
        throw new Error('Microphone permission denied');
      }),
    });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    let joined = true;
    await act(async () => {
      joined = await result.current.join('conversation', 'dm-1');
    });
    expect(joined).toBe(false);
    expect(result.current.room).toBeNull();
    expect(result.current.error).toBe('Microphone permission denied');
    expect(socket.joins).toHaveLength(0);
  });

  it('keeps local capture and rejoins with fresh peers after a transient disconnect', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['old-peer'] }, { peers: ['new-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));

    await act(async () => result.current.join('conversation', 'dm-1'));
    expect(result.current.room?.id).toBe('dm-1');
    expect(FakePeerConnection.created).toHaveLength(1);
    expect(FakePeerConnection.created[0].addTrack).toHaveBeenCalledWith(track, stream);
    expect(socket.emitted.filter(({ event }) => event === 'call:signal')).toHaveLength(1);

    act(() => socket.fire('disconnect'));
    expect(result.current.room?.id).toBe('dm-1');
    expect(result.current.reconnecting).toBe(true);
    expect(result.current.error).toMatch(/Reconnecting/);
    expect(track.stop).toHaveBeenCalledTimes(0);
    expect(FakePeerConnection.created[0].close).toHaveBeenCalledOnce();
    expect(socket.emitted.some(({ event }) => event === 'call:leave')).toBe(false);

    await act(async () => {
      socket.fire('connect');
      await Promise.resolve();
    });
    expect(socket.joins).toEqual([
      { type: 'conversation', id: 'dm-1' },
      { type: 'conversation', id: 'dm-1' },
    ]);
    expect(FakePeerConnection.created).toHaveLength(2);
    expect(FakePeerConnection.created[1].addTrack).toHaveBeenCalledWith(track, stream);
    expect(socket.emitted.filter(({ event }) => event === 'call:signal')).toHaveLength(2);
    expect(result.current.reconnecting).toBe(false);
    expect(result.current.error).toBeNull();
    expect(track.stop).toHaveBeenCalledTimes(0);
  });

  it('ends the call and stops capture after the bounded recovery window', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));

    act(() => socket.fire('disconnect'));
    act(() => vi.advanceTimersByTime(30_000));

    expect(result.current.room).toBeNull();
    expect(result.current.reconnecting).toBe(false);
    expect(result.current.error).toMatch(/Join again/);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(socket.emitted.some(({ event }) => event === 'call:leave')).toBe(false);
  });

  it('does not rejoin after the user leaves during an outage', async () => {
    const socket = new FakeSocket();
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));

    act(() => socket.fire('disconnect'));
    act(() => result.current.leave());
    await act(async () => {
      socket.fire('connect');
      await Promise.resolve();
    });

    expect(socket.joins).toHaveLength(1);
    expect(result.current.room).toBeNull();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(socket.emitted.some(({ event }) => event === 'call:leave')).toBe(false);
  });

  it('stops capture if the server denies rejoining', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: [] }, { error: 'Access denied' });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));

    act(() => socket.fire('disconnect'));
    await act(async () => {
      socket.fire('connect');
      await Promise.resolve();
    });

    expect(result.current.room).toBeNull();
    expect(result.current.reconnecting).toBe(false);
    expect(result.current.error).toMatch(/Access denied/);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('ignores stale media and signaling callbacks after disconnect', async () => {
    const socket = new FakeSocket();
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    let releaseDescription: () => void = () => undefined;
    FakePeerConnection.remoteDescriptionGate = new Promise<void>((resolve) => {
      releaseDescription = resolve;
    });

    // 0.68.3: a description first waits (a microtask) for the call's encryption proof key.
    await act(async () =>
      socket.fire('call:signal', {
        from: 'old-peer',
        signal: { description: { type: 'offer', sdp: 'old-offer' } },
      }),
    );
    const stalePeer = FakePeerConnection.created[0];
    act(() => socket.fire('disconnect'));
    act(() => stalePeer.ontrack?.({ streams: [{ id: 'stale-stream' }] } as unknown as RTCTrackEvent));
    await act(async () => {
      releaseDescription();
      await Promise.resolve();
    });

    expect(result.current.remote).toEqual({});
    expect(socket.emitted.filter(({ event }) => event === 'call:signal')).toHaveLength(0);
    expect(result.current.error).toMatch(/Reconnecting/);
  });

  it('retries a failed recovery offer with a fresh peer connection', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.replies.push({ peers: [] }, { peers: ['peer-1'] }, { peers: ['peer-1'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    act(() => socket.fire('disconnect'));
    FakePeerConnection.failNextOffer = true;

    await act(async () => {
      socket.fire('connect');
      await Promise.resolve();
    });
    expect(result.current.reconnecting).toBe(true);
    expect(FakePeerConnection.created[0].close).toHaveBeenCalledOnce();

    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(socket.joins).toHaveLength(3);
    expect(FakePeerConnection.created).toHaveLength(2);
    expect(result.current.reconnecting).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it.each(['leave', 'unmount'] as const)(
    'stops screen capture granted after %s while the picker was pending',
    async (endCall) => {
      const socket = new FakeSocket();
      const displayTrack = { stop: vi.fn(), addEventListener: vi.fn() };
      const displayStream = {
        id: 'late-screen',
        getTracks: () => [displayTrack],
        getVideoTracks: () => [displayTrack],
      };
      let grant: (stream: MediaStream) => void = () => undefined;
      const picker = new Promise<MediaStream>((resolve) => {
        grant = resolve;
      });
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
        configurable: true,
        value: vi.fn(() => picker),
      });
      const { result, unmount } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
      await act(async () => result.current.join('conversation', 'dm-1'));

      act(() => {
        void result.current.toggleScreen();
      });
      if (endCall === 'leave') act(() => result.current.leave());
      else unmount();
      await act(async () => {
        grant(displayStream as unknown as MediaStream);
        await Promise.resolve();
      });

      expect(displayTrack.stop).toHaveBeenCalledOnce();
      expect(socket.emitted.some(({ event }) => event === 'call:signal')).toBe(false);
      if (endCall === 'leave') {
        expect(result.current.screen).toBeNull();
        expect(result.current.screenSharing).toBe(false);
      }
    },
  );

  it('restarts ICE for a failed media peer and clears the warning when media reconnects', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    await act(async () => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'answer', sdp: 'answer' } },
      });
      await Promise.resolve();
    });
    expect(peer.signalingState).toBe('stable');

    await act(async () => {
      peer.connectionState = 'failed';
      peer.onconnectionstatechange?.();
      await Promise.resolve();
    });
    expect(peer.offerOptions).toEqual([undefined, { iceRestart: true }]);
    expect(socket.emitted.filter(({ event }) => event === 'call:signal')).toHaveLength(2);
    expect(result.current.error).toMatch(/Repairing/);

    act(() => {
      peer.connectionState = 'connected';
      peer.onconnectionstatechange?.();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.room?.id).toBe('dm-1');
  });

  it('asks the lower socket ID to restart and answers its offer', async () => {
    const socket = new FakeSocket();
    socket.id = 'z-local';
    socket.replies.push({ peers: ['a-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    await act(async () => {
      socket.fire('call:signal', {
        from: 'a-peer',
        signal: { description: { type: 'answer', sdp: 'answer' } },
      });
      await Promise.resolve();
    });

    await act(async () => {
      peer.connectionState = 'failed';
      peer.onconnectionstatechange?.();
      await Promise.resolve();
    });
    expect(peer.offerOptions).toEqual([undefined]);
    expect(socket.emitted.at(-1)?.payload).toMatchObject({
      target: 'a-peer',
      signal: { restartRequested: true },
    });

    await act(async () => {
      socket.fire('call:signal', {
        from: 'a-peer',
        signal: { description: { type: 'offer', sdp: 'restart-offer' } },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(socket.emitted.at(-1)?.payload).toMatchObject({
      target: 'a-peer',
      signal: { description: { type: 'answer', sdp: 'answer' } },
    });
    act(() => {
      peer.connectionState = 'connected';
      peer.onconnectionstatechange?.();
    });
    expect(result.current.error).toBeNull();
  });

  it('rolls back a colliding local offer on the higher socket ID', async () => {
    const socket = new FakeSocket();
    socket.id = 'z-local';
    socket.replies.push({ peers: ['a-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    expect(peer.signalingState).toBe('have-local-offer');

    await act(async () => {
      socket.fire('call:signal', {
        from: 'a-peer',
        signal: { description: { type: 'offer', sdp: 'remote-offer' } },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(peer.localDescriptionTypes).toEqual(['offer', 'answer', 'offer']);
    expect(socket.emitted.at(-2)?.payload).toMatchObject({
      target: 'a-peer',
      signal: { description: { type: 'answer', sdp: 'answer' } },
    });
    expect(socket.emitted.at(-1)?.payload).toMatchObject({
      target: 'a-peer',
      signal: { description: { type: 'offer', sdp: 'offer' } },
    });
    expect(result.current.error).toBeNull();
  });

  it('delivers both screen tracks after simultaneous offers collide', async () => {
    const first = new FakeSocket();
    const second = new FakeSocket();
    second.id = 'z-local';
    first.replies.push({ peers: [] });
    second.replies.push({ peers: [first.id] });
    const outbound: { from: string; target: string; signal: unknown }[] = [];
    first.outbound = outbound;
    second.outbound = outbound;
    const firstCall = renderHook(() => useCall(first as unknown as Socket, 'first-user'));
    const secondCall = renderHook(() => useCall(second as unknown as Socket, 'second-user'));
    const deliver = async () => {
      let count = 0;
      while (outbound.length) {
        if (++count > 20) throw new Error('Signaling did not settle');
        const message = outbound.shift()!;
        const target = message.target === first.id ? first : second;
        await act(async () => {
          target.fire('call:signal', { from: message.from, signal: message.signal });
          await Promise.resolve();
          await Promise.resolve();
        });
      }
    };

    await act(async () => firstCall.result.current.join('conversation', 'dm-1'));
    await act(async () => secondCall.result.current.join('conversation', 'dm-1'));
    await deliver();
    const firstPeer = FakePeerConnection.created[1];
    const secondPeer = FakePeerConnection.created[0];
    expect(firstPeer.signalingState).toBe('stable');
    expect(secondPeer.signalingState).toBe('stable');

    const screens = [
      { id: 'first-screen', track: { stop: vi.fn(), addEventListener: vi.fn() } },
      { id: 'second-screen', track: { stop: vi.fn(), addEventListener: vi.fn() } },
    ];
    let capture = 0;
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: vi.fn(async () => {
        const screen = screens[capture++];
        return {
          id: screen.id,
          getTracks: () => [screen.track],
          getVideoTracks: () => [screen.track],
        };
      }),
    });

    await act(async () => {
      await Promise.all([firstCall.result.current.toggleScreen(), secondCall.result.current.toggleScreen()]);
    });
    expect(outbound).toHaveLength(2);
    expect(firstPeer.signalingState).toBe('have-local-offer');
    expect(secondPeer.signalingState).toBe('have-local-offer');
    await deliver();

    expect(firstPeer.signalingState).toBe('stable');
    expect(secondPeer.signalingState).toBe('stable');
    expect(firstCall.result.current.error).toBeNull();
    expect(secondCall.result.current.error).toBeNull();
    expect(secondPeer.localDescriptionTypes).toEqual(['offer', 'offer', 'answer', 'offer']);
    expect(secondPeer.offerTracks.at(-1)).toContain(screens[1].track);
    expect(firstPeer.offerTracks.at(-1)).toContain(screens[0].track);
    expect(firstCall.result.current.screenSharing).toBe(true);
    expect(secondCall.result.current.screenSharing).toBe(true);
    expect(screens[0].track.stop).not.toHaveBeenCalled();
    expect(screens[1].track.stop).not.toHaveBeenCalled();
  });

  it('queues a screen change until an earlier offer receives its answer', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const displayTrack = { stop: vi.fn(), addEventListener: vi.fn() };
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: vi.fn(async () => ({
        id: 'queued-screen',
        getTracks: () => [displayTrack],
        getVideoTracks: () => [displayTrack],
      })),
    });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    expect(peer.signalingState).toBe('have-local-offer');

    act(() => {
      void result.current.toggleScreen();
    });
    await act(async () => Promise.resolve());
    expect(socket.emitted.filter(({ event }) => event === 'call:signal')).toHaveLength(1);

    await act(async () => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'answer', sdp: 'answer' } },
      });
      await Promise.resolve();
    });
    expect(peer.offerTracks.at(-1)).toContain(displayTrack);
    expect(socket.emitted.filter(({ event }) => event === 'call:signal')).toHaveLength(2);
    expect(result.current.error).toBeNull();
  });

  it('keeps answer candidates received during an ignored offer collision', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    await act(async () => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'answer', sdp: 'initial-answer' } },
      });
      await Promise.resolve();
    });
    const candidate = { candidate: 'candidate-for-answer' };
    act(() => {
      socket.fire('call:signal', { from: 'z-peer', signal: { restartRequested: true } });
    });
    await act(async () => Promise.resolve());
    expect(peer.signalingState).toBe('have-local-offer');

    act(() => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'offer', sdp: 'ignored-offer' } },
      });
      socket.fire('call:signal', { from: 'z-peer', signal: { candidate } });
    });
    expect(peer.addIceCandidate).not.toHaveBeenCalled();
    await act(async () => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'answer', sdp: 'accepted-answer' } },
      });
      await Promise.resolve();
    });

    expect(peer.addIceCandidate).toHaveBeenCalledWith(candidate);
    act(() => {
      peer.connectionState = 'connected';
      peer.onconnectionstatechange?.();
    });
    expect(result.current.error).toBeNull();
  });

  it('reports a screen change that cannot negotiate before the offer deadline', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const displayTrack = { stop: vi.fn(), addEventListener: vi.fn() };
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: vi.fn(async () => ({
        id: 'blocked-screen',
        getTracks: () => [displayTrack],
        getVideoTracks: () => [displayTrack],
      })),
    });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    act(() => {
      void result.current.toggleScreen();
    });
    await act(async () => Promise.resolve());

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(result.current.error).toMatch(/Screen sharing could not reach every peer/);
    expect(socket.emitted.filter(({ event }) => event === 'call:signal')).toHaveLength(1);
    expect(displayTrack.stop).not.toHaveBeenCalled();
  });

  it('rolls back an unsignaled offer if its deadline expires during setLocalDescription', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.replies.push({ peers: [] });
    const displayTrack = { stop: vi.fn(), addEventListener: vi.fn() };
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
      configurable: true,
      value: vi.fn(async () => ({
        id: 'slow-screen',
        getTracks: () => [displayTrack],
        getVideoTracks: () => [displayTrack],
      })),
    });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    socket.fire('call:signal', {
      from: 'z-peer',
      signal: { description: { type: 'offer', sdp: 'initial' } },
    });
    await act(async () => Promise.resolve());
    const peer = FakePeerConnection.created[0];
    expect(peer.signalingState).toBe('stable');
    let release: () => void = () => undefined;
    FakePeerConnection.localDescriptionGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    act(() => {
      void result.current.toggleScreen();
    });
    await act(async () => Promise.resolve());
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    await act(async () => {
      release();
      await Promise.resolve();
    });

    expect(peer.localDescriptionTypes.at(-2)).toBe('offer');
    expect(peer.localDescriptionTypes.at(-1)).toBe('rollback');
    expect(peer.signalingState).toBe('stable');
    expect(result.current.error).toMatch(/Screen sharing could not reach every peer/);
  });

  it('stops retrying and shows a visible error if media cannot recover', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    await act(async () => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'answer', sdp: 'answer' } },
      });
      await Promise.resolve();
    });
    await act(async () => {
      peer.connectionState = 'failed';
      peer.onconnectionstatechange?.();
      await Promise.resolve();
    });

    act(() => vi.advanceTimersByTime(20_000));
    expect(result.current.error).toMatch(/could not recover/);
    expect(result.current.peerStats['z-peer'].connectionState).toBe('failed');
    const offerCount = peer.offerOptions.length;
    act(() => vi.advanceTimersByTime(60_000));
    expect(peer.offerOptions).toHaveLength(offerCount);
    expect(result.current.room?.id).toBe('dm-1');
  });
});

type SentSignal = { target: string; signal: Record<string, unknown> };
type ReportedState = {
  userId: string;
  muted: boolean;
  deafened: boolean;
  cameraOn: boolean;
  screenSharing: boolean;
};
const sentStates = (socket: FakeSocket) =>
  socket.emitted
    .filter(({ event, payload }) => event === 'call:signal' && 'state' in (payload as SentSignal).signal)
    .map(({ payload }) => (payload as SentSignal).signal.state as ReportedState);
const connect = (peer: FakePeerConnection) => {
  peer.connectionState = 'connected';
  peer.onconnectionstatechange?.();
};
const peerState = (overrides: Partial<ReportedState> = {}) => ({
  state: { userId: '', muted: false, deafened: false, cameraOn: false, screenSharing: false, ...overrides },
});

describe('mesh call participants', () => {
  it('lists a peer before any of its tracks arrive, named by the join ack', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'], participants: [{ peerId: 'z-peer', userId: 'zoe' }] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    expect(result.current.participants).toEqual([]);
    await act(async () => result.current.join('conversation', 'dm-1'));

    expect(result.current.participants).toEqual([
      {
        key: 'local',
        userId: 'user-1',
        local: true,
        muted: false,
        deafened: false,
        cameraOn: false,
        screenSharing: false,
        media: stream,
        screen: null,
      },
      {
        key: 'z-peer',
        userId: 'zoe',
        local: false,
        muted: false,
        deafened: null,
        cameraOn: false,
        screenSharing: false,
        media: null,
        screen: null,
      },
    ]);
    const primary = { id: 'primary-stream' } as MediaStream;
    act(() => FakePeerConnection.created[0].ontrack?.({ streams: [primary] } as unknown as RTCTrackEvent));
    expect(result.current.participants[1].media).toBe(primary);
    expect(result.current.remote['z-peer'][0]).toBe(result.current.participants[1].media);

    act(() => socket.fire('call:peer-left', { peerId: 'z-peer' }));
    expect(result.current.participants.map(({ key }) => key)).toEqual(['local']);
    act(() => result.current.leave());
    expect(result.current.participants).toEqual([]);
  });

  it('names peers from call:peer-joined and trusts the server over a peer claim', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    act(() => socket.fire('call:peer-joined', { peerId: 'y-peer', userId: 'yan' }));
    await act(async () => {
      socket.fire('call:signal', {
        from: 'y-peer',
        signal: { description: { type: 'offer', sdp: 'offer' } },
      });
      await Promise.resolve();
    });
    expect(result.current.participants.map(({ key, userId }) => [key, userId])).toEqual([
      ['local', 'user-1'],
      ['z-peer', ''],
      ['y-peer', 'yan'],
    ]);

    // An old server never names z-peer, so its own state signal fills the gap.
    act(() => socket.fire('call:signal', { from: 'z-peer', signal: peerState({ userId: 'zoe' }) }));
    act(() => socket.fire('call:signal', { from: 'y-peer', signal: peerState({ userId: 'mallory' }) }));
    expect(result.current.participants.map(({ userId }) => userId)).toEqual(['user-1', 'zoe', 'yan']);
  });

  it('applies peer state signals and ignores unknown or stray payloads', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    act(() =>
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: peerState({ muted: true, deafened: true, cameraOn: true, screenSharing: true }),
      }),
    );
    // Flags need the matching media before the camera or share counts as on.
    expect(result.current.participants[1]).toMatchObject({
      muted: true,
      deafened: true,
      cameraOn: false,
      screenSharing: false,
    });

    const cameraTrack = { kind: 'video', readyState: 'live' };
    const primary = { id: 'primary', getVideoTracks: () => [cameraTrack], getAudioTracks: () => [] };
    const shared = { id: 'shared', getVideoTracks: () => [cameraTrack], getAudioTracks: () => [] };
    act(() => {
      peer.ontrack?.({ streams: [primary] } as unknown as RTCTrackEvent);
      peer.ontrack?.({ streams: [shared] } as unknown as RTCTrackEvent);
    });
    expect(result.current.participants[1]).toMatchObject({
      cameraOn: true,
      screenSharing: true,
      media: primary,
      screen: shared,
    });
    act(() => socket.fire('call:signal', { from: 'z-peer', signal: peerState({ cameraOn: false }) }));
    expect(result.current.participants[1]).toMatchObject({ muted: false, deafened: false, cameraOn: false });

    await act(async () => {
      socket.fire('call:signal', { from: 'z-peer', signal: { hello: 'world' } });
      socket.fire('call:signal', { from: 'z-peer', signal: null });
      socket.fire('call:signal', { from: 'x-peer', signal: peerState({ muted: true }) });
      socket.fire('call:signal', { from: 'z-peer', signal: { state: 'muted' } });
      await Promise.resolve();
    });
    expect(FakePeerConnection.created).toHaveLength(1);
    expect(result.current.participants.map(({ key }) => key)).toEqual(['local', 'z-peer']);
    expect(result.current.error).toBeNull();
  });

  it('sends its state once a peer connects and batches later changes', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    act(() => result.current.toggleDeafen());
    act(() => vi.advanceTimersByTime(1_000));
    expect(sentStates(socket)).toHaveLength(0);

    act(() => connect(peer));
    expect(sentStates(socket)).toEqual([
      { userId: 'user-1', muted: false, deafened: true, cameraOn: false, screenSharing: false },
    ]);
    act(() => connect(peer));
    expect(sentStates(socket)).toHaveLength(1);

    act(() => result.current.toggleMute());
    act(() => vi.advanceTimersByTime(0));
    expect(sentStates(socket)).toHaveLength(2);
    expect(sentStates(socket)[1].muted).toBe(true);
    for (let index = 0; index < 5; index++) act(() => result.current.toggleMute());
    expect(sentStates(socket)).toHaveLength(2);
    act(() => vi.advanceTimersByTime(250));
    expect(sentStates(socket)).toHaveLength(3);
    expect(sentStates(socket)[2].muted).toBe(false);

    // Push-to-talk is not a state change.
    for (let index = 0; index < 20; index++) {
      act(() => result.current.setTransmitGate(index % 2 === 1));
      act(() => vi.advanceTimersByTime(100));
    }
    expect(sentStates(socket)).toHaveLength(3);

    // Constant toggling stays far below the server's 128 signals per 10 s.
    const before = sentStates(socket).length;
    for (let index = 0; index < 40; index++) {
      act(() => result.current.toggleMute());
      act(() => vi.advanceTimersByTime(250));
    }
    expect(sentStates(socket).length - before).toBeLessThanOrEqual(10);
    act(() => vi.advanceTimersByTime(20_000));
    expect(sentStates(socket).at(-1)?.muted).toBe(result.current.muted);
  });

  it('closes the push-to-talk gate without muting or signaling', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    act(() => result.current.setTransmitGate(false));
    await act(async () => result.current.join('conversation', 'dm-1'));
    expect(track.enabled).toBe(false);
    expect(result.current.muted).toBe(false);
    expect(result.current.transmitGate).toBe(false);
    act(() => connect(FakePeerConnection.created[0]));
    const emitted = socket.emitted.length;

    act(() => result.current.setTransmitGate(true));
    expect(track.enabled).toBe(true);
    act(() => result.current.setTransmitGate(false));
    act(() => result.current.toggleMute());
    act(() => result.current.toggleMute());
    expect(track.enabled).toBe(false);
    expect(result.current.muted).toBe(false);
    act(() => result.current.setTransmitGate(true));
    expect(track.enabled).toBe(true);
    act(() => vi.advanceTimersByTime(1_000));
    expect(socket.emitted.slice(emitted)).toEqual([]);
  });

  it('toggles deafen twice in one event', async () => {
    const socket = new FakeSocket();
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    act(() => {
      result.current.toggleDeafen();
      result.current.toggleDeafen();
    });
    expect(result.current.deafened).toBe(false);
    act(() => result.current.toggleDeafen());
    expect(result.current.deafened).toBe(true);
  });

  it('reports a remote speaker from microphone levels, not screen audio', async () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    const microphone = { id: 'mic-track', kind: 'audio' };
    const screenAudio = { id: 'screen-audio', kind: 'audio' };
    const levels = { microphone: 0, screen: 0.8 };
    const source = (level: () => number) => () => [{ audioLevel: level(), timestamp: performance.now() }];
    Object.assign(peer, {
      getReceivers: () => [
        { track: microphone, getSynchronizationSources: source(() => levels.microphone) },
        { track: screenAudio, getSynchronizationSources: source(() => levels.screen) },
      ],
    });
    act(() => {
      peer.ontrack?.({
        streams: [{ id: 'primary', getAudioTracks: () => [microphone], getVideoTracks: () => [] }],
      } as unknown as RTCTrackEvent);
      peer.ontrack?.({
        streams: [{ id: 'shared', getAudioTracks: () => [screenAudio], getVideoTracks: () => [] }],
      } as unknown as RTCTrackEvent);
    });
    act(() => vi.advanceTimersByTime(450));
    expect(result.current.speaking.has('z-peer')).toBe(false);

    levels.microphone = 0.2;
    act(() => vi.advanceTimersByTime(150));
    expect(result.current.speaking.has('z-peer')).toBe(true);
    const speaking = result.current.speaking;
    act(() => vi.advanceTimersByTime(300));
    expect(result.current.speaking).toBe(speaking);

    levels.microphone = 0;
    act(() => vi.advanceTimersByTime(600));
    expect(result.current.speaking.has('z-peer')).toBe(false);
  });

  it('measures local speaking only while unmuted with the gate open', async () => {
    vi.useFakeTimers();
    const level = { value: 0.2 };
    const closed = vi.fn(async () => undefined);
    vi.stubGlobal(
      'AudioContext',
      class {
        createAnalyser() {
          return { fftSize: 0, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(level.value) };
        }
        createMediaStreamSource() {
          return { connect: vi.fn() };
        }
        resume = vi.fn(async () => undefined);
        close = closed;
      },
    );
    vi.stubGlobal(
      'MediaStream',
      class {
        constructor(public tracks: unknown[]) {}
      },
    );
    const socket = new FakeSocket();
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    act(() => vi.advanceTimersByTime(150));
    expect(result.current.speaking.has('local')).toBe(true);

    act(() => result.current.toggleMute());
    act(() => vi.advanceTimersByTime(150));
    expect(result.current.speaking.has('local')).toBe(false);
    act(() => result.current.toggleMute());
    act(() => result.current.setTransmitGate(false));
    act(() => vi.advanceTimersByTime(150));
    expect(result.current.speaking.has('local')).toBe(false);
    act(() => result.current.setTransmitGate(true));
    level.value = 0.001;
    act(() => vi.advanceTimersByTime(600));
    expect(result.current.speaking.has('local')).toBe(false);

    act(() => result.current.leave());
    expect(closed).toHaveBeenCalledOnce();
  });

  it('switches the microphone mid-call without renegotiating or unmuting', async () => {
    const socket = new FakeSocket();
    socket.replies.push({ peers: ['z-peer'] });
    const oldMicrophone = { id: 'old-mic', kind: 'audio', enabled: true, readyState: 'live', stop: vi.fn() };
    const newMicrophone = { id: 'new-mic', kind: 'audio', enabled: true, readyState: 'live', stop: vi.fn() };
    const tracks: { kind: string }[] = [oldMicrophone];
    const local = {
      id: 'switch-media',
      getTracks: () => [...tracks],
      getAudioTracks: () => tracks.filter(({ kind }) => kind === 'audio'),
      getVideoTracks: () => tracks.filter(({ kind }) => kind === 'video'),
      addTrack: (added: { kind: string }) => tracks.push(added),
      removeTrack: (removed: { kind: string }) => tracks.splice(tracks.indexOf(removed), 1),
    };
    const getUserMedia = vi.fn(async (): Promise<unknown> => local);
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: getUserMedia,
    });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    const peer = FakePeerConnection.created[0];
    const sender = peer.senders[0];
    const replaceTrack = vi.fn(async (next: unknown) => {
      sender.track = next;
    });
    Object.assign(sender, { replaceTrack });

    await act(async () => result.current.switchDevices());
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    act(() => result.current.toggleMute());
    saveMediaPreferences('user-1', {
      ...DEFAULT_MEDIA_PREFERENCES,
      microphoneId: 'usb-mic',
      noiseSuppression: false,
    });
    getUserMedia.mockImplementationOnce(async () => ({
      getTracks: () => [newMicrophone],
      getAudioTracks: () => [newMicrophone],
      getVideoTracks: () => [],
    }));
    const participants = result.current.participants;
    const offers = peer.offerOptions.length;
    await act(async () => result.current.switchDevices());

    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: {
        deviceId: { exact: 'usb-mic' },
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: true,
      },
      video: false,
    });
    expect(replaceTrack).toHaveBeenCalledWith(newMicrophone);
    expect(tracks).toEqual([newMicrophone]);
    expect(oldMicrophone.stop).toHaveBeenCalledOnce();
    expect(newMicrophone.enabled).toBe(false);
    expect(result.current.muted).toBe(true);
    expect(peer.offerOptions).toHaveLength(offers);
    expect(result.current.local).toBe(local);
    expect(result.current.participants).not.toBe(participants);
    expect(result.current.participants[0].media).toBe(local);
    expect(result.current.error).toBeNull();
  });

  it('changes the quality of a running share without opening the picker again', async () => {
    const socket = new FakeSocket();
    const displayTrack = {
      kind: 'video',
      readyState: 'live',
      stop: vi.fn(),
      addEventListener: vi.fn(),
      contentHint: '',
      applyConstraints: vi.fn(async () => undefined),
    };
    const capture = vi.fn(async () => ({
      id: 'quality-screen',
      getTracks: () => [displayTrack],
      getVideoTracks: () => [displayTrack],
    }));
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { configurable: true, value: capture });
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('conversation', 'dm-1'));
    await act(async () => result.current.updateScreenQuality('motion'));
    expect(displayTrack.applyConstraints).not.toHaveBeenCalled();
    expect(result.current.screenPreset).toBeNull();

    await act(async () => result.current.toggleScreen());
    expect(result.current.screenPreset).toBe('balanced');
    await act(async () => result.current.updateScreenQuality('sharp'));
    expect(displayTrack.applyConstraints).toHaveBeenCalledWith({
      width: { ideal: 1920, max: 1920 },
      height: { ideal: 1080, max: 1080 },
      frameRate: { ideal: 15, max: 15 },
    });
    expect(displayTrack.contentHint).toBe('detail');
    expect(result.current.screenPreset).toBe('sharp');
    expect(capture).toHaveBeenCalledOnce();
  });

  it('offers its own tracks after answering when the answer could not carry them', async () => {
    const socket = new FakeSocket();
    const { result } = renderHook(() => useCall(socket as unknown as Socket, 'user-1'));
    await act(async () => result.current.join('channel', 'voice-1'));
    FakePeerConnection.unnegotiatedTracks = true;
    await act(async () => {
      socket.fire('call:signal', {
        from: 'z-peer',
        signal: { description: { type: 'offer', sdp: 'offer' } },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    const descriptions = socket.emitted
      .filter(({ event }) => event === 'call:signal')
      .map(({ payload }) => ((payload as SentSignal).signal.description as RTCSessionDescriptionInit).type);
    expect(descriptions).toEqual(['answer', 'offer']);
  });
});
