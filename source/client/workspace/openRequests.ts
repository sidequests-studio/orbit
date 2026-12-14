import { onAppMessage, postToApp } from '../androidApp';

/** A call in the opened chat: answered (the phone app's Answer), or only shown ringing. */
export type OpenAnswer = 'join' | 'ring';

// 0.72: a tap on a notification opens its chat — sw.js tells the open Orbit, or opens Orbit with ?open=type:id.
export function listenForOpenRequests(open: (scope: unknown, answer?: OpenAnswer) => void) {
  const onMessage = (event: MessageEvent) => {
    const message = event.data as { type?: unknown; scope?: unknown } | null;
    if (message?.type === 'orbit-open') open(message.scope);
  };
  navigator.serviceWorker?.addEventListener('message', onMessage);
  // 0.74.0: a tap on the Android app's notification, with Orbit already open.
  const stopApp = onAppMessage(
    (message) => message.type === 'open' && open(message.scope, message.answer === true ? 'join' : undefined),
  );
  // 0.81.1 (security): only the app's bridge answers a call (Answer on its ringing notification) — any link could carry
  // ?answer=1 and turn someone's microphone on. An app that opened Orbit for Answer sends it once the page listens.
  postToApp({ type: 'ready' });
  const params = new URLSearchParams(location.search);
  if (params.has('open')) {
    // An app from before 0.81.1 puts Answer in the address: its call shows ringing, to join with a tap.
    open(params.get('open'), params.get('answer') === '1' ? 'ring' : undefined);
    params.delete('open');
    params.delete('answer');
    const rest = params.toString();
    history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  }
  return () => {
    navigator.serviceWorker?.removeEventListener('message', onMessage);
    stopApp();
  };
}
