// Day 4: Settings → Privacy. Read receipts for everyone, and the people you hide them from.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Bootstrap } from '../shared/types';
import { api, patch, put } from './api';
import { useSettingsSection } from './settingsDraft';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import './messages081.css';

type RequestMode = NonNullable<Bootstrap['settings']['messageRequests']>;
const REQUEST_MODES: { value: RequestMode; label: string }[] = [
  { value: 'requests', label: 'Send them to Message requests' },
  { value: 'deny', label: "Don't allow" },
  { value: 'allow', label: 'Allow' },
];

export function PrivacySettings({ data, notify }: { data: Bootstrap; notify: (text: string) => void }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const savedEnabled = data.settings.readReceipts !== false;
  // 0.53 (#49): the switch waits for Settings' "Save changes".
  const [draft, setDraft] = useState<boolean | null>(null);
  const enabled = draft ?? savedEnabled;
  // 0.81 (release): who may start direct chats with you (hosts with message requests).
  const requestsOn = !!data.features?.includes('message-requests');
  const savedMode = data.settings.messageRequests ?? 'requests';
  const [modeDraft, setModeDraft] = useState<RequestMode | null>(null);
  const mode = modeDraft ?? savedMode;
  const saveSetting = async <T,>(
    value: T,
    setValue: (value: T | null) => void,
    settings: Partial<Bootstrap['settings']>,
    send: () => Promise<unknown>,
  ) => {
    queryClient.setQueryData<Bootstrap>(
      ['bootstrap'],
      (current) => current && { ...current, settings: { ...current.settings, ...settings } },
    );
    setValue(null);
    try {
      await send();
    } catch (error) {
      setValue(value);
      throw error;
    } finally {
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    }
  };
  const saveMode = (value: RequestMode) =>
    saveSetting(value, setModeDraft, { messageRequests: value }, () =>
      put('/message-requests/rule', { mode: value }),
    );
  const { drafting } = useSettingsSection('privacy', {
    dirty: (draft !== null && draft !== savedEnabled) || (modeDraft !== null && modeDraft !== savedMode),
    // Session-1 fix (#7): the saved value shows at once; a refusal brings the draft back.
    save: async () => {
      if (draft !== null) {
        const value = draft;
        await saveSetting(value, setDraft, { readReceipts: value }, () =>
          patch('/settings', { readReceipts: value }),
        );
      }
      if (modeDraft !== null) await saveMode(modeDraft);
    },
    discard: () => {
      setDraft(null);
      setModeDraft(null);
    },
  });
  const hidden = (data.settings.receiptsHiddenFrom ?? []).flatMap(
    (id) => data.users.find((user) => user.id === id) ?? [],
  );
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
  const toggle = async (next: boolean) => {
    setBusy(true);
    try {
      await patch('/settings', { readReceipts: next });
      await refresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change read receipts');
    } finally {
      setBusy(false);
    }
  };
  const show = async (userId: string) => {
    try {
      await api(`/privacy/read-receipts/${userId}`, {
        method: 'PUT',
        body: JSON.stringify({ hidden: false }),
      });
      await refresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change read receipts');
    }
  };
  return (
    <div className="privacy-settings">
      <h3>Privacy</h3>
      <label className="check-row">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(event) =>
            drafting ? setDraft(event.target.checked) : void toggle(event.target.checked)
          }
        />{' '}
        Let people see when I've read their messages
      </label>
      <p className="settings-help">
        When this is off, people see "Delivered" instead of "Read" on messages they send you. To hide it from
        just one person, right-click them → "Hide my read receipts".
      </p>
      {enabled && hidden.length > 0 && (
        <div className="privacy-hidden">
          <span className="settings-help">Hidden from:</span>
          {hidden.map((user) => (
            <span key={user.id} className="privacy-chip">
              <Avatar user={user} size="small" />
              {user.displayName}
              <Button type="button" className="secondary-button" onClick={() => void show(user.id)}>
                Show again
              </Button>
            </span>
          ))}
        </div>
      )}
      {requestsOn && (
        <fieldset className="privacy-requests">
          <legend>Direct messages from people who aren&apos;t your friends</legend>
          {REQUEST_MODES.map((option) => (
            <label key={option.value} className="check-row">
              <input
                type="radio"
                name="message-requests"
                value={option.value}
                checked={mode === option.value}
                onChange={() =>
                  drafting
                    ? setModeDraft(option.value)
                    : void saveMode(option.value).catch((error: unknown) =>
                        notify(error instanceof Error ? error.message : 'Could not change this setting'),
                      )
                }
              />{' '}
              {option.label}
            </label>
          ))}
          <p className="settings-help">
            Message requests stay out of your chat list, without sounds or notifications, until you accept
            them. With &quot;Don&apos;t allow&quot;, people who aren&apos;t your friends can&apos;t start a
            chat with you.
          </p>
        </fieldset>
      )}
    </div>
  );
}
