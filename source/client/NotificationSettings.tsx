// Settings → Notifications: which sound plays for messages, your own sound file, the volume,
// and the ringtone for incoming calls. Saved on this device per account (notificationSounds.ts).
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { FriendList, User } from '../shared/types';
import { api } from './api';
import { Play, Upload, X } from 'lucide-react';
import {
  MAX_CUSTOM_SOUND_BYTES,
  MAX_NOTIFICATION_VOLUME,
  NOTIFICATION_SOUNDS,
  playNotificationSound,
  RINGTONES,
  saveNotificationSounds,
  startRingtone,
  useNotificationSounds,
  type NotificationSoundId,
  type NotificationSoundPreferences,
  type RingtoneId,
} from './notificationSounds';
import { useMediaPreferences } from './mediaPreferences';
import { useSettingsSection } from './settingsDraft';
import { Button } from './ui/button';
import { Select } from './pickers';

export function NotificationSettings({
  userId,
  notify,
  users = [],
}: {
  userId: string;
  notify: (text: string) => void;
  /** 0.57 (#19): people you know, for sounds per friend. */
  users?: User[];
}) {
  const saved = useNotificationSounds(userId);
  // 0.53 (#49): changes wait for Settings' "Save changes".
  const [draft, setDraft] = useState<NotificationSoundPreferences | null>(null);
  const prefs = draft ?? saved;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved);
  const { drafting } = useSettingsSection('notification-sounds', {
    dirty,
    save: () => {
      if (!draft) return;
      saveNotificationSounds(userId, draft);
      setDraft(null);
    },
    discard: () => setDraft(null),
  });
  const speakerId = useMediaPreferences(userId).speakerId;
  const fileInput = useRef<HTMLInputElement>(null);
  // 0.57 (#19): which friend the next chosen sound file is for.
  const friendFile = useRef<HTMLInputElement>(null);
  const friendFor = useRef('');
  const friendsQuery = useQuery({
    queryKey: ['friends'],
    queryFn: () => api<FriendList>('/friends'),
    retry: false,
  });
  const friendIds = new Set(friendsQuery.data?.friends.map((entry) => entry.userId) ?? []);
  const friends = users.filter((user) => friendIds.has(user.id));
  const friendSounds = prefs.friendSounds ?? {};
  const nameOf = (id: string) => users.find((user) => user.id === id)?.displayName ?? 'Friend';
  const setFriendSound = (id: string, sound: (typeof friendSounds)[string] | null) => {
    const next = { ...friendSounds };
    if (sound) next[id] = sound;
    else delete next[id];
    save({ ...prefs, friendSounds: next });
  };
  const stopRing = useRef<(() => void) | null>(null);
  const [ringing, setRinging] = useState(false);
  const save = (next: NotificationSoundPreferences) => {
    if (drafting) return setDraft(next);
    try {
      saveNotificationSounds(userId, next);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save sound settings.');
    }
  };
  const pickFile = (file: File | undefined, friendId = '') => {
    if (!file) return;
    if (!file.type.startsWith('audio/')) {
      notify('Choose an audio file (MP3, WAV, OGG…).');
      return;
    }
    if (file.size > MAX_CUSTOM_SOUND_BYTES) {
      notify('That sound is too big. Pick one under 1 MB (a few seconds long).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      if (friendId) {
        setFriendSound(friendId, {
          sound: 'custom',
          customSound: reader.result,
          customName: file.name.slice(0, 80),
        });
        notify(
          drafting
            ? 'Sound chosen.'
            : `${nameOf(friendId)} has their own sound now.`,
        );
        return;
      }
      save({ ...prefs, sound: 'custom', customSound: reader.result, customName: file.name.slice(0, 80) });
      notify(drafting ? 'Sound chosen.' : 'Your notification sound is set.');
    };
    reader.onerror = () => notify('Could not read that file.');
    reader.readAsDataURL(file);
  };
  const testRing = () => {
    if (stopRing.current) {
      stopRing.current();
      stopRing.current = null;
      setRinging(false);
      return;
    }
    const stop = startRingtone(userId, speakerId, 6000, undefined, prefs);
    stopRing.current = stop;
    setRinging(true);
    window.setTimeout(() => {
      if (stopRing.current !== stop) return;
      stopRing.current = null;
      setRinging(false);
    }, 6000);
  };
  return (
    <div className="notification-sound-settings">
      <h3>Notification sounds</h3>
      <p className="settings-help">
        Plays for direct messages, mentions and @everyone — not for the chat you're looking at, not in Do not
        disturb, and not for muted chats.
      </p>
      <div className="sound-row">
        <label className="field">
          <span>MESSAGE SOUND</span>
          <Select
            value={prefs.sound}
            onChange={(event) => {
              const sound = event.target.value as NotificationSoundId;
              if (sound === 'custom' && !prefs.customSound) fileInput.current?.click();
              else save({ ...prefs, sound });
            }}
          >
            {NOTIFICATION_SOUNDS.map((sound) => (
              <option key={sound.id} value={sound.id}>
                {sound.id === 'custom' && prefs.customName ? `Your own: ${prefs.customName}` : sound.label}
              </option>
            ))}
          </Select>
        </label>
        <Button
          type="button"
          className="secondary-button"
          disabled={prefs.sound === 'none'}
          onClick={() => playNotificationSound(userId, speakerId, undefined, prefs)}
        >
          <Play size={15} /> Test
        </Button>
      </div>
      <div className="sound-row">
        <input
          ref={fileInput}
          type="file"
          accept="audio/*"
          hidden
          onChange={(event) => {
            pickFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
        <Button type="button" className="secondary-button" onClick={() => fileInput.current?.click()}>
          <Upload size={15} /> {prefs.customSound ? 'Change your own sound' : 'Use your own sound…'}
        </Button>
        {prefs.customSound && (
          <Button
            type="button"
            className="secondary-button"
            onClick={() =>
              save({
                ...prefs,
                customSound: null,
                customName: '',
                sound: prefs.sound === 'custom' ? 'chime' : prefs.sound,
              })
            }
          >
            <X size={15} /> Remove it
          </Button>
        )}
      </div>
      <label className="field">
        <span>VOLUME · {prefs.volume}%</span>
        <input
          type="range"
          min={0}
          max={MAX_NOTIFICATION_VOLUME}
          step={5}
          value={prefs.volume}
          onChange={(event) => save({ ...prefs, volume: Number(event.target.value) })}
        />
      </label>
      {friends.length > 0 && (
        <section className="friend-sounds" aria-label="Sounds for friends">
          <h3>Sounds for friends</h3>
          <p className="settings-help">Give a friend their own sound for their direct messages.</p>
          <input
            ref={friendFile}
            type="file"
            accept="audio/*"
            hidden
            onChange={(event) => {
              pickFile(event.target.files?.[0], friendFor.current);
              event.target.value = '';
            }}
          />
          {Object.entries(friendSounds).map(([id, choice]) => (
            <div className="sound-row" key={id}>
              <label className="field">
                <span>{nameOf(id).toUpperCase()}</span>
                <Select
                  value={choice.sound}
                  onChange={(event) => {
                    const sound = event.target.value as NotificationSoundId;
                    if (sound === 'custom') {
                      friendFor.current = id;
                      friendFile.current?.click();
                    } else setFriendSound(id, { sound, customSound: null, customName: '' });
                  }}
                >
                  {NOTIFICATION_SOUNDS.map((sound) => (
                    <option key={sound.id} value={sound.id}>
                      {sound.id === 'custom' && choice.customName
                        ? `Their own: ${choice.customName}`
                        : sound.id === 'custom'
                          ? 'A sound file…'
                          : sound.label}
                    </option>
                  ))}
                </Select>
              </label>
              <Button
                type="button"
                className="secondary-button"
                disabled={choice.sound === 'none'}
                onClick={() => playNotificationSound(userId, speakerId, undefined, prefs, id)}
              >
                <Play size={15} /> Test
              </Button>
              <Button type="button" className="secondary-button" onClick={() => setFriendSound(id, null)}>
                <X size={15} /> Remove
              </Button>
            </div>
          ))}
          <label className="field">
            <span>ADD A FRIEND</span>
            <Select
              value=""
              onChange={(event) => {
                if (event.target.value)
                  setFriendSound(event.target.value, { sound: 'bell', customSound: null, customName: '' });
              }}
            >
              <option value="">Choose a friend…</option>
              {friends
                .filter((friend) => !friendSounds[friend.id])
                .map((friend) => (
                  <option key={friend.id} value={friend.id}>
                    {friend.displayName}
                  </option>
                ))}
            </Select>
          </label>
        </section>
      )}
      <div className="sound-row">
        <label className="field">
          <span>RINGTONE FOR CALLS</span>
          <Select
            value={prefs.ringtone}
            onChange={(event) => save({ ...prefs, ringtone: event.target.value as RingtoneId })}
          >
            {RINGTONES.map((ringtone) => (
              <option key={ringtone.id} value={ringtone.id}>
                {ringtone.label}
              </option>
            ))}
          </Select>
        </label>
        <Button
          type="button"
          className="secondary-button"
          disabled={prefs.ringtone === 'none'}
          onClick={testRing}
        >
          <Play size={15} /> {ringing ? 'Stop' : 'Test'}
        </Button>
      </div>
    </div>
  );
}
