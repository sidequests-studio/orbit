// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { soleLink } from './LinkPreview';
import { formatVideoTime, VideoPlayer } from './VideoPlayer';

// 0.51 (plan Day 5): the video player and GIF-only messages.
it('formats video times', () => {
  expect(formatVideoTime(0)).toBe('0:00');
  expect(formatVideoTime(9.7)).toBe('0:09');
  expect(formatVideoTime(75)).toBe('1:15');
  expect(formatVideoTime(3725)).toBe('1:02:05');
  expect(formatVideoTime(Number.NaN)).toBe('0:00');
});

it('finds a message that is only one link', () => {
  expect(soleLink('https://tenor.com/view/cat-123')).toBe('https://tenor.com/view/cat-123');
  expect(soleLink('  https://giphy.com/gifs/abc  ')).toBe('https://giphy.com/gifs/abc');
  expect(soleLink('look https://tenor.com/view/cat-123')).toBeNull();
  expect(soleLink('https://a.example/x https://b.example/y')).toBeNull();
  expect(soleLink('no links here')).toBeNull();
});

it('shows the player controls and cycles the speed', () => {
  render(<VideoPlayer src="/api/attachments/test-video" name="clip.mp4" />);
  expect(screen.getByRole('group', { name: 'Video clip.mp4' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Play video' })).toBeTruthy();
  expect(screen.getByRole('slider', { name: 'Seek' })).toBeTruthy();
  expect(screen.getByRole('slider', { name: 'Volume' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Fullscreen' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Download video' }).getAttribute('download')).toBe('clip.mp4');
  const speed = screen.getByRole('button', { name: 'Playback speed 1×' });
  fireEvent.click(speed);
  expect(screen.getByRole('button', { name: 'Playback speed 1.25×' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
  expect(screen.getByRole('button', { name: 'Unmute' })).toBeTruthy();
});
