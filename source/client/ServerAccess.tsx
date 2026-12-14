// 0.59 (#18, #27): temporary invite links (how long, how many people), and joining with a question and/or an
// admin's approval.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ShieldQuestion, UserCheck, X } from 'lucide-react';
import type { JoinRequest, Server } from '../shared/types';
import { api, ApiError, post, put } from './api';
import { useLiveSocket } from './liveSocket';
import { promptText } from './overlays';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { Select } from './pickers';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));

export const INVITE_LENGTHS: { label: string; minutes: number | null }[] = [
  { label: '30 minutes', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '6 hours', minutes: 360 },
  { label: '12 hours', minutes: 720 },
  { label: '1 day', minutes: 1440 },
  { label: '7 days', minutes: 10_080 },
  { label: '30 days', minutes: 43_200 },
  { label: 'Never', minutes: null },
];
export const INVITE_USES: { label: string; uses: number | null }[] = [
  { label: '1 person', uses: 1 },
  { label: '5 people', uses: 5 },
  { label: '10 people', uses: 10 },
  { label: '20 people', uses: 20 },
  { label: '25 people', uses: 25 },
  { label: '50 people', uses: 50 },
  { label: '100 people', uses: 100 },
  { label: 'No limit', uses: null },
];
export type InviteChoice = { minutes: number | null; maxUses: number | null };
/** How long the next link works and how many people can use it. */
export function InviteOptions({
  value,
  onChange,
}: {
  value: InviteChoice;
  onChange: (value: InviteChoice) => void;
}) {
  return (
    <div className="invite-options">
      <label className="field">
        <span>EXPIRES AFTER</span>
        <Select
          value={value.minutes ?? 'never'}
          onChange={(event) =>
            onChange({
              ...value,
              minutes: event.target.value === 'never' ? null : Number(event.target.value),
            })
          }
        >
          {INVITE_LENGTHS.map((entry) => (
            <option key={entry.label} value={entry.minutes ?? 'never'}>
              {entry.label}
            </option>
          ))}
        </Select>
      </label>
      <label className="field">
        <span>CAN BE USED BY</span>
        <Select
          value={value.maxUses ?? 'any'}
          onChange={(event) =>
            onChange({ ...value, maxUses: event.target.value === 'any' ? null : Number(event.target.value) })
          }
        >
          {INVITE_USES.map((entry) => (
            <option key={entry.label} value={entry.uses ?? 'any'}>
              {entry.label}
            </option>
          ))}
        </Select>
      </label>
    </div>
  );
}

/** Joining with a code: answers the server's question when it has one, and says so when an admin must agree. */
export async function joinWithInvite(code: string): Promise<{ serverId: string } | null> {
  let answer: string | undefined;
  for (let attempt = 0; attempt < 6; attempt++) {
    let response: Response;
    try {
      response = await fetch(`/api/invites/${encodeURIComponent(code)}/join`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(answer ? { answer } : {}),
      });
    } catch {
      throw new ApiError(0, 'Cannot reach the host');
    }
    const body = (await response.json().catch(() => ({}))) as {
      serverId?: string;
      pending?: boolean;
      serverName?: string;
      question?: string;
      error?: string;
    };
    if (body.pending) {
      notify(`Request sent — an admin of ${body.serverName ?? 'the server'} will let you in.`);
      return null;
    }
    if (response.ok && body.serverId) return { serverId: body.serverId };
    if ((response.status === 428 || response.status === 403) && body.question) {
      if (response.status === 403 && body.error) notify(body.error);
      const typed = await promptText({
        title: `Join ${body.serverName ?? 'the server'}`,
        label: body.question,
        initial: '',
        maxLength: 200,
        confirmLabel: 'Send answer',
        note: 'The server asks everyone this before they join.',
      });
      if (!typed?.trim()) return null;
      answer = typed.trim();
      continue;
    }
    throw new ApiError(response.status, body.error ?? 'Could not join the server');
  }
  return null;
}

/** Server settings → Who can join: approval and a question. */
export function JoinRulesSettings({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const rules = server.joinRules;
  const [approval, setApproval] = useState(!!rules?.approval);
  const [question, setQuestion] = useState(rules?.question ?? '');
  const [answer, setAnswer] = useState(rules?.answer ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setApproval(!!rules?.approval);
    setQuestion(rules?.question ?? '');
    setAnswer(rules?.answer ?? '');
  }, [rules?.approval, rules?.question, rules?.answer]);
  if (!rules) return null;
  const changed =
    approval !== rules.approval || question.trim() !== rules.question || answer.trim() !== rules.answer;
  async function save() {
    setBusy(true);
    try {
      await put(`/servers/${server.id}/join-rules`, {
        approval,
        question: question.trim(),
        answer: answer.trim(),
      });
      onChanged();
      notify('Join rules saved');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save the join rules');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card join-rules" aria-label="Who can join">
      <h3>Who can join</h3>
      <label className="private-channel-choice">
        <input type="checkbox" checked={approval} onChange={(event) => setApproval(event.target.checked)} />
        <span>
          An admin lets new members in
          <small>People with an invite wait in a list here until an owner or admin approves them.</small>
        </span>
      </label>
      <label className="field">
        <span>QUESTION FOR NEW MEMBERS (OPTIONAL)</span>
        <input
          value={question}
          maxLength={200}
          placeholder="e.g. Which class are you in?"
          onChange={(event) => setQuestion(event.target.value)}
        />
      </label>
      <label className="field">
        <span>THE ANSWER (OPTIONAL)</span>
        <input
          value={answer}
          maxLength={100}
          placeholder="Leave empty to read the answers yourself"
          onChange={(event) => setAnswer(event.target.value)}
        />
      </label>
      <p className="settings-help">
        With an answer, Orbit only lets in people who type it (capital letters don’t matter). Without one, the
        answers show next to each request.
      </p>
      <Button className="primary-button" disabled={busy || !changed} onClick={() => void save()}>
        {busy ? 'Saving…' : 'Save join rules'}
      </Button>
      <JoinRequests server={server} />
    </section>
  );
}

function JoinRequests({ server }: { server: Server }) {
  const queryClient = useQueryClient();
  const socket = useLiveSocket();
  const key = ['join-requests', server.id];
  const requests = useQuery({
    queryKey: key,
    queryFn: () => api<JoinRequest[]>(`/servers/${server.id}/join-requests`),
  });
  useEffect(() => {
    if (!socket) return;
    const changed = (event: { serverId: string }) =>
      event.serverId === server.id &&
      void queryClient.invalidateQueries({ queryKey: ['join-requests', server.id] });
    socket.on('join-requests:changed', changed);
    return () => {
      socket.off('join-requests:changed', changed);
    };
  }, [socket, server.id, queryClient]);
  async function answer(userId: string, approve: boolean) {
    try {
      await post(`/servers/${server.id}/join-requests/${userId}`, { approve });
      void queryClient.invalidateQueries({ queryKey: key });
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not answer the request');
    }
  }
  if (!requests.data?.length) return null;
  return (
    <div className="join-requests">
      <h4 className="appearance-subhead">
        <UserCheck size={14} aria-hidden="true" /> Waiting to join ({requests.data.length})
      </h4>
      {requests.data.map((request) => (
        <div key={request.user.id} className="join-request">
          <Avatar user={request.user} size="small" />
          <span>
            <strong>{request.user.displayName}</strong> @{request.user.username}
            {request.answer && (
              <small>
                <ShieldQuestion size={12} aria-hidden="true" /> “{request.answer}”
              </small>
            )}
          </span>
          <Button className="primary-button" onClick={() => void answer(request.user.id, true)}>
            <Check size={14} /> Let in
          </Button>
          <Button className="secondary-button" onClick={() => void answer(request.user.id, false)}>
            <X size={14} /> No
          </Button>
        </div>
      ))}
    </div>
  );
}

/** Admins hear when someone waits to join; people waiting hear the answer. */
export function useJoinNotices(servers: Server[]) {
  const socket = useLiveSocket();
  const queryClient = useQueryClient();
  const names = servers.map((server) => `${server.id}:${server.name}`).join('|');
  useEffect(() => {
    if (!socket) return;
    const waiting = (event: { serverId: string; added?: boolean }) => {
      if (!event.added) return void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      const name = names
        .split('|')
        .find((entry) => entry.startsWith(`${event.serverId}:`))
        ?.slice(37);
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] }).then(() => {
        const count = queryClient
          .getQueryData<{ servers: Server[] }>(['bootstrap'])
          ?.servers.find((server) => server.id === event.serverId)?.joinRequests;
        if (count)
          notify(`${count} waiting to join ${name ?? 'your server'} — Server settings → Who can join`);
      });
    };
    const answered = (event: { serverName: string; approved: boolean }) => {
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      notify(
        event.approved
          ? `You’re in! Welcome to ${event.serverName}.`
          : `${event.serverName} didn’t let you in.`,
      );
    };
    socket.on('join-requests:changed', waiting);
    socket.on('join-request:answered', answered);
    return () => {
      socket.off('join-requests:changed', waiting);
      socket.off('join-request:answered', answered);
    };
  }, [socket, names, queryClient]);
}
