// 0.80.6 (the Workspace split, part 3): what drops down from the bell — rejoin offers, incoming calls and pings.
// Moved out of Workspace.tsx as it was; Workspace passes what it uses.
import { AnimatePresence, motion } from 'motion/react';
import {
  PhoneCall,
  Phone,
  X,
  PhoneOff,
  AtSign,
  AlarmClock,
  ArrowDownToLine,
  ShieldCheck,
  Cake,
  CalendarDays,
} from 'lucide-react';
import { Button } from '../ui/button';
import { type User, type Conversation, type Bootstrap, type VoiceMemberState } from '../../shared/types';
import { Avatar } from '../ui/Avatar';
import { IconButton } from '../ui/IconButton';
import { dismissBellNote } from '../bellNotes';
import { type IncomingCall } from './liveEvents';
import { type Selection } from '../store';
import { type CallScope } from './shared';

export const BELL_DROP_MOTION = {
  initial: { opacity: 0, y: -26, scaleX: 0.5, scaleY: 0.15 },
  animate: { opacity: 1, y: 0, scaleX: 1, scaleY: 1 },
  exit: { opacity: 0, y: -26, scaleX: 0.5, scaleY: 0.15 },
  transition: { type: 'spring', stiffness: 420, damping: 30 },
  style: { originY: 0 },
} as const;

import type { HybridCall } from '../useHybridCall';
/** What BellDrops uses from the Workspace component. */
export type BellDropsProps = {
  acceptIncomingCall: (invite: IncomingCall) => Promise<void>;
  acceptingCallId: string | null;
  bellNotes: import('../bellNotes').BellNote[];
  bellSpot: { left: number; top: number; width: number } | null;
  call: HybridCall;
  conversationLabel: (conversation: Conversation) => string;
  data: Bootstrap;
  declineIncomingCall: (invitationId: string) => Promise<void>;
  dismissPing: (id: string) => void;
  forgetLastCall: () => void;
  hiddenCalls: ReadonlySet<string>;
  incomingCalls: IncomingCall[];
  pings: {
    id: string;
    type: 'channel' | 'conversation';
    scopeId: string;
    authorId: string;
    everyone: boolean;
  }[];
  rejoinOffer: { type: 'channel' | 'conversation'; id: string } | null;
  select: (value: Selection) => void;
  setActiveServer: (id: string | null) => void;
  setHiddenCalls: import('react').Dispatch<import('react').SetStateAction<ReadonlySet<string>>>;
  setNotificationsOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setRejoinOffer: import('react').Dispatch<
    import('react').SetStateAction<{ type: 'channel' | 'conversation'; id: string } | null>
  >;
  usersById: Map<string, User>;
  voiceMembersOf: (type: CallScope['type'], id: string) => VoiceMemberState[];
};

export function BellDrops({
  acceptIncomingCall,
  acceptingCallId,
  bellNotes,
  bellSpot,
  call,
  conversationLabel,
  data,
  declineIncomingCall,
  dismissPing,
  forgetLastCall,
  hiddenCalls,
  incomingCalls,
  pings,
  rejoinOffer,
  select,
  setActiveServer,
  setHiddenCalls,
  setNotificationsOpen,
  setRejoinOffer,
  usersById,
  voiceMembersOf,
}: BellDropsProps) {
  return (
    <div
      className="bell-drops"
      aria-live="assertive"
      style={
        bellSpot
          ? { left: bellSpot.left, top: bellSpot.top, right: 'auto', width: bellSpot.width }
          : undefined
      }
    >
      <AnimatePresence initial={false}>
        {rejoinOffer && !call.room && (
          <motion.section
            layout
            key="rejoin"
            className="bell-drop rejoin-drop"
            role="status"
            {...BELL_DROP_MOTION}
          >
            <span className="bell-drop-avatar">
              <PhoneCall size={18} />
            </span>
            <div className="bell-drop-copy">
              <strong>Rejoin your call?</strong>
              <span>
                {rejoinOffer.type === 'channel'
                  ? `#${data.servers.flatMap((server) => server.channels).find((channel) => channel.id === rejoinOffer.id)?.name ?? 'voice'}`
                  : (() => {
                      const conversation = data.conversations.find((item) => item.id === rejoinOffer.id);
                      return conversation ? conversationLabel(conversation) : 'Direct call';
                    })()}
              </span>
            </div>
            <div className="call-drop-actions">
              <Button
                className="call-drop-button join"
                onClick={() => {
                  const offer = rejoinOffer;
                  setRejoinOffer(null);
                  void call.join(offer.type, offer.id);
                }}
              >
                <Phone size={14} /> Rejoin
              </Button>
              <Button
                className="call-drop-button decline"
                onClick={() => {
                  setRejoinOffer(null);
                  forgetLastCall();
                }}
              >
                <X size={14} /> No thanks
              </Button>
            </div>
          </motion.section>
        )}
        {incomingCalls
          .filter((invite) => !hiddenCalls.has(invite.invitationId))
          .map((invite) => {
            const caller = data.users.find((user) => user.id === invite.fromUserId);
            const conversation = data.conversations.find((item) => item.id === invite.conversationId);
            const inCall = voiceMembersOf('conversation', invite.conversationId)
              .map((member) => usersById.get(member.userId))
              .filter((user): user is User => !!user);
            const where = conversation ? conversationLabel(conversation) : 'Direct conversation';
            return (
              <motion.section
                layout
                key={invite.invitationId}
                className="bell-drop call-drop"
                role="alert"
                {...BELL_DROP_MOTION}
              >
                <span className="bell-drop-avatar ringing">
                  {caller ? <Avatar user={caller} size="small" /> : <Phone size={18} />}
                </span>
                <div className="bell-drop-copy">
                  <strong>{caller?.displayName ?? 'Someone'} is calling</strong>
                  <span>
                    {invite.video ? 'Video call' : 'Voice call'} · {where}
                  </span>
                  {inCall.length > 1 && (
                    <span className="bell-drop-people">
                      In the call: {inCall.map((user) => user.displayName).join(', ')}
                    </span>
                  )}
                </div>
                <div className="call-drop-actions">
                  <Button
                    className="call-drop-button join"
                    disabled={acceptingCallId !== null}
                    onClick={() => void acceptIncomingCall(invite)}
                  >
                    <Phone size={14} /> {acceptingCallId === invite.invitationId ? 'Joining…' : 'Join'}
                  </Button>
                  <Button
                    className="call-drop-button decline"
                    disabled={acceptingCallId !== null}
                    onClick={() => void declineIncomingCall(invite.invitationId)}
                  >
                    <PhoneOff size={14} /> Decline
                  </Button>
                </div>
                <IconButton
                  title="Hide"
                  className="bell-drop-hide"
                  onClick={() => setHiddenCalls((current) => new Set(current).add(invite.invitationId))}
                >
                  <X size={15} />
                </IconButton>
              </motion.section>
            );
          })}
        {pings.map((ping) => {
          const author = usersById.get(ping.authorId);
          const conversation =
            ping.type === 'conversation'
              ? data.conversations.find((item) => item.id === ping.scopeId)
              : undefined;
          const server =
            ping.type === 'channel'
              ? data.servers.find((entry) => entry.channels.some((channel) => channel.id === ping.scopeId))
              : undefined;
          const channel = server?.channels.find((entry) => entry.id === ping.scopeId);
          const where = channel
            ? `#${channel.name} · ${server?.name}`
            : conversation
              ? conversation.kind === 'group'
                ? conversationLabel(conversation)
                : 'your DMs'
              : 'a chat';
          return (
            <motion.section
              layout
              key={ping.id}
              className="bell-drop ping-drop"
              role="status"
              {...BELL_DROP_MOTION}
            >
              <button
                type="button"
                className="bell-drop-open"
                onClick={() => {
                  dismissPing(ping.id);
                  setNotificationsOpen(false);
                  if (server) setActiveServer(server.id);
                  else if (ping.type === 'conversation') setActiveServer(null);
                  select({ type: ping.type, id: ping.scopeId });
                }}
              >
                <span className="bell-drop-avatar">
                  {author ? <Avatar user={author} size="small" /> : <AtSign size={18} />}
                </span>
                <span className="bell-drop-copy">
                  <strong>
                    {author?.displayName ?? 'Someone'} {ping.everyone ? 'pinged @everyone' : 'pinged you'}
                  </strong>
                  <span>in {where}</span>
                </span>
              </button>
              <IconButton title="Dismiss" onClick={() => dismissPing(ping.id)}>
                <X size={15} />
              </IconButton>
            </motion.section>
          );
        })}
        {/* 0.59: reminders going off and friends' birthdays. */}
        {bellNotes.map((note) => (
          <motion.section
            layout
            key={note.id}
            className="bell-drop note-drop"
            role="status"
            {...BELL_DROP_MOTION}
          >
            <button
              type="button"
              className="bell-drop-open"
              onClick={() => {
                dismissBellNote(note.id);
                note.open?.();
              }}
            >
              <span className="bell-drop-avatar">
                {note.kind === 'reminder' ? (
                  <AlarmClock size={18} />
                ) : note.kind === 'update' ? (
                  <ArrowDownToLine size={18} />
                ) : note.kind === 'security' ? (
                  <ShieldCheck size={18} />
                ) : note.kind === 'event' ? (
                  <CalendarDays size={18} />
                ) : (
                  <Cake size={18} />
                )}
              </span>
              <span className="bell-drop-copy">
                <strong>{note.title}</strong>
                <span>{note.text}</span>
              </span>
            </button>
            <IconButton title="Dismiss" onClick={() => dismissBellNote(note.id)}>
              <X size={15} />
            </IconButton>
          </motion.section>
        ))}
      </AnimatePresence>
    </div>
  );
}
