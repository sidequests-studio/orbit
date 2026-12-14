// 0.80.5 (the Workspace split, part 2): starting a call, and answering or declining one that rings. Moved out of
// Workspace.tsx as they were; Workspace's own functions call these with the values they use, read when they run.
import { voiceKey } from './shared';
import { type Bootstrap, type VoiceMemberState } from '../../shared/types';
import { type Socket } from 'socket.io-client';
import { type IncomingCall } from './liveEvents';
import { patch } from '../api';
import { type Selection } from '../store';
import { confirmAgeGate } from '../channelRules';

export type StartCallContext = {
  addRinging: (userIds: string[], invitationId: string, until: number) => void;
  call: {
    reconnecting: boolean;
    join: (type: 'channel' | 'conversation', id: string, video?: boolean) => Promise<boolean>;
    leave: () => void;
    toggleMute: () => void;
    toggleDeafen: () => void;
    watchStats: () => () => void;
    participants: import('../callTypes').CallParticipant[];
    speaking: ReadonlySet<string>;
    transmitGate: boolean;
    setTransmitGate: (open: boolean) => void;
    switchDevices: () => Promise<void>;
    updateScreenQuality: (preset: import('../mediaPreferences').ScreenPreset) => Promise<void>;
    whispering: string | null;
    setWhisper: (key: string | null) => void;
    setShareAudience: (userIds: string[] | null) => void;
    setWatchedShare: (userId: string | null) => void;
    e2eeCode: string | null;
    toggleScreen: () => Promise<void>;
    toggleCamera: () => Promise<void> | undefined;
    setError: import('react').Dispatch<import('react').SetStateAction<string | null>>;
    room: { type: 'channel' | 'conversation'; id: string; video: boolean } | null;
    local: MediaStream | null;
    remote: Record<string, MediaStream[]>;
    peerStats: Record<string, import('../useCall').CallPeerStats>;
    shareStats: import('../sfuStats').ShareStats | null;
    screen: MediaStream | null;
    muted: boolean;
    deafened: boolean;
    screenSharing: boolean;
    screenUpdating: boolean;
    screenPreset: 'motion' | 'balanced' | 'low' | 'games' | 'sharp' | null;
    screenAudioRequested: boolean;
    cameraOn: boolean;
    cameraUpdating: boolean;
    joining: boolean;
    error: string | null;
  };
  callRoomRef: import('react').RefObject<{
    type: 'channel' | 'conversation';
    id: string;
    video: boolean;
  } | null>;
  callStartGeneration: import('react').RefObject<number>;
  cancelOutgoingInvitation: () => void;
  connectingCall: import('react').RefObject<string | null>;
  data: Bootstrap;
  notify: (message: string) => void;
  outgoingInvitationId: import('react').RefObject<string | null>;
  outgoingInviteRoomSeen: import('react').RefObject<boolean>;
  pendingInvitationAction: import('react').RefObject<string | null>;
  socket: Socket | null;
  voiceRooms: Record<string, VoiceMemberState[]>;
};
export async function startCall(
  {
    addRinging,
    call,
    callRoomRef,
    callStartGeneration,
    cancelOutgoingInvitation,
    connectingCall,
    data,
    notify,
    outgoingInvitationId,
    outgoingInviteRoomSeen,
    pendingInvitationAction,
    socket,
    voiceRooms,
  }: StartCallContext,
  type: 'channel' | 'conversation',
  id: string,
  video = false,
) {
  if (pendingInvitationAction.current) {
    notify('Finish answering the incoming call before starting another call.');
    return;
  }
  if (call.room?.type === type && call.room.id === id) {
    if (video && !call.cameraOn && !call.cameraUpdating) call.toggleCamera();
    else notify(video ? 'Your camera is already on or updating.' : 'You are already in this call.');
    return;
  }
  // 0.81 (release): an age-restricted voice channel warns once first (remembered on this device).
  if (
    type === 'channel' &&
    !(await confirmAgeGate(
      data.servers.flatMap((server) => server.channels).find((channel) => channel.id === id),
    ))
  )
    return;
  // 0.80 (found by the Mac tour): opening a voice channel joins it, and its page still offers Join voice — pressing it
  // while the first connection was being made dropped that one and started again (on the desktop app, a call that
  // then never connected).
  const callKey = `${type}:${id}`;
  // A video call asked for meanwhile still starts over (with the camera).
  if (connectingCall.current === callKey && !video) return;
  const generation = ++callStartGeneration.current;
  cancelOutgoingInvitation();
  // Joining a call other people are already in: they are not rung again.
  const ongoing =
    type === 'conversation' &&
    (voiceRooms[voiceKey(type, id)] ?? []).some((member) => member.userId !== data.me.id);
  connectingCall.current = callKey;
  const joined = await call.join(type, id, video).finally(() => {
    if (connectingCall.current === callKey) connectingCall.current = null;
  });
  if (!joined || generation !== callStartGeneration.current || type !== 'conversation' || ongoing) return;
  if (!socket?.connected) {
    notify('Call started, but invitations could not be sent while disconnected.');
    return;
  }
  try {
    const result = (await socket.timeout(12000).emitWithAck('call:invite', {
      conversationId: id,
      video,
    })) as {
      ok?: boolean;
      recipients?: number;
      offlineRecipients?: number;
      invitationId?: string;
      recipientIds?: string[];
      expiresAt?: number;
      error?: string;
    };
    if (result.error) throw new Error(result.error);
    // 0.53 (#39): the people being rung show in the call until they answer.
    if (result.invitationId && result.recipientIds?.length && result.expiresAt)
      addRinging(result.recipientIds, result.invitationId, result.expiresAt);
    if (result.invitationId) {
      if (generation !== callStartGeneration.current) {
        socket.emit('call:cancel', { invitationId: result.invitationId });
        return;
      }
      if (
        outgoingInviteRoomSeen.current &&
        (callRoomRef.current?.type !== type || callRoomRef.current.id !== id)
      ) {
        socket.emit('call:cancel', { invitationId: result.invitationId });
        return;
      }
      outgoingInvitationId.current = result.invitationId;
    }
    const offlineNotice = result.offlineRecipients
      ? ` A call record was saved for ${result.offlineRecipients} offline member${result.offlineRecipients === 1 ? '' : 's'}.`
      : '';
    notify(
      result.recipients
        ? `Call invitation sent to ${result.recipients} online member${result.recipients === 1 ? '' : 's'}.${offlineNotice}`
        : `Call started. Nobody else is online to receive an invitation.${offlineNotice}`,
    );
  } catch (cause) {
    notify(
      `Call started, but invitations failed: ${cause instanceof Error ? cause.message : 'Unknown error'}`,
    );
  }
}

export type AcceptIncomingCallContext = {
  acceptedInvitationEvents: import('react').RefObject<Set<string>>;
  call: {
    reconnecting: boolean;
    join: (type: 'channel' | 'conversation', id: string, video?: boolean) => Promise<boolean>;
    leave: () => void;
    toggleMute: () => void;
    toggleDeafen: () => void;
    watchStats: () => () => void;
    participants: import('../callTypes').CallParticipant[];
    speaking: ReadonlySet<string>;
    transmitGate: boolean;
    setTransmitGate: (open: boolean) => void;
    switchDevices: () => Promise<void>;
    updateScreenQuality: (preset: import('../mediaPreferences').ScreenPreset) => Promise<void>;
    whispering: string | null;
    setWhisper: (key: string | null) => void;
    setShareAudience: (userIds: string[] | null) => void;
    setWatchedShare: (userId: string | null) => void;
    e2eeCode: string | null;
    toggleScreen: () => Promise<void>;
    toggleCamera: () => Promise<void> | undefined;
    setError: import('react').Dispatch<import('react').SetStateAction<string | null>>;
    room: { type: 'channel' | 'conversation'; id: string; video: boolean } | null;
    local: MediaStream | null;
    remote: Record<string, MediaStream[]>;
    peerStats: Record<string, import('../useCall').CallPeerStats>;
    shareStats: import('../sfuStats').ShareStats | null;
    screen: MediaStream | null;
    muted: boolean;
    deafened: boolean;
    screenSharing: boolean;
    screenUpdating: boolean;
    screenPreset: 'motion' | 'balanced' | 'low' | 'games' | 'sharp' | null;
    screenAudioRequested: boolean;
    cameraOn: boolean;
    cameraUpdating: boolean;
    joining: boolean;
    error: string | null;
  };
  callStartGeneration: import('react').RefObject<number>;
  cancelOutgoingInvitation: () => void;
  data: Bootstrap;
  notify: (message: string) => void;
  pendingInvitationAction: import('react').RefObject<string | null>;
  queryClient: import('@tanstack/react-query').QueryClient;
  select: (value: Selection) => void;
  setAcceptingCallId: import('react').Dispatch<import('react').SetStateAction<string | null>>;
  setActiveServer: (id: string | null) => void;
  setIncomingCalls: import('react').Dispatch<import('react').SetStateAction<IncomingCall[]>>;
  setNotificationsOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  socket: Socket | null;
  stopIncomingRingtone: () => void;
};
export async function acceptIncomingCall(
  {
    acceptedInvitationEvents,
    call,
    callStartGeneration,
    cancelOutgoingInvitation,
    data,
    notify,
    pendingInvitationAction,
    queryClient,
    select,
    setAcceptingCallId,
    setActiveServer,
    setIncomingCalls,
    setNotificationsOpen,
    socket,
    stopIncomingRingtone,
  }: AcceptIncomingCallContext,
  invite: IncomingCall,
) {
  if (pendingInvitationAction.current) return;
  stopIncomingRingtone();
  if (!socket?.connected) {
    notify('Reconnect to the host before accepting this call.');
    return;
  }
  if (call.room && (call.room.type !== 'conversation' || call.room.id !== invite.conversationId)) {
    notify('Leave your current call before accepting another one.');
    return;
  }
  pendingInvitationAction.current = invite.invitationId;
  setAcceptingCallId(invite.invitationId);
  const generation = ++callStartGeneration.current;
  let attemptedCheck = false;
  let joinedForInvitation = false;
  let resolved = false;
  try {
    attemptedCheck = true;
    const checked = (await socket.timeout(5000).emitWithAck('call:check', {
      invitationId: invite.invitationId,
    })) as { ok?: boolean; error?: string; claimExpiresAt?: number };
    if (!checked.ok) {
      if (checked.error === 'Call invitation is no longer available')
        setIncomingCalls((current) => current.filter((item) => item.invitationId !== invite.invitationId));
      throw new Error(checked.error ?? 'This call invitation expired');
    }
    if (Number.isFinite(checked.claimExpiresAt))
      setIncomingCalls((current) =>
        current.map((item) =>
          item.invitationId === invite.invitationId
            ? { ...item, expiresAt: Math.max(item.expiresAt, checked.claimExpiresAt!) }
            : item,
        ),
      );
    if (generation !== callStartGeneration.current) throw new Error('Call acceptance was cancelled');
    const conversation = data.conversations.find((item) => item.id === invite.conversationId);
    if (!conversation || conversation.hidden) {
      if (conversation?.hidden) await patch(`/conversations/${invite.conversationId}`, { hidden: false });
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    }
    if (generation !== callStartGeneration.current) throw new Error('Call acceptance was cancelled');
    setNotificationsOpen(false);
    setActiveServer(null);
    select({ type: 'conversation', id: invite.conversationId });
    const alreadyJoined = call.room?.type === 'conversation' && call.room.id === invite.conversationId;
    if (!alreadyJoined) {
      cancelOutgoingInvitation();
      if (!(await call.join('conversation', invite.conversationId, invite.video))) {
        throw new Error('Could not join the incoming call. You can try Accept again.');
      }
      joinedForInvitation = true;
    }
    if (generation !== callStartGeneration.current) throw new Error('Call acceptance was cancelled');
    const response = (await socket.timeout(5000).emitWithAck('call:resolve', {
      invitationId: invite.invitationId,
      decision: 'accept',
    })) as { ok?: boolean; error?: string };
    if (!response.ok) throw new Error(response.error ?? 'Could not confirm the call invitation');
    resolved = true;
    setIncomingCalls((current) => current.filter((item) => item.invitationId !== invite.invitationId));
  } catch (cause) {
    if (acceptedInvitationEvents.current.has(invite.invitationId)) {
      resolved = true;
      setIncomingCalls((current) => current.filter((item) => item.invitationId !== invite.invitationId));
    } else {
      if (joinedForInvitation) call.leave();
      notify(cause instanceof Error ? cause.message : 'Could not open the incoming call');
    }
  } finally {
    acceptedInvitationEvents.current.delete(invite.invitationId);
    if (!resolved)
      setIncomingCalls((current) =>
        current.map((item) =>
          item.invitationId === invite.invitationId ? { ...item, expiresAt: invite.expiresAt } : item,
        ),
      );
    if (attemptedCheck && !resolved && socket.connected)
      try {
        await socket.timeout(5000).emitWithAck('call:release', { invitationId: invite.invitationId });
      } catch {
        // The invitation may already have expired or the connection may have dropped.
      }
    pendingInvitationAction.current = null;
    setAcceptingCallId(null);
  }
}

export type DeclineIncomingCallContext = {
  declinedInvitationEvents: import('react').RefObject<Set<string>>;
  notify: (message: string) => void;
  pendingInvitationAction: import('react').RefObject<string | null>;
  setAcceptingCallId: import('react').Dispatch<import('react').SetStateAction<string | null>>;
  setIncomingCalls: import('react').Dispatch<import('react').SetStateAction<IncomingCall[]>>;
  socket: Socket | null;
  stopIncomingRingtone: () => void;
};
export async function declineIncomingCall(
  {
    declinedInvitationEvents,
    notify,
    pendingInvitationAction,
    setAcceptingCallId,
    setIncomingCalls,
    socket,
    stopIncomingRingtone,
  }: DeclineIncomingCallContext,
  invitationId: string,
) {
  if (pendingInvitationAction.current) return;
  stopIncomingRingtone();
  if (!socket?.connected) {
    notify('Reconnect to the host before declining this call.');
    return;
  }
  pendingInvitationAction.current = invitationId;
  setAcceptingCallId(invitationId);
  try {
    const response = (await socket.timeout(5000).emitWithAck('call:resolve', {
      invitationId,
      decision: 'decline',
    })) as { ok?: boolean; error?: string };
    if (!response.ok) {
      if (response.error === 'Call invitation is no longer available')
        setIncomingCalls((current) => current.filter((item) => item.invitationId !== invitationId));
      throw new Error(response.error ?? 'Could not decline this call');
    }
    setIncomingCalls((current) => current.filter((item) => item.invitationId !== invitationId));
  } catch (cause) {
    if (declinedInvitationEvents.current.has(invitationId))
      setIncomingCalls((current) => current.filter((item) => item.invitationId !== invitationId));
    else notify(cause instanceof Error ? cause.message : 'Could not decline this call');
  } finally {
    declinedInvitationEvents.current.delete(invitationId);
    pendingInvitationAction.current = null;
    setAcceptingCallId(null);
  }
}
