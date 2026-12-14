// 0.53 (#8): adding friends to a group, and the owner's group settings (who may add people, who may
// change the name and picture).
import { useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import type { Conversation, User } from '../shared/types';
import { patch, post } from './api';
import { Avatar } from './ui/Avatar';
import { arrowFocus } from './ui/arrowFocus';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';

const GROUP_LIMIT = 10;

export function AddPeopleDialog({
  conversation,
  friends,
  onClose,
  onDone,
  notify,
}: {
  conversation: Conversation | null;
  /** Your friends (only friends can be added to a group). */
  friends: User[];
  onClose: () => void;
  onDone: () => void;
  notify: (text: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const memberIds = useMemo(
    () => new Set(conversation?.members.map((member) => member.id) ?? []),
    [conversation],
  );
  const room = GROUP_LIMIT - memberIds.size;
  const candidates = friends
    .filter((friend) => !memberIds.has(friend.id))
    .filter((friend) => {
      const text = query.trim().toLowerCase();
      return (
        !text ||
        friend.displayName.toLowerCase().includes(text) ||
        friend.username.toLowerCase().includes(text)
      );
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const close = () => {
    setQuery('');
    setChosen(new Set());
    setError('');
    onClose();
  };
  const toggle = (id: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < room) next.add(id);
      return next;
    });
  async function add() {
    if (!conversation || !chosen.size || busy) return;
    setBusy(true);
    setError('');
    try {
      await post(`/conversations/${conversation.id}/members`, { userIds: [...chosen] });
      notify(chosen.size === 1 ? 'Added to the group' : `${chosen.size} people added to the group`);
      setChosen(new Set());
      setQuery('');
      onDone();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not add them.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={!!conversation}
      onOpenChange={(open) => !open && close()}
      title="Add people"
      className="group-people-dialog"
    >
      <div className="modal-form">
        <p className="settings-help">
          Only your friends can be added.{' '}
          {room > 0 ? `Room for ${room} more (10 people per group).` : 'This group is full.'}
        </p>
        <label className="group-people-search">
          <Search size={15} aria-hidden="true" />
          <input
            autoFocus
            placeholder="Search your friends"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <ul
          className="group-people-list"
          role="listbox"
          aria-multiselectable="true"
          aria-label="Friends"
          onKeyDown={arrowFocus}
        >
          {candidates.map((friend) => {
            const selected = chosen.has(friend.id);
            return (
              <li key={friend.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={selected ? 'selected' : undefined}
                  disabled={!selected && chosen.size >= room}
                  onClick={() => toggle(friend.id)}
                >
                  <Avatar user={friend} size="small" />
                  <span className="group-people-name">
                    <strong>{friend.displayName}</strong>
                    <small>@{friend.username}</small>
                  </span>
                  <span className="group-people-check" aria-hidden="true">
                    {selected && <Check size={14} strokeWidth={3} />}
                  </span>
                </button>
              </li>
            );
          })}
          {!candidates.length && (
            <li className="group-people-empty">
              {friends.length ? 'No friends left to add.' : 'Add friends first (Friends → Add friend).'}
            </li>
          )}
        </ul>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="button" className="secondary-button" onClick={close}>
            Cancel
          </Button>
          <Button
            type="button"
            className="primary-button"
            disabled={!chosen.size || busy}
            onClick={() => void add()}
          >
            {busy ? 'Adding…' : chosen.size > 1 ? `Add ${chosen.size} people` : 'Add'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function GroupSettingsDialog({
  conversation,
  onClose,
  onDone,
  notify,
}: {
  conversation: Conversation | null;
  onClose: () => void;
  onDone: () => void;
  notify: (text: string) => void;
}) {
  const [membersCanAdd, setMembersCanAdd] = useState(conversation?.membersCanAdd !== false);
  const [membersCanEdit, setMembersCanEdit] = useState(conversation?.membersCanEdit !== false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed =
    membersCanAdd !== (conversation?.membersCanAdd !== false) ||
    membersCanEdit !== (conversation?.membersCanEdit !== false);
  async function save() {
    if (!conversation || busy) return;
    setBusy(true);
    setError('');
    try {
      await patch(`/conversations/${conversation.id}`, { membersCanAdd, membersCanEdit });
      notify('Group settings saved');
      onDone();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not save the settings.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={!!conversation} onOpenChange={(open) => !open && onClose()} title="Group settings">
      <div className="modal-form">
        <p className="settings-help">You own this group. Choose what the other members may do.</p>
        <label className="check-row">
          <input
            type="checkbox"
            checked={membersCanAdd}
            onChange={(event) => setMembersCanAdd(event.target.checked)}
          />{' '}
          Members can add people
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={membersCanEdit}
            onChange={(event) => setMembersCanEdit(event.target.checked)}
          />{' '}
          Members can change the group name and picture
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="button" className="secondary-button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="primary-button"
            disabled={!changed || busy}
            onClick={() => void save()}
          >
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
