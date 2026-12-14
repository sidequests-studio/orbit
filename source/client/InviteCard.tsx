// An invite code in a message becomes a card: server name, members, online, and Join (or Open).
// Hosts before session 5 don't answer the preview request, so nothing is shown there.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { api } from './api';
import { joinWithInvite } from './ServerAccess';
import { useUI } from './store';
import { initials } from './ui/Avatar';
import { Button } from './ui/button';

type InvitePreview = { serverId: string; name: string; members: number; online: number; joined: boolean };

/** Invite codes written in a message (8 or 32 hex characters), at most three. */
export function inviteCodesIn(body: string) {
  const codes = new Set<string>();
  for (const match of body.matchAll(/(?:^|[^0-9A-Za-z])([0-9A-Fa-f]{32}|[0-9A-Fa-f]{8})(?![0-9A-Za-z])/g)) {
    const code = match[1].toUpperCase();
    // Plain numbers (dates, amounts) are not invites.
    if (/^[0-9]+$/.test(code)) continue;
    codes.add(code);
    if (codes.size === 3) break;
  }
  return [...codes];
}

export function InviteCard({ code }: { code: string }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const preview = useQuery({
    queryKey: ['invite-preview', code],
    queryFn: () => api<InvitePreview>(`/invites/${code}`),
    retry: false,
    staleTime: 60_000,
  });
  if (!preview.data) return null;
  const { serverId, name, members, online, joined } = preview.data;
  const open = () => {
    useUI.getState().setActiveServer(serverId);
  };
  const join = async () => {
    setBusy(true);
    setError('');
    try {
      // 0.59 (#27): the server may ask a question first, or an admin may have to let you in.
      const result = await joinWithInvite(code);
      if (!result) return;
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      void queryClient.invalidateQueries({ queryKey: ['invite-preview', code] });
      open();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not join this server.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="invite-card" aria-label={`Invite to ${name}`}>
      <small className="invite-card-kicker">You've been invited to join a server</small>
      <div className="invite-card-body">
        <span className="invite-card-icon" aria-hidden="true">
          {initials(name)}
        </span>
        <div className="invite-card-text">
          <strong>{name}</strong>
          <span>
            <i className="invite-dot online" /> {online} online
            <i className="invite-dot" /> {members} {members === 1 ? 'member' : 'members'}
          </span>
        </div>
        {joined ? (
          <Button type="button" className="secondary-button" onClick={open}>
            <Users size={15} /> Open
          </Button>
        ) : (
          <Button type="button" className="primary-button" disabled={busy} onClick={() => void join()}>
            {busy ? 'Joining…' : 'Join server'}
          </Button>
        )}
      </div>
      {error && (
        <p className="poll-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
