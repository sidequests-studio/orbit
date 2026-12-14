// 0.81 (release): Message requests — direct chats from people who aren't your friends, kept out of the chat list (no
// badge, sound or notification) until you accept one or reply. Opening one to read it doesn't accept it.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { MailQuestion } from 'lucide-react';
import type { Bootstrap, Conversation, User } from '../shared/types';
import { post } from './api';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';
import { setUserBlocked } from './workspace/shared';
import './messages081.css';

export function MessageRequests({
  data,
  onOpen,
  onChange,
  notify,
}: {
  data: Bootstrap;
  onOpen: (conversation: Conversation) => void;
  onChange: () => Promise<void>;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const requests = data.conversations
    .filter((conversation) => conversation.request)
    .sort((first, second) => (second.lastMessageAt ?? 0) - (first.lastMessageAt ?? 0));
  if (!requests.length) return null;
  const answer = async (conversation: Conversation, how: 'accept' | 'decline', person: User) => {
    setBusy(conversation.id);
    try {
      await post(`/message-requests/${conversation.id}/${how}`, {});
      notify(how === 'accept' ? `${person.displayName} is in your direct messages now` : 'Request declined');
      await onChange();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not answer the request');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="nav-row-wrap">
        <Button className="nav-row message-requests-row" onClick={() => setOpen(true)}>
          <MailQuestion size={18} />
          <span className="nav-label">Message requests ({requests.length})</span>
        </Button>
      </div>
      <Modal open={open} onOpenChange={setOpen} title="Message requests" className="message-requests-dialog">
        <p className="settings-help">
          Direct messages from people who aren&apos;t your friends. Reading one doesn&apos;t accept it;
          replying does.
        </p>
        <ul className="message-requests-list">
          {requests.map((conversation) => {
            const person = conversation.members.find((member) => member.id !== data.me.id);
            if (!person) return null;
            return (
              <li key={conversation.id}>
                <button
                  type="button"
                  className="message-request-open"
                  aria-label={`Read the messages from ${person.displayName}`}
                  onClick={() => {
                    setOpen(false);
                    onOpen(conversation);
                  }}
                >
                  <Avatar user={person} size="small" />
                  <span>
                    <strong>{person.displayName}</strong>
                    <small>
                      {new Date(conversation.lastMessageAt ?? 0).toLocaleString([], {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </small>
                  </span>
                </button>
                <div className="message-request-actions">
                  <Button
                    className="primary-button"
                    disabled={busy === conversation.id}
                    onClick={() => void answer(conversation, 'accept', person)}
                  >
                    Accept
                  </Button>
                  <Button
                    className="secondary-button"
                    disabled={busy === conversation.id}
                    onClick={() => void answer(conversation, 'decline', person)}
                  >
                    Decline
                  </Button>
                  <Button
                    className="danger-button"
                    disabled={busy === conversation.id}
                    onClick={() =>
                      void setUserBlocked(
                        queryClient,
                        person.id,
                        true,
                        notify,
                        `${person.displayName} is blocked`,
                        () => void onChange(),
                      )
                    }
                  >
                    Block
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </Modal>
    </>
  );
}

/** Shown on top of an opened request chat: answer it without going back to the list. */
export function MessageRequestBar({
  conversation,
  meId,
  notify,
}: {
  conversation: Conversation;
  meId: string;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const person = conversation.members.find((member) => member.id !== meId);
  if (!person) return null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
  const answer = async (how: 'accept' | 'decline') => {
    setBusy(true);
    try {
      await post(`/message-requests/${conversation.id}/${how}`, {});
      notify(how === 'accept' ? `${person.displayName} is in your direct messages now` : 'Request declined');
      await refresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not answer the request');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="message-request-bar" role="region" aria-label="Message request">
      <MailQuestion size={18} aria-hidden="true" />
      <p>
        <strong>{person.displayName}</strong> isn&apos;t your friend yet, so this is a message request. They
        won&apos;t see that you&apos;ve read it. Replying accepts it.
      </p>
      <div className="message-request-actions">
        <Button className="primary-button" disabled={busy} onClick={() => void answer('accept')}>
          Accept
        </Button>
        <Button className="secondary-button" disabled={busy} onClick={() => void answer('decline')}>
          Decline
        </Button>
        <Button
          className="danger-button"
          disabled={busy}
          onClick={() =>
            void setUserBlocked(
              queryClient,
              person.id,
              true,
              notify,
              `${person.displayName} is blocked`,
              () => void refresh(),
            )
          }
        >
          Block
        </Button>
      </div>
    </div>
  );
}
