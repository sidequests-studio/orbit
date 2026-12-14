// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useHybridCall } from './useHybridCall';

const calls = vi.hoisted(() => ({
  meshMute: vi.fn(),
  sfuMute: vi.fn(),
  meshDeafen: vi.fn(),
  sfuDeafen: vi.fn(),
  meshGate: vi.fn(),
  sfuGate: vi.fn(),
  meshSwitch: vi.fn(async () => undefined),
  sfuSwitch: vi.fn(async () => undefined),
  meshQuality: vi.fn(async () => undefined),
  sfuQuality: vi.fn(async () => undefined),
  meshParticipants: [{ key: 'local', userId: 'user-1', transport: 'mesh' }],
  sfuParticipants: [{ key: 'local', userId: 'user-1', transport: 'sfu' }],
  meshSpeaking: new Set(['mesh-peer']),
  sfuSpeaking: new Set(['local']),
  sfuJoinResult: true,
}));

vi.mock('./useCall', async () => {
  const { useState } = await import('react');
  return {
    useCall: () => {
      const [muted, setMuted] = useState(false);
      const [deafened, setDeafened] = useState(false);
      const [room, setRoom] = useState<{ id: string } | null>(null);
      return {
        muted,
        deafened,
        room,
        reconnecting: false,
        join: async (_type: string, id: string) => {
          setRoom({ id });
          return true;
        },
        leave: () => setRoom(null),
        toggleMute: () => {
          calls.meshMute();
          setMuted((value) => !value);
        },
        toggleDeafen: () => {
          calls.meshDeafen();
          setDeafened((value) => !value);
        },
        participants: calls.meshParticipants,
        speaking: calls.meshSpeaking,
        transmitGate: true,
        setTransmitGate: calls.meshGate,
        switchDevices: calls.meshSwitch,
        updateScreenQuality: calls.meshQuality,
      };
    },
  };
});

vi.mock('./useSfuCall', async () => {
  const { useState } = await import('react');
  return {
    useSfuCall: () => {
      const [muted, setMuted] = useState(false);
      const [deafened, setDeafened] = useState(false);
      const [room, setRoom] = useState<{ id: string } | null>(null);
      return {
        muted,
        deafened,
        room,
        reconnecting: false,
        join: async (_type: string, id: string) => {
          if (!calls.sfuJoinResult) return false;
          setRoom({ id });
          return true;
        },
        leave: () => setRoom(null),
        toggleMute: () => {
          calls.sfuMute();
          setMuted((value) => !value);
        },
        toggleDeafen: () => {
          calls.sfuDeafen();
          setDeafened((value) => !value);
        },
        participants: calls.sfuParticipants,
        speaking: calls.sfuSpeaking,
        transmitGate: true,
        setTransmitGate: calls.sfuGate,
        switchDevices: calls.sfuSwitch,
        updateScreenQuality: calls.sfuQuality,
      };
    },
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  calls.sfuJoinResult = true;
});

describe('hybrid call controls', () => {
  it('carries confirmed mute and deafen preferences across transports', async () => {
    const { result, rerender } = renderHook(({ available }) => useHybridCall(null, 'user-1', available), {
      initialProps: { available: false },
    });
    act(() => {
      result.current.toggleMute();
      result.current.toggleDeafen();
    });
    expect(result.current.muted).toBe(true);
    expect(result.current.deafened).toBe(true);

    rerender({ available: true });
    let joined = false;
    await act(async () => {
      joined = await result.current.join('conversation', 'dm-1');
    });
    expect(joined).toBe(true);
    expect(result.current.muted).toBe(true);
    expect(result.current.deafened).toBe(true);
    expect(calls.sfuMute).toHaveBeenCalledTimes(1);
    expect(calls.sfuDeafen).toHaveBeenCalledTimes(1);

    act(() => result.current.toggleMute());
    expect(result.current.muted).toBe(false);
    expect(calls.meshMute).toHaveBeenCalledTimes(1);
    expect(calls.sfuMute).toHaveBeenCalledTimes(2);

    rerender({ available: false });
    await act(async () => result.current.join('conversation', 'dm-2'));
    expect(result.current.muted).toBe(false);
    expect(calls.meshMute).toHaveBeenCalledTimes(2);
  });

  it('mutes while deafened and restores the earlier mute state afterwards', () => {
    const { result } = renderHook(() => useHybridCall(null, 'user-1', false));
    act(() => result.current.toggleDeafen());
    expect(result.current.deafened).toBe(true);
    expect(result.current.muted).toBe(true);
    act(() => result.current.toggleDeafen());
    expect(result.current.deafened).toBe(false);
    expect(result.current.muted).toBe(false);

    act(() => result.current.toggleMute());
    act(() => result.current.toggleDeafen());
    act(() => result.current.toggleDeafen());
    expect(result.current.muted).toBe(true);

    act(() => result.current.toggleDeafen());
    act(() => result.current.toggleMute());
    expect(result.current.deafened).toBe(false);
    expect(result.current.muted).toBe(false);
  });

  it('passes participants, speaking and device controls through from the active transport', async () => {
    const { result } = renderHook(() => useHybridCall(null, 'user-1', true));
    expect(result.current.participants).toBe(calls.meshParticipants);
    expect(result.current.speaking).toBe(calls.meshSpeaking);

    await act(async () => result.current.join('channel', 'voice-1'));
    expect(result.current.participants).toBe(calls.sfuParticipants);
    expect(result.current.speaking).toBe(calls.sfuSpeaking);
    await act(async () => {
      await result.current.switchDevices();
      await result.current.updateScreenQuality('motion');
    });
    expect(calls.sfuSwitch).toHaveBeenCalledOnce();
    expect(calls.sfuQuality).toHaveBeenCalledWith('motion');
    expect(calls.meshSwitch).not.toHaveBeenCalled();
    expect(calls.meshQuality).not.toHaveBeenCalled();
  });

  it('remembers the push-to-talk gate and applies it to the next transport', async () => {
    const { result, rerender } = renderHook(({ available }) => useHybridCall(null, 'user-1', available), {
      initialProps: { available: true },
    });
    expect(result.current.transmitGate).toBe(true);
    act(() => result.current.setTransmitGate(false));
    expect(result.current.transmitGate).toBe(false);
    expect(result.current.muted).toBe(false);
    expect(calls.meshGate).toHaveBeenLastCalledWith(false);

    await act(async () => result.current.join('channel', 'voice-1'));
    expect(calls.sfuGate).toHaveBeenLastCalledWith(false);
    expect(result.current.transmitGate).toBe(false);

    act(() => result.current.setTransmitGate(true));
    expect(calls.sfuGate).toHaveBeenLastCalledWith(true);
    expect(result.current.transmitGate).toBe(true);
    act(() => result.current.setTransmitGate(false));

    rerender({ available: false });
    calls.meshGate.mockClear();
    await act(async () => result.current.join('conversation', 'dm-1'));
    expect(calls.meshGate).toHaveBeenCalledWith(false);
    expect(result.current.transmitGate).toBe(false);
    expect(result.current.muted).toBe(false);
    expect(calls.meshMute).not.toHaveBeenCalled();
    expect(calls.sfuMute).not.toHaveBeenCalled();
  });

  it('propagates a failed media join', async () => {
    calls.sfuJoinResult = false;
    const { result } = renderHook(() => useHybridCall(null, 'user-1', true));
    let joined = true;
    await act(async () => {
      joined = await result.current.join('conversation', 'dm-1');
    });
    expect(joined).toBe(false);
  });
});
