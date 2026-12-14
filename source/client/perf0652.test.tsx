// @vitest-environment jsdom
// 0.65.2: voice messages show when they're still fetching and fetch their start early; a message's Markdown is kept
// for when it's shown again, and a kept one still reaches the right mention handler.
import { act } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Attachment } from '../shared/types';
import { SafeMarkdown } from './SafeMarkdown';
import { VoicePlayer } from './VoiceMessages';

afterEach(cleanup);

test('a voice message is fetched when the pointer comes, once, and shows while it waits for the sound', () => {
  const file = { id: 'v1', name: 'voice-message-12s.webm', mime: 'audio/webm', size: 100, url: '/api/attachments/v1' };
  const { container } = render(<VoicePlayer file={file as Attachment} />);
  const player = container.querySelector('.voice-player') as HTMLElement;
  const audio = container.querySelector('audio') as HTMLAudioElement;
  const load = vi.spyOn(audio, 'load').mockImplementation(() => {});
  expect(audio.preload).toBe('none');
  fireEvent.pointerEnter(player);
  expect(audio.preload).toBe('auto');
  expect(load).toHaveBeenCalledTimes(1);
  fireEvent.pointerEnter(player);
  expect(load).toHaveBeenCalledTimes(1);
  fireEvent(audio, new Event('waiting'));
  expect(player.hasAttribute('data-waiting')).toBe(true);
  fireEvent(audio, new Event('playing'));
  expect(player.hasAttribute('data-waiting')).toBe(false);
  fireEvent(audio, new Event('waiting'));
  fireEvent(audio, new Event('pause'));
  expect(player.hasAttribute('data-waiting')).toBe(false);
});

test('Markdown shown again comes out the same and its mentions reach the current handler', () => {
  const body = '**Hi** @bob, see `code`';
  const mentions = [{ kind: 'user' as const, id: 'user-b', start: 7, end: 11, label: '@bob' }];
  const first = vi.fn();
  const one = render(
    <SafeMarkdown mentions={mentions} onMention={first}>
      {body}
    </SafeMarkdown>,
  );
  const html = one.container.innerHTML;
  expect(one.container.querySelector('strong')?.textContent).toBe('Hi');
  one.unmount();
  const second = vi.fn();
  const two = render(
    <SafeMarkdown mentions={mentions} onMention={second}>
      {body}
    </SafeMarkdown>,
  );
  expect(two.container.innerHTML).toBe(html);
  act(() => (two.container.querySelector('.message-mention') as HTMLButtonElement).click());
  expect(second).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-b', start: 7 }));
  expect(first).not.toHaveBeenCalled();
  // The same text with other mentions isn't mixed up with it.
  const three = render(<SafeMarkdown>{body}</SafeMarkdown>);
  expect(three.container.querySelector('.message-mention')).toBeNull();
});
