import { useCallback, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { CallExtras } from './callTypes';
import { useCall } from './useCall';
import { useSfuCall } from './useSfuCall';

export function useHybridCall(socket: Socket | null, userId: string, sfuAvailable: boolean) {
  // 0.52: connection statistics cost a stats read every 2 s and redrew the whole window each
  // time. They are only sampled while a "Connection details" window is open (watchStats).
  const [statsWanted, setStatsWanted] = useState(false);
  const statsWatchers = useRef(0);
  const watchStats = useCallback(() => {
    statsWatchers.current++;
    setStatsWanted(true);
    return () => {
      statsWatchers.current--;
      if (!statsWatchers.current) setStatsWanted(false);
    };
  }, []);
  const mesh = useCall(socket, userId, statsWanted);
  const sfu = useSfuCall(userId, statsWanted);
  const [active, setActive] = useState<'mesh' | 'sfu'>('mesh');
  const current = active === 'sfu' ? sfu : mesh;
  // Latest requested states, so two toggles in one event see each other's result.
  const muted = useRef(current.muted);
  const deafened = useRef(current.deafened);
  muted.current = current.muted;
  deafened.current = current.deafened;
  const mutedByDeafen = useRef(false);
  // Push-to-talk gate. Kept here so it survives joins and moves to the next transport.
  const [transmitGate, setGate] = useState(true);
  const gate = useRef(true);

  const join = async (type: 'channel' | 'conversation', id: string, video = false) => {
    const next = sfuAvailable ? sfu : mesh;
    // Carry the confirmed controls into the next transport. The inactive hook
    // is updated only after leaving, so an SFU mute failure cannot change it.
    const confirmedMuted = current.muted;
    const confirmedDeafened = current.deafened;
    mesh.leave();
    sfu.leave();
    if (next.muted !== confirmedMuted) next.toggleMute();
    if (next.deafened !== confirmedDeafened) next.toggleDeafen();
    next.setTransmitGate(gate.current);
    setActive(sfuAvailable ? 'sfu' : 'mesh');
    return next.join(type, id, video);
  };
  const leave = () => {
    mesh.leave();
    sfu.leave();
    setActive('mesh');
  };
  const flipMute = () => {
    muted.current = !muted.current;
    current.toggleMute();
  };
  const flipDeafen = () => {
    deafened.current = !deafened.current;
    current.toggleDeafen();
  };
  // Like Discord: unmuting while deafened also undeafens.
  const toggleMute = () => {
    if (deafened.current && muted.current) {
      flipDeafen();
      mutedByDeafen.current = false;
    }
    flipMute();
  };
  // Like Discord: deafening also mutes, and undeafening restores the earlier mute state.
  const toggleDeafen = () => {
    if (!deafened.current) {
      mutedByDeafen.current = !muted.current;
      if (!muted.current) flipMute();
      flipDeafen();
      return;
    }
    flipDeafen();
    if (mutedByDeafen.current && muted.current) flipMute();
    mutedByDeafen.current = false;
  };
  // Not a mute: no mute state changes, no server events. Safe to call on every key press.
  const setTransmitGate = (open: boolean) => {
    gate.current = open;
    setGate(open);
    current.setTransmitGate(open);
  };

  const extras: CallExtras = {
    participants: current.participants,
    speaking: current.speaking,
    transmitGate,
    setTransmitGate,
    switchDevices: current.switchDevices,
    updateScreenQuality: current.updateScreenQuality,
    whispering: current.whispering,
    setWhisper: current.setWhisper,
    setShareAudience: current.setShareAudience,
    setWatchedShare: current.setWatchedShare,
    e2eeCode: current.e2eeCode,
  };
  return {
    ...current,
    ...extras,
    reconnecting: active === 'mesh' ? mesh.reconnecting : sfu.reconnecting,
    join,
    leave,
    toggleMute,
    toggleDeafen,
    watchStats,
  };
}

export type HybridCall = ReturnType<typeof useHybridCall>;
