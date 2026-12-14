import { expect, test } from 'vitest';
import { receiptState } from './ReceiptDot';
import { badgeOf } from './UnreadBadge';
import { toggledReactions } from './optimistic';

test('receipt dot colours follow delivery', () => {
  const delivery = (recipientCount: number, deliveredCount: number, readCount: number) => ({
    state: 'sent' as const,
    recipientCount,
    deliveredCount,
    readCount,
  });
  expect(receiptState(delivery(1, 0, 0))).toBe('sent');
  expect(receiptState(delivery(1, 1, 0))).toBe('delivered');
  expect(receiptState(delivery(1, 1, 1))).toBe('read');
  expect(receiptState(delivery(4, 3, 2))).toBe('read');
  expect(receiptState(delivery(4, 4, 4))).toBe('all-read');
});

test('groups and servers show a dot unless something is for you', () => {
  expect(badgeOf(5, undefined)).toEqual({ count: 5 });
  expect(badgeOf(5, 0)).toEqual({ dot: true });
  expect(badgeOf(5, 2)).toEqual({ count: 2 });
  expect(badgeOf(5, 0, true)).toEqual({ count: 5 });
  expect(badgeOf(0, 0)).toBeNull();
});

test('reactions toggle on the spot', () => {
  expect(toggledReactions([], '👍', 'me')).toEqual([{ emoji: '👍', count: 1, mine: true, userIds: ['me'] }]);
  expect(toggledReactions([{ emoji: '👍', count: 1, mine: true, userIds: ['me'] }], '👍', 'me')).toEqual([]);
  expect(toggledReactions([{ emoji: '👍', count: 2, mine: false, userIds: ['a', 'b'] }], '👍', 'me')).toEqual(
    [{ emoji: '👍', count: 3, mine: true, userIds: ['a', 'b', 'me'] }],
  );
});
