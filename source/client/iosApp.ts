// 0.82.1 (feedback from the iPhone app): its accounts, each signed in on its own (like the Android app's), and
// whether a call plays through the speaker or the phone — asked of the app (ios/Orbit/WebViewController.swift)
// through window.webkit.messageHandlers.orbit, which answers each message.

type Handler = { postMessage: (message: unknown) => Promise<unknown> };
declare global {
  interface Window {
    webkit?: { messageHandlers?: { orbit?: Handler } };
  }
}

type AccountList = {
  accounts: { url: string; slot: number; name: string; username?: string }[];
  active: { url: string; slot: number } | null;
};
export type IOSAudio = { routes: { id: string; name: string }[]; current: string };

const handler = () => window.webkit?.messageHandlers?.orbit;
const ask = <T>(message: object) => handler()!.postMessage(message) as Promise<T>;

/** Orbit's iPhone app, any version (it names itself in the user agent since 0.80). */
export const inIOSApp = () => /\bOrbitIOS\//.test(navigator.userAgent);
/** The iPhone app's own features: accounts and the speaker (0.82.1 and later). */
export const iosBridge = () => !!handler();

/** 1.0.0: the app asks which Orbit server to join, so the sign-in screen can offer "Change server…". */
export function iosChangesServer(): boolean {
  const version = /\bOrbitIOS\/(\d+)\./.exec(navigator.userAgent);
  return iosBridge() && !!version && Number(version[1]) >= 1;
}
export const changeIOSServer = () => void ask({ type: 'server' }).catch(() => undefined);

export const iosAccounts = {
  list: () => ask<AccountList>({ type: 'accounts' }),
  remember: (value: { name: string; username: string }) =>
    ask({ type: 'accounts-remember', name: value.name, username: value.username }).then(() => true),
  switchTo: (value: { url?: string; slot?: number; add?: boolean }) =>
    ask({ type: 'accounts-switch', ...(value.add ? { add: true } : { slot: value.slot }) }).then(() => true),
  forget: (value: { url: string; slot: number }) =>
    ask({ type: 'accounts-forget', slot: value.slot }).then(() => true),
};

let audio: IOSAudio = { routes: [], current: '' };
/** Where the call can play, as the app last said (the menu asks again each time it opens). */
export const iosAudio = () => audio;
export function refreshIOSAudio() {
  if (!handler()) return;
  void ask<IOSAudio>({ type: 'audio' }).then(
    (value) => {
      if (Array.isArray(value?.routes)) audio = value;
    },
    () => undefined,
  );
}
export function chooseIOSAudio(id: string) {
  audio = { ...audio, current: id };
  void ask({ type: 'audio-choose', id }).then(refreshIOSAudio, () => undefined);
}
