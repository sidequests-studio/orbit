// The poll dialog (opened from the composer's + menu) and the poll card shown in place of a
// poll message's text. Votes are number reactions; see shared/pollFormat.ts.
import { editMessage } from './e2ee';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { BarChart3, Check, ChevronDown, Clock3, Plus, Square, Users, X } from 'lucide-react';
import type { Message, User } from '../shared/types';
import { post } from './api';
import { t } from './i18n';
import { openMenuAt } from './overlays';
import {
  buildPollBody,
  MAX_POLL_CHOICE,
  MAX_POLL_CHOICES,
  MAX_POLL_TITLE,
  POLL_KEYCAPS,
  pollEnded,
  type Poll,
} from '../shared/pollFormat';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';
import { Input } from './ui/input';
import { Modal } from './ui/Modal';
import { Select } from './pickers';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));

/** How long voting stays open. */
const DURATIONS: { label: string; minutes: number | null }[] = [
  { label: 'No end', minutes: null },
  { label: '5 minutes', minutes: 5 },
  { label: '30 minutes', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '6 hours', minutes: 360 },
  { label: '1 day', minutes: 1440 },
  { label: '3 days', minutes: 4320 },
  { label: '1 week', minutes: 10080 },
];

export function PollDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Receives the finished message text; resolves once it is queued. */
  onCreate: (body: string) => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [choices, setChoices] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  // 0.59 (#12): votes counted, voters never shown (the host keeps them to itself).
  const [anonymous, setAnonymous] = useState(false);
  const [duration, setDuration] = useState<number | null>(1440);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const reset = () => {
    setTitle('');
    setChoices(['', '']);
    setMultiple(false);
    setAnonymous(false);
    setDuration(1440);
    setError('');
  };
  async function submit(event: FormEvent) {
    event.preventDefault();
    let body: string;
    try {
      body = buildPollBody({
        title,
        choices,
        multiple,
        anonymous,
        endsAt: duration ? Date.now() + duration * 60_000 : null,
      });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Check the poll.');
      return;
    }
    setSaving(true);
    try {
      await onCreate(body);
      reset();
      onOpenChange(false);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not send the poll.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) setError('');
        onOpenChange(next);
      }}
      title="Create a poll"
      className="poll-dialog"
    >
      <form className="modal-form poll-form" onSubmit={submit}>
        <label className="field">
          <span>QUESTION</span>
          <Input
            autoFocus
            value={title}
            maxLength={MAX_POLL_TITLE}
            placeholder="What should we play tonight?"
            onChange={(event) => {
              setTitle(event.target.value);
              setError('');
            }}
          />
        </label>
        <div className="field poll-choices">
          <span>CHOICES</span>
          {choices.map((choice, index) => (
            <div className="poll-choice-input" key={index}>
              <span className="poll-choice-number" aria-hidden="true">
                {index + 1}
              </span>
              <Input
                value={choice}
                maxLength={MAX_POLL_CHOICE}
                aria-label={`Choice ${index + 1}`}
                placeholder={`Choice ${index + 1}`}
                onChange={(event) => {
                  const next = [...choices];
                  next[index] = event.target.value;
                  setChoices(next);
                  setError('');
                }}
                onKeyDown={(event) => {
                  // Enter on the last filled choice adds another one instead of sending.
                  if (event.key !== 'Enter' || index !== choices.length - 1 || !choice.trim()) return;
                  if (choices.length >= MAX_POLL_CHOICES) return;
                  event.preventDefault();
                  setChoices([...choices, '']);
                }}
              />
              {choices.length > 2 && (
                <IconButton
                  title={`Remove choice ${index + 1}`}
                  onClick={() => setChoices(choices.filter((_, position) => position !== index))}
                >
                  <X size={15} />
                </IconButton>
              )}
            </div>
          ))}
          {choices.length < MAX_POLL_CHOICES && (
            <Button type="button" className="poll-add-choice" onClick={() => setChoices([...choices, ''])}>
              <Plus size={15} /> Add a choice
            </Button>
          )}
        </div>
        <label className="field">
          <span>VOTING CLOSES AFTER</span>
          <Select
            value={duration ?? ''}
            onChange={(event) => setDuration(event.target.value ? Number(event.target.value) : null)}
          >
            {DURATIONS.map((entry) => (
              <option key={entry.label} value={entry.minutes ?? ''}>
                {entry.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="private-channel-choice">
          <input type="checkbox" checked={multiple} onChange={(event) => setMultiple(event.target.checked)} />
          <span>
            Allow more than one answer
            <small>People can vote for several choices.</small>
          </span>
        </label>
        <label className="private-channel-choice">
          <input
            type="checkbox"
            checked={anonymous}
            onChange={(event) => setAnonymous(event.target.checked)}
          />
          <span>
            Anonymous voting
            <small>
              Everyone sees how many votes each choice has, but nobody — not even you — sees who voted.
            </small>
          </span>
        </label>
        {error && (
          <p className="poll-error" role="alert">
            {error}
          </p>
        )}
        <Button className="primary-button" type="submit" disabled={saving}>
          {saving ? 'Sending…' : 'Send poll'}
        </Button>
      </form>
    </Modal>
  );
}

function timeLeft(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

export function PollCard({
  poll,
  message,
  canVote: mayReact,
  meId,
  users,
}: {
  poll: Poll;
  message: Message;
  canVote: boolean;
  meId: string;
  users: User[];
}) {
  // 0.81.1 (security): the host names or hides voters by a sealed poll's outside copy, which its author writes. If
  // that copy is missing or disagrees with the poll we opened, a vote that looks anonymous could be named: no voting.
  const mismatch =
    !!message.e2ee &&
    (message.e2eePoll?.anonymous !== !!poll.anonymous || message.e2eePoll?.choices !== poll.choices.length);
  const canVote = mayReact && !mismatch;
  // Your vote shows at once; the host's answer replaces it when it arrives.
  const [optimistic, setOptimistic] = useState<Record<number, boolean> | null>(null);
  const [votesOpen, setVotesOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const reactionKey = message.reactions
    .map((reaction) => `${reaction.emoji}${reaction.count}${reaction.mine}`)
    .join();
  useEffect(() => setOptimistic(null), [reactionKey]);
  useEffect(() => {
    if (!poll.endsAt || poll.endsAt <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(60_000, poll.endsAt - now + 50));
    return () => clearTimeout(timer);
  }, [poll.endsAt, now]);
  const ended = pollEnded(poll, now);
  const counts = useMemo(
    () =>
      poll.choices.map((_, index) => {
        const reaction = message.reactions.find((entry) => entry.emoji === POLL_KEYCAPS[index]);
        const serverMine = !!reaction?.mine;
        const mine = optimistic?.[index] ?? serverMine;
        const count = Math.max(0, (reaction?.count ?? 0) + (mine === serverMine ? 0 : mine ? 1 : -1));
        return { count, mine, voters: reaction?.userIds };
      }),
    [poll.choices, message.reactions, optimistic],
  );
  const total = counts.reduce((sum, entry) => sum + entry.count, 0);
  const voted = counts.some((entry) => entry.mine);
  const showResults = voted || ended || !canVote;
  const votersKnown = !poll.anonymous && counts.some((entry) => entry.voters !== undefined);
  async function vote(index: number) {
    if (!canVote || ended) return;
    const removing = counts[index].mine;
    const next: Record<number, boolean> = {};
    counts.forEach((entry, position) => {
      next[position] = position === index ? !removing : poll.multiple ? entry.mine : false;
    });
    setOptimistic(next);
    try {
      const react = (emoji: string) => post(`/messages/${message.id}/reactions`, { emoji });
      // One answer only: taking a new choice gives back the old one. 0.81.1 (security): first, because
      // hosts refuse a second answer in a single-choice poll.
      if (!removing && !poll.multiple)
        for (const [other, entry] of counts.entries())
          if (other !== index && entry.mine) await react(POLL_KEYCAPS[other]);
      await react(POLL_KEYCAPS[index]);
    } catch (error) {
      setOptimistic(null);
      notify(error instanceof Error ? error.message : 'Could not save your vote.');
    }
  }
  const nameOf = (id: string) =>
    id === meId ? 'You' : (users.find((user) => user.id === id)?.displayName ?? 'Someone');
  // 0.40: whoever made the poll can end it now or give it more time (that edits the poll message,
  // which works on every host; the host refuses votes after the new end time).
  const owner = message.author.id === meId;
  const [changing, setChanging] = useState(false);
  async function setEnd(endsAt: number) {
    setChanging(true);
    try {
      await editMessage(message, buildPollBody({ ...poll, endsAt }));
      setNow(Date.now());
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change the poll.');
    } finally {
      setChanging(false);
    }
  }
  // Whole minutes: "now" rounds down so the poll closes at once.
  const endNow = () => void setEnd(Math.floor(Date.now() / 60_000) * 60_000);
  const extend = (anchor: HTMLElement) =>
    openMenuAt(anchor, [
      { type: 'label', label: ended ? 'Open it again for' : 'Add more time' },
      ...[
        ['5 minutes', 5 * 60_000],
        ['1 hour', 60 * 60_000],
        ['1 day', 24 * 60 * 60_000],
      ].map(([label, ms]) => ({
        label: `+ ${label}`,
        onSelect: () => void setEnd(Math.max(poll.endsAt ?? 0, Date.now()) + (ms as number)),
      })),
    ]);
  const faces = (voters: string[] | undefined) => {
    if (!voters?.length) return null;
    const shown = voters.slice(0, 3);
    return (
      <span className="poll-voter-faces" title={voters.map(nameOf).join(', ')}>
        {shown.map((id) => {
          const user = users.find((entry) => entry.id === id);
          return user ? (
            <Avatar key={id} user={user} size="small" />
          ) : (
            <span key={id} className="avatar avatar-small" />
          );
        })}
        {voters.length > 3 && <small>+{voters.length - 3}</small>}
      </span>
    );
  };
  return (
    <section className="poll-card" aria-label={`Poll: ${poll.title}`} data-ended={ended}>
      <header className="poll-card-head">
        <span className="poll-card-icon" aria-hidden="true">
          <BarChart3 size={16} />
        </span>
        <strong>{poll.title}</strong>
      </header>
      <ol className="poll-card-choices">
        {poll.choices.map((choice, index) => {
          const { count, mine } = counts[index];
          const share = total ? Math.round((count / total) * 100) : 0;
          const winner = ended && count > 0 && count === Math.max(...counts.map((entry) => entry.count));
          return (
            <li key={index}>
              <button
                type="button"
                className="poll-card-choice"
                data-mine={mine}
                data-winner={winner}
                disabled={!canVote || ended}
                aria-pressed={mine}
                onClick={() => void vote(index)}
              >
                <span className="poll-card-bar" style={{ width: showResults ? `${share}%` : '0%' }} />
                <span className="poll-card-check" aria-hidden="true">
                  {mine && <Check size={13} strokeWidth={3} />}
                </span>
                <span className="poll-card-label">{choice}</span>
                {showResults && !poll.anonymous && faces(counts[index].voters)}
                {showResults && (
                  <span className="poll-card-count">
                    {count} · {share}%
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      {mismatch && <p className="sidebar-hint">{t('This poll’s details don’t match, so voting is off.')}</p>}
      <footer className="poll-card-foot">
        <span>
          {total === 1 ? '1 vote' : `${total} votes`}
          {poll.multiple ? ' · more than one answer allowed' : ''}
          {poll.anonymous ? ' · anonymous' : ''}
          {ended
            ? ' · poll ended'
            : poll.endsAt
              ? ` · closes in ${timeLeft(poll.endsAt - now)}`
              : !voted && canVote
                ? ' · vote to see results'
                : ''}
        </span>
        {!ended && poll.endsAt && <Clock3 size={12} aria-hidden="true" />}
        {votersKnown && showResults && total > 0 && (
          <button type="button" className="poll-card-voters" onClick={() => setVotesOpen(true)}>
            <Users size={13} /> See votes
          </button>
        )}
        {owner && !ended && (
          <button type="button" className="poll-card-voters" disabled={changing} onClick={endNow}>
            <Square size={12} /> End now
          </button>
        )}
        {owner && (poll.endsAt || ended) && (
          <button
            type="button"
            className="poll-card-voters"
            disabled={changing}
            onClick={(event) => extend(event.currentTarget)}
          >
            <Clock3 size={12} /> {ended ? 'Reopen' : 'Extend'} <ChevronDown size={12} />
          </button>
        )}
      </footer>
      <Modal
        open={votesOpen}
        onOpenChange={setVotesOpen}
        title={`Votes · ${poll.title}`}
        className="poll-votes-dialog"
      >
        <div className="poll-votes">
          {poll.choices.map((choice, index) => (
            <section key={index}>
              <h4>
                {choice} <small>{counts[index].count}</small>
              </h4>
              {(counts[index].voters ?? []).length ? (
                <ul>
                  {(counts[index].voters ?? []).map((id) => {
                    const user = users.find((entry) => entry.id === id);
                    return (
                      <li key={id}>
                        {user && <Avatar user={user} size="small" />}
                        {nameOf(id)}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="sidebar-hint">No votes</p>
              )}
            </section>
          ))}
        </div>
      </Modal>
    </section>
  );
}
