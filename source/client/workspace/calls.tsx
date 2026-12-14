// 0.78 (Day 2 item 14): split out of Workspace.tsx — voice rooms, speaking and voice-state reporting, and the call banner.
import { type VoiceRoomState, type VoiceMemberState, type Server, type User } from '../../shared/types';
import { type Socket } from 'socket.io-client';
import { type CallScope, voiceKey, formatElapsed, unknownVoiceUser } from './shared';
import { useRef, useEffect, useState } from 'react';
import { useRoomSpeakers } from '../speakingNow';
import { Phone } from 'lucide-react';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/button';

/** Checks a voice room from the server; null when it is malformed. Members are unique and in join order. */
export function readVoiceRoom(value: unknown): VoiceRoomState | null {
  if (!value || typeof value !== 'object') return null;
  const room = value as Partial<VoiceRoomState>;
  if ((room.type !== 'channel' && room.type !== 'conversation') || typeof room.id !== 'string') return null;
  if (!Array.isArray(room.members)) return null;
  const members = new Map<string, VoiceMemberState>();
  for (const entry of room.members as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const member = entry as Partial<VoiceMemberState>;
    if (typeof member.userId !== 'string' || !member.userId || members.has(member.userId)) continue;
    members.set(member.userId, {
      userId: member.userId,
      muted: member.muted === true,
      deafened: member.deafened === true,
      cameraOn: member.cameraOn === true,
      screenSharing: member.screenSharing === true,
      joinedAt: typeof member.joinedAt === 'number' && Number.isFinite(member.joinedAt) ? member.joinedAt : 0,
      // 0.57: this was dropped here, so the sharer never saw who was watching (the server always sent it).
      ...('watching' in member
        ? { watching: typeof member.watching === 'string' ? member.watching : null }
        : {}),
    });
  }
  return {
    type: room.type,
    id: room.id,
    members: [...members.values()].sort((first, second) => first.joinedAt - second.joinedAt),
  };
}

/**
 * 0.59 bugs (#2.3): tells the server when you start or stop talking in a call, at most every 250 ms (the last
 * change always goes out). After joining or reconnecting, and whenever the server (re)lists you in the room
 * (`listedAt`: it ignores you until then), the current state is sent once.
 */
export function useSpeakingReporter(
  socket: Socket | null,
  connected: boolean,
  room: CallScope | null,
  speaking: boolean,
  listedAt: number | null,
) {
  const state = useRef({
    room: '',
    sent: null as boolean | null,
    sentAt: 0,
    timer: 0,
    listedAt: null as number | null,
  });
  const latest = useRef(speaking);
  latest.current = speaking;
  const type = room?.type;
  const id = room?.id;
  useEffect(() => {
    const current = state.current;
    const key = type && id ? voiceKey(type, id) : '';
    if (current.room !== key || !socket || !connected || current.listedAt !== listedAt) {
      window.clearTimeout(current.timer);
      current.timer = 0;
      current.room = socket && connected ? key : '';
      current.sent = null;
      current.listedAt = listedAt;
    }
    if (!socket || !connected || !type || !id || current.timer || current.sent === speaking) return;
    current.timer = window.setTimeout(
      () => {
        current.timer = 0;
        if (!socket.connected || current.sent === latest.current) return;
        socket.emit('voice:speaking', { type, id, speaking: latest.current });
        current.sent = latest.current;
        current.sentAt = Date.now();
      },
      Math.max(0, current.sentAt + 250 - Date.now()),
    );
  }, [socket, connected, type, id, speaking, listedAt]);
  useEffect(() => {
    const current = state.current;
    return () => window.clearTimeout(current.timer);
  }, []);
}

/** 0.59 bugs (#2.3): the people a room's state marks as talking. */
export function speakersOf(value: unknown) {
  const members = (value as { members?: unknown } | null)?.members;
  return Array.isArray(members)
    ? members.flatMap((member: { userId?: unknown; speaking?: unknown } | null) =>
        member?.speaking === true && typeof member.userId === 'string' ? [member.userId] : [],
      )
    : [];
}

type VoiceSelf = CallScope & {
  muted: boolean;
  deafened: boolean;
  cameraOn: boolean;
  screenSharing: boolean;
  /** 0.40 hosts only (older ones refuse unknown fields). */
  watching?: string | null;
};

/**
 * Tells the server your mute/deafen/camera/screen state for voice presence: right after joining,
 * then at most every 300 ms. The server only accepts it while it sees you in the room, which for
 * LiveKit can lag the join, so when its view of you disagrees the state is sent again (at most once a second).
 */
export function useVoiceSelfReporter(
  socket: Socket | null,
  connected: boolean,
  self: VoiceSelf | null,
  serverView: VoiceMemberState | undefined,
) {
  const state = useRef({ room: '', sent: '', sentAt: 0, timer: 0, latest: null as VoiceSelf | null });
  state.current.latest = self;
  const key = self ? JSON.stringify(self) : '';
  const room = self ? voiceKey(self.type, self.id) : '';
  useEffect(() => {
    const current = state.current;
    const send = () => {
      window.clearTimeout(current.timer);
      current.timer = 0;
      const value = current.latest;
      if (!value || !socket?.connected) return;
      socket.emit('voice:self', value);
      current.sent = JSON.stringify(value);
      current.sentAt = Date.now();
    };
    if (!socket || !connected || !room) {
      window.clearTimeout(current.timer);
      current.timer = 0;
      // Report again at once after a reconnect or the next join.
      current.room = '';
      return;
    }
    if (current.room !== room) {
      current.room = room;
      send();
      return;
    }
    if (current.sent === key || current.timer) return;
    current.timer = window.setTimeout(send, Math.max(0, current.sentAt + 300 - Date.now()));
  }, [socket, connected, room, key]);
  const disagrees =
    !!self &&
    !!serverView &&
    (serverView.muted !== self.muted ||
      serverView.deafened !== self.deafened ||
      serverView.cameraOn !== self.cameraOn ||
      serverView.screenSharing !== self.screenSharing ||
      // 0.57: the server forgets whose screen you watch when it re-adds you (a missed listing); send it again.
      ('watching' in self && (serverView.watching ?? null) !== (self.watching ?? null)));
  useEffect(() => {
    if (!disagrees || !socket || !connected) return;
    const current = state.current;
    const timer = window.setTimeout(
      () => {
        const value = current.latest;
        if (!value || !socket.connected) return;
        socket.emit('voice:self', value);
        current.sent = JSON.stringify(value);
        current.sentAt = Date.now();
      },
      Math.max(300, current.sentAt + 1000 - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [disagrees, socket, connected, serverView]);
  useEffect(() => {
    const current = state.current;
    return () => window.clearTimeout(current.timer);
  }, []);
}

/** 0.53 (#20): a server you muted, while the mute lasts. Pings (mentions, @everyone, replies) still notify. */
export const serverMutedNow = (server: Pick<Server, 'muted' | 'mutedUntil'>) =>
  !!server.muted && (server.mutedUntil == null || server.mutedUntil > Date.now());

/** A call is going on in the open conversation and you are not in it. */
export function ConversationCallBanner({
  conversationId,
  members,
  users,
  onJoin,
}: {
  conversationId: string;
  members: VoiceMemberState[];
  users: Map<string, User>;
  onJoin: () => void;
}) {
  // 0.59 bugs (#2.3): who is talking, though you aren't in the call (talking people first).
  const talking = useRoomSpeakers(voiceKey('conversation', conversationId));
  const shown = [...members].sort(
    (first, second) => Number(talking.includes(second.userId)) - Number(talking.includes(first.userId)),
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const started = members.reduce(
    (earliest, member) => (member.joinedAt > 0 && member.joinedAt < earliest ? member.joinedAt : earliest),
    Infinity,
  );
  const names = members.map((member) => users.get(member.userId)?.displayName ?? 'Member');
  return (
    <section className="call-in-progress" aria-label="Call in progress">
      <span className="call-in-progress-icon" aria-hidden="true">
        <Phone size={17} />
      </span>
      <div className="call-in-progress-copy">
        <strong>Call in progress</strong>
        <span>
          {names.join(', ')}
          {Number.isFinite(started) ? ` · ${formatElapsed(now - started)}` : ''}
        </span>
      </div>
      <span className="call-in-progress-avatars" aria-hidden="true">
        {shown.slice(0, 4).map((member) => (
          <Avatar
            key={member.userId}
            user={users.get(member.userId) ?? unknownVoiceUser(member.userId)}
            size="small"
            className={talking.includes(member.userId) ? 'speaking' : ''}
          />
        ))}
      </span>
      <Button className="primary-button" onClick={onJoin}>
        <Phone size={15} aria-hidden="true" /> Join call
      </Button>
    </section>
  );
}
