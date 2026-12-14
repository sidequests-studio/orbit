// 0.73 (Day 2 item 11, the welcome for new people): invite links. https://<server>/invite/<code> opens Orbit there;
// someone signed out sees which server they're invited to (and can download the PC app), signs in or makes an
// account, and is offered to join right after. Signed in, the same link offers the join at once.
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { desktopAppOffered } from './appUpdates';
import { confirmAction } from './overlays';
import { joinWithInvite } from './ServerAccess';
import { useUI } from './store';
import { initials } from './ui/Avatar';

const PENDING = 'orbit:pending-invite';
const CODE = '([0-9A-Fa-f]{32}|[0-9A-Fa-f]{8})';
const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));

export const inviteLink = (code: string) => `${window.location.origin}/invite/${code}`;

/** The code in a pasted invite link, or the text itself (a plain code). */
export function inviteCodeOf(text: string) {
  return (new RegExp(`/invite/${CODE}(?![0-9A-Za-z])`).exec(text)?.[1] ?? text.trim()).toUpperCase();
}

/** At start: an /invite/<code> address is kept for after signing in, and the address goes back to /. */
export function takeInviteFromAddress() {
  const match = new RegExp(`^/invite/${CODE}/?$`).exec(window.location.pathname);
  if (!match) return;
  try {
    sessionStorage.setItem(PENDING, match[1].toUpperCase());
  } catch {
    // Without storage the link still opens Orbit; joining is then up to the code.
  }
  window.history.replaceState(null, '', `/${window.location.hash}`);
}

/** An invite link waits to be answered (the tour holds back until the next start, so the join comes first). */
export const hasPendingInvite = () => !!pendingInvite();
function pendingInvite() {
  try {
    return sessionStorage.getItem(PENDING);
  } catch {
    return null;
  }
}
const forgetInvite = () => {
  try {
    sessionStorage.removeItem(PENDING);
  } catch {
    // Nothing kept, nothing to forget.
  }
};

type Preview = { serverId: string; name: string; members: number; online: number; joined: boolean };
const preview = (code: string) => api<Preview>(`/invites/${code}`);

/** On the sign-in screen: which server the link invites to, and the PC app for those who'd rather have it. */
export function InviteBanner() {
  const code = pendingInvite();
  const invite = useQuery({
    queryKey: ['invite-preview', code],
    queryFn: () => preview(code!),
    enabled: !!code,
    retry: false,
  });
  // Signed out, the server lets the PC app out only with a valid invite in the address.
  const app = useQuery({
    queryKey: ['app-update', code],
    queryFn: () => api<{ payload: { version: string } }>(`/app-update?invite=${code}`).catch(() => null),
    enabled: !!code && desktopAppOffered(),
  });
  if (!code || invite.isPending) return null;
  if (!invite.data)
    return (
      <p className="invite-banner-gone" role="status">
        This invite link has expired or was taken back. Ask for a new one.
      </p>
    );
  const { name, members, online } = invite.data;
  return (
    <section className="invite-banner" aria-label={`Invitation to ${name}`}>
      <div className="invite-banner-server">
        <span className="invite-card-icon" aria-hidden="true">
          {initials(name)}
        </span>
        <div>
          <small>You're invited to join</small>
          <strong>{name}</strong>
          <span>
            {members} {members === 1 ? 'member' : 'members'} · {online} online
          </span>
        </div>
      </div>
      <p>Sign in or create an account below, here in the browser — you'll join right after.</p>
      {app.data && (
        <a className="secondary-button full" href={`/api/app-update/installer?invite=${code}`} download>
          Download Orbit for Windows
        </a>
      )}
      <small>Already have Orbit? Paste this link in the app: + → Invite code.</small>
    </section>
  );
}

/** Signed in with an invite link waiting: offer the join, then open the server. */
export function usePendingInvite(servers: { id: string }[]) {
  const queryClient = useQueryClient();
  // Opened once your server list has it: opened sooner, "a server that disappeared" would close it again.
  const [opening, setOpening] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (!opening || !servers.some((server) => server.id === opening)) return;
    setOpening(null);
    useUI.getState().setActiveServer(opening);
  }, [opening, servers]);
  useEffect(() => {
    const code = pendingInvite();
    if (!code || started.current) return;
    started.current = true;
    void (async () => {
      try {
        const found = await preview(code);
        // Kept until the preview answers: a dropped connection leaves the link for the next start.
        forgetInvite();
        if (!found.joined) {
          const join = await confirmAction({
            title: `Join ${found.name}?`,
            body: `${found.members} ${found.members === 1 ? 'member' : 'members'} · ${found.online} online. You opened an invite link to it.`,
            confirmLabel: 'Join server',
            danger: false,
          });
          if (!join) return;
          // The server may ask a question first, or an admin may have to let you in (then it opens later).
          if (!(await joinWithInvite(code))) return;
          await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
        }
        setOpening(found.serverId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) forgetInvite();
        notify(error instanceof Error ? error.message : 'That invite link did not work');
      }
    })();
  }, [queryClient]);
}
