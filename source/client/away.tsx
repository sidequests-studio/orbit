// 0.53 (#27): away from the PC. After a while with nobody touching it (any app — the desktop app asks
// Windows), you're away: people who'd see you online see you idle (only when your status is Online),
// nothing you get counts as read, and Orbit covers itself with a blurred "are you sleeping?" screen
// (a different line every time) until you're back. Not during a call.
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { Socket } from 'socket.io-client';
import { OrbitLogo } from './OrbitBrand';
import { setAway } from './desktop';

/** Ten minutes without input, like other chat apps. */
export const AWAY_AFTER_SECONDS = 10 * 60;

const AWAY_LINES = [
  'Are you sleeping? 😴',
  'Did you go make a sandwich? 🥪',
  'Hello? Anybody home?',
  'Still there, or did the couch win?',
  'Gone touching grass? 🌱',
  'Taking a nap? We kept your seat warm.',
  'Earth to you… 🛰️',
  'Did the cat walk off with your keyboard? 🐈',
  "AFK detected. Hope it's snacks.",
  'Shh… Orbit is guarding your chats.',
  'Out orbiting somewhere? 🪐',
  "Your chats will wait. They're patient.",
];

// Without the desktop app: the last time this page saw you do anything.
let lastInput = Date.now();
if (typeof window !== 'undefined')
  for (const name of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'])
    window.addEventListener(name, () => (lastInput = Date.now()), { capture: true, passive: true });

async function idleSeconds() {
  const desktop = window.nexusDesktop?.idleSeconds;
  if (desktop) {
    try {
      return await desktop();
    } catch {
      // Fall back to this page's own view.
    }
  }
  return (Date.now() - lastInput) / 1000;
}

/** Watches for you being away and tells the host (when it understands "away"). */
export function useAwayDetector({
  socket,
  connected,
  reportToHost,
  inCall,
}: {
  socket: Socket | null;
  connected: boolean;
  reportToHost: boolean;
  inCall: boolean;
}) {
  const [away, setAwayState] = useState(false);
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const check = async () => {
      const idle = await idleSeconds();
      if (stopped) return;
      const next = !inCall && idle >= AWAY_AFTER_SECONDS;
      setAwayState(next);
      // Checks often while away, so coming back feels instant; rarely otherwise.
      timer = window.setTimeout(() => void check(), next ? 1000 : 5000);
    };
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [inCall]);
  useEffect(() => {
    setAway(away);
  }, [away]);
  useEffect(() => {
    if (reportToHost && socket && connected) socket.emit('presence:away', { away });
  }, [away, reportToHost, socket, connected]);
  // 0.72 (phone notifications): a browser tab in the background tells the host, so your phone gets the notifications
  // meanwhile. Not the desktop app: it's "here" until the PC itself goes idle (working in another program counts).
  useEffect(() => {
    if (!socket || !connected || window.nexusDesktop) return;
    const report = () => socket.emit('presence:hidden', { hidden: document.visibilityState === 'hidden' });
    report();
    document.addEventListener('visibilitychange', report);
    return () => document.removeEventListener('visibilitychange', report);
  }, [socket, connected]);
  return away;
}

export function AwayScreen({ away }: { away: boolean }) {
  const [line, setLine] = useState(AWAY_LINES[0]);
  useEffect(() => {
    if (!away) return;
    setLine((previous) => {
      const others = AWAY_LINES.filter((entry) => entry !== previous);
      return others[Math.floor(Math.random() * others.length)];
    });
  }, [away]);
  return (
    <AnimatePresence>
      {away && (
        <motion.div
          className="away-screen"
          role="dialog"
          aria-modal="true"
          aria-label="You're away"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.35 }}
        >
          <motion.div
            className="away-card"
            initial={{ opacity: 0, y: 18, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 260, damping: 24 }}
          >
            <OrbitLogo size={64} />
            <h2>{line}</h2>
            <p>You're shown as idle, and nothing new is marked as read until you're back.</p>
            <button type="button" className="primary-button">
              I'm back
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
