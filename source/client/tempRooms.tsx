// 0.62.1 (report 2): making a temporary voice room — its name, and whether it's private (only the people you pick
// see it and can join; the server's owner and admins always can). Its maker can let more people in later.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import type { Server, User } from '../shared/types';
import { api, post } from './api';
import { Button } from './ui/button';
import { Avatar } from './ui/Avatar';
import { Modal } from './ui/Modal';

export type TempRoomRequest = { server: Server; invite?: { roomId: string; roomName: string } };

export function TempRoomDialog({
  request,
  me,
  onClose,
  onCreated,
  notify,
}: {
  request: TempRoomRequest;
  me: User;
  onClose: () => void;
  onCreated: (roomId: string) => void;
  notify: (text: string) => void;
}) {
  const inviting = request.invite;
  const [name, setName] = useState(`${me.displayName}'s room`.slice(0, 40));
  const [isPrivate, setPrivate] = useState(!!inviting);
  const [picked, setPicked] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const members = useQuery({
    queryKey: ['members', request.server.id],
    queryFn: () => api<{ user: User }[]>(`/servers/${request.server.id}/members`),
    enabled: isPrivate,
  });
  const people = (members.data ?? [])
    .map((member) => member.user)
    .filter((user) => user.id !== me.id && user.displayName.toLowerCase().includes(search.trim().toLowerCase()));
  async function submit() {
    setBusy(true);
    try {
      if (inviting) {
        await post(`/temp-rooms/${inviting.roomId}/invite`, { userIds: picked });
        notify('They can join now');
        onClose();
      } else {
        const room = await post<{ id: string }>(`/servers/${request.server.id}/temp-rooms`, {
          name: name.trim(),
          private: isPrivate,
          invite: isPrivate ? picked : [],
        });
        onCreated(room.id);
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not make the room');
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={inviting ? `Let people into ${inviting.roomName}` : 'New temporary room'}
      className="temp-room-dialog"
    >
      {!inviting && (
        <>
          <label className="field">
            <span>Room name</span>
            <input value={name} maxLength={40} autoFocus onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="check-row">
            <input type="checkbox" checked={isPrivate} onChange={(event) => setPrivate(event.target.checked)} />
            <Lock size={14} aria-hidden="true" /> Private: only the people I pick can see and join it
          </label>
        </>
      )}
      {isPrivate && (
        <fieldset className="temp-room-people">
          <legend>{inviting ? 'Who can join' : 'Who can join (you can add more later)'}</legend>
          <input
            type="search"
            placeholder="Find someone"
            aria-label="Find someone in this server"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <ul>
            {people.map((user) => (
              <li key={user.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={picked.includes(user.id)}
                    onChange={(event) =>
                      setPicked((list) =>
                        event.target.checked ? [...list, user.id] : list.filter((id) => id !== user.id),
                      )
                    }
                  />
                  <Avatar user={user} size="small" />
                  {user.displayName}
                </label>
              </li>
            ))}
            {members.isSuccess && !people.length && <li className="settings-help">Nobody else matches.</li>}
          </ul>
        </fieldset>
      )}
      <p className="settings-help">
        {isPrivate
          ? 'The server’s owner and admins can always see it. It goes away a minute after everyone leaves.'
          : 'Everyone in the server can see and join it. It goes away a minute after everyone leaves.'}
      </p>
      <div className="dialog-actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button
          className="primary-button"
          disabled={busy || (inviting ? !picked.length : !name.trim() || !/^[\p{L}\p{N} _'-]+$/u.test(name.trim()))}
          onClick={() => void submit()}
        >
          {inviting ? 'Let them in' : 'Create and join'}
        </Button>
      </div>
    </Modal>
  );
}
