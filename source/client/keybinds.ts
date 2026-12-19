// Keyboard shortcuts for calls: mute/deafen toggles and push-to-talk.
// Shortcuts are stored as modifiers + a KeyboardEvent.code, e.g. 'Ctrl+Shift+KeyM' ('' = unbound).
// Codes name physical keys, so a binding keeps working when the keyboard layout or Shift state changes.
import { useSyncExternalStore } from 'react';
import type { VoiceShortcutAction } from './desktop';

export type Shortcut = { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean; code: string };
type KeyLike = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>;

const MODIFIERS = ['Ctrl', 'Shift', 'Alt', 'Meta'] as const;
const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'AltGraph',
]);

/** True for keys that only modify other keys (Ctrl, Shift, Alt, Windows/Cmd). */
export const isModifierCode = (code: string) => MODIFIER_CODES.has(code);

/** Reads 'Ctrl+Shift+KeyM'. Returns null for '' and anything malformed. */
export function parseShortcut(value: string): Shortcut | null {
  if (!value || value.length > 64) return null;
  const parts = value.split('+');
  const code = parts.pop() ?? '';
  if (!/^[A-Za-z0-9]{1,32}$/.test(code)) return null;
  const shortcut: Shortcut = { ctrl: false, shift: false, alt: false, meta: false, code };
  for (const part of parts) {
    const key = part.toLowerCase() as 'ctrl' | 'shift' | 'alt' | 'meta';
    if (!MODIFIERS.some((name) => name.toLowerCase() === key) || shortcut[key]) return null;
    shortcut[key] = true;
  }
  return shortcut;
}

/** Writes a shortcut with its modifiers in a fixed order (Ctrl, Shift, Alt, Meta). */
export function formatShortcut(shortcut: Shortcut): string {
  return [
    ...MODIFIERS.filter((name) => shortcut[name.toLowerCase() as 'ctrl' | 'shift' | 'alt' | 'meta']),
    shortcut.code,
  ].join('+');
}

/** Exact match: the same key with exactly the same modifiers held. */
export function matchesShortcut(event: KeyLike, shortcut: string): boolean {
  const parsed = parseShortcut(shortcut);
  return (
    !!parsed &&
    event.code === parsed.code &&
    event.ctrlKey === parsed.ctrl &&
    event.shiftKey === parsed.shift &&
    event.altKey === parsed.alt &&
    event.metaKey === parsed.meta
  );
}

/** For shortcut recorders: the shortcut being pressed, or null while only modifiers are held. */
export function shortcutFromEvent(event: KeyLike): string | null {
  if (!event.code || event.code === 'Unidentified' || isModifierCode(event.code)) return null;
  if (!/^[A-Za-z0-9]{1,32}$/.test(event.code)) return null;
  return formatShortcut({
    ctrl: event.ctrlKey,
    shift: event.shiftKey,
    alt: event.altKey,
    meta: event.metaKey,
    code: event.code,
  });
}

/** For the push-to-talk recorder: any single key, modifiers included. */
export function pushToTalkKeyFromEvent(event: Pick<KeyboardEvent, 'code'>): string | null {
  if (!event.code || event.code === 'Unidentified' || !/^[A-Za-z0-9]{1,32}$/.test(event.code)) return null;
  return event.code;
}

const PUNCTUATION: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
};
// Electron accelerator key names (https://www.electronjs.org/docs/latest/api/accelerator).
const ACCELERATOR_KEYS: Record<string, string> = {
  ...PUNCTUATION,
  Space: 'Space',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Enter: 'Return',
  Escape: 'Escape',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  PrintScreen: 'PrintScreen',
  CapsLock: 'Capslock',
  NumLock: 'Numlock',
  ScrollLock: 'Scrolllock',
  NumpadDecimal: 'numdec',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  AudioVolumeUp: 'VolumeUp',
  AudioVolumeDown: 'VolumeDown',
  AudioVolumeMute: 'VolumeMute',
  MediaTrackNext: 'MediaNextTrack',
  MediaTrackPrevious: 'MediaPreviousTrack',
  MediaStop: 'MediaStop',
  MediaPlayPause: 'MediaPlayPause',
};

function acceleratorKey(code: string): string | null {
  let match = /^Key([A-Z])$/.exec(code);
  if (match) return match[1];
  match = /^Digit([0-9])$/.exec(code);
  if (match) return match[1];
  match = /^Numpad([0-9])$/.exec(code);
  if (match) return `num${match[1]}`;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return ACCELERATOR_KEYS[code] ?? null;
}

/**
 * Electron accelerator for globalShortcut, e.g. 'Control+Shift+M'. Ctrl maps to 'Control' (not
 * 'CommandOrControl') so the system-wide binding is the same key the window matches with ctrlKey;
 * Meta maps to 'Super' (the Windows key). Null when the key has no accelerator name.
 */
export function toAccelerator(shortcut: string): string | null {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return null;
  const key = acceleratorKey(parsed.code);
  if (!key) return null;
  return [
    parsed.ctrl && 'Control',
    parsed.shift && 'Shift',
    parsed.alt && 'Alt',
    parsed.meta && 'Super',
    key === '+' ? 'Plus' : key,
  ]
    .filter(Boolean)
    .join('+');
}

/**
 * The accelerator to register system-wide, or null when the shortcut is not safe to take from every
 * other app: it needs Ctrl, Alt or the Windows key (Shift alone only with a function key), matching
 * the desktop app's own rule.
 */
export function globalAccelerator(shortcut: string): string | null {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return null;
  const safe = parsed.ctrl || parsed.alt || parsed.meta || (parsed.shift && /^F\d{1,2}$/.test(parsed.code));
  return safe ? toAccelerator(shortcut) : null;
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');
// 1.1 (Linux app): Linux calls the Windows key Super.
const metaName = () =>
  isMac()
    ? 'Cmd'
    : typeof navigator !== 'undefined' && /Linux/.test(navigator.platform ?? '')
      ? 'Super'
      : 'Win';
/** 0.80: the key of Orbit's own shortcuts (Ctrl+K, Ctrl+F…) — Cmd on a Mac, as Mac apps do; Ctrl elsewhere. */
export const commandKeyName = () => (isMac() ? 'Cmd' : 'Ctrl');
/** That key, and not the other one, is held (on a Mac, Ctrl+K stays the text box's "delete to the end"). */
export const commandKey = (event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>) =>
  isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

/**
 * 0.62.1 (report 3): a mouse button as a shortcut — 'Mouse3' (middle), 'Mouse4' (back), 'Mouse5' (forward).
 * Returns the number the desktop's background hook uses (3–5), or null for a keyboard shortcut.
 */
export function mouseButtonOf(shortcut: string): 3 | 4 | 5 | null {
  const match = /^Mouse([345])$/.exec(shortcut);
  return match ? (Number(match[1]) as 3 | 4 | 5) : null;
}
/** The shortcut for a pressed mouse button (DOM numbering: 1 middle, 3 back, 4 forward), or null. */
export const mouseShortcutFromEvent = (event: Pick<MouseEvent, 'button'>) =>
  ({ 1: 'Mouse3', 3: 'Mouse4', 4: 'Mouse5' })[event.button] ?? null;
/**
 * 0.71.3 (the browser check-up): a browser goes back or forward a page when the mouse's back or forward button is let
 * go, so the website left mid-call when one was a shortcut. Call it on the press the shortcut used.
 */
export function keepPageOnRelease(event: Pick<MouseEvent, 'button'>) {
  if (event.button !== 3 && event.button !== 4) return;
  const button = event.button;
  window.addEventListener(
    'mouseup',
    (release) => {
      if (release.button === button) release.preventDefault();
    },
    { capture: true, once: true },
  );
}

const KEY_LABELS: Record<string, string> = {
  Mouse3: 'Middle mouse button',
  Mouse4: 'Mouse back button',
  Mouse5: 'Mouse forward button',
  Space: 'Space',
  Enter: 'Enter',
  Escape: 'Esc',
  Backspace: 'Backspace',
  Tab: 'Tab',
  CapsLock: 'Caps Lock',
  NumLock: 'Num Lock',
  ScrollLock: 'Scroll Lock',
  PrintScreen: 'Print Screen',
  ContextMenu: 'Menu',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  IntlBackslash: '\\',
  NumpadDecimal: 'Num .',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadEnter: 'Num Enter',
  AudioVolumeUp: 'Volume Up',
  AudioVolumeDown: 'Volume Down',
  AudioVolumeMute: 'Volume Mute',
  MediaTrackNext: 'Next Track',
  MediaTrackPrevious: 'Previous Track',
  MediaStop: 'Stop',
  MediaPlayPause: 'Play/Pause',
  ...PUNCTUATION,
};

/** Short display name for a KeyboardEvent.code, e.g. 'KeyM' → 'M', 'ControlLeft' → 'Left Ctrl'. */
export function keyLabel(code: string): string {
  if (!code) return '';
  let match = /^Key([A-Z])$/.exec(code);
  if (match) return match[1];
  match = /^Digit([0-9])$/.exec(code);
  if (match) return match[1];
  match = /^Numpad([0-9])$/.exec(code);
  if (match) return `Num ${match[1]}`;
  match = /^(Control|Shift|Alt|Meta|OS)(Left|Right)$/.exec(code);
  if (match) {
    const name =
      match[1] === 'Control' ? 'Ctrl' : match[1] === 'Meta' || match[1] === 'OS' ? metaName() : match[1];
    return `${match[2]} ${name}`;
  }
  if (code === 'AltGraph') return 'AltGr';
  return KEY_LABELS[code] ?? code;
}

/** Display text for a stored shortcut, e.g. 'Ctrl+Shift+KeyM' → 'Ctrl + Shift + M'. */
export function shortcutLabel(shortcut: string): string {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return '';
  return [
    parsed.ctrl && 'Ctrl',
    parsed.shift && 'Shift',
    parsed.alt && 'Alt',
    parsed.meta && metaName(),
    keyLabel(parsed.code),
  ]
    .filter(Boolean)
    .join(' + ');
}

/** Labels for the modifiers held right now (for a recorder that is waiting for the main key). */
export function heldModifiersLabel(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>,
) {
  return [
    event.ctrlKey && 'Ctrl',
    event.shiftKey && 'Shift',
    event.altKey && 'Alt',
    event.metaKey && metaName(),
  ]
    .filter(Boolean)
    .join(' + ');
}

// App and editing shortcuts a voice binding must not take over.
const RESERVED: Record<string, string> = {
  'Ctrl+KeyK': 'Ctrl + K opens search in Orbit.',
  'Ctrl+KeyF': 'Ctrl + F searches messages in Orbit.',
  'Ctrl+Shift+KeyL': 'Ctrl + Shift + L chooses the connection in the desktop app.',
  'Alt+ArrowLeft': 'Alt + Left goes back in Orbit.',
  'Alt+ArrowRight': 'Alt + Right goes forward in Orbit.',
  'Ctrl+KeyA': 'Ctrl + A selects text.',
  'Ctrl+KeyC': 'Ctrl + C copies text.',
  'Ctrl+KeyV': 'Ctrl + V pastes text.',
  'Ctrl+KeyX': 'Ctrl + X cuts text.',
  'Ctrl+KeyZ': 'Ctrl + Z undoes typing.',
  'Ctrl+KeyY': 'Ctrl + Y redoes typing.',
  'Ctrl+Slash': 'Ctrl + / shows the keyboard shortcuts in Orbit.',
};

/**
 * 0.81 (Day 1, gap day): Orbit's own shortcuts, for the list Ctrl+/ shows (and Settings → Help). Written like the call
 * shortcuts; Ctrl here is the command key (Cmd on a Mac, see commandKey). Where each is handled: Workspace.tsx (Ctrl+K,
 * Ctrl+F, back and forward), shortcutHelp.tsx (Ctrl+/), App.tsx (reload), the desktop app (Ctrl+Shift+L),
 * workspace/composer.tsx and messageArea.tsx (the message keys), workspace/messageCard.tsx (Shift).
 */
export const SHORTCUT_GROUPS = ['Navigation', 'Messages', 'Calls'] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];
export type AppShortcut = { group: ShortcutGroup; keys: string[]; action: string };
export const SHORTCUT_HELP = 'Ctrl+Slash';
export const APP_SHORTCUTS: AppShortcut[] = [
  { group: 'Navigation', keys: ['Ctrl+KeyK'], action: 'Jump to a chat, channel, server or person' },
  { group: 'Navigation', keys: ['Ctrl+KeyF'], action: 'Search messages in this chat' },
  { group: 'Navigation', keys: ['Alt+ArrowLeft', 'Mouse4'], action: 'Go back' },
  { group: 'Navigation', keys: ['Alt+ArrowRight', 'Mouse5'], action: 'Go forward' },
  { group: 'Navigation', keys: [SHORTCUT_HELP], action: 'Show keyboard shortcuts' },
  { group: 'Navigation', keys: ['Ctrl+KeyR', 'F5'], action: 'Reload Orbit' },
  { group: 'Navigation', keys: ['Ctrl+Shift+KeyL'], action: 'Choose the connection (desktop app)' },
  { group: 'Messages', keys: ['Enter'], action: 'Send your message' },
  { group: 'Messages', keys: ['Shift+Enter'], action: 'New line' },
  { group: 'Messages', keys: ['ArrowUp'], action: 'Edit your last message (in an empty message box)' },
  { group: 'Messages', keys: ['Escape'], action: 'Cancel a reply or edit, or jump to the newest messages' },
  { group: 'Messages', keys: ['Shift'], action: 'Hold over a message to edit, copy, pin or delete at once' },
];
/** A shortcut as the list shows it, its keys already written out ('Ctrl + K'). */
export type ShortcutRow = { group: ShortcutGroup; keys: string[]; action: string };
type CallKeys = {
  muteShortcut: string;
  deafenShortcut: string;
  clipShortcut: string;
  pushToTalk: boolean;
  pushToTalkKey: string;
};
/** Orbit's shortcuts, then your own call shortcuts as you set them in Settings (ones you cleared are left out). */
export function shortcutList(own: CallKeys): ShortcutRow[] {
  const app = APP_SHORTCUTS.map(({ group, keys, action }) => ({
    group,
    action,
    keys: keys.map((key) => shortcutLabel(isMac() ? key.replace(/^Ctrl\+/, 'Meta+') : key)),
  }));
  const calls: [string, string][] = [
    [own.muteShortcut, 'Mute or unmute'],
    [own.deafenShortcut, 'Deafen or undeafen'],
    [own.clipShortcut, 'Clip the screen share'],
    [own.pushToTalk ? own.pushToTalkKey : '', 'Push to talk (hold)'],
  ];
  return [
    ...app,
    ...calls
      .filter(([keys]) => shortcutLabel(keys))
      .map(([keys, action]) => ({ group: 'Calls' as const, action, keys: [shortcutLabel(keys)] })),
  ];
}
/** Why a shortcut cannot be used for mute/deafen, or '' when it is fine. */
export function reservedShortcutReason(shortcut: string): string {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return '';
  if (!parsed.ctrl && !parsed.alt && !parsed.meta && parsed.code === 'Escape')
    return 'Esc closes menus and dialogs.';
  if (!parsed.ctrl && !parsed.alt && !parsed.meta && ['Tab', 'Enter'].includes(parsed.code))
    return `${keyLabel(parsed.code)} is needed for typing and moving around the app.`;
  return RESERVED[formatShortcut(parsed)] ?? '';
}

const TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);
/** True when the keyboard focus is somewhere you type text (inputs, textareas, editable content). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const element = target as HTMLElement;
  if (element.isContentEditable) return true;
  const field = element.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  if (!field) return false;
  if (field instanceof HTMLInputElement) return !TEXT_INPUT_TYPES.has(field.type);
  return true;
}

/** Keys that type a character or edit/move the caret in a text field. */
export function editsText(code: string): boolean {
  return (
    /^(Key[A-Z]|Digit[0-9]|Numpad[0-9])$/.test(code) ||
    [
      'Space',
      'Enter',
      'NumpadEnter',
      'Tab',
      'Backspace',
      'Delete',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Home',
      'End',
      'IntlBackslash',
      'IntlRo',
      'IntlYen',
      'NumpadDecimal',
      'NumpadAdd',
      'NumpadSubtract',
      'NumpadMultiply',
      'NumpadDivide',
      ...Object.keys(PUNCTUATION),
    ].includes(code)
  );
}

/**
 * Whether a key press should be left to a focused text field instead of triggering a call shortcut:
 * plain (or Shift-only) typing keys are; anything with Ctrl, Alt or the Windows key is not.
 */
export function belongsToTextField(event: KeyLike & Pick<KeyboardEvent, 'target'>): boolean {
  return (
    !event.ctrlKey && !event.altKey && !event.metaKey && editsText(event.code) && isTypingTarget(event.target)
  );
}

// While a settings recorder waits for a key, call shortcuts must not fire and system-wide ones are
// suspended so the key reaches the recorder.
let capturing = 0;
/** True while a shortcut recorder is listening. */
export const isCapturingShortcut = () => capturing > 0;
/** Starts listening for a new binding; returns the function that ends it (safe to call twice). */
export function beginShortcutCapture(): () => void {
  capturing++;
  if (capturing === 1) suspendGlobalShortcuts(true);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    capturing = Math.max(0, capturing - 1);
    if (capturing === 0) suspendGlobalShortcuts(false);
  };
}
function suspendGlobalShortcuts(on: boolean) {
  try {
    void Promise.resolve(window.nexusDesktop?.voiceShortcuts?.suspend?.(on)).catch(() => undefined);
  } catch {
    // Older desktop builds have no shortcut bridge.
  }
}

/** Result of the last system-wide registration: true = active, false = could not be registered, null = unbound. */
export type GlobalShortcutStatus = Partial<Record<VoiceShortcutAction, boolean | null>>;
let globalStatus: GlobalShortcutStatus = {};
const statusListeners = new Set<() => void>();
export function setGlobalShortcutStatus(status: GlobalShortcutStatus) {
  globalStatus = status;
  for (const listener of statusListeners) listener();
}
const subscribeStatus = (listener: () => void) => {
  statusListeners.add(listener);
  return () => void statusListeners.delete(listener);
};
export function useGlobalShortcutStatus(): GlobalShortcutStatus {
  return useSyncExternalStore(
    subscribeStatus,
    () => globalStatus,
    () => globalStatus,
  );
}
