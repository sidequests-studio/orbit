// 0.81 (release): scheduled server events — "Events" at the top of a server's channel list, the list and an event's
// own view, the editor, and the bell note when an event you're interested in starts or is cancelled.
import { useContext, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarDays, MapPin, Star, Volume2 } from 'lucide-react';
import { create } from 'zustand';
import { EVENT_LIMITS, eventState, type ServerEvent, type ServerEventAlert } from '../shared/serverEvents';
import type { Bootstrap, Server, User } from '../shared/types';
import { api, post, put, remove } from './api';
import { addBellNote } from './bellNotes';
import { desktopNotification, requestAttention } from './desktop';
import { useLiveSocket } from './liveSocket';
import { readMediaPreferences } from './mediaPreferences';
import { playNotificationSound } from './notificationSounds';
import { confirmAction } from './overlays';
import { DateInput, Select, TimeInput } from './pickers';
import { useUI } from './store';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';
import { FeaturesContext } from './workspace/shared';
import './serverEvents.css';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const failed = (error: unknown, fallback: string) =>
  notify(error instanceof Error ? error.message : fallback);
const pad = (value: number) => String(value).padStart(2, '0');

/** Which server's events are open (and which event): from the channel list, or a bell note. */
export const useEventsOpen = create<{ serverId: string | null; eventId: string | null }>(() => ({
  serverId: null,
  eventId: null,
}));
export const openEvents = (serverId: string, eventId: string | null = null) =>
  useEventsOpen.setState({ serverId, eventId });
const closeEvents = () => useEventsOpen.setState({ serverId: null, eventId: null });

export function useServerEvents(serverId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const socket = useLiveSocket();
  useEffect(() => {
    if (!socket || !enabled) return;
    const changed = (payload: { serverId?: string } | undefined) => {
      if (payload?.serverId === serverId)
        void queryClient.invalidateQueries({ queryKey: ['server-events', serverId] });
    };
    socket.on('server-events:changed', changed);
    return () => {
      socket.off('server-events:changed', changed);
    };
  }, [socket, enabled, serverId, queryClient]);
  return useQuery({
    queryKey: ['server-events', serverId],
    queryFn: () => api<ServerEvent[]>(`/servers/${serverId}/events`),
    enabled,
  });
}

/** "Happening now" and "Past" follow the clock without a reload. */
function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const WHEN = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
/** In the reader's own time: "Sat 12 Dec, 20:00 – 22:00". */
export function whenText(event: Pick<ServerEvent, 'startsAt' | 'endsAt'>) {
  if (event.endsAt === null) return WHEN.format(event.startsAt);
  const sameDay = new Date(event.startsAt).toDateString() === new Date(event.endsAt).toDateString();
  return `${WHEN.format(event.startsAt)} – ${(sameDay ? CLOCK : WHEN).format(event.endsAt)}`;
}
function Where({ event, server }: { event: ServerEvent; server: Server }) {
  if (event.place)
    return (
      <span className="event-where">
        <MapPin size={14} aria-hidden="true" /> {event.place}
      </span>
    );
  const channel = server.channels.find((entry) => entry.id === event.channelId);
  return (
    <span className="event-where">
      <Volume2 size={14} aria-hidden="true" />{' '}
      {event.channelId ? (channel?.name ?? 'A voice channel') : 'No place set'}
    </span>
  );
}

/** The "Events" entry at the top of a server's channel list, with how many are coming up. */
export function ServerEventsEntry({ server }: { server: Server }) {
  const on = useContext(FeaturesContext).includes('server-events');
  const events = useServerEvents(server.id, on);
  const open = useEventsOpen((state) => state.serverId === server.id);
  const now = useClock();
  if (!on) return null;
  const coming = (events.data ?? []).filter((event) => eventState(event, now) !== 'past').length;
  return (
    <>
      <Button
        className="quick-search events-entry"
        aria-label={coming ? `Events, ${coming} coming up` : 'Events'}
        onClick={() => openEvents(server.id)}
      >
        <CalendarDays size={17} /> Events
        {!!coming && (
          <span className="events-count" aria-hidden="true">
            {coming}
          </span>
        )}
      </Button>
      {open && <ServerEventsDialog server={server} events={events.data ?? null} now={now} />}
    </>
  );
}

type Draft = {
  title: string;
  description: string;
  day: string;
  time: string;
  hasEnd: boolean;
  endDay: string;
  endTime: string;
  where: 'voice' | 'place';
  channelId: string;
  place: string;
};
const dayOf = (at: number) => {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
const timeOf = (at: number) => {
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
/** A day and time on this PC's clock, as a moment (null: not a real one). */
const momentOf = (day: string, time: string) => {
  const [year, month, date] = day.split('-').map(Number);
  const [hours, minutes] = time.split(':').map(Number);
  const at = new Date(year, month - 1, date, hours, minutes).getTime();
  return Number.isFinite(at) ? at : null;
};
function draftOf(event: ServerEvent | null, server: Server): Draft {
  const voice = server.channels.find((channel) => channel.type === 'voice');
  const start = event?.startsAt ?? Math.ceil((Date.now() + 86_400_000) / 3_600_000) * 3_600_000;
  const end = event?.endsAt ?? start + 2 * 3_600_000;
  return {
    title: event?.title ?? '',
    description: event?.description ?? '',
    day: dayOf(start),
    time: timeOf(start),
    hasEnd: !!event?.endsAt,
    endDay: dayOf(end),
    endTime: timeOf(end),
    where: event?.place || !voice ? 'place' : 'voice',
    channelId: event?.channelId ?? voice?.id ?? '',
    place: event?.place ?? '',
  };
}

function ServerEventsDialog({
  server,
  events,
  now,
}: {
  server: Server;
  events: ServerEvent[] | null;
  now: number;
}) {
  const queryClient = useQueryClient();
  const bootstrap = queryClient.getQueryData<Bootstrap>(['bootstrap']);
  const meId = bootstrap?.me.id ?? '';
  const users = bootstrap?.users ?? [];
  const eventId = useEventsOpen((state) => state.eventId);
  const [editing, setEditing] = useState<ServerEvent | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const admin = server.role !== 'member';
  const mayMake = admin || server.roles.some((role) => role.events && role.memberIds.includes(meId));
  // 0.81.1 (security): as the host — a creator changes or cancels only while they can still make events.
  const mayChange = (event: ServerEvent) => admin || (mayMake && event.createdBy === meId);
  const viewing = events?.find((event) => event.id === eventId) ?? null;
  const base = `/servers/${server.id}/events`;
  async function run(action: () => Promise<unknown>, fallback: string, done?: string) {
    setBusy(true);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ['server-events', server.id] });
      if (done) notify(done);
      return true;
    } catch (error) {
      failed(error, fallback);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const toggle = (event: ServerEvent) =>
    void run(
      () => put(`${base}/${event.id}/interest`, { interested: !event.interestedIds.includes(meId) }),
      'Could not save that',
    );
  async function cancel(event: ServerEvent) {
    const ended = eventState(event, Date.now()) === 'past';
    const confirmed = await confirmAction({
      title: ended ? `Remove ${event.title}?` : `Cancel ${event.title}?`,
      body: ended ? undefined : 'Everyone who is interested hears that it’s cancelled.',
      confirmLabel: ended ? 'Remove' : 'Cancel event',
      danger: true,
    });
    if (
      confirmed &&
      (await run(() => remove(`${base}/${event.id}`), 'Could not cancel the event', 'Event cancelled'))
    )
      useEventsOpen.setState({ eventId: null });
  }
  const card = (event: ServerEvent) => (
    <EventCard
      key={event.id}
      event={event}
      server={server}
      now={now}
      meId={meId}
      busy={busy}
      onOpen={() => useEventsOpen.setState({ eventId: event.id })}
      onToggle={() => toggle(event)}
    />
  );
  let body;
  if (editing)
    body = (
      <EventEditor
        server={server}
        event={editing === 'new' ? null : editing}
        busy={busy}
        onCancel={() => setEditing(null)}
        onSave={async (payload) => {
          const saved = await run(
            () => (editing === 'new' ? post(base, payload) : put(`${base}/${editing.id}`, payload)),
            'Could not save the event',
            editing === 'new' ? 'Event added' : 'Event saved',
          );
          if (saved) setEditing(null);
        }}
      />
    );
  else if (viewing)
    body = (
      <EventDetails
        event={viewing}
        server={server}
        users={users}
        now={now}
        meId={meId}
        busy={busy}
        onBack={() => useEventsOpen.setState({ eventId: null })}
        onToggle={() => toggle(viewing)}
        onEdit={
          mayChange(viewing) && eventState(viewing, now) !== 'past' ? () => setEditing(viewing) : undefined
        }
        onCancel={mayChange(viewing) ? () => void cancel(viewing) : undefined}
      />
    );
  else {
    const group = (state: ReturnType<typeof eventState>) =>
      (events ?? []).filter((event) => eventState(event, now) === state);
    const live = group('live');
    const upcoming = group('upcoming');
    const past = group('past');
    body = (
      <div className="events-list">
        {mayMake && (
          <Button className="primary-button" disabled={busy} onClick={() => setEditing('new')}>
            New event
          </Button>
        )}
        {events === null && <p className="settings-help">Loading events…</p>}
        {events?.length === 0 && (
          <p className="settings-help">
            No events planned.{mayMake ? '' : ' Owners and admins (and roles allowed to) plan them.'}
          </p>
        )}
        {!!live.length && (
          <section aria-label="Happening now">
            <h3>Happening now</h3>
            {live.map(card)}
          </section>
        )}
        {!!upcoming.length && (
          <section aria-label="Upcoming">
            <h3>Upcoming</h3>
            {upcoming.map(card)}
          </section>
        )}
        {!!past.length && (
          <section aria-label="Past">
            <h3>Past</h3>
            {past.map(card)}
          </section>
        )}
      </div>
    );
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && closeEvents()}
      title={`Events · ${server.name}`}
      className="events-dialog"
    >
      {body}
    </Modal>
  );
}

function InterestedButton({
  event,
  meId,
  busy,
  onToggle,
}: {
  event: ServerEvent;
  meId: string;
  busy: boolean;
  onToggle: () => void;
}) {
  const mine = event.interestedIds.includes(meId);
  return (
    <Button
      className={mine ? 'event-interest active' : 'event-interest'}
      aria-pressed={mine}
      aria-label={`Interested in ${event.title}`}
      disabled={busy}
      onClick={onToggle}
    >
      <Star size={15} aria-hidden="true" fill={mine ? 'currentColor' : 'none'} /> Interested
    </Button>
  );
}

function EventCard({
  event,
  server,
  now,
  meId,
  busy,
  onOpen,
  onToggle,
}: {
  event: ServerEvent;
  server: Server;
  now: number;
  meId: string;
  busy: boolean;
  onOpen: () => void;
  onToggle: () => void;
}) {
  const state = eventState(event, now);
  const count = event.interestedIds.length;
  return (
    <article className="event-card" data-state={state} aria-label={event.title}>
      <button type="button" className="event-open" onClick={onOpen}>
        <strong>{event.title}</strong>
        {state === 'live' && <span className="event-live">Happening now</span>}
        <span className="event-when">{whenText(event)}</span>
      </button>
      <div className="event-meta">
        <Where event={event} server={server} />
        <span>{count === 1 ? '1 interested' : `${count} interested`}</span>
        {state !== 'past' && <InterestedButton event={event} meId={meId} busy={busy} onToggle={onToggle} />}
      </div>
    </article>
  );
}

function EventDetails({
  event,
  server,
  users,
  now,
  meId,
  busy,
  onBack,
  onToggle,
  onEdit,
  onCancel,
}: {
  event: ServerEvent;
  server: Server;
  users: User[];
  now: number;
  meId: string;
  busy: boolean;
  onBack: () => void;
  onToggle: () => void;
  onEdit?: () => void;
  onCancel?: () => void;
}) {
  const state = eventState(event, now);
  const names = event.interestedIds.map(
    (id) => server.nicknames?.[id] ?? users.find((user) => user.id === id)?.displayName ?? 'Someone',
  );
  const maker = users.find((user) => user.id === event.createdBy);
  return (
    <div className="event-details">
      <Button className="event-back" onClick={onBack}>
        <ArrowLeft size={15} aria-hidden="true" /> All events
      </Button>
      <h3>{event.title}</h3>
      {state === 'live' && <span className="event-live">Happening now</span>}
      {state === 'past' && <span className="event-past">Ended</span>}
      <p className="event-when">{whenText(event)}</p>
      <Where event={event} server={server} />
      {event.description && <p className="event-description">{event.description}</p>}
      {maker && <p className="settings-help">Planned by {maker.displayName}</p>}
      <h4>Interested ({names.length})</h4>
      {names.length ? (
        <ul className="event-people">
          {names.map((name, index) => (
            <li key={event.interestedIds[index]}>{name}</li>
          ))}
        </ul>
      ) : (
        <p className="settings-help">Nobody yet.</p>
      )}
      <div className="settings-actions">
        {state !== 'past' && <InterestedButton event={event} meId={meId} busy={busy} onToggle={onToggle} />}
        {onEdit && (
          <Button disabled={busy} onClick={onEdit}>
            Edit
          </Button>
        )}
        {onCancel && (
          <Button className="danger-button" disabled={busy} onClick={onCancel}>
            {state === 'past' ? 'Remove' : 'Cancel event'}
          </Button>
        )}
      </div>
    </div>
  );
}

type EventPayload = {
  title: string;
  description: string;
  startsAt: number;
  endsAt: number | null;
  channelId: string | null;
  place: string | null;
};
function EventEditor({
  server,
  event,
  busy,
  onCancel,
  onSave,
}: {
  server: Server;
  event: ServerEvent | null;
  busy: boolean;
  onCancel: () => void;
  onSave: (payload: EventPayload) => void;
}) {
  const [initial] = useState(() => draftOf(event, server));
  const [draft, setDraft] = useState(initial);
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const voiceChannels = server.channels.filter((channel) => channel.type === 'voice');
  // A start left as it was keeps its exact moment (an event that already began can still be edited).
  const sameStart = !!event && draft.day === initial.day && draft.time === initial.time;
  const startsAt = sameStart ? event!.startsAt : momentOf(draft.day, draft.time);
  const endsAt = draft.hasEnd ? momentOf(draft.endDay, draft.endTime) : null;
  const problem = !draft.title.trim()
    ? 'Give the event a name.'
    : startsAt === null || (!sameStart && startsAt <= Date.now())
      ? 'Pick a start time in the future.'
      : draft.hasEnd && (endsAt === null || endsAt <= startsAt)
        ? 'The end has to come after the start.'
        : draft.where === 'voice' && !draft.channelId
          ? 'Pick a voice channel.'
          : draft.where === 'place' && !draft.place.trim()
            ? 'Write where it happens.'
            : '';
  return (
    <form
      className="event-editor modal-form"
      aria-label={event ? `Edit ${event.title}` : 'New event'}
      onSubmit={(submitted) => {
        submitted.preventDefault();
        if (problem || startsAt === null) return;
        onSave({
          title: draft.title.trim(),
          description: draft.description.trim(),
          startsAt,
          endsAt,
          channelId: draft.where === 'voice' ? draft.channelId : null,
          place: draft.where === 'place' ? draft.place.trim() : null,
        });
      }}
    >
      <label className="field">
        <span>TITLE</span>
        <input
          value={draft.title}
          maxLength={EVENT_LIMITS.title}
          required
          onChange={(change) => set({ title: change.target.value })}
        />
      </label>
      <label className="field">
        <span>DESCRIPTION</span>
        <textarea
          value={draft.description}
          rows={3}
          maxLength={EVENT_LIMITS.description}
          onChange={(change) => set({ description: change.target.value })}
        />
      </label>
      <div className="countdown-when">
        <label className="field">
          <span>STARTS</span>
          <DateInput value={draft.day} onChange={(change) => set({ day: change.target.value })} />
        </label>
        <label className="field">
          <span>TIME (YOUR CLOCK)</span>
          <TimeInput value={draft.time} onChange={(change) => set({ time: change.target.value })} />
        </label>
      </div>
      <label className="private-channel-choice">
        <input
          type="checkbox"
          checked={draft.hasEnd}
          onChange={(change) => set({ hasEnd: change.target.checked })}
        />
        <span>
          Add an end time
          <small>Without one, it shows “Happening now” for two hours.</small>
        </span>
      </label>
      {draft.hasEnd && (
        <div className="countdown-when">
          <label className="field">
            <span>ENDS</span>
            <DateInput value={draft.endDay} onChange={(change) => set({ endDay: change.target.value })} />
          </label>
          <label className="field">
            <span>TIME</span>
            <TimeInput value={draft.endTime} onChange={(change) => set({ endTime: change.target.value })} />
          </label>
        </div>
      )}
      <fieldset className="event-choices">
        <legend>WHERE</legend>
        <label>
          <input
            type="radio"
            name="event-where"
            checked={draft.where === 'voice'}
            disabled={!voiceChannels.length}
            onChange={() => set({ where: 'voice' })}
          />
          A voice channel
        </label>
        <label>
          <input
            type="radio"
            name="event-where"
            checked={draft.where === 'place'}
            onChange={() => set({ where: 'place' })}
          />
          Somewhere else
        </label>
      </fieldset>
      {draft.where === 'voice' ? (
        <label className="field">
          <span>VOICE CHANNEL</span>
          <Select value={draft.channelId} onChange={(change) => set({ channelId: change.target.value })}>
            {voiceChannels.map((channel) => (
              <option key={channel.id} value={channel.id}>
                {channel.name}
              </option>
            ))}
          </Select>
        </label>
      ) : (
        <label className="field">
          <span>PLACE</span>
          <input
            value={draft.place}
            maxLength={EVENT_LIMITS.place}
            placeholder="A link, a game server or an address"
            onChange={(change) => set({ place: change.target.value })}
          />
        </label>
      )}
      <p className="settings-help">Event details aren’t end-to-end encrypted.</p>
      {problem && <p className="settings-help">{problem}</p>}
      <div className="settings-actions">
        <Button type="button" onClick={onCancel}>
          Back
        </Button>
        <Button type="submit" className="primary-button" disabled={busy || !!problem}>
          {busy ? 'Saving…' : event ? 'Save event' : 'Add event'}
        </Button>
      </div>
    </form>
  );
}

/** A bell note (with your message sound, and a pop-up when Orbit isn't in front) when an event you're interested
 *  in starts or is cancelled. */
export function useServerEventAlerts(meId: string) {
  const socket = useLiveSocket();
  useEffect(() => {
    if (!socket) return;
    const alert = (payload: ServerEventAlert) => {
      const started = payload.kind === 'started';
      const text = `${payload.title} · ${payload.serverName}`;
      addBellNote({
        id: `event:${payload.kind}:${payload.eventId}`,
        kind: 'event',
        title: started ? 'Event starting now' : 'Event cancelled',
        text,
        open: () => {
          useUI.getState().setActiveServer(payload.serverId);
          openEvents(payload.serverId, started ? payload.eventId : null);
        },
      });
      playNotificationSound(meId, readMediaPreferences(meId).speakerId);
      if (!document.hasFocus()) {
        requestAttention();
        desktopNotification(started ? 'Event starting now' : 'Event cancelled', text.slice(0, 200));
      }
    };
    socket.on('server-event:alert', alert);
    return () => {
      socket.off('server-event:alert', alert);
    };
  }, [socket, meId]);
}
