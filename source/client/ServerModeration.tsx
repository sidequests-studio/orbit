// 0.62 (Day 1 #4, #12, #14, #21, #22): server settings for owners and admins — welcome and rules, reports,
// who invited whom and activity — plus the timeout menu and the welcome screen new members accept.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Hourglass, ScrollText } from 'lucide-react';
import { cleanFilter, FILTER_LIMITS } from '../shared/messageFilter';
import type { ChatReport, InviteJoin, MessageReport, Server, ServerFilter, ServerStats, User } from '../shared/types';
import { api, post, put, remove } from './api';
import { confirmAction, openMenuAtPointer, type MenuItem } from './overlays';
import { SafeMarkdown } from './SafeMarkdown';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const when = (time: number) =>
  new Date(time).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const failed = (error: unknown, fallback: string) => notify(error instanceof Error ? error.message : fallback);
const refreshBootstrap = (queryClient: ReturnType<typeof useQueryClient>) =>
  void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });

const TIMEOUTS = [
  { label: '1 minute', minutes: 1 },
  { label: '5 minutes', minutes: 5 },
  { label: '10 minutes', minutes: 10 },
  { label: '1 hour', minutes: 60 },
  { label: '1 day', minutes: 1440 },
  { label: '1 week', minutes: 10080 },
];

/** Member menu → Time out (lengths) or End timeout. Owners and admins, on members, on 0.62 hosts. */
export function timeoutItem(server: Server, user: User, onChanged: () => void): MenuItem | false {
  if (!server.timeouts) return false;
  const until = server.timeouts[user.id];
  if (until)
    return {
      label: `End timeout (until ${when(until)})`,
      icon: <Hourglass size={16} />,
      onSelect: () =>
        void remove(`/servers/${server.id}/timeouts/${user.id}`)
          .then(() => {
            onChanged();
            notify(`${user.displayName} can talk again`);
          })
          .catch((error) => failed(error, 'Could not end the timeout')),
    };
  return {
    label: 'Time out…',
    icon: <Hourglass size={16} />,
    danger: true,
    onSelect: () =>
      openMenuAtPointer(
        TIMEOUTS.map(({ label, minutes }) => ({
          label,
          onSelect: () =>
            void put(`/servers/${server.id}/timeouts/${user.id}`, { minutes })
              .then(() => {
                onChanged();
                notify(`${user.displayName} is timed out for ${label}`);
              })
              .catch((error) => failed(error, 'Could not time them out')),
        })),
      ),
  };
}

/** Server settings → Welcome and rules. */
export function RulesSettings({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const [previewing, setPreviewing] = useState(false);
  const [welcome, setWelcome] = useState(server.rules?.welcome ?? '');
  const [rules, setRules] = useState(server.rules?.rules ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setWelcome(server.rules?.welcome ?? '');
    setRules(server.rules?.rules ?? '');
  }, [server.rules?.welcome, server.rules?.rules]);
  if (!server.timeouts) return null;
  const changed = welcome.trim() !== (server.rules?.welcome ?? '') || rules.trim() !== (server.rules?.rules ?? '');
  async function save() {
    setBusy(true);
    try {
      await put(`/servers/${server.id}/rules`, { welcome: welcome.trim(), rules: rules.trim() });
      onChanged();
      notify('Welcome and rules saved');
    } catch (error) {
      failed(error, 'Could not save the rules');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card" aria-label="Welcome and rules">
      <h3>Welcome and rules</h3>
      <label className="field">
        <span>WELCOME MESSAGE</span>
        <textarea value={welcome} maxLength={1000} rows={3} onChange={(event) => setWelcome(event.target.value)} />
      </label>
      <label className="field">
        <span>RULES</span>
        <textarea
          value={rules}
          maxLength={4000}
          rows={6}
          placeholder={'1. Be kind\n2. No spam'}
          onChange={(event) => setRules(event.target.value)}
        />
      </label>
      <p className="settings-help">
        Everyone sees the welcome screen the first time they open the server. With rules, members press “I agree”
        before they can post; owners and admins don’t have to.
      </p>
      <div className="settings-actions">
        <Button onClick={() => setPreviewing(true)}>Preview the welcome screen</Button>
        <Button className="primary-button" disabled={busy || !changed} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save welcome and rules'}
        </Button>
      </div>
      {previewing && (
        <ServerWelcome
          preview
          userId=""
          server={{ ...server, rules: { welcome: welcome.trim(), rules: rules.trim(), mustAccept: true } }}
          onClose={() => setPreviewing(false)}
        />
      )}
    </section>
  );
}

/** 0.76 (Day 2 item 10): words members can't post, and links. Members' apps check before encrypting. */
export function FilterSettings({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const savedKey = JSON.stringify(server.filter ?? { words: [], blockLinks: false, allowedSites: [] });
  const [words, setWords] = useState('');
  const [blockLinks, setBlockLinks] = useState(false);
  const [sites, setSites] = useState('');
  const [busy, setBusy] = useState(false);
  // 0.78: the saved filter the boxes last followed. Another admin's save fills them only while they still hold the
  // filter as it was (or right after this admin saved), so it no longer wipes unsaved typing.
  const [seen, setSeen] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);
  const [changedMeanwhile, setChangedMeanwhile] = useState(false);
  const entries = (text: string) =>
    text
      .split(/[\n,]/)
      .map((entry) => entry.trim())
      .filter(Boolean);
  const next: ServerFilter = { words: entries(words), blockLinks, allowedSites: entries(sites) };
  if (seen !== savedKey) {
    setSeen(savedKey);
    if (seen === null || justSaved || JSON.stringify(next) === seen) {
      const saved = JSON.parse(savedKey) as ServerFilter;
      setWords(saved.words.join('\n'));
      setBlockLinks(saved.blockLinks);
      setSites(saved.allowedSites.join('\n'));
      setJustSaved(false);
      setChangedMeanwhile(false);
    } else setChangedMeanwhile(true);
  }
  if (!server.timeouts) return null;
  async function save() {
    if (next.words.length > FILTER_LIMITS.words || next.words.some((word) => word.length > FILTER_LIMITS.wordLength))
      return notify(`Up to ${FILTER_LIMITS.words} words, each up to ${FILTER_LIMITS.wordLength} letters.`);
    if (next.allowedSites.length > FILTER_LIMITS.sites) return notify(`Up to ${FILTER_LIMITS.sites} sites.`);
    const notSites = next.allowedSites.filter(
      (site) => site.length > FILTER_LIMITS.siteLength || !cleanFilter({ ...next, allowedSites: [site] }).allowedSites.length,
    );
    if (notSites.length) return notify(`Not a website: ${notSites.join(', ')}`);
    setBusy(true);
    try {
      // The server keeps its cleaned copy; show it now, and follow the next saved filter only if this one changes it.
      const stored = await put<ServerFilter>(`/servers/${server.id}/filter`, next);
      const shown: ServerFilter = { words: stored.words, blockLinks: stored.blockLinks, allowedSites: stored.allowedSites };
      setWords(shown.words.join('\n'));
      setBlockLinks(shown.blockLinks);
      setSites(shown.allowedSites.join('\n'));
      if (JSON.stringify(shown) !== savedKey) setJustSaved(true);
      setChangedMeanwhile(false);
      onChanged();
      notify('Filter saved');
    } catch (error) {
      failed(error, 'Could not save the filter');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card" aria-label="Word and link filter">
      <h3>Word and link filter</h3>
      <label className="field">
        <span>BLOCKED WORDS</span>
        <textarea
          value={words}
          rows={5}
          placeholder={'One per line\nspam* also blocks spammer'}
          onChange={(event) => setWords(event.target.value)}
        />
      </label>
      <label className="private-channel-choice">
        <input type="checkbox" checked={blockLinks} onChange={(event) => setBlockLinks(event.target.checked)} />
        <span>
          Block links
          <small>Links to this Orbit (invites, message links) always work.</small>
        </span>
      </label>
      {blockLinks && (
        <label className="field">
          <span>ALLOW LINKS TO THESE SITES</span>
          <textarea
            value={sites}
            rows={3}
            placeholder={'youtube.com\ngithub.com'}
            onChange={(event) => setSites(event.target.value)}
          />
        </label>
      )}
      <p className="settings-help">
        A member’s message with a blocked word or link isn’t sent: Orbit tells them why and keeps their text. Owners
        and admins aren’t filtered. Messages are end-to-end encrypted, so members’ apps get this list and check it.
      </p>
      {changedMeanwhile && (
        <p className="settings-help" role="status">
          Another admin saved the filter while you were typing. Saving replaces their version with yours.
        </p>
      )}
      <div className="settings-actions">
        <Button
          className="primary-button"
          disabled={busy || JSON.stringify(next) === savedKey}
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save filter'}
        </Button>
      </div>
    </section>
  );
}

const welcomeKey = (userId: string, serverId: string) => `orbit:server-welcome:${userId}:${serverId}`;
/** 0.62.1 (report 8): whether you've seen this server's welcome screen (on this PC). */
export function welcomeSeen(userId: string, serverId: string) {
  try {
    return localStorage.getItem(welcomeKey(userId, serverId)) === '1';
  } catch {
    return true;
  }
}
function markWelcomeSeen(userId: string, serverId: string) {
  try {
    localStorage.setItem(welcomeKey(userId, serverId), '1');
  } catch {
    // Without storage it simply shows again next time.
  }
}

/**
 * 0.62.1 (report 8): the welcome screen the first time you open a server (owners too): its name, the welcome
 * message and rules (agreeing here when the rules must be accepted), or a plain welcome when it has none.
 * `preview` is Server settings → Welcome & rules → Preview.
 */
export function ServerWelcome({
  server,
  userId,
  preview = false,
  onClose,
}: {
  server: Server;
  userId: string;
  preview?: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const rules = server.rules;
  const firstText = server.channels.find((channel) => channel.type === 'text' && channel.canView);
  const close = () => {
    if (!preview) markWelcomeSeen(userId, server.id);
    onClose();
  };
  return (
    <Modal open onOpenChange={(open) => !open && close()} title={`Welcome to ${server.name}`} className="server-welcome">
      {preview && <p className="server-welcome-preview">Preview: this is what people see the first time they open the server.</p>}
      <div className="server-welcome-badge" aria-hidden="true">
        {/* 0.65 (Day 1): the server's picture when it has one. */}
        {server.iconUrl ? <img src={server.iconUrl} alt="" draggable={false} /> : server.name.slice(0, 1).toUpperCase()}
      </div>
      <div className="markdown-body">
        {rules?.welcome ? (
          <SafeMarkdown>{rules.welcome}</SafeMarkdown>
        ) : (
          <p>
            Glad you’re here. Say hi{firstText ? ` in #${firstText.name}` : ''} and have a look around.
          </p>
        )}
      </div>
      {rules?.rules && (
        <section className="server-welcome-rules" aria-label="Rules">
          <h3>
            <ScrollText size={16} aria-hidden="true" /> Rules
          </h3>
          <div className="markdown-body">
            <SafeMarkdown>{rules.rules}</SafeMarkdown>
          </div>
        </section>
      )}
      <div className="dialog-actions">
        {rules?.mustAccept && !preview ? (
          <>
            <Button onClick={close}>Later</Button>
            <Button
              className="primary-button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                post(`/servers/${server.id}/rules/accept`, {})
                  .then(() => refreshBootstrap(queryClient))
                  .then(close)
                  .catch((error) => failed(error, 'Could not accept the rules'))
                  .finally(() => setBusy(false));
              }}
            >
              I agree to the rules
            </Button>
          </>
        ) : (
          <Button className="primary-button" autoFocus onClick={close}>
            {preview ? 'Close preview' : 'Let’s go'}
          </Button>
        )}
      </div>
    </Modal>
  );
}

/** The welcome screen over a server's channel until you accept its rules. */
export function RulesGate({ server }: { server: Server }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  if (!server.rules?.mustAccept) return null;
  return (
    <section className="rules-gate" aria-label={`Welcome to ${server.name}`}>
      <ScrollText size={28} aria-hidden="true" />
      <h2>Welcome to {server.name}</h2>
      {server.rules.welcome && <SafeMarkdown>{server.rules.welcome}</SafeMarkdown>}
      <div className="rules-gate-rules markdown-body">
        <SafeMarkdown>{server.rules.rules}</SafeMarkdown>
      </div>
      <Button
        className="primary-button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          post(`/servers/${server.id}/rules/accept`, {})
            .then(() => refreshBootstrap(queryClient))
            .catch((error) => failed(error, 'Could not accept the rules'))
            .finally(() => setBusy(false));
        }}
      >
        I agree to the rules
      </Button>
    </section>
  );
}

/** Server settings → Reports (messages members reported). */
export function ReportsPanel({ server, onOpen }: { server: Server; onOpen: (report: MessageReport) => void }) {
  const queryClient = useQueryClient();
  const reports = useQuery({
    queryKey: ['reports', server.id, server.reports],
    queryFn: () => api<MessageReport[]>(`/servers/${server.id}/reports`),
    enabled: server.reports !== undefined,
  });
  if (server.reports === undefined) return null;
  const close = (report: MessageReport) =>
    void remove(`/servers/${server.id}/reports/${report.id}`)
      .then(() => refreshBootstrap(queryClient))
      .catch((error) => failed(error, 'Could not close the report'));
  return (
    <section className="settings-card" aria-label="Reports">
      <h3>Reports</h3>
      {!reports.data?.length && <p className="settings-help">No open reports.</p>}
      {reports.data?.map((report) => (
        <article key={report.id} className="report-row">
          <strong>
            {report.authorName} in #{report.channelName}
          </strong>
          <p>{report.deleted ? <em>Deleted message</em> : report.body.slice(0, 300) || <em>Files only</em>}</p>
          <small>
            Reported by {report.reporterName} · {when(report.createdAt)}
            {report.reason && ` · “${report.reason}”`}
            {/* 0.68.4: an encrypted channel message — the server can't read it, so this is the text the reporter saw. */}
            {report.shownByReporter && ' · 🔒 encrypted — text as the reporter saw it'}
          </small>
          <div className="report-actions">
            {!report.deleted && <Button onClick={() => onOpen(report)}>Go to message</Button>}
            {!report.deleted && (
              <Button
                className="danger-button"
                onClick={async () => {
                  if (!(await confirmAction({ title: 'Delete this message?', confirmLabel: 'Delete', danger: true })))
                    return;
                  try {
                    await remove(`/messages/${report.messageId}`);
                    close(report);
                  } catch (error) {
                    failed(error, 'Could not delete it');
                  }
                }}
              >
                Delete message
              </Button>
            )}
            <Button onClick={() => close(report)}>Close report</Button>
          </div>
        </article>
      ))}
    </section>
  );
}

/** 0.62.1 (report 6): Settings → Help, for whoever runs the server: reported messages from direct and group chats. */
export function ChatReportsPanel({ count }: { count: number }) {
  const queryClient = useQueryClient();
  const reports = useQuery({
    queryKey: ['chat-reports', count],
    queryFn: () => api<ChatReport[]>('/chat-reports'),
  });
  const close = (report: ChatReport) =>
    void remove(`/chat-reports/${report.id}`)
      .then(() => refreshBootstrap(queryClient))
      .catch((error) => failed(error, 'Could not close the report'));
  return (
    <section className="settings-card" aria-label="Reported chat messages">
      <h3>Reported chat messages{count ? ` (${count})` : ''}</h3>
      <p className="settings-help">From direct and group chats. Server channels have their own list in each server’s settings.</p>
      {!reports.data?.length && <p className="settings-help">No open reports.</p>}
      {reports.data?.map((report) => (
        <article key={report.id} className="report-row">
          <strong>
            {report.authorName} in {report.chatName}
          </strong>
          <p>{report.deleted ? <em>Deleted message</em> : report.body.slice(0, 500) || <em>Files only</em>}</p>
          <small>
            Reported by {report.reporterName} · {when(report.createdAt)}
            {report.reason && ` · “${report.reason}”`}
            {/* 0.68: an encrypted message — the server can't read it, so this is the text the reporter saw. */}
            {report.shownByReporter && ' · 🔒 encrypted — text as the reporter saw it'}
          </small>
          <div className="report-actions">
            <Button onClick={() => close(report)}>Close report</Button>
          </div>
        </article>
      ))}
    </section>
  );
}

/** Server settings → Who invited whom. */
export function InviteJoinsPanel({ server }: { server: Server }) {
  const joins = useQuery({
    queryKey: ['invite-joins', server.id],
    queryFn: () => api<InviteJoin[]>(`/servers/${server.id}/invite-joins`),
    enabled: server.reports !== undefined,
  });
  if (server.reports === undefined) return null;
  const counts = new Map<string, number>();
  for (const join of joins.data ?? []) {
    const name = join.invitedByName ?? 'Deleted account';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return (
    <section className="settings-card" aria-label="Who invited whom">
      <h3>Who invited whom</h3>
      {!joins.data?.length && <p className="settings-help">Nobody has joined with an invite since this was added.</p>}
      {!!counts.size && (
        <p className="settings-help">
          {[...counts].map(([name, count]) => `${name}: ${count}`).join(' · ')}
        </p>
      )}
      <ul className="invite-joins">
        {joins.data?.map((join) => (
          <li key={join.userId}>
            <strong>{join.name}</strong> — invited by {join.invitedByName ?? 'a deleted account'} with{' '}
            <code>{join.code.slice(0, 8)}</code> · {when(join.joinedAt)}
          </li>
        ))}
      </ul>
    </section>
  );
}

const WEEKDAYS = Array.from({ length: 7 }, (_, day) =>
  new Date(2026, 0, 4 + day).toLocaleDateString(undefined, { weekday: 'short' }),
);
function Bars({ values, labels }: { values: number[]; labels: string[] }) {
  const top = Math.max(1, ...values);
  return (
    <div className="stats-bars" role="img" aria-label={labels.map((label, i) => `${label}: ${values[i]}`).join(', ')}>
      {values.map((value, index) => (
        <span key={index} title={`${labels[index]}: ${value}`}>
          <i style={{ height: `${(value / top) * 100}%` }} />
          <small>{labels[index]}</small>
        </span>
      ))}
    </div>
  );
}

/** Server settings → Activity (the last 30 days). */
export function ServerStatsPanel({ server }: { server: Server }) {
  const stats = useQuery({
    queryKey: ['server-stats', server.id],
    queryFn: () => api<ServerStats>(`/servers/${server.id}/stats?offset=${-new Date().getTimezoneOffset()}`),
    enabled: server.reports !== undefined,
  });
  if (server.reports === undefined) return null;
  const data = stats.data;
  return (
    <section className="settings-card" aria-label="Activity">
      <h3>Activity</h3>
      {!data && <p className="settings-help">Loading…</p>}
      {data && (
        <>
          <p className="settings-help">
            Last {data.days} days: {data.messages} messages from {data.people}{' '}
            {data.people === 1 ? 'person' : 'people'}.
          </p>
          <h4>Busiest hours</h4>
          <Bars values={data.hours} labels={data.hours.map((_, hour) => String(hour))} />
          <h4>Busiest days</h4>
          <Bars values={data.weekdays} labels={WEEKDAYS} />
          <h4>Most active channels</h4>
          <ol className="stats-channels">
            {data.channels.map((channel) => (
              <li key={channel.id}>
                #{channel.name} — {channel.messages}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
