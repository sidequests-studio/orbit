// 0.62.1 (report 8): a welcome screen the first time a new account opens Orbit (on this PC), with the first steps.
// 0.65.1: a tour instead — a page for each part of Orbit, Back / Next (or the arrow keys), dots to jump, Skip all.
// It can be taken again from Settings → Help.
import { useEffect, useState, type ReactNode } from 'react';
import { TOUCH_ONLY } from './desktop';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  MessageCirclePlus,
  MessagesSquare,
  Mic,
  Palette,
  PenLine,
  Phone,
  Rocket,
  Search,
  Server as ServerIcon,
  Sparkles,
  UserRound,
} from 'lucide-react';
import type { User } from '../shared/types';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';
import { commandKeyName } from './keybinds';

const key = (userId: string) => `orbit:app-welcome:${userId}`;
/** Accounts made in the last week get it once; older accounts never (they know their way around). */
export function shouldWelcome(me: User, now = Date.now()) {
  if (now - me.createdAt > 7 * 24 * 60 * 60 * 1000) return false;
  try {
    return localStorage.getItem(key(me.id)) !== '1';
  } catch {
    return false;
  }
}
/** Settings → Help → "Take the tour again" asks the Workspace to show it. */
export const OPEN_TOUR_EVENT = 'orbit:welcome-tour';

type Point = { title: string; text: string };
type Page = {
  icon: ReactNode;
  title: string;
  intro: string;
  points?: Point[];
  /** Buttons that close the tour and take you there. */
  actions?: { label: string; run: () => void }[];
};

export function AppWelcome({
  me,
  onClose,
  onMessage,
  onServer,
  onSettings,
}: {
  me: User;
  onClose: () => void;
  onMessage: () => void;
  onServer: () => void;
  onSettings: (heading: string) => void;
}) {
  const [index, setIndex] = useState(0);
  const done = (then?: () => void) => () => {
    try {
      localStorage.setItem(key(me.id), '1');
    } catch {
      // It may show once more; nothing else depends on it.
    }
    onClose();
    then?.();
  };
  const settings = (heading: string) => () => onSettings(heading);
  const pages: Page[] = [
    {
      icon: <Sparkles size={22} />,
      title: 'What Orbit is',
      intro:
        'Orbit is where you chat, call and hang out with your friends — one to one, in small groups, or in servers for bigger groups. This short tour shows you what each part does.',
      points: [
        { title: 'Back and Next', text: 'Move through the pages with the buttons, the dots or the ← → keys.' },
        { title: 'Skip all', text: 'Close the tour any time. Nothing here has to be done now.' },
        { title: 'Take it again', text: 'Settings → Help → Take the tour again brings it back whenever you like.' },
      ],
    },
    {
      icon: <MessagesSquare size={22} />,
      title: 'Chats and friends',
      intro: 'Your direct messages and groups are on the left in chat mode (the speech bubble at the top left).',
      points: [
        {
          title: 'Friends',
          text: 'Open Friends, then Add friend, and type their username. Once they accept, you see when they’re online and what they’re playing.',
        },
        {
          title: 'Direct messages and groups',
          text: 'Start a chat with one person, or a group with several. Groups can have a name and a picture; the owner decides who may add people.',
        },
        { title: 'Pin to the top', text: 'Drag a chat onto the bar at the top of the window, or right-click it → Pin to top, to keep it there.' },
        { title: 'Notes to self', text: 'A chat only you can see — for links, lists and reminders.' },
        { title: 'Hidden chats', text: 'Hide a chat behind a PIN (Settings → Hidden chats) so it doesn’t show in your list.' },
      ],
      actions: [{ label: 'Message someone', run: onMessage }],
    },
    {
      icon: <PenLine size={22} />,
      title: 'Writing messages',
      intro: 'Everything you can send lives in the message box at the bottom of a chat.',
      points: [
        {
          title: 'Formatting',
          text: 'The bar under the message box makes text bold, italic, code, a list or a hidden spoiler. Shift+Enter starts a new line.',
        },
        {
          title: 'The + button',
          text: 'Send pictures, videos and files, make a poll, start a game (chess, tic-tac-toe, drawing guess…), add a countdown, or draw something.',
        },
        { title: 'Voice messages', text: 'Press the microphone in the message box to record. Pause, go on or throw it away, then send.' },
        {
          title: 'On any message',
          text: 'Hover or right-click it to reply, react with an emoji, quote, forward, save it for later or be reminded about it. Your own you can edit and delete.',
        },
        {
          title: '@ and /',
          text: 'Type @ to mention someone so they get a ping. Type / for commands like /poll, /roll, /remind and /schedule (send later).',
        },
      ],
    },
    {
      icon: <ServerIcon size={22} />,
      title: 'Servers',
      intro:
        'A server is a home for a bigger group: text channels to talk in, voice rooms to hang out in, sorted into categories. Switch to server mode with the button at the top left.',
      points: [
        {
          title: 'Join or make one',
          text: 'Join with an invite link or code someone sends you, or make your own with the + in the server bar.',
        },
        {
          title: 'Channels',
          text: 'Besides normal channels there are forums (every post is its own thread), announcement and read-only channels, and slow mode.',
        },
        {
          title: 'Roles and invites',
          text: 'Owners and admins give people roles, decide who sees and speaks where, and make invite links that run out after a time or a number of uses.',
        },
        {
          title: 'Its own look',
          text: 'A server can have its own picture, theme and badges — you see a server’s badges next to its members’ names.',
        },
      ],
      actions: [{ label: 'Join or make a server', run: onServer }],
    },
    {
      icon: <Phone size={22} />,
      title: 'Calls',
      intro:
        'Call anyone from the phone and camera buttons at the top of a chat, or click a voice room in a server to join it.',
      points: [
        // 0.74.1: phones can't share a screen.
        ...(TOUCH_ONLY
          ? []
          : [
              {
                title: 'Share your screen',
                text: 'Pick a window or a whole screen. Friends see it blurred until they press Watch, so nobody gets it by surprise.',
              },
            ]),
        {
          title: 'Hear and be heard',
          text: 'Push-to-talk, background noise removal, and a volume or mute for each person (right-click them).',
        },
        {
          title: 'Extras',
          text: 'A soundboard, whispering to one person, watching YouTube together, saving the last 30 seconds of a share as a clip, and a small pop-out call window.',
        },
      ],
      actions: [
        { label: 'Check your microphone', run: settings('Microphone, camera, and speakers') },
        { label: 'Set up push-to-talk', run: settings('Push-to-talk and shortcuts') },
      ],
    },
    {
      icon: <Palette size={22} />,
      title: 'Make it yours',
      intro: 'Change how Orbit looks for you, and how others see you.',
      points: [
        {
          title: 'Your profile',
          text: 'A picture (and its shape), a banner, a few words about you, a status, and what you’re up to.',
        },
        {
          title: 'Badges and titles',
          text: 'Pick up to three titles that show next to your name. Badges servers give you show there — or everywhere, if you like.',
        },
        {
          title: 'Colours',
          text: 'Themes and accent colours, your own theme with a background picture, and a wallpaper and colour for each chat.',
        },
        { title: 'Nicknames', text: 'Give friends a nickname that only you see.' },
      ],
      actions: [
        { label: 'Edit your profile', run: settings('Profile') },
        { label: 'Pick your titles', run: settings('Badges') },
        { label: 'Change the colours', run: settings('Appearance') },
      ],
    },
    {
      icon: <Bell size={22} />,
      title: 'Notifications and privacy',
      intro: 'You decide what gets your attention and what others can see.',
      points: [
        {
          title: 'The bell',
          text: 'Mentions, replies, missed calls and reminders collect under the bell at the top right.',
        },
        {
          title: 'Quieter',
          text: 'Mute a chat or a whole server, choose what each chat notifies you about, or turn on focus mode and quiet hours.',
        },
        {
          title: 'Privacy',
          text: 'Turn read receipts off, block someone, or report a message to whoever runs the server.',
        },
      ],
      actions: [
        { label: 'Notification settings', run: settings('Notification sounds') },
        { label: 'Privacy settings', run: settings('Privacy') },
      ],
    },
    {
      icon: <Search size={22} />,
      title: 'Finding things',
      intro: 'A few shortcuts that save a lot of clicking.',
      points: [
        { title: `${commandKeyName()}+K`, text: 'Jump to any chat, channel or person by typing a few letters of the name.' },
        { title: 'Search', text: 'Search one chat or everywhere, and narrow it down by who wrote it and when.' },
        { title: 'Saved', text: 'Bookmarks, read-later messages and reminders wait behind the bookmark at the top right.' },
        {
          title: 'Settings and help',
          text: 'The gear at the top right has every setting. If something breaks, Settings → Help → Report a problem.',
        },
      ],
    },
    {
      icon: <Rocket size={22} />,
      title: 'You’re all set',
      intro: 'A few things to start with — or close this and look around on your own.',
    },
  ];
  const last = pages.length - 1;
  const page = pages[index];
  const go = (next: number) => setIndex(Math.max(0, Math.min(last, next)));
  // ← and → move between pages (not while typing anywhere).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The event can come from the window itself (no element focused).
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      if (event.key === 'ArrowRight') setIndex((value) => Math.min(last, value + 1));
      if (event.key === 'ArrowLeft') setIndex((value) => Math.max(0, value - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [last]);
  const firstSteps = [
    { icon: <MessageCirclePlus size={20} />, title: 'Message someone', text: 'Find a friend by their name and start a chat.', run: onMessage },
    { icon: <ServerIcon size={20} />, title: 'Join or make a server', text: 'A place with channels and voice rooms for your group.', run: onServer },
    { icon: <UserRound size={20} />, title: 'Your picture and name', text: 'How others see you.', run: settings('Profile') },
    {
      icon: <Mic size={20} />,
      title: 'Check your microphone',
      text: 'Pick your mic and speakers before your first call.',
      run: settings('Microphone, camera, and speakers'),
    },
  ];
  return (
    <Modal
      open
      onOpenChange={(open) => !open && done()()}
      title={`Welcome to Orbit, ${me.displayName}!`}
      className="app-welcome app-tour"
    >
      <div className="app-tour-page" key={index} aria-live="polite">
        <div className="app-tour-head">
          <span className="app-welcome-icon app-tour-icon" aria-hidden="true">
            {page.icon}
          </span>
          <div>
            <small className="app-tour-count">
              {index + 1} of {pages.length}
            </small>
            <h3>{page.title}</h3>
          </div>
        </div>
        <p className="app-tour-intro">{page.intro}</p>
        {page.points && (
          <ul className="app-tour-points">
            {page.points.map((point) => (
              <li key={point.title}>
                <strong>{point.title}</strong>
                <span>{point.text}</span>
              </li>
            ))}
          </ul>
        )}
        {index === last && (
          <ul className="app-welcome-steps">
            {firstSteps.map((step) => (
              <li key={step.title}>
                <button type="button" onClick={done(step.run)}>
                  <span className="app-welcome-icon" aria-hidden="true">
                    {step.icon}
                  </span>
                  <span>
                    <strong>{step.title}</strong>
                    <small>{step.text}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {page.actions && (
          <div className="app-tour-actions">
            {page.actions.map((action) => (
              <Button key={action.label} className="secondary-button" onClick={done(action.run)}>
                {action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
      <div className="app-tour-dots" role="tablist" aria-label="Tour pages">
        {pages.map((item, at) => (
          <button
            key={item.title}
            type="button"
            role="tab"
            aria-selected={at === index}
            aria-label={`Page ${at + 1}: ${item.title}`}
            onClick={() => go(at)}
          />
        ))}
      </div>
      <div className="app-tour-nav">
        {index < last ? (
          <Button className="app-tour-skip" onClick={done()}>
            Skip all
          </Button>
        ) : (
          <span />
        )}
        <div className="app-tour-steps">
          <Button className="secondary-button" disabled={index === 0} onClick={() => go(index - 1)}>
            <ArrowLeft size={16} /> Back
          </Button>
          {index < last ? (
            <Button className="primary-button" autoFocus onClick={() => go(index + 1)}>
              Next <ArrowRight size={16} />
            </Button>
          ) : (
            <Button className="primary-button" autoFocus onClick={done()}>
              Let’s go
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
