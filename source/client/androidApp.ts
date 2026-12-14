// 0.74.0 (feedback: "make calls work with phone screen locked, make the phone know there is a call and i can see it
// on the notification bar"): Orbit's Android app shows this page in a WebView and adds
// what a browser couldn't — the call in the notification bar (kept going with the screen off), notifications through
// Firebase, saving files. They talk through `OrbitAndroid`, which the app gives only to its own server's page
// (source/android/…/MainActivity.java). Nothing here runs anywhere else.
import { useEffect, useRef, useSyncExternalStore } from 'react';

type Bridge = {
  postMessage(message: string): void;
  /** Text is JSON; binary is a frame of the shared screen (0.75.0). */
  onmessage: ((event: MessageEvent<string | ArrayBuffer>) => void) | null;
};
export type AppMessage = { type: string; [key: string]: unknown };
export type AppPushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
/** Where a call can play: kind is speaker, earpiece, headphones, bluetooth, usb or hearing-aid. */
export type AppAudioRoute = { id: string; name: string; kind: string };
export type AppAudio = { routes: AppAudioRoute[]; current: string | null };

const PUSH_WAIT_MS = 20_000;
/** 0.75.0: the app that shares the phone's screen (older ones can't; they say their version in the user agent). */
const SCREEN_APP_VERSION = [0, 75, 0];
const SERVER_APP_VERSION = [1, 0, 0];
/** A phone's screen goes as JPEG frames from the app: a share stays readable at this size and rate without a lag. */
const SCREEN_LONGEST_SIDE = 1280;
const SCREEN_FPS = 12;
const SCREEN_ANSWER_MS = 120_000;
const SCREEN_FIRST_FRAME_MS = 15_000;
const bridge = () => (window as unknown as { OrbitAndroid?: Bridge }).OrbitAndroid;
export const inAndroidApp = () => !!bridge();

const listeners = new Set<(message: AppMessage) => void>();
const frameListeners = new Set<(jpeg: ArrayBuffer) => void>();
let started = false;
/** The app's screen is off or another app is in front (null: not told yet — the browser's own answer). */
let hidden: boolean | null = null;
const NO_AUDIO: AppAudio = { routes: [], current: null };
let audio = NO_AUDIO;
const audioListeners = new Set<() => void>();

export function postToApp(message: AppMessage) {
  bridge()?.postMessage(JSON.stringify(message));
}

export function onAppMessage(listener: (message: AppMessage) => void) {
  startBridge();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Once, at start (main.tsx): listen to the app, follow its screen, and hand it the files the page saves. */
export function startBridge() {
  const app = bridge();
  if (!app || started) return;
  started = true;
  app.onmessage = (event) => {
    if (typeof event.data !== 'string') {
      for (const listener of frameListeners) listener(event.data);
      return;
    }
    let message: AppMessage;
    try {
      message = JSON.parse(event.data) as AppMessage;
    } catch {
      return;
    }
    if (message.type === 'visibility') setHidden(message.state === 'hidden');
    else if (message.type === 'audio') setAudio(message);
    for (const listener of listeners) listener(message);
  };
  // In a call the page keeps running with the screen off; it still counts as in the background (notifications,
  // away, read marks) — as a browser tab out of sight would.
  const real = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden === null ? real?.get?.call(document) : hidden ? 'hidden' : 'visible'),
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => document.visibilityState === 'hidden',
  });
  // A file the page makes (a recovery key, an opened encrypted picture): the app asks where to save it.
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (this.download && /^(blob|data):/.test(this.href)) void saveThroughApp(this.href, this.download);
    else click.call(this);
  };
  (window as unknown as { orbitAndroidSave?: typeof saveThroughApp }).orbitAndroidSave = saveThroughApp;
  // Both kinds of call (direct and through the server) ask for the screen here; the app answers instead.
  if (appSharesScreen() && navigator.mediaDevices) navigator.mediaDevices.getDisplayMedia = appDisplayMedia;
  postToApp({ type: 'hello' });
}

function setHidden(value: boolean) {
  if (hidden === value) return;
  hidden = value;
  document.dispatchEvent(new Event('visibilitychange'));
}

function setAudio(message: AppMessage | null) {
  const routes = (Array.isArray(message?.routes) ? (message.routes as Partial<AppAudioRoute>[]) : []).filter(
    (route): route is AppAudioRoute =>
      typeof route?.id === 'string' && typeof route.name === 'string' && typeof route.kind === 'string',
  );
  audio = message
    ? { routes, current: typeof message.current === 'string' ? message.current : null }
    : NO_AUDIO;
  for (const listener of audioListeners) listener();
}

/**
 * 0.74.1 (feedback: "when i pick speaker the audio doesn't go to speaker"): where the call plays and where it can —
 * the app tells it during a call; a WebView can't pick it by itself.
 */
export function useAppAudio(): AppAudio {
  return useSyncExternalStore(
    (listener) => {
      startBridge();
      audioListeners.add(listener);
      return () => audioListeners.delete(listener);
    },
    () => audio,
    () => NO_AUDIO,
  );
}
export const appAudio = () => audio;
export function chooseAppAudio(id: string) {
  postToApp({ type: 'audio-route', id });
}

/** The Android app is this version or newer (it names its version in the user agent). */
function appAtLeast(minimum: number[]): boolean {
  const version = / OrbitAndroid\/(\d+)\.(\d+)\.(\d+)/.exec(navigator.userAgent)?.slice(1).map(Number);
  if (!inAndroidApp() || !version) return false;
  const at = version.findIndex((part, index) => part !== minimum[index]);
  return at < 0 || version[at] > minimum[at];
}

/** 0.75.0 (feedback: "i can't share my screen", then "Yes, build it"): this app can share the phone's screen. */
export const appSharesScreen = () => appAtLeast(SCREEN_APP_VERSION);

/** 1.0.0: the app asks which Orbit server to join, so the sign-in screen can offer "Change server…". */
export const appChangesServer = () => appAtLeast(SERVER_APP_VERSION);
export const changeAppServer = () => postToApp({ type: 'server' });

/** The biggest number a constraint allows (a number, or {max, ideal, exact}). */
function largest(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  if (!value || typeof value !== 'object') return undefined;
  const { max, ideal, exact } = value as { max?: unknown; ideal?: unknown; exact?: unknown };
  return [max, ideal, exact].find((number): number is number => typeof number === 'number');
}

let shares = 0;
/**
 * getDisplayMedia in the app: Android asks the person (the whole screen or one app), the app captures it
 * (ScreenCapture.java) and sends JPEG frames; they become the share's video track. No sound (shortcut: the phone's
 * sound would need Android's playback capture; add it if people ask).
 */
async function appDisplayMedia(options?: DisplayMediaStreamOptions): Promise<MediaStream> {
  const video = typeof options?.video === 'object' ? options.video : {};
  const asked = Math.max(largest(video.width) ?? 0, largest(video.height) ?? 0);
  const size = Math.min(SCREEN_LONGEST_SIDE, asked || SCREEN_LONGEST_SIDE);
  const fps = Math.min(SCREEN_FPS, largest(video.frameRate) ?? SCREEN_FPS);
  const id = String(++shares);
  const answer = await new Promise<AppMessage | null>((done) => {
    const timer = window.setTimeout(() => {
      stop();
      done(null);
    }, SCREEN_ANSWER_MS);
    const stop = onAppMessage((message) => {
      if (message.id !== id || (message.type !== 'screen-started' && message.type !== 'screen-refused'))
        return;
      window.clearTimeout(timer);
      stop();
      done(message);
    });
    postToApp({ type: 'screen-start', id, size, fps });
  });
  if (answer?.type !== 'screen-started') {
    if (answer?.reason === 'cancelled')
      throw new DOMException('Screen sharing was cancelled.', 'NotAllowedError');
    throw new Error(
      answer?.reason === 'unsupported'
        ? 'This phone can’t share its screen from Orbit. Update Android System WebView in the Play Store, then try again.'
        : 'Your screen couldn’t be shared. Try again.',
    );
  }
  return appScreenStream(id, fps);
}

type TrackGenerator = MediaStreamTrack & { writable: WritableStream<VideoFrame> };

/** The app's frames as a live video track; it ends when Orbit stops it (the app is told) or the app ends it. */
function appScreenStream(id: string, fps: number): Promise<MediaStream> {
  const Generator = (
    window as unknown as { MediaStreamTrackGenerator?: new (init: { kind: 'video' }) => TrackGenerator }
  ).MediaStreamTrackGenerator;
  let track: MediaStreamTrack;
  let draw: (image: ImageBitmap) => void;
  let closeSource = () => {};
  if (Generator && typeof VideoFrame === 'function') {
    // Frames go straight into the track: no drawing, and it keeps going with Orbit out of sight.
    const generator = new Generator({ kind: 'video' });
    const writer = generator.writable.getWriter();
    track = generator;
    draw = (image) => {
      void writer
        .write(new VideoFrame(image, { timestamp: Math.round(performance.now() * 1000) }))
        .catch(() => {});
      image.close();
    };
    closeSource = () => void writer.close().catch(() => {});
  } else {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    track = canvas.captureStream(fps).getVideoTracks()[0];
    draw = (image) => {
      if (canvas.width !== image.width || canvas.height !== image.height) {
        canvas.width = image.width;
        canvas.height = image.height;
      }
      context?.drawImage(image, 0, 0);
      image.close();
    };
  }
  return new Promise((resolve, reject) => {
    let ended = false;
    let started = false;
    let next: ArrayBuffer | null = null;
    let decoding = false;
    const stopTrack = track.stop.bind(track);
    const finish = (byApp: boolean) => {
      if (ended) return;
      ended = true;
      window.clearTimeout(firstFrame);
      frameListeners.delete(onFrame);
      stopMessages();
      if (!byApp) postToApp({ type: 'screen-stop', id });
      stopTrack();
      closeSource();
      // A browser's own "Stop sharing" ends the track like this; the call then stops sharing.
      if (byApp) track.dispatchEvent(new Event('ended'));
      // Ended before a picture came (the capture couldn't start, or none came in time): no share.
      if (!started) reject(new Error('Your screen couldn’t be shared. Try again.'));
    };
    const decode = async () => {
      decoding = true;
      while (next && !ended) {
        const jpeg = next;
        next = null;
        try {
          const image = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
          if (ended) {
            image.close();
            break;
          }
          draw(image);
          if (!started) {
            started = true;
            window.clearTimeout(firstFrame);
            resolve(new MediaStream([track]));
          }
        } catch {
          // A damaged frame: the next one comes soon.
        }
      }
      decoding = false;
    };
    // The newest frame wins: a slow phone skips frames rather than falling behind.
    const onFrame = (jpeg: ArrayBuffer) => {
      next = jpeg;
      if (!decoding) void decode();
    };
    const firstFrame = window.setTimeout(() => finish(false), SCREEN_FIRST_FRAME_MS);
    const stopMessages = onAppMessage(
      (message) => message.type === 'screen-ended' && message.id === id && finish(true),
    );
    track.stop = () => finish(false);
    frameListeners.add(onFrame);
  });
}

async function saveThroughApp(url: string, name: string) {
  const blob = await (await fetch(url)).blob();
  const data = await new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });
  postToApp({
    type: 'save',
    name: name || 'orbit-file',
    mime: blob.type || 'application/octet-stream',
    data,
  });
}

type AppAccountList = {
  accounts: { url: string; slot: number; name: string; username?: string }[];
  active: { url: string; slot: number } | null;
};
/** An app from before 0.77 doesn't answer: the page shows no switcher. */
const ACCOUNTS_WAIT_MS = 5_000;
let accountRequests = 0;

function askAccounts(message: AppMessage): Promise<AppAccountList> {
  const id = String(++accountRequests);
  return new Promise((done, fail) => {
    const timer = window.setTimeout(() => {
      stop();
      fail(new Error('Update the Orbit app to switch accounts'));
    }, ACCOUNTS_WAIT_MS);
    const stop = onAppMessage((reply) => {
      if ((reply.type !== 'accounts' && reply.type !== 'accounts-error') || reply.id !== id) return;
      window.clearTimeout(timer);
      stop();
      if (reply.type === 'accounts') done(reply as unknown as AppAccountList);
      else fail(new Error(typeof reply.message === 'string' ? reply.message : 'Could not switch accounts'));
    });
    postToApp({ ...message, id });
  });
}

/**
 * 0.77.0 (feedback: "Yes" to Switch account in the phone app): the phone's accounts, each signed in on its own
 * (Accounts.java) — the same calls as the PC app's, so client/accounts.tsx serves both. A switch that works answers,
 * then the app starts its screen again on the other account.
 */
export const appAccounts = {
  list: () => askAccounts({ type: 'accounts' }),
  remember: (value: { name: string; username: string }) =>
    askAccounts({ type: 'accounts-remember', name: value.name, username: value.username }).then(() => true),
  switchTo: (value: { url?: string; slot?: number; add?: boolean }) =>
    askAccounts({ type: 'accounts-switch', ...(value.add ? { add: true } : { slot: value.slot }) }).then(
      () => true,
    ),
  forget: (value: { url: string; slot: number }) =>
    askAccounts({ type: 'accounts-forget', slot: value.slot }).then(() => true),
};

/** This phone's push address ("fcm:<token>") and keys, like a browser's push subscription; null without Firebase. */
export function appPushSubscription(): Promise<AppPushSubscription | null> {
  return new Promise((done) => {
    const timer = window.setTimeout(() => {
      stop();
      done(null);
    }, PUSH_WAIT_MS);
    const stop = onAppMessage((message) => {
      if (message.type !== 'push') return;
      window.clearTimeout(timer);
      stop();
      const subscription = message.subscription as AppPushSubscription | null | undefined;
      done(typeof subscription?.endpoint === 'string' ? subscription : null);
    });
    postToApp({ type: 'push' });
  });
}

/**
 * Tells the app about your call — it shows it in the notification bar and keeps it going with the screen off — and
 * does what its Mute and Hang up buttons ask.
 */
export function useAppCall(
  active: boolean,
  title: string,
  muted: boolean,
  toggleMute: () => void,
  hangUp: () => void,
) {
  const controls = useRef({ toggleMute, hangUp });
  controls.current = { toggleMute, hangUp };
  useEffect(() => {
    if (!inAndroidApp()) return;
    postToApp({ type: 'call', active, title, muted });
    if (!active && audio !== NO_AUDIO) setAudio(null);
  }, [active, title, muted]);
  useEffect(
    () =>
      onAppMessage((message) => {
        if (message.type === 'mute') controls.current.toggleMute();
        else if (message.type === 'hangup') controls.current.hangUp();
      }),
    [],
  );
}
