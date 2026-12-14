// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { post } from './api';
import { useEditedChannelMentionRead } from './useEditedChannelMentionRead';

vi.mock('./api', () => ({ post: vi.fn() }));
const postMock = vi.mocked(post);

beforeEach(() => {
  postMock.mockReset();
  postMock.mockResolvedValue(undefined);
  // 0.53: reads only count while the window is the one in use.
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => vi.restoreAllMocks());

describe('edited channel mentions', () => {
  it('acknowledges each new alert while the channel is visible', async () => {
    const onRead = vi.fn();
    const { rerender } = renderHook(
      ({ sequence }) =>
        useEditedChannelMentionRead('channel-1', { id: 'channel-1', sequence }, false, onRead),
      { initialProps: { sequence: 1 } },
    );
    await act(async () => Promise.resolve());
    expect(postMock).toHaveBeenCalledWith('/reads/channel/channel-1', {});
    expect(onRead).toHaveBeenCalledTimes(1);

    rerender({ sequence: 2 });
    await act(async () => Promise.resolve());
    expect(postMock).toHaveBeenCalledTimes(2);
    expect(onRead).toHaveBeenCalledTimes(2);
  });

  it('waits until the channel is visible and retries a failed read when online', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    postMock.mockRejectedValueOnce(new Error('offline'));
    const onRead = vi.fn();
    renderHook(() =>
      useEditedChannelMentionRead('channel-1', { id: 'channel-1', sequence: 1 }, false, onRead),
    );
    expect(postMock).toHaveBeenCalledTimes(0);

    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(onRead).toHaveBeenCalledTimes(0);

    await act(async () => window.dispatchEvent(new Event('online')));
    expect(postMock).toHaveBeenCalledTimes(2);
    expect(onRead).toHaveBeenCalledTimes(1);
  });
});
