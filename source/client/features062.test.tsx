// @vitest-environment jsdom
// 0.62 Day 1 features on the app side. Item numbers are the list's numbers.
import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Message } from '../shared/types';
import { chatNotifyLevel, setChatNotify } from './chatNotify';
import { firstUnread, quoteOf, remindTimes } from './messageTools';
import { listNumbersOnce, messageLink, messageLinkTarget, SafeMarkdown } from './SafeMarkdown';

test('#26: copying a numbered list copies its numbers (they are text, from the list start)', () => {
  const { container } = render(<SafeMarkdown>{'3. three\n4. four'}</SafeMarkdown>);
  expect(container.querySelector('ol')?.textContent?.trim()).toBe('3. three\n4. four');
});

test('0.62.1 report 4: a copied list keeps its numbers once (text has them, the HTML list numbers itself)', () => {
  const { container } = render(<SafeMarkdown>{'3. three\n4. four'}</SafeMarkdown>);
  const items = container.querySelectorAll('li');
  const range = document.createRange();
  range.setStart(items[0], 0);
  range.setEnd(items[1], items[1].childNodes.length);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  const data = new Map<string, string>();
  const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', { value: { setData: (type: string, value: string) => data.set(type, value) } });
  listNumbersOnce(event);
  expect(event.defaultPrevented).toBe(true);
  expect(data.get('text/html')?.replace(/\n/g, '')).toBe('<ol start="3"><li>three</li><li>four</li></ol>');
  expect(data.get('text/plain')).toContain('3. three');
});

test('#16: a message link opens in Orbit only on this host', () => {
  const link = messageLink({ scopeType: 'channel', scopeId: 'abc-1', id: 'def-2' });
  expect(messageLinkTarget(link)).toEqual({ scopeType: 'channel', scopeId: 'abc-1', id: 'def-2' });
  expect(messageLinkTarget('https://example.com/#message/channel/abc-1/def-2')).toBeNull();
  expect(messageLinkTarget(`${window.location.origin}/#other`)).toBeNull();
});

test('#7 #8: a quote names who said it; reminder times', () => {
  expect(quoteOf('hi\nthere', 'Amy')).toBe('> **Amy:** hi\n> there\n');
  const times = remindTimes(new Date(2026, 10, 1, 22, 30));
  expect(times.map((time) => time.label)).toEqual(['In 20 minutes', 'In 1 hour', 'In 3 hours', 'Tomorrow at 9:00']);
  expect(new Date(times[3].at)).toEqual(new Date(2026, 10, 2, 9, 0));
});

test('#17: the unread line goes above the first unread message from others', () => {
  const at = (id: string, author: string, extra: Partial<Message> = {}) =>
    ({ id, author: { id: author }, deletedAt: null, ...extra }) as Message;
  const messages = [at('1', 'bo'), at('2', 'bo'), at('3', 'me'), at('4', 'bo', { deletedAt: 1 }), at('5', 'bo')];
  expect(firstUnread(messages, 'me', 2)).toBe('2');
  expect(firstUnread(messages, 'me', 9)).toBeNull();
});

test('#15: a chat muted for an hour lets things through again after it; mentions only', () => {
  const scope = { type: 'channel' as const, id: 'c1' };
  setChatNotify('u1', scope, { level: 'none', until: Date.now() + 3_600_000 });
  expect(chatNotifyLevel('u1', scope)).toBe('none');
  expect(chatNotifyLevel('u1', scope, Date.now() + 3_700_000)).toBe('all');
  setChatNotify('u1', scope, { level: 'mentions', until: null });
  expect(chatNotifyLevel('u1', scope)).toBe('mentions');
  expect(chatNotifyLevel('u2', scope)).toBe('all');
  setChatNotify('u1', scope, null);
  expect(chatNotifyLevel('u1', scope)).toBe('all');
});

test('#3: a clip is the header plus the kept bytes from their first whole cluster', async () => {
  const { clusterStart, joinClip } = await import('./clips');
  const header = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 9]);
  // Half a cluster left over, then a new cluster (id, unknown size, timestamp element 0xE7).
  const kept = new Uint8Array([7, 7, 7, 0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xe7, 5]);
  expect(clusterStart(kept)).toBe(3);
  expect([...joinClip(header, kept)!]).toEqual([...header, ...kept.subarray(3)]);
  // The id alone (inside a frame, no timestamp after it) isn't a cluster.
  expect(clusterStart(new Uint8Array([0x1f, 0x43, 0xb6, 0x75, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]))).toBe(-1);
  expect(joinClip(header, new Uint8Array([1, 2, 3]))).toBeNull();
});

test('#24: every row has all ten languages; a missing word stays English; Arabic is right to left', async () => {
  const { LANGS, STRINGS } = await import('./locales/strings');
  const { applyLanguage, t } = await import('./i18n');
  expect(new Set(STRINGS.map((row) => row[0])).size).toBe(STRINGS.length);
  for (const row of STRINGS) expect(row.length).toBe(LANGS.length + 1);
  applyLanguage('ar');
  expect(t('Reply')).toBe('رد');
  expect(t('Not a translated line')).toBe('Not a translated line');
  expect(document.documentElement.dir).toBe('rtl');
  applyLanguage('ja');
  expect(t('Settings')).toBe('設定');
  expect(document.documentElement.dir).toBe('ltr');
  applyLanguage('en');
  expect(t('Reply')).toBe('Reply');
});
