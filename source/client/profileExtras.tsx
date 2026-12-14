// 0.81 (Day 1, gap day): on someone else's profile card — the servers and friends you both have, and your
// private note about them (saved as you type, kept on the host so every device of yours has it).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Server, User } from '../shared/types';
import { api, put } from './api';
import { useUI } from './store';
import './profileExtras.css';

export const NOTE_MAX = 256;
const NOTE_SAVE_DELAY_MS = 600;
const noteKey = (userId: string) => ['person-note', userId];

export function ProfileMutuals({
  user,
  users,
  servers,
  onOpenUser,
  onClose,
}: {
  user: User;
  users: User[];
  servers: Server[];
  onOpenUser: (user: User) => void;
  onClose: () => void;
}) {
  const { data } = useQuery({
    queryKey: ['mutuals', user.id],
    queryFn: () => api<{ serverIds: string[]; friendIds: string[] }>(`/users/${user.id}/mutuals`),
    staleTime: 0,
  });
  if (!data) return null;
  const shared = servers.filter((server) => data.serverIds.includes(server.id));
  const friends = users.filter((person) => data.friendIds.includes(person.id));
  return (
    <section className="profile-mutuals">
      <details>
        <summary>Mutual servers ({shared.length})</summary>
        {shared.length ? (
          <ul>
            {shared.map((server) => (
              <li key={server.id}>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    useUI.getState().setActiveServer(server.id);
                  }}
                >
                  {server.name}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>No servers in common.</p>
        )}
      </details>
      <details>
        <summary>Mutual friends ({friends.length})</summary>
        {friends.length ? (
          <ul>
            {friends.map((friend) => (
              <li key={friend.id}>
                <button type="button" onClick={() => onOpenUser(friend)}>
                  {friend.displayName}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>No friends in common.</p>
        )}
      </details>
    </section>
  );
}

export function ProfileNote({ userId }: { userId: string }) {
  const queryClient = useQueryClient();
  const saved = useQuery({
    queryKey: noteKey(userId),
    queryFn: () => api<{ note: string }>(`/users/${userId}/note`),
    staleTime: 0,
  });
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const unsaved = useRef<string | null>(null);
  const save = useCallback(async () => {
    const note = unsaved.current;
    if (note === null) return;
    unsaved.current = null;
    try {
      queryClient.setQueryData(
        noteKey(userId),
        await put<{ note: string }>(`/users/${userId}/note`, { note }),
      );
      setError('');
    } catch (cause) {
      setError(
        cause instanceof Error ? `Your note wasn’t saved: ${cause.message}` : 'Your note wasn’t saved.',
      );
    }
  }, [queryClient, userId]);
  useEffect(() => {
    if (draft === null) return;
    const timer = setTimeout(() => void save(), NOTE_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft, save]);
  // Closing the card mid-sentence still saves what was typed.
  useEffect(() => () => void save(), [save]);
  return (
    <section>
      <h3 id={`note-${userId}`}>Note</h3>
      <textarea
        className="profile-note"
        aria-labelledby={`note-${userId}`}
        rows={2}
        maxLength={NOTE_MAX}
        placeholder="Click to add a note"
        disabled={saved.isPending}
        value={draft ?? saved.data?.note ?? ''}
        onChange={(event) => {
          unsaved.current = event.target.value;
          setDraft(event.target.value);
        }}
      />
      <p className="profile-note-help" role={error ? 'alert' : undefined}>
        {error || 'Only you can see this.'}
      </p>
    </section>
  );
}
