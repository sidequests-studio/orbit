// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../shared/types';
import { post } from './api';
import { useConversationReceipts } from './useConversationReceipts';
import { setAway } from './desktop';

vi.mock('./api', () => ({ post: vi.fn() }));
const postMock = vi.mocked(post);

const originalMessage = {
  id: 'message-1',
  scopeType: 'conversation',
  scopeId: 'conversation-1',
  author: { id: 'sender' },
  editedAt: null,
  mentions: [],
} as unknown as Message;

beforeEach(() => {
  vi.useFakeTimers();
  postMock.mockReset();
  postMock.mockResolvedValue(undefined);
  // 0.53: reads only count while the window is the one in use.
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('conversation read receipts', () => {
  it('reads the same message again when an edit adds a mention after the first read', async () => {
    const { result } = renderHook(() => useConversationReceipts('conversation-1', 'reader'));
    act(() => result.current.markRead(originalMessage));
    await act(async () => vi.runAllTimersAsync());
    expect(postMock).toHaveBeenCalledWith('/reads/conversation/conversation-1', {
      messageIds: ['message-1'],
    });

    act(() => result.current.markRead(originalMessage));
    await act(async () => vi.runAllTimersAsync());
    expect(postMock).toHaveBeenCalledTimes(1);

    const editedMessage = {
      ...originalMessage,
      editedAt: 1_000,
      mentions: [{ kind: 'user', id: 'reader', label: 'reader', start: 3, end: 10 }],
    } as Message;
    act(() => result.current.markRead(editedMessage));
    await act(async () => vi.runAllTimersAsync());
    expect(postMock).toHaveBeenCalledTimes(2);
    expect(postMock).toHaveBeenLastCalledWith('/reads/conversation/conversation-1', {
      messageIds: ['message-1'],
    });

    act(() => result.current.markRead(editedMessage));
    await act(async () => vi.runAllTimersAsync());
    expect(postMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the edited version queued if an older read is still in flight', async () => {
    let finishFirstRead: (() => void) | undefined;
    postMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirstRead = () => resolve(undefined);
        }),
    );
    const { result } = renderHook(() => useConversationReceipts('conversation-1', 'reader'));
    act(() => result.current.markRead(originalMessage));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(postMock).toHaveBeenCalledTimes(1);

    act(() => result.current.markRead({ ...originalMessage, editedAt: 1_000 }));
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(postMock).toHaveBeenCalledTimes(2);

    await act(async () => finishFirstRead?.());
  });

  // 0.53 (#33, #27): tabbed out to another app, or away from the PC, nothing counts as read.
  it('does not mark messages read while you are tabbed out or away', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const { result } = renderHook(() => useConversationReceipts('conversation-1', 'reader'));
    act(() => result.current.markRead(originalMessage));
    await act(async () => vi.runAllTimersAsync());
    expect(postMock).not.toHaveBeenCalled();

    focus.mockReturnValue(true);
    setAway(true);
    act(() => result.current.markRead(originalMessage));
    await act(async () => vi.runAllTimersAsync());
    expect(postMock).not.toHaveBeenCalled();

    setAway(false);
    act(() => result.current.markRead(originalMessage));
    await act(async () => vi.runAllTimersAsync());
    expect(postMock).toHaveBeenCalledTimes(1);
  });
});
