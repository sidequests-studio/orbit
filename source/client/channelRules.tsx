// 0.81 (release): channel rules — the one-time warning before an age-restricted (18+) channel, a voice channel's
// "3/5", and Channel settings → Age-restricted and User limit. The host keeps under-18s out; this is the warning.
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { Channel } from '../shared/types';
import { put } from './api';
import { confirmAction } from './overlays';
import { Select } from './pickers';
import { type Selection, useUI } from './store';
import { Button } from './ui/button';
import { FeaturesContext } from './workspace/shared';
import './channelRules.css';

const GATE_KEY = 'orbit:age-gates';
const GATE_TITLE = 'Age-restricted channel';
const GATE_TEXT = 'This channel may have adult content.';
const LIMITS = Array.from({ length: 98 }, (_, index) => index + 2);

const passedIds = (): string[] => {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(GATE_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};
/** Whether this device already said Continue for this channel. */
export const ageGatePassed = (channelId: string) => passedIds().includes(channelId);
export function rememberAgeGate(channelId: string) {
  try {
    localStorage.setItem(
      GATE_KEY,
      JSON.stringify([channelId, ...passedIds().filter((id) => id !== channelId)].slice(0, 500)),
    );
  } catch {
    // Storage full or off: it asks again next time, nothing worse.
  }
}

/** Before joining an age-restricted voice channel: the same warning as a dialog. Resolves whether to go on. */
export async function confirmAgeGate(channel: Pick<Channel, 'id' | 'ageRestricted'> | undefined) {
  if (!channel?.ageRestricted || ageGatePassed(channel.id)) return true;
  const yes = await confirmAction({
    title: GATE_TITLE,
    body: GATE_TEXT,
    confirmLabel: 'Continue',
    cancelLabel: 'Go back',
  });
  if (yes) rememberAgeGate(channel.id);
  return yes;
}

// What was open before an age-restricted channel, for Go back.
let lastOpen: Selection = null;
/** An age-restricted channel shows the warning instead of its messages until this device says Continue. */
export function AgeGate({
  channel,
  children,
}: {
  channel?: Pick<Channel, 'id' | 'ageRestricted'>;
  children: ReactNode;
}) {
  const [passed, setPassed] = useState(() => !channel?.ageRestricted || ageGatePassed(channel.id));
  useEffect(() => {
    if (passed) lastOpen = useUI.getState().selection;
  }, [passed]);
  if (passed || !channel) return children;
  return (
    <section className="age-gate" role="region" aria-label={GATE_TITLE}>
      <ShieldAlert size={42} aria-hidden="true" />
      <h2>{GATE_TITLE}</h2>
      <p>{GATE_TEXT}</p>
      <div className="age-gate-actions">
        <Button className="secondary-button" onClick={() => useUI.getState().select(lastOpen)}>
          Go back
        </Button>
        <Button
          className="primary-button"
          onClick={() => {
            rememberAgeGate(channel.id);
            setPassed(true);
          }}
        >
          Continue
        </Button>
      </div>
    </section>
  );
}

/** "3/5": people in a voice channel with a user limit. */
export function VoiceCount({ count, limit }: { count: number; limit?: number }) {
  if (!limit) return null;
  return (
    <span
      className="voice-count"
      data-full={count >= limit || undefined}
      aria-label={`${count} of ${limit} people`}
    >
      {count}/{limit}
    </span>
  );
}

/** Channel settings → Age-restricted (text and voice) and User limit (voice), on hosts that have them. */
export function ChannelRuleSettings({
  channel,
  onChanged,
  notify,
}: {
  channel: Channel;
  onChanged: () => void;
  notify: (text: string) => void;
}) {
  const features = useContext(FeaturesContext);
  // The dialog's channel is a snapshot, so this follows our own saves.
  const [rules, setRules] = useState({
    ageRestricted: !!channel.ageRestricted,
    userLimit: channel.userLimit ?? null,
  });
  const [busy, setBusy] = useState(false);
  const ages = features.includes('age-restricted');
  const limits = features.includes('voice-limits') && channel.type === 'voice';
  if (!ages && !limits) return null;
  async function save(next: typeof rules) {
    setBusy(true);
    try {
      setRules(await put<typeof rules>(`/channels/${channel.id}/rules`, next));
      onChanged();
      notify('Channel rules saved');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save the channel rules');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="channel-rules" aria-label="Who can be here">
      {ages && (
        <label className="private-channel-choice">
          <input
            type="checkbox"
            checked={rules.ageRestricted}
            disabled={busy}
            onChange={(event) => void save({ ...rules, ageRestricted: event.target.checked })}
          />
          <span>
            Age-restricted (18+)
            <small>
              Members under 18, and anyone who hasn’t given their birth date yet, don’t see it. Everyone else
              is warned once before it opens.
            </small>
          </span>
        </label>
      )}
      {limits && (
        <label className="field">
          <span>USER LIMIT</span>
          <Select
            value={rules.userLimit ?? 0}
            disabled={busy}
            onChange={(event) => void save({ ...rules, userLimit: Number(event.target.value) || null })}
          >
            <option value={0}>No limit</option>
            {LIMITS.map((limit) => (
              <option key={limit} value={limit}>
                {limit} people
              </option>
            ))}
          </Select>
          <small className="settings-help">Owners and admins can still join a full channel.</small>
        </label>
      )}
    </section>
  );
}
