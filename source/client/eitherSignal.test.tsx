import { afterEach, expect, test, vi } from 'vitest';
import { eitherSignal } from './eitherSignal';

afterEach(() => vi.unstubAllGlobals());

test('0.80.3: without AbortSignal.any (iPhones before iOS 17.4) the joined signal still stops with either one', () => {
  const any = AbortSignal.any;
  vi.stubGlobal(
    'AbortSignal',
    Object.assign(function () {}, { any: undefined, prototype: AbortSignal.prototype }),
  );
  const request = new AbortController();
  const chat = new AbortController();
  const joined = eitherSignal(request.signal, chat.signal);
  expect(joined.aborted).toBe(false);
  chat.abort('left the chat');
  expect(joined.aborted).toBe(true);
  expect(joined.reason).toBe('left the chat');

  // One that has already stopped stops the joined one at once.
  const stopped = new AbortController();
  stopped.abort('gone');
  expect(eitherSignal(stopped.signal, new AbortController().signal).reason).toBe('gone');
  vi.unstubAllGlobals();
  expect(AbortSignal.any).toBe(any);
});

test('0.80.3: where AbortSignal.any exists it is used', () => {
  const request = new AbortController();
  const joined = eitherSignal(request.signal, new AbortController().signal);
  request.abort('done');
  expect(joined.aborted).toBe(true);
});
