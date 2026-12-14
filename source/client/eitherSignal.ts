/**
 * 0.80.3: AbortSignal.any([a, b]) — iPhones have it only from iOS 17.4, and loading a chat's messages needs it.
 * shortcut: without it the listeners stay on `b` until either signal stops; callers pass a chat's lifetime there,
 * which stops when the chat closes.
 */
export function eitherSignal(a: AbortSignal, b: AbortSignal): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([a, b]);
  const joined = new AbortController();
  for (const signal of [a, b]) {
    if (signal.aborted) {
      joined.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => joined.abort(signal.reason), {
      once: true,
      signal: joined.signal,
    });
  }
  return joined.signal;
}
