// 0.57 (#1): games — what someone plays now ("Playing X"), the games list on profiles, and the switches.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Gamepad2, Music } from 'lucide-react';
import type { User } from '../shared/types';
import { api, ApiError } from './api';
import type { DetectedGame, DetectedSong } from './desktop';
import { openExternal } from './overlays';
import { Input } from './ui/input';
import { LoadingSpot } from './OrbitBrand';
import { Modal } from './ui/Modal';

type GameEntry = {
  key: string;
  name: string;
  storeUrl: string | null;
  icon?: string | null;
  totalSeconds: number;
  lastPlayedAt: number;
  hidden: boolean;
};

/** "Playing VALORANT" (or 0.62: "Listening to Song · Artist"), or '' when neither (or you can't see it). */
export const playingText = (user: Pick<User, 'playing' | 'listening'>) =>
  user.playing
    ? `Playing ${user.playing.name}`
    : user.listening
      ? `Listening to ${user.listening.title}${user.listening.artist ? ` · ${user.listening.artist}` : ''}`
      : '';

/** "45 min", "3 h", "12 h 5 min". */
export function formatPlayTime(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest && hours < 10 ? `${hours} h ${rest} min` : `${hours} h`;
}

/** Session-1 fix (#23): "25:13" or "1:05:09", ticking every second while a profile shows someone playing. */
export function formatElapsed(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}
const agoFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
/** 0.58 (session 2 #8): "today", "yesterday", "3 days ago", "2 months ago". */
export function playedAgo(at: number, now = Date.now()) {
  const days = Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days < 31) return agoFormat.format(-Math.max(0, days), 'day');
  return days < 365 ? agoFormat.format(-Math.floor(days / 30), 'month') : agoFormat.format(-Math.floor(days / 365), 'year');
}
function useSecondClock(running: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

/** #24: the game's own icon (from the player's PC), or a controller when there is none. */
function GameIcon({ icon, large = false }: { icon?: string | null; large?: boolean }) {
  return icon ? (
    <img className={`game-icon${large ? ' large' : ''}`} src={icon} alt="" draggable={false} />
  ) : (
    <span className={`game-icon fallback${large ? ' large' : ''}`} aria-hidden="true">
      <Gamepad2 size={large ? 20 : 14} />
    </span>
  );
}

const useGames = (userId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['games', userId],
    queryFn: () => api<{ games: GameEntry[] }>(`/users/${userId}/games`),
    enabled,
    retry: false,
    staleTime: 60_000,
  });

/** On a profile card: what they play now and their games (click one for its store page). */
// Older servers have no games list (404), so nothing shows there.
// Session-1 fixes (#23, #25): the game being played is one bar at the top — its icon, the bold name (the
// store link) and a clear running time.
// 0.58 (session 2 #8): played games sit in a box of their own — icon, bold name, time played and when.
// 0.59 bugs (#6): the card shows only the game being played; the played games open from the Games button, in a
// row of buttons that can take more later (ProfileButtons).
/** 0.62 (#5): "Listening to" on a profile. */
function ProfileListening({ user }: { user: User }) {
  if (!user.listening) return null;
  return (
    <section className="profile-games" aria-label="Listening to">
      <div className="profile-playing">
        <span className="profile-music-icon" aria-hidden="true">
          <Music size={22} />
        </span>
        <div className="profile-playing-text">
          <strong className="profile-playing-name">{user.listening.title}</strong>
          <span className="profile-playing-time">
            Listening to{user.listening.artist ? ` · ${user.listening.artist}` : ''}
          </span>
        </div>
      </div>
    </section>
  );
}

export function ProfilePlaying({ user }: { user: User }) {
  const playing = user.playing;
  const now = useSecondClock(!!playing);
  if (!playing) return <ProfileListening user={user} />;
  return (
    <section className="profile-games" aria-label="Playing now">
      <div className="profile-playing">
        <GameIcon icon={playing.icon} large />
        <div className="profile-playing-text">
          {playing.storeUrl ? (
            <button
              type="button"
              className="profile-playing-name"
              title={`Open ${playing.name}'s store page`}
              onClick={() => openExternal(playing.storeUrl!)}
            >
              {playing.name}
            </button>
          ) : (
            <strong className="profile-playing-name">{playing.name}</strong>
          )}
          <span className="profile-playing-time">
            Playing now · <time>{formatElapsed((now - playing.since) / 1000)}</time>
          </span>
        </div>
      </div>
    </section>
  );
}

/** 0.59 bugs (#6): the profile's buttons (for now Games, the games they played).
 *  0.60 bugs (#2): Games opens a pop-up of its own with their games — what they play now, totals, every game. */
export function ProfileButtons({ user, showPlaying }: { user: User; showPlaying: boolean }) {
  const [open, setOpen] = useState(false);
  const query = useGames(user.id, true);
  // A server without the games list (before 0.57) has nothing to show. A refresh that fails keeps what was shown.
  if (!query.data) return null;
  const games = query.data.games.filter((game) => !game.hidden);
  return (
    <>
      <div className="profile-card-buttons" role="group" aria-label="More about them">
        <button
          type="button"
          className={`profile-card-button${open ? ' active' : ''}`}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <Gamepad2 size={15} aria-hidden="true" /> Games
          {games.length > 0 && <span className="profile-card-button-count">{games.length}</span>}
        </button>
      </div>
      {open && (
        <Modal
          open
          onOpenChange={(next) => !next && setOpen(false)}
          title={`${user.displayName}’s games`}
          className="games-dialog"
        >
          <div className="modal-form games-dialog-body">
            {showPlaying && <ProfilePlaying user={user} />}
            <PlayedGames games={games} />
          </div>
        </Modal>
      )}
    </>
  );
}

function PlayedGames({ games }: { games: GameEntry[] }) {
  const total = games.reduce((sum, game) => sum + game.totalSeconds, 0);
  const top = games.reduce((most, game) => (game.totalSeconds > (most?.totalSeconds ?? -1) ? game : most), games[0]);
  return (
    <section className="profile-played" aria-label="Played games">
      {games.length > 0 && (
        <dl className="games-dialog-stats">
          <div>
            <dt>Games</dt>
            <dd>{games.length}</dd>
          </div>
          <div>
            <dt>Time played</dt>
            <dd>{formatPlayTime(total)}</dd>
          </div>
          <div>
            <dt>Most played</dt>
            <dd title={top!.name}>{top!.name}</dd>
          </div>
        </dl>
      )}
      <h4>Played games</h4>
      {!games.length && <p className="settings-help profile-played-empty">No games played yet.</p>}
      {games.length > 0 && (
        <ul className="profile-game-list">
          {games.map((game) => {
            const body = (
              <>
                <GameIcon icon={game.icon} large />
                <span className="profile-game-text">
                  <strong>{game.name}</strong>
                  <small>
                    {formatPlayTime(game.totalSeconds)} played · {playedAgo(game.lastPlayedAt)}
                  </small>
                  {/* Its share of the most played game's time. */}
                  <span className="games-dialog-share" aria-hidden="true">
                    <i style={{ width: `${Math.max(4, (game.totalSeconds / Math.max(1, top!.totalSeconds)) * 100)}%` }} />
                  </span>
                </span>
                {game.storeUrl && <ExternalLink size={14} aria-hidden="true" />}
              </>
            );
            return (
              <li key={game.key}>
                {game.storeUrl ? (
                  <button
                    type="button"
                    className="profile-game"
                    title={`Open ${game.name}'s store page`}
                    onClick={() => openExternal(game.storeUrl!)}
                  >
                    {body}
                  </button>
                ) : (
                  <span className="profile-game">{body}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Settings: a switch per game — whether it shows on your profile (and as "Playing"). */
export function GamesSettings({ meId, supported }: { meId: string; supported: boolean }) {
  const client = useQueryClient();
  const query = useGames(meId, supported);
  const [error, setError] = useState('');
  if (!supported) return null;
  const games = query.data?.games ?? [];
  const toggle = async (game: GameEntry, shown: boolean) => {
    setError('');
    try {
      await api(`/games/${encodeURIComponent(game.key)}`, {
        method: 'PATCH',
        body: JSON.stringify({ hidden: !shown }),
      });
      await client.invalidateQueries({ queryKey: ['games', meId] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not change that game.');
    }
  };
  return (
    <section aria-label="Games on your profile" className="games-settings">
      <h3>Games on your profile</h3>
      <p className="settings-help">
        Games Orbit has seen you play. Turn one off to hide it from your profile and from "Playing".
      </p>
      {query.isPending ? (
        <LoadingSpot label="Loading your games" compact />
      ) : (
        !games.length && <p className="settings-help">No games yet. Start one with Orbit open.</p>
      )}
      {games.map((game) => (
        <label key={game.key} className="check-row">
          <Input
            type="checkbox"
            checked={!game.hidden}
            onChange={(event) => void toggle(game, event.target.checked)}
          />
          {game.name} <small className="settings-help">· {formatPlayTime(game.totalSeconds)}</small>
        </label>
      ))}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </section>
  );
}

/** 0.62 (#5): tells the server which song a music app on this PC plays (desktop app, while the switch is on). */
export function useMusicReporter(enabled: boolean) {
  useEffect(() => {
    const music = window.nexusDesktop?.music;
    if (!music || !enabled) return;
    let stopped = false;
    const send = (song: DetectedSong | null) =>
      void api('/music/listening', { method: 'PUT', body: JSON.stringify({ track: song }) }).catch(() => {});
    void music
      .current()
      .then((song) => !stopped && song && send(song))
      .catch(() => {});
    const off = music.onChange((song) => !stopped && send(song));
    return () => {
      stopped = true;
      off();
    };
  }, [enabled]);
}

/** Tells the server which game this PC runs (desktop app only), and again every 5 minutes so time adds up. */
export function useGameReporter(enabled: boolean) {
  useEffect(() => {
    const games = window.nexusDesktop?.games;
    if (!games || !enabled) return;
    let current: DetectedGame | null = null;
    let stopped = false;
    const put = (game: unknown) => api('/games/playing', { method: 'PUT', body: JSON.stringify({ game }) });
    // A host from before session 1 doesn't take icons or the newer store links: it gets the game without them.
    const send = (game: DetectedGame | null) =>
      void put(game)
        .catch((cause) =>
          game && cause instanceof ApiError && cause.status === 400
            ? put({ key: game.key, name: game.name, storeUrl: null })
            : undefined,
        )
        .catch(() => {});
    const apply = (game: DetectedGame | null) => {
      // 0.60 bugs (#1): the same game with a new icon (its launcher handed over to the game) is sent again.
      if (stopped || ((game?.key ?? null) === (current?.key ?? null) && game?.icon === current?.icon)) return;
      current = game;
      send(game);
    };
    void games
      .current()
      .then((game) => {
        // A game already running when Orbit starts (or reconnects) is reported once here.
        if (game && !stopped) {
          current = game;
          send(game);
        }
      })
      .catch(() => {});
    const off = games.onChange(apply);
    const timer = window.setInterval(() => {
      if (current) send(current);
    }, 5 * 60_000);
    return () => {
      stopped = true;
      off();
      window.clearInterval(timer);
    };
  }, [enabled]);
}
