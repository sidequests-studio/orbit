import { inAndroidApp, postToApp } from './androidApp';

export type DesktopState = {
  background: boolean;
  startup: boolean;
  /** 0.57: show the game you're playing (older apps leave it out). */
  games?: boolean;
  /** 0.62: show the song you're listening to (older apps leave it out). */
  music?: boolean;
  startupSupported: boolean;
  visible: boolean;
};
export type DetectedGame = { key: string; name: string; storeUrl: string | null; icon?: string | null };
export type DetectedSong = { title: string; artist: string };
export type UpdateState = {
  status:
    | 'idle'
    | 'unsupported'
    | 'unconfigured'
    | 'checking'
    | 'current'
    | 'available'
    | 'downloading'
    | 'downloaded'
    | 'no-server'
    | 'error';
  version?: string;
  error?: string;
  /** 0.60: while downloading, 0–1. */
  progress?: number;
  /** 0.60: what's new in the downloaded version. */
  notes?: string;
  /** 0.60: set once, the first time a version runs after an update installed it. */
  whatsNew?: { version: string; notes: string } | null;
};
/** A screen or window offered by the desktop app's in-app screen picker. */
export type DesktopCaptureSource = {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  displayId: string;
  /** data: URL (JPEG/PNG) or null when unavailable. */
  thumbnail: string | null;
  /** data: URL of the window's app icon, or null. */
  icon: string | null;
};
export type VoiceShortcutAction = 'toggleMute' | 'toggleDeafen' | 'clip';
declare global {
  interface Window {
    nexusDesktop?: {
      trustedRemoteInterface?: boolean;
      needsTrustedShellReset?: () => Promise<boolean>;
      completedTrustedShellReset?: () => Promise<boolean>;
      recordings?: {
        begin: () => Promise<{ id: string; name: string } | null>;
        append: (value: { id: string; sequence: number; data: Uint8Array }) => Promise<{ bytes: number }>;
        finish: (
          id: string,
        ) => Promise<{ id: string; name: string; path: string; previousBackup?: string; bytes: number }>;
        abort: (id: string) => Promise<string | null>;
        reveal: (id: string) => Promise<void>;
        onStopRequest: (callback: () => Promise<void>) => () => void;
      };
      discoverNearby: () => Promise<{ ok: boolean }>;
      getState: () => Promise<DesktopState>;
      updates?: {
        getState: () => Promise<UpdateState>;
        check: () => Promise<UpdateState>;
        /** 0.60: closes Orbit and installs the downloaded update in Orbit's own update window. */
        install: () => Promise<void>;
        onStatus: (callback: (state: UpdateState) => void) => () => void;
      };
      setPreferences: (
        value: Pick<DesktopState, 'background' | 'startup' | 'games'>,
      ) => Promise<DesktopState>;
      notify: (value: { title: string; body: string; kind: 'message' | 'call' }) => Promise<boolean>;
      /** 0.55: empties the window's browser cache (Settings → Clear cache). */
      clearCache?: () => Promise<boolean>;
      /** Unread count on the taskbar button; image is a small PNG badge (data: URL). */
      setBadge?: (value: { count: number; image: string | null }) => Promise<boolean>;
      /** Flashes the taskbar button when the window isn't focused. */
      requestAttention?: () => Promise<boolean>;
      /** 0.53: seconds since the PC was last used. */
      idleSeconds?: () => Promise<number>;
      onVisibility: (callback: (visible: boolean) => void) => () => void;
      /** Opens a link the user already confirmed inside the app. */
      openExternal?: (url: string) => Promise<void>;
      /** 0.50: bytes of an upload sent so far, when the page talks to an online server through the relay. */
      onUploadProgress?: (callback: (value: { id: string; loaded: number }) => void) => () => void;
      chooseConnection?: () => Promise<void>;
      /** 0.57.6: a PNG data URL of the Orbit window only (for "Report a problem"). */
      captureWindow?: () => Promise<string>;
      /** 0.59 (#9): this PC's id, kept by the desktop app. */
      deviceId?: () => Promise<string>;
      clips?: { save: (data: Uint8Array, name: string) => Promise<string>; openFolder: () => Promise<void> };
      /** 0.57 (#1): the game running on this PC. */
      /** 0.57 (#6): the push-to-talk key also while another window is in front (resolves false if unavailable). */
      pushToTalk?: {
        set: (code: string) => Promise<boolean>;
        setMouse?: (button: number) => Promise<boolean>;
        onState: (callback: (down: boolean) => void) => () => void;
      };
      /** 0.67.3 (report 4): where the in-game overlay's window sits (0–1 from the left and the top of the screen). */
      overlay?: { place: (x: number, y: number) => Promise<void> };
      games?: {
        current: () => Promise<DetectedGame | null>;
        onChange: (callback: (game: DetectedGame | null) => void) => () => void;
      };
      /** 0.62 (#23) */
      accounts?: {
        list: () => Promise<{
          accounts: { url: string; slot: number; name: string; username?: string }[];
          active: { url: string; slot: number } | null;
        }>;
        remember: (value: { name: string; username: string }) => Promise<boolean>;
        switchTo: (value: { url?: string; slot?: number; add?: boolean }) => Promise<boolean>;
        forget: (value: { url: string; slot: number }) => Promise<boolean>;
        /** 0.81 (release): drops the account in use once its server no longer signs it in (after deleting it). */
        forgetDeleted?: () => Promise<boolean>;
      };
      music?: {
        current: () => Promise<DetectedSong | null>;
        onChange: (callback: (song: DetectedSong | null) => void) => () => void;
      };
      /** In-app screen picker: list sources, then store the choice before calling getDisplayMedia. */
      screenShare?: {
        listSources: () => Promise<DesktopCaptureSource[]>;
        /** Pass null to clear a pending choice (picker cancelled). */
        choose: (value: { id: string; audio: boolean } | null) => Promise<boolean>;
      };
      /** System-wide mute/deafen toggles (press only). Accelerators use Electron syntax. */
      voiceShortcuts?: {
        set: (
          value: Partial<Record<VoiceShortcutAction, string | null>>,
        ) => Promise<Partial<Record<VoiceShortcutAction, boolean | null>>>;
        suspend: (on: boolean) => Promise<void>;
        onAction: (callback: (action: VoiceShortcutAction) => void) => () => void;
      };
      windowControls?: {
        minimize: () => Promise<void>;
        toggleMaximize: () => Promise<void>;
        close: () => Promise<void>;
        getState: () => Promise<{ maximized: boolean }>;
        onState: (callback: (state: { maximized: boolean }) => void) => () => void;
      };
    };
  }
}
let nativeVisible = !window.nexusDesktop;
// Until the desktop app has said whether the window shows, nothing is paused.
let nativeKnown = !window.nexusDesktop;
function setVisible(visible: boolean) {
  nativeKnown = true;
  if (nativeVisible === visible) return markHidden();
  nativeVisible = visible;
  document.dispatchEvent(new Event('visibilitychange'));
}
/** 0.52: style.css pauses every animation while the window can't be seen. */
function markHidden() {
  document.documentElement.classList.toggle('app-hidden', document.hidden || (nativeKnown && !nativeVisible));
}
export function initializeDesktopVisibility() {
  document.addEventListener('visibilitychange', markHidden);
  markHidden();
  // 0.53 (#33): coming back to the window is a moment to mark what you now see as read. The read
  // watchers already re-check on 'visibilitychange', so focusing the window sends one too.
  window.addEventListener('focus', () => document.dispatchEvent(new Event('visibilitychange')));
  const desktop = window.nexusDesktop;
  if (!desktop?.getState || !desktop.onVisibility) return;
  desktop.onVisibility(setVisible);
  void desktop
    .getState()
    .then((state) => setVisible(state.visible))
    .catch(() => {});
}
export function isAppVisible() {
  return !document.hidden && (!window.nexusDesktop || nativeVisible);
}
// 0.53 (#27): away from the PC (nobody touched it for a while). Set by useAwayDetector.
let away = false;
export const isAway = () => away;
export function setAway(value: boolean) {
  if (away === value) return;
  away = value;
  document.dispatchEvent(new Event('visibilitychange'));
}
/**
 * 0.53 (#27, #33): messages only count as read while you're really looking — the window shows, it is
 * the window you're using (not tabbed out to another app), and you're not away from the PC.
 */
export function canMarkRead() {
  return isAppVisible() && document.hasFocus() && !away;
}
export function canNotify() {
  return (
    inAndroidApp() ||
    !!window.nexusDesktop?.notify ||
    ('Notification' in window && Notification.permission === 'granted')
  );
}
// 0.50: Do not disturb silences every pop-up and taskbar flash, wherever it comes from.
let doNotDisturb = false;
export const setDoNotDisturb = (value: boolean) => {
  doNotDisturb = value;
};
/** `scope` ("conversation:<id>"): in a browser, the chat a click opens (0.72). */
export function desktopNotification(
  title: string,
  body: string,
  kind: 'message' | 'call' = 'message',
  scope?: string,
) {
  if (doNotDisturb) return;
  if (window.nexusDesktop?.notify) void window.nexusDesktop.notify({ title, body, kind }).catch(() => {});
  // 0.74.0: the Android app shows it (a call as the phone's ringing call).
  else if (inAndroidApp()) postToApp({ type: 'notify', title, body, kind, scope });
  else if (canNotify()) {
    const showing = browserNotification(title, body, kind, scope).catch(() => {});
    if (kind === 'call') {
      callNotificationShown = true;
      callNotificationShowing = showing;
    }
  }
}

// 0.71.3 (the browser check-up): a call's notification stays up until the ringing stops, then goes.
const CALL_TAG = 'orbit-call';
let callNotification: Notification | null = null;
let callNotificationShown = false;
/** The call notification being shown (it appears asynchronously): closing waits for it. */
let callNotificationShowing: Promise<unknown> = Promise.resolve();

/** Through the page's helper (service worker) when it runs — Android's Chrome has no other way (the plain constructor
 * throws there) — else the plain kind. Either way a click brings Orbit to the front (sw.js does it for the first). */
async function browserNotification(title: string, body: string, kind: 'message' | 'call', scope?: string) {
  const options: NotificationOptions & { renotify?: boolean } = {
    body,
    icon: '/icons/orbit-192.png',
    ...(kind === 'call' ? { tag: CALL_TAG, requireInteraction: true } : {}),
    // 0.72: one notification per chat, the same one a phone push about it uses (the newest takes its place).
    ...(kind === 'message' && scope ? { tag: `orbit-chat-${scope.replace(':', '-')}`, renotify: true } : {}),
    data: { scope: scope ?? null },
  };
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  if (registration?.active) return registration.showNotification(title, options);
  const shown = new Notification(title, options);
  shown.onclick = () => {
    window.focus();
    shown.close();
  };
  if (kind === 'call') callNotification = shown;
}

/** `pushed`: also one a phone push brought (0.72) — when a call this page was showing stopped ringing. */
export function closeCallNotification(pushed = false) {
  if (inAndroidApp()) {
    postToApp({ type: 'notify-close', tag: CALL_TAG });
    return;
  }
  if (!callNotificationShown && !pushed) return;
  callNotificationShown = false;
  void callNotificationShowing
    .then(() => {
      callNotification?.close();
      callNotification = null;
      return navigator.serviceWorker?.getRegistration();
    })
    .then((registration) => registration?.getNotifications({ tag: CALL_TAG }))
    .then((shown) => shown?.forEach((notification) => notification.close()))
    .catch(() => {});
}

export { TOUCH_ONLY } from './touch';

/** What the browser allows ('default': not asked yet). The PC app always can. */
export function notifyPermission(): NotificationPermission | 'unsupported' {
  // The Android app asks Android itself (at its first start).
  if (inAndroidApp()) return 'granted';
  if (window.nexusDesktop?.notify) return 'granted';
  return 'Notification' in window ? Notification.permission : 'unsupported';
}

/** Draws the red taskbar badge: a number for pings, or (count 0) a plain dot for other unread messages. */
function badgeImage(count: number) {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.fillStyle = '#e0425c';
    context.beginPath();
    // 0.53 (#51): the dot is smaller than a number badge and sits in the same corner.
    if (count > 0) context.arc(16, 16, 15, 0, Math.PI * 2);
    else context.arc(22, 22, 9, 0, Math.PI * 2);
    context.fill();
    if (count <= 0) return canvas.toDataURL('image/png');
    context.fillStyle = '#fff';
    const text = count > 99 ? '99+' : String(count);
    context.font = `bold ${text.length > 2 ? 13 : text.length > 1 ? 16 : 20}px Segoe UI, sans-serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, 16, 17);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}
let lastBadge = '';
/**
 * The taskbar badge (desktop app only). 0.53 (#51): pings (mentions, @everyone, replies) show their
 * number; other unread messages show a dot; nothing unread shows nothing.
 */
export function setTaskbarBadge(pings: number, unread = false) {
  const key = pings > 0 ? `n${pings}` : unread ? 'dot' : '';
  if (!window.nexusDesktop?.setBadge || key === lastBadge) return;
  lastBadge = key;
  const count = pings > 0 ? pings : unread ? 1 : 0;
  void window.nexusDesktop
    .setBadge({ count, image: pings > 0 ? badgeImage(pings) : unread ? badgeImage(0) : null })
    .catch(() => {});
}
/** Flashes the taskbar button if Orbit isn't the active window (desktop app only). */
export function requestAttention() {
  if (doNotDisturb) return;
  void window.nexusDesktop?.requestAttention?.().catch(() => {});
}
