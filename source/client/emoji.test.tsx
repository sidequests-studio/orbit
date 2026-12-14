// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import source from '../public/emoji-catalog.json';
import { loadEmojiCatalog, parseEmojiCatalog, searchEmoji, useEmojiCatalog } from './emoji';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('the pinned catalog contains all generated emoji within the reaction protocol limit', () => {
  const entries = parseEmojiCatalog(source);
  expect(entries).toHaveLength(3963);
  expect(new Set(entries.map((entry) => entry.symbol)).size).toBe(3963);
  expect(entries.every((entry) => entry.symbol.length <= 16)).toBe(true);
  expect(new Set(entries.map((entry) => entry.category)).size).toBe(9);
  const invalid = {
    ...source,
    entries: [{ ...source.entries[0], name: '<script>' }, ...source.entries.slice(1)],
  };
  expect(() => parseEmojiCatalog(invalid)).toThrow('Invalid');
  expect(() => parseEmojiCatalog({ ...source, entries: [source.entries[0], ...source.entries] })).toThrow(
    'Invalid',
  );
});

test('a failed catalog load can retry, concurrent loads deduplicate, and aliases stay compatible', async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const composer = renderHook(() => useEmojiCatalog());
  const picker = renderHook(() => useEmojiCatalog());
  await expect(loadEmojiCatalog()).rejects.toThrow('offline');
  await waitFor(() => expect(composer.result.current.error).toContain('unavailable'));
  await waitFor(() => expect(picker.result.current.error).toContain('unavailable'));
  expect(searchEmoji('thumbsup')[0].symbol).toBe('👍');
  fetch.mockResolvedValueOnce({ ok: true, json: async () => source });
  const [first, second] = await act(async () => Promise.all([loadEmojiCatalog(), loadEmojiCatalog()]));
  expect(first).toBe(second);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(first).toHaveLength(3963);
  expect(composer.result.current.catalog).toHaveLength(3963);
  expect(picker.result.current.catalog).toHaveLength(3963);
  expect(composer.result.current.error).toBe('');
  expect(searchEmoji('elephant')[0].symbol).toBe('🐘');
  expect(searchEmoji('jordan')[0].symbol).toBe('🇯🇴');
  expect(searchEmoji('thumbsup')[0].name).toBe('thumbs_up');
  expect(searchEmoji('handshake medium skin tone')[0].symbol).toContain('🏽');
});
