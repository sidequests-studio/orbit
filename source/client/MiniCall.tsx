// 0.62.1 (report 7): while you're in a call and look at another chat or server, a small window shows the call —
// the share you watch, else someone's camera, else who's there — with mute, deafen, full screen and end call.
// Drag it anywhere; the sound keeps coming from the call itself (these videos are silent).
// 0.62.3 (report 6): Full screen only when someone shares their screen — it shows that share full screen (watching it
// if you weren't), and Esc brings you back to the chat you were in.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Headphones,
  HeadphoneOff,
  Maximize,
  Maximize2,
  Mic,
  MicOff,
  PhoneOff,
} from 'lucide-react';
import type { User } from '../shared/types';
import type { CallParticipant } from './callTypes';
import type { HybridCall } from './useHybridCall';
import { Avatar } from './ui/Avatar';
import { IconButton } from './ui/IconButton';
import { useWatching } from './watching';

export const hasLiveVideo = (stream: MediaStream | null) =>
  !!stream?.getVideoTracks().some((track) => track.readyState === 'live');
const sharing = (person: CallParticipant) =>
  !person.local && (person.screenSharing || hasLiveVideo(person.screen));

function SilentVideo({ stream }: { stream: MediaStream }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (video.current && video.current.srcObject !== stream) video.current.srcObject = stream;
  }, [stream]);
  return <video ref={video} autoPlay muted playsInline />;
}

/** What the small window shows: the share you watch, a camera (someone talking first), or nobody's video. */
export function miniCallView(
  participants: CallParticipant[],
  speaking: ReadonlySet<string>,
  watchingUserId: string | null,
) {
  const share = participants.find(
    (person) => person.userId === watchingUserId && hasLiveVideo(person.screen),
  );
  if (share) return { participant: share, stream: share.screen! };
  const cameras = participants.filter((person) => !person.local && hasLiveVideo(person.media));
  const camera = cameras.find((person) => speaking.has(person.key)) ?? cameras[0];
  return camera ? { participant: camera, stream: camera.media! } : null;
}

export function MiniCall({
  call,
  me,
  users,
  title,
  onOpen,
  onLeave,
}: {
  call: HybridCall;
  me: User;
  users: User[];
  title: string;
  onOpen: () => void;
  onLeave: () => void;
}) {
  const box = useRef<HTMLElement>(null);
  const [spot, setSpot] = useState<{ right: number; bottom: number }>({ right: 24, bottom: 96 });
  const drag = useRef<{ x: number; y: number; right: number; bottom: number } | null>(null);
  // 0.82.1 (feedback, on an iPhone: "too big … no button to remove it"): just the buttons, without the picture.
  const [small, setSmall] = useState(false);
  const watchingUserId = useWatching((state) => state.userId);
  const setWatching = useWatching((state) => state.set);
  const participants = call.participants ?? [];
  // The share you watch, else whoever shares first.
  const sharer =
    participants.find((person) => person.userId === watchingUserId && sharing(person)) ??
    participants.find(sharing);
  const speaking = call.speaking ?? new Set<string>();
  const shown = miniCallView(participants, speaking, watchingUserId);
  const userOf = (person: CallParticipant) =>
    person.local ? me : users.find((user) => user.id === person.userId);
  const start = (event: ReactPointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, ...spot };
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const from = drag.current;
    const element = box.current;
    if (!from || !element) return;
    const maxRight = window.innerWidth - element.offsetWidth - 8;
    const maxBottom = window.innerHeight - element.offsetHeight - 8;
    setSpot({
      right: Math.min(maxRight, Math.max(8, from.right - (event.clientX - from.x))),
      bottom: Math.min(maxBottom, Math.max(8, from.bottom - (event.clientY - from.y))),
    });
  };
  return (
    <section
      ref={box}
      className="mini-call"
      aria-label={`Call: ${title}`}
      style={{ right: spot.right, bottom: spot.bottom }}
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={onOpen}
      data-small={small || undefined}
    >
      {!small && (
        <div className="mini-call-stage">
          {shown ? (
            <SilentVideo
              key={shown.participant.key + (shown.stream === shown.participant.screen ? ':s' : ':m')}
              stream={shown.stream}
            />
          ) : (
            <ul className="mini-call-people">
              {participants.slice(0, 6).map((person) => {
                const user = userOf(person);
                return (
                  <li key={person.key} data-speaking={speaking.has(person.key) || undefined}>
                    {user && <Avatar user={user} />}
                  </li>
                );
              })}
            </ul>
          )}
          <span className="mini-call-title">{title}</span>
        </div>
      )}
      <div className="mini-call-controls" role="toolbar" aria-label="Call controls">
        <IconButton
          title={call.muted ? 'Unmute' : 'Mute'}
          data-off={call.muted || undefined}
          onClick={() => call.toggleMute()}
        >
          {call.muted ? <MicOff size={17} /> : <Mic size={17} />}
        </IconButton>
        <IconButton
          title={call.deafened ? 'Undeafen' : 'Deafen'}
          data-off={call.deafened || undefined}
          onClick={() => call.toggleDeafen()}
        >
          {call.deafened ? <HeadphoneOff size={17} /> : <Headphones size={17} />}
        </IconButton>
        <IconButton title="Open the call" onClick={onOpen}>
          <Maximize2 size={17} />
        </IconButton>
        <IconButton title={small ? 'Show the picture' : 'Hide the picture'} onClick={() => setSmall(!small)}>
          {small ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
        </IconButton>
        {sharer && (
          <IconButton
            title={`Full screen: ${userOf(sharer)?.displayName ?? 'their'}'s screen (Esc to go back)`}
            onClick={() => {
              setWatching(sharer.userId);
              // An iPhone has no fullscreen for a page's elements: open the call, whose Fullscreen fills the page.
              const element = box.current;
              if (element?.requestFullscreen) void element.requestFullscreen().catch(onOpen);
              else onOpen();
            }}
          >
            <Maximize size={17} />
          </IconButton>
        )}
        <IconButton title="End call" className="mini-call-leave" onClick={onLeave}>
          <PhoneOff size={17} />
        </IconButton>
      </div>
    </section>
  );
}
