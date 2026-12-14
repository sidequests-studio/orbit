// Feedback 3: the coloured dot next to your own messages in DMs and group chats.
// grey = sending / not delivered yet, red = failed, yellow = delivered, green = read,
// blue = everyone in the group read it. Hover explains it; click shows who saw it.
import type { MouseEvent } from 'react';
import type { MessageDelivery, MessageReceipts, User } from '../shared/types';
import { ApiError, api } from './api';
import { openMenuAt, openProfile, type MenuItem } from './overlays';
import { Avatar } from './ui/Avatar';

export type ReceiptState = 'sending' | 'failed' | 'sent' | 'delivered' | 'read' | 'all-read';

export function receiptState(delivery: MessageDelivery): ReceiptState {
  if (delivery.readCount > 0)
    return delivery.recipientCount > 1 && delivery.readCount >= delivery.recipientCount ? 'all-read' : 'read';
  return delivery.deliveredCount > 0 ? 'delivered' : 'sent';
}

export function receiptLabel(state: ReceiptState, delivery?: MessageDelivery) {
  const group = (delivery?.recipientCount ?? 1) > 1;
  switch (state) {
    case 'sending':
      return 'Sending…';
    case 'failed':
      return 'Failed to send';
    case 'sent':
      return 'Sent — not delivered yet';
    case 'delivered':
      return delivery?.readHidden
        ? "Delivered. You turned read receipts off, so you can't see who read it either."
        : group
          ? `Delivered to ${delivery?.deliveredCount} of ${delivery?.recipientCount} — not read yet`
          : 'Delivered — not read yet';
    case 'read':
      return group ? `Read by ${delivery?.readCount} of ${delivery?.recipientCount}` : 'Read';
    case 'all-read':
      return 'Read by everyone';
  }
}

const time = (at: number) =>
  new Date(at).toLocaleString([], { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });

export function ReceiptDot({
  state,
  delivery,
  messageId,
  users,
}: {
  state: ReceiptState;
  delivery?: MessageDelivery;
  /** Set for messages the server has; the dot can then show who saw it. */
  messageId?: string;
  users?: User[];
}) {
  const showCount = state === 'read' && (delivery?.recipientCount ?? 1) > 1;
  const label = receiptLabel(state, delivery);
  async function details(event: MouseEvent<HTMLButtonElement>) {
    if (!messageId) return;
    const anchor = event.currentTarget;
    let answer: MessageReceipts;
    try {
      answer = await api<MessageReceipts>(`/messages/${messageId}/receipts`);
    } catch (error) {
      const text =
        error instanceof ApiError && (error.status === 404 || error.status === 405)
          ? "Seeing who read a message needs your online server's latest update."
          : error instanceof Error
            ? error.message
            : 'Could not load who saw this message.';
      window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
      return;
    }
    const person = (id: string) => users?.find((user) => user.id === id);
    const row = (id: string, note: string): MenuItem | false => {
      const user = person(id);
      return (
        !!user && {
          label: user.displayName,
          hint: note,
          icon: <Avatar user={user} size="small" />,
          onSelect: () => openProfile(user),
        }
      );
    };
    const read = answer.receipts.filter((entry) => entry.readAt);
    const delivered = answer.receipts.filter((entry) => !entry.readAt && entry.deliveredAt);
    const waiting = answer.receipts.filter((entry) => !entry.readAt && !entry.deliveredAt);
    const items: (MenuItem | false)[] = [
      answer.readHidden && {
        type: 'label',
        label: 'Your read receipts are off',
      },
      !!read.length && { type: 'label', label: `Read by ${read.length}` },
      ...read.map((entry) => row(entry.userId, time(entry.readAt!))),
      !!delivered.length && { type: 'label', label: 'Delivered, not read' },
      ...delivered.map((entry) => row(entry.userId, time(entry.deliveredAt!))),
      !!waiting.length && { type: 'label', label: 'Not delivered yet' },
      ...waiting.map((entry) => row(entry.userId, 'waiting')),
    ];
    openMenuAt(anchor, items);
  }
  return (
    <button
      type="button"
      className="receipt-dot"
      data-state={state}
      title={label}
      aria-label={label}
      onClick={(event) => void details(event)}
      disabled={!messageId}
    >
      <span className="receipt-dot-mark" aria-hidden="true" />
      {showCount && (
        <small>
          {delivery!.readCount}/{delivery!.recipientCount}
        </small>
      )}
    </button>
  );
}
