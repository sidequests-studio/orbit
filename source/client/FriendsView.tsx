// Day 4: the Friends page (chat mode → Friends). Friends are separate from sharing a server:
// you send a request by username, they accept. Tabs: Online, All, Pending, Add friend.
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, MessageCircle, MoreHorizontal, UserPlus, X } from 'lucide-react';
import type { FriendList, User } from '../shared/types';
import { ApiError, post, remove } from './api';
import { shownName } from './people';
import {
  activityLine,
  ActivityLine,
  openContextMenu,
  openMenuAt,
  openProfile,
  presenceLabel,
  presenceOf,
  type MenuItem,
} from './overlays';
import { Avatar } from './ui/Avatar';
import { arrowFocus } from './ui/arrowFocus';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/input';

type Tab = 'online' | 'all' | 'pending' | 'add';

export function FriendsView({
  me,
  users,
  presence,
  friends,
  available,
  error,
  onMessage,
  userMenu,
  notify,
}: {
  me: User;
  users: User[];
  presence: Set<string>;
  friends: FriendList | undefined;
  /** False on hosts before Day 4. */
  available: boolean;
  error: boolean;
  onMessage: (user: User) => void;
  userMenu: (user: User) => (MenuItem | false)[];
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>(friends?.incoming.length ? 'pending' : 'online');
  const [username, setUsername] = useState('');
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const byId = new Map(users.map((user) => [user.id, user]));
  // 1.0.2: who you can see follows your friends and requests, so the people list reloads with them.
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['friends'] });
    void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
  };
  const friendUsers = (friends?.friends ?? []).flatMap((entry) => byId.get(entry.userId) ?? []);
  const online = friendUsers.filter((user) => presenceOf(user, presence, me.id) !== 'offline');
  const incoming = (friends?.incoming ?? []).flatMap((entry) => byId.get(entry.userId) ?? []);
  const outgoing = (friends?.outgoing ?? []).flatMap((entry) => byId.get(entry.userId) ?? []);
  const act = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      refresh();
      notify(done);
    } catch (problem) {
      notify(problem instanceof Error ? problem.message : 'That did not work. Try again.');
    }
  };
  async function send(event: FormEvent) {
    event.preventDefault();
    const name = username.trim();
    if (!name || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const answer = await post<{ status: 'sent' | 'accepted'; userId: string }>('/friends/requests', {
        username: name,
      });
      const other = byId.get(answer.userId);
      setResult({
        ok: true,
        text:
          answer.status === 'accepted'
            ? `You and ${other?.displayName ?? name} are now friends.`
            : `Friend request sent to ${other?.displayName ?? name}.`,
      });
      setUsername('');
      refresh();
    } catch (problem) {
      setResult({
        ok: false,
        text: problem instanceof Error ? problem.message : 'Could not send the request.',
      });
    } finally {
      setBusy(false);
    }
  }
  const row = (user: User, actions: React.ReactNode, note?: string) => (
    <div
      key={user.id}
      className="friend-row"
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return;
        openProfile(user);
      }}
      onContextMenu={(event) => openContextMenu(event, userMenu(user))}
    >
      <Avatar user={user} presence={presenceOf(user, presence, me.id)} />
      {/* 0.78 (accessibility): the name is the keyboard's way to the profile; the action buttons sit beside it, not
          inside a button. */}
      <div
        className="friend-row-text"
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
          event.preventDefault();
          openProfile(user);
        }}
      >
        <strong>{shownName(user)}</strong>
        <small>
          {note ??
            (activityLine(user, presenceOf(user, presence, me.id)) ? (
              <ActivityLine user={user} presence={presenceOf(user, presence, me.id)} />
            ) : (
              presenceLabel[presenceOf(user, presence, me.id)]
            ))}
        </small>
      </div>
      <div className="friend-row-actions">{actions}</div>
    </div>
  );
  const friendActions = (user: User) => (
    <>
      <IconButton title={`Message ${shownName(user)}`} onClick={() => onMessage(user)}>
        <MessageCircle size={17} />
      </IconButton>
      <Button
        type="button"
        className="icon-button"
        aria-label={`More for ${shownName(user)}`}
        onClick={(event) => openMenuAt(event.currentTarget, userMenu(user))}
      >
        <MoreHorizontal size={17} />
      </Button>
    </>
  );
  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: 'online', label: 'Online' },
    { id: 'all', label: 'All' },
    { id: 'pending', label: 'Pending', count: incoming.length },
    { id: 'add', label: 'Add friend' },
  ];
  return (
    <section className="friends-view" aria-label="Friends">
      <div className="friends-tabs" role="tablist" aria-label="Friends" onKeyDown={arrowFocus}>
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            className={`friends-tab${entry.id === 'add' ? ' add' : ''}${tab === entry.id ? ' active' : ''}`}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
            {!!entry.count && <span className="friends-count">{entry.count}</span>}
          </button>
        ))}
      </div>
      {!available ? (
        <div className="friends-empty">
          <UserPlus size={34} aria-hidden="true" />
          <p>
            Friends need your online server's latest update. Until then, you can still message anyone here.
          </p>
        </div>
      ) : error ? (
        <div className="friends-empty">
          <p>Could not load your friends.</p>
          <Button onClick={refresh}>Retry</Button>
        </div>
      ) : tab === 'add' ? (
        <form className="friends-add" onSubmit={send}>
          <h2>Add a friend</h2>
          <p>Type their username. They'll get a request and can accept it.</p>
          <div className="friends-add-row">
            <Input
              autoFocus
              value={username}
              maxLength={40}
              placeholder="username"
              aria-label="Username"
              onChange={(event) => {
                setUsername(event.target.value);
                setResult(null);
              }}
            />
            <Button className="primary-button" type="submit" disabled={busy || !username.trim()}>
              {busy ? 'Sending…' : 'Send friend request'}
            </Button>
          </div>
          {result && (
            <p className={result.ok ? 'friends-result ok' : 'friends-result'} role="status">
              {result.text}
            </p>
          )}
        </form>
      ) : (
        <div className="friends-list">
          {tab === 'pending' ? (
            <>
              <p className="section-heading standalone">INCOMING — {incoming.length}</p>
              {incoming.map((user) =>
                row(
                  user,
                  <>
                    <IconButton
                      title={`Accept ${user.displayName}`}
                      className="friend-accept"
                      onClick={() =>
                        void act(
                          () => post(`/friends/${user.id}/accept`, {}),
                          `You and ${user.displayName} are now friends`,
                        )
                      }
                    >
                      <Check size={17} />
                    </IconButton>
                    <IconButton
                      title={`Decline ${user.displayName}`}
                      onClick={() => void act(() => remove(`/friends/${user.id}`), 'Request declined')}
                    >
                      <X size={17} />
                    </IconButton>
                  </>,
                  'Wants to be your friend',
                ),
              )}
              <p className="section-heading standalone">SENT — {outgoing.length}</p>
              {outgoing.map((user) =>
                row(
                  user,
                  <IconButton
                    title={`Cancel request to ${user.displayName}`}
                    onClick={() => void act(() => remove(`/friends/${user.id}`), 'Request cancelled')}
                  >
                    <X size={17} />
                  </IconButton>,
                  'Request sent',
                ),
              )}
              {!incoming.length && !outgoing.length && <p className="sidebar-hint">No pending requests.</p>}
            </>
          ) : (
            <>
              <p className="section-heading standalone">
                {tab === 'online' ? 'ONLINE' : 'ALL FRIENDS'} —{' '}
                {(tab === 'online' ? online : friendUsers).length}
              </p>
              {(tab === 'online' ? online : friendUsers).map((user) => row(user, friendActions(user)))}
              {!friendUsers.length && (
                <div className="friends-empty">
                  <UserPlus size={34} aria-hidden="true" />
                  <p>No friends yet. Add someone by their username.</p>
                  <Button className="primary-button" onClick={() => setTab('add')}>
                    Add friend
                  </Button>
                </div>
              )}
              {!!friendUsers.length && tab === 'online' && !online.length && (
                <p className="sidebar-hint">None of your friends are online right now.</p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Is this an older host without friends? */
export const friendsUnavailable = (error: unknown) =>
  error instanceof ApiError && (error.status === 404 || error.status === 405);
