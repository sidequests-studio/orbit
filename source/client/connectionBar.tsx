import { useEffect, useState } from 'react';
import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { sendWhenBackOnline } from './offline';

/**
 * Day 2 #3: a bar under the chat's title when Orbit loses the server. Catching up (missed messages, notifications,
 * queued sends) already runs on every reconnect — `live.on('connect')` in Workspace — so this only says what's going on.
 * Short drops (and the first connect at start) stay quiet for a few seconds.
 */
const QUIET_MS = 3000;

export function ConnectionBar({ connected, userId }: { connected: boolean; userId: string }) {
  const [online, setOnline] = useState(() => navigator.onLine);
  const [shown, setShown] = useState<'lost' | 'back' | null>(null);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  useEffect(() => {
    if (!connected) {
      setShown((current) => (current === 'back' ? null : current));
      const timer = setTimeout(() => setShown('lost'), online ? QUIET_MS : 0);
      return () => clearTimeout(timer);
    }
    setShown((current) => (current === 'lost' ? 'back' : current));
    const timer = setTimeout(() => setShown(null), QUIET_MS);
    return () => clearTimeout(timer);
  }, [connected, online]);
  if (!shown) return null;
  if (shown === 'back')
    return (
      <div className="connection-bar back" role="status">
        <Wifi size={15} aria-hidden="true" /> Back online — catching up on what you missed.
      </div>
    );
  const later = sendWhenBackOnline(userId)
    ? 'Messages you send now go out when you’re back.'
    : 'Messages you send now are marked “not sent” — press Retry when you’re back.';
  return (
    <div className="connection-bar lost" role="status">
      {online ? (
        <RefreshCw size={15} aria-hidden="true" />
      ) : (
        <WifiOff size={15} aria-hidden="true" />
      )}
      <span>
        <strong>{online ? 'Can’t reach the server — reconnecting…' : 'You’re offline.'}</strong> {later}
      </span>
    </div>
  );
}
