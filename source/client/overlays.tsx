// App-wide overlays: right-click menus, in-app confirm/prompt dialogs, the image viewer,
// the external-link check and the profile card. They replace native browser and Windows
// dialogs so every prompt matches the app. Open them from anywhere with the helpers below;
// <OverlayHost> renders them once inside the app shell.
import * as Dialog from '@radix-ui/react-dialog';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crown,
  Download,
  ExternalLink,
  MessageCircle,
  MoreHorizontal,
  Pencil,
  Plus,
  X,
} from 'lucide-react';
import type { Server, User } from '../shared/types';
import { t } from './i18n';
import { openedBlob } from './openedBlobs';
import { ProfileButtons, ProfilePlaying } from './games';
import { BadgeChips } from './badges';
import { ProfileMutuals, ProfileNote } from './profileExtras';
import { useBackCloses } from './phone';

export type MenuItem =
  | { type: 'separator' }
  | {
      type?: 'item';
      label: string;
      icon?: ReactNode;
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | {
      /** A toggle or one choice of a list. `keepOpen` leaves the menu open after selecting. */
      type: 'check';
      label: string;
      checked: boolean;
      onSelect: () => void;
      hint?: string;
      disabled?: boolean;
      keepOpen?: boolean;
      /** 0.72.1: drawn as an on/off switch, with `icon` on the left (the chat menu's groups). */
      look?: 'switch';
      icon?: ReactNode;
    }
  | {
      /** A range control (volume and similar). Changes apply live; the menu stays open. */
      type: 'slider';
      label: string;
      value: number;
      min: number;
      max: number;
      step?: number;
      onChange: (value: number) => void;
      format?: (value: number) => string;
    }
  /** 0.72.1 (the chat menu, design D): who the menu is about — picture, name, @username, one small action. */
  | {
      type: 'header';
      avatar: ReactNode;
      title: string;
      subtitle?: string;
      action?: { label: string; icon: ReactNode; onSelect: () => void };
    }
  /** 0.72.1: toggles side by side as small buttons (Mute voice · Mute soundboard); the menu stays open. */
  | { type: 'toggles'; toggles: { label: string; icon: ReactNode; checked: boolean; onSelect: () => void }[] }
  | { type: 'label'; label: string }
  /** A row of big labelled buttons for the actions used most (the message menu's top row). */
  | { type: 'tiles'; tiles: MenuTile[] }
  /** A named group that opens beside the menu (Save for later ›, Share ›). */
  | { type: 'group'; label: string; icon?: ReactNode; items: (MenuItem | false | null | undefined)[] };

export type MenuTile = {
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  /** Swaps the row for these emoji; `onSelect` then stays as "every emoji" (the + at the end). */
  emoji?: { choices: string[]; onPick: (emoji: string) => void };
};

type ConfirmRequest = {
  kind: 'confirm';
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  /** 0.81 (release): another word than Cancel (e.g. "Go back"). */
  cancelLabel?: string;
  danger: boolean;
  /** Just information: one button, no Cancel. */
  notice?: boolean;
  resolve: (confirmed: boolean) => void;
};
type PromptRequest = {
  kind: 'prompt';
  title: string;
  label: string;
  initial: string;
  maxLength?: number;
  confirmLabel: string;
  /** Session-1 fix (#5): a line under the field (e.g. a rule the person should know first). */
  note?: string;
  resolve: (value: string | null) => void;
};

type MenuAnchor = { top: number; bottom: number; left: number; right: number };
type OverlayState = {
  dialog: ConfirmRequest | PromptRequest | null;
  menu: {
    x: number;
    y: number;
    items: MenuItem[];
    id: number;
    /** Set by openMenuAt: the menu opens beside this box instead of at the pointer. */
    anchor?: MenuAnchor;
    /** Focus returns here when the menu is closed with the keyboard. */
    returnFocus?: HTMLElement;
  } | null;
  lightbox: { src: string; alt: string; name?: string } | null;
  profile: User | null;
  link: URL | null;
};

export const useOverlays = create<OverlayState>(() => ({
  dialog: null,
  menu: null,
  lightbox: null,
  profile: null,
  link: null,
}));

const shellContainer = () =>
  document.querySelector<HTMLElement>('.app-shell:not(.appearance-preview)') ?? undefined;

function settleDialog() {
  const current = useOverlays.getState().dialog;
  if (current?.kind === 'confirm') current.resolve(false);
  if (current?.kind === 'prompt') current.resolve(null);
}

/** In-app replacement for window.confirm. Resolves false when dismissed. */
export function confirmAction(options: {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  notice?: boolean;
}): Promise<boolean> {
  settleDialog();
  return new Promise((resolve) =>
    useOverlays.setState({
      dialog: {
        kind: 'confirm',
        title: options.title,
        body: options.body,
        confirmLabel: options.confirmLabel ?? 'Confirm',
        danger: options.danger ?? false,
        notice: options.notice,
        cancelLabel: options.cancelLabel,
        resolve,
      },
    }),
  );
}

/** In-app replacement for window.prompt. Resolves null when dismissed. */
export function promptText(options: {
  title: string;
  label: string;
  initial?: string;
  maxLength?: number;
  confirmLabel?: string;
  note?: string;
}): Promise<string | null> {
  settleDialog();
  return new Promise((resolve) =>
    useOverlays.setState({
      dialog: {
        kind: 'prompt',
        title: options.title,
        label: options.label,
        initial: options.initial ?? '',
        maxLength: options.maxLength,
        confirmLabel: options.confirmLabel ?? 'Save',
        note: options.note,
        resolve,
      },
    }),
  );
}

/** Drops empty entries and separators at the edges or next to each other. */
function cleanMenu<T extends MenuItem>(items: (T | false | null | undefined)[]) {
  const visible = items.filter(Boolean) as T[];
  return visible.filter(
    (item, index) =>
      item.type !== 'separator' ||
      (index > 0 && index < visible.length - 1 && visible[index + 1]?.type !== 'separator'),
  );
}
const isActionable = (item: MenuItem) => item.type !== 'separator' && item.type !== 'label';
type PlainMenuItem = Extract<MenuItem, { type?: 'item' }>;
const isPlainItem = (item: MenuItem): item is PlainMenuItem =>
  item.type === undefined || item.type === 'item';

let menuSequence = 0;
/** Opens a right-click menu at the pointer. Call from an onContextMenu handler. */
export function openContextMenu(
  event: { clientX: number; clientY: number; preventDefault: () => void; stopPropagation: () => void },
  items: (MenuItem | false | null | undefined)[],
) {
  const cleaned = cleanMenu(items);
  if (!cleaned.some(isActionable)) return;
  event.preventDefault();
  event.stopPropagation();
  useOverlays.setState({
    menu: {
      x: event.clientX,
      y: event.clientY,
      items: cleaned,
      id: ++menuSequence,
      returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : undefined,
    },
  });
}

/** Opens a menu next to an element, e.g. the small arrow beside a call control. */
export function openMenuAt(anchor: HTMLElement, items: (MenuItem | false | null | undefined)[]) {
  if (consumeDismissedAnchor(anchor)) return;
  const cleaned = cleanMenu(items);
  if (!cleaned.some(isActionable)) return;
  const box = anchor.getBoundingClientRect();
  useOverlays.setState({
    menu: {
      x: box.left,
      y: box.bottom,
      items: cleaned,
      id: ++menuSequence,
      anchor: { top: box.top, bottom: box.bottom, left: box.left, right: box.right },
      returnFocus: anchor,
    },
  });
}

export const closeContextMenu = () => useOverlays.setState({ menu: null });
/**
 * 0.67.3 (report 7): a right-click menu over a dialog isn't inside it. A press on the menu must not count as a press
 * outside the dialog (that closes the dialog), and Esc closes the menu before the dialog. Spread on Dialog.Content.
 */
export const dialogKeepsMenu = {
  onInteractOutside: (event: Event) => {
    if (event.target instanceof Element && event.target.closest('.context-menu')) event.preventDefault();
  },
  onEscapeKeyDown: (event: KeyboardEvent) => {
    if (!useOverlays.getState().menu) return;
    event.preventDefault();
    closeContextMenu();
  },
};

// 0.62: a menu item can open a second menu (times, lengths) where the first one was opened.
let lastPointer = { x: 0, y: 0 };
if (typeof window !== 'undefined')
  window.addEventListener('pointerdown', (event) => (lastPointer = { x: event.clientX, y: event.clientY }), true);
export const openMenuAtPointer = (items: (MenuItem | false | null | undefined)[]) =>
  openContextMenu(
    { clientX: lastPointer.x, clientY: lastPointer.y, preventDefault: () => undefined, stopPropagation: () => undefined },
    items,
  );

const notifyText = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));

/** Copies a picture to the clipboard as PNG (what other apps paste most reliably). */
export async function copyImage(src: string) {
  try {
    // 0.68.1: a picture from an encrypted chat is already opened here (the page may not fetch blob: addresses).
    let blob = openedBlob(src);
    if (!blob) {
      const response = await fetch(src, { credentials: 'include' });
      if (!response.ok) throw new Error('fetch');
      blob = await response.blob();
    }
    if (blob.type !== 'image/png') {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
      blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('convert'))), 'image/png'),
      );
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    notifyText('Image copied');
  } catch {
    notifyText('Could not copy the image');
  }
}

/** Saves a file; the desktop app asks where. */
export function saveFile(src: string, name: string) {
  const link = document.createElement('a');
  link.href = src;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

/** Right-click items for a picture (messages, image viewer). */
export function imageMenu(src: string, name: string): MenuItem[] {
  return [
    { label: 'Copy image', icon: <Copy size={16} />, onSelect: () => void copyImage(src) },
    { label: 'Save image as…', icon: <Download size={16} />, onSelect: () => saveFile(src, name) },
  ];
}
export const openLightbox = (src: string, alt: string, name?: string) =>
  useOverlays.setState({ lightbox: { src, alt, name } });
export const openProfile = (user: User) => useOverlays.setState({ profile: user });

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fall back to the selection-based copy, which works without clipboard permission.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  }
}

const trustedHostsKey = 'nexus-trusted-link-hosts';
function trustedHosts(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(trustedHostsKey) ?? '[]');
    return Array.isArray(stored) ? stored.filter((host) => typeof host === 'string') : [];
  } catch {
    return [];
  }
}
function trustHost(host: string) {
  try {
    localStorage.setItem(trustedHostsKey, JSON.stringify([...new Set([...trustedHosts(), host])]));
  } catch {
    // Without storage the link still opens; it will just ask again next time.
  }
}
function launchExternal(href: string) {
  if (window.nexusDesktop?.openExternal) void window.nexusDesktop.openExternal(href).catch(() => {});
  else window.open(href, '_blank', 'noopener,noreferrer');
}

/** Opens a web link after an in-app check, unless the user already trusts its site. */
export function openExternal(href: string) {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  if (trustedHosts().includes(url.hostname)) launchExternal(url.href);
  else useOverlays.setState({ link: url });
}

export type PresenceState = 'online' | 'idle' | 'dnd' | 'offline';
export function presenceOf(
  user: Pick<User, 'id' | 'status' | 'away'>,
  online: Set<string>,
  meId?: string,
): PresenceState {
  if (user.status === 'invisible') return 'offline';
  if (user.id !== meId && !online.has(user.id)) return 'offline';
  // 0.53 (#27): away from the PC while Online shows as idle (a chosen status like Do not disturb stays).
  if (user.status === 'online' && user.away) return 'idle';
  return user.status;
}
/**
 * 0.58 (session 2 #4, #11): the one line under someone's name — "Playing X" while a game runs, else their
 * activity text while it lasts, and nothing at all while they're offline.
 */
export function activityLine(
  user: Pick<User, 'playing' | 'activityText' | 'activityExpiresAt'>,
  presence: PresenceState,
) {
  if (presence === 'offline') return '';
  if (user.playing) return `Playing ${user.playing.name}`;
  return user.activityText && (!user.activityExpiresAt || user.activityExpiresAt > Date.now())
    ? user.activityText
    : '';
}
/** 0.59 bugs (#3): the same line, drawn with the game's name in bold ("Playing **VALORANT**"). */
export function ActivityLine({
  user,
  presence,
}: {
  user: Pick<User, 'playing' | 'activityText' | 'activityExpiresAt'>;
  presence: PresenceState;
}) {
  const text = activityLine(user, presence);
  if (!text) return null;
  return user.playing ? (
    <>
      Playing <strong className="activity-game">{user.playing.name}</strong>
    </>
  ) : (
    <>{text}</>
  );
}
export const presenceLabel: Record<PresenceState, string> = {
  online: 'Online',
  idle: 'Idle',
  dnd: 'Do not disturb',
  offline: 'Offline',
};

/** Everything the arrow keys move between, in document order. */
const NAVIGABLE =
  '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled), input[type="range"]:not(:disabled)';

// Pressing the arrow button of an open anchored menu closes it (pointerdown) and would then
// reopen it (click). Remember that press briefly so the click toggles the menu shut instead.
let dismissedAnchor: { element: HTMLElement; until: number } | null = null;
function consumeDismissedAnchor(anchor: HTMLElement) {
  const dismissed = dismissedAnchor;
  dismissedAnchor = null;
  return !!dismissed && dismissed.element === anchor && dismissed.until > performance.now();
}

function MenuSlider({ item }: { item: Extract<MenuItem, { type: 'slider' }> }) {
  const [value, setValue] = useState(item.value);
  const id = useId();
  const text = item.format ? item.format(value) : String(value);
  const range = item.max - item.min || 1;
  return (
    <div className="context-menu-slider" role="group" aria-labelledby={`${id}-label`}>
      <div className="context-menu-slider-head">
        <label id={`${id}-label`} htmlFor={id}>
          {t(item.label)}
        </label>
        <output htmlFor={id}>{text}</output>
      </div>
      <input
        id={id}
        type="range"
        min={item.min}
        max={item.max}
        step={item.step ?? 1}
        value={value}
        aria-valuetext={text}
        style={{ '--fill': `${((value - item.min) / range) * 100}%` } as CSSProperties}
        onChange={(event) => {
          const next = Number(event.target.value);
          setValue(next);
          item.onChange(next);
        }}
      />
    </div>
  );
}

function MenuPanel({ menu }: { menu: NonNullable<OverlayState['menu']> }) {
  const ref = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; origin: string } | null>(null);
  // Toggles that keep the menu open show their new state right away.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  // A group (Save for later ›) open beside the menu; `focus` when it was opened with the keyboard.
  const [group, setGroup] = useState<{ index: number; box: DOMRect; focus: boolean } | null>(null);
  // The tiles row swapped for its emoji (React).
  const [emojiRow, setEmojiRow] = useState<number | null>(null);
  useEffect(() => {
    if (emojiRow !== null) ref.current?.querySelector<HTMLElement>('[data-emoji]')?.focus();
  }, [emojiRow]);
  const openGroup = (index: number, button: HTMLElement, focus: boolean) =>
    setGroup({ index, box: button.getBoundingClientRect(), focus });
  const closeGroup = () => {
    if (!group) return;
    setGroup(null);
    ref.current?.querySelector<HTMLElement>(`[data-group="${group.index}"]`)?.focus();
  };
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // 0.53 (#25): the layout size, not getBoundingClientRect — that one is shrunk by the opening
    // animation's scale, so menus near the right edge were placed too far right and ran off the screen.
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    if (menu.anchor) {
      const anchor = menu.anchor;
      const spaceBelow = window.innerHeight - anchor.bottom - 6;
      const spaceAbove = anchor.top - 6;
      // Controls in the lower half (the call bar) open upwards, like Discord.
      const fitsAbove = spaceAbove >= height + 8;
      const fitsBelow = spaceBelow >= height + 8;
      const above =
        anchor.top > window.innerHeight / 2
          ? fitsAbove || (!fitsBelow && spaceAbove > spaceBelow)
          : !fitsBelow && (fitsAbove || spaceAbove > spaceBelow);
      // No room to the right of the button: line the menu up with the button's right edge instead.
      const alignRight = anchor.left + width + 8 > window.innerWidth;
      setPosition({
        left: Math.min(maxLeft, Math.max(8, alignRight ? anchor.right - width : anchor.left)),
        top: Math.min(maxTop, Math.max(8, above ? anchor.top - 6 - height : anchor.bottom + 6)),
        origin: `${above ? 'bottom' : 'top'} ${alignRight ? 'right' : 'left'}`,
      });
    } else {
      const flipX = menu.x + width + 8 > window.innerWidth;
      const flipY = menu.y + height + 8 > window.innerHeight;
      setPosition({
        left: Math.min(maxLeft, Math.max(8, flipX ? menu.x - width : menu.x)),
        top: Math.min(maxTop, Math.max(8, flipY ? menu.y - height : menu.y)),
        origin: `${flipY ? 'bottom' : 'top'} ${flipX ? 'right' : 'left'}`,
      });
    }
    element.querySelector<HTMLElement>(NAVIGABLE)?.focus();
  }, [menu]);
  useEffect(() => {
    const close = (event: Event) => {
      // Pointer presses and wheel turns inside the menu (sliders, scrolling) keep it open.
      if (
        (event.type === 'pointerdown' || event.type === 'wheel') &&
        (ref.current?.contains(event.target as Node) || groupRef.current?.contains(event.target as Node))
      )
        return;
      if (event.type === 'pointerdown' && menu.anchor && menu.returnFocus?.contains(event.target as Node))
        dismissedAnchor = { element: menu.returnFocus, until: performance.now() + 600 };
      closeContextMenu();
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    window.addEventListener('wheel', close, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('wheel', close);
    };
  }, [menu]);
  const closeWithKeyboard = () => {
    closeContextMenu();
    if (menu.returnFocus?.isConnected) menu.returnFocus.focus();
  };
  const keyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(NAVIGABLE) ?? [])];
    const active = document.activeElement as HTMLElement | null;
    const index = active ? items.indexOf(active) : -1;
    const onSlider = active instanceof HTMLInputElement && active.type === 'range';
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeWithKeyboard();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Up/Down always move between items; a focused slider changes with Left/Right.
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if ((event.key === 'Home' || event.key === 'End') && !onSlider) {
      event.preventDefault();
      (event.key === 'Home' ? items[0] : items.at(-1))?.focus();
    } else if (event.key === 'Tab') {
      event.preventDefault();
    } else if (event.key === 'ArrowRight' && active?.dataset.group !== undefined) {
      event.preventDefault();
      openGroup(Number(active.dataset.group), active, true);
    }
  };
  const tilesRow = (item: Extract<MenuItem, { type: 'tiles' }>, index: number) => {
    const reacting = emojiRow === index ? item.tiles.find((tile) => tile.emoji) : undefined;
    if (reacting?.emoji) {
      const { choices, onPick } = reacting.emoji;
      return (
        <div key={`tiles-${index}`} className="context-menu-tiles emoji" role="group" aria-label={t(reacting.label)}>
          <button type="button" role="menuitem" aria-label={t('Back')} onClick={() => setEmojiRow(null)}>
            <ChevronLeft size={16} aria-hidden="true" />
          </button>
          {choices.map((emoji) => (
            <button
              key={emoji}
              type="button"
              role="menuitem"
              data-emoji=""
              aria-label={`${t(reacting.label)} ${emoji}`}
              onClick={() => {
                closeContextMenu();
                onPick(emoji);
              }}
            >
              {emoji}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            aria-label={t('Every emoji')}
            title={t('Every emoji')}
            onClick={() => {
              closeContextMenu();
              reacting.onSelect();
            }}
          >
            <Plus size={16} aria-hidden="true" />
          </button>
        </div>
      );
    }
    return (
      <div key={`tiles-${index}`} className="context-menu-tiles" role="group">
        {item.tiles.map((tile) => (
          <button
            key={tile.label}
            type="button"
            role="menuitem"
            onClick={() => {
              if (tile.emoji) return setEmojiRow(index);
              closeContextMenu();
              tile.onSelect();
            }}
          >
            <span aria-hidden="true">{tile.icon}</span>
            <span>{t(tile.label)}</span>
          </button>
        ))}
      </div>
    );
  };
  // One entry of the menu, or of the group open beside it (`inGroup`).
  const entry = (item: MenuItem, index: number, inGroup: boolean): ReactNode => {
    if (item.type === 'separator')
      return <div key={`separator-${index}`} className="context-menu-separator" role="separator" />;
    if (item.type === 'label')
      return (
        <div key={`label-${index}`} className="context-menu-heading" role="presentation">
          {t(item.label)}
        </div>
      );
    if (item.type === 'header') {
      if (inGroup) return null;
      const action = item.action;
      return (
        <div key={`header-${index}`} className="context-menu-header">
          <span className="context-menu-header-avatar" aria-hidden="true">
            {item.avatar}
          </span>
          <span className="context-menu-header-names">
            <strong>{item.title}</strong>
            {item.subtitle && <span>{item.subtitle}</span>}
          </span>
          {action && (
            <button
              type="button"
              role="menuitem"
              aria-label={t(action.label)}
              title={t(action.label)}
              onClick={() => {
                closeContextMenu();
                action.onSelect();
              }}
            >
              {action.icon}
            </button>
          )}
        </div>
      );
    }
    if (item.type === 'toggles')
      return (
        <div key={`toggles-${index}`} className="context-menu-toggles" role="group">
          {item.toggles.map((toggle, number) => {
            const key = `${inGroup ? `group${group?.index}-` : ''}${index}-${number}`;
            const checked = toggled[key] ?? toggle.checked;
            return (
              <button
                key={toggle.label}
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                onClick={() => {
                  setToggled((current) => ({ ...current, [key]: !checked }));
                  toggle.onSelect();
                }}
              >
                <span aria-hidden="true">{toggle.icon}</span>
                <span>{t(toggle.label)}</span>
              </button>
            );
          })}
        </div>
      );
    if (item.type === 'slider') return <MenuSlider key={`slider-${index}`} item={item} />;
    if (item.type === 'tiles') return inGroup ? null : tilesRow(item, index);
    if (item.type === 'group') {
      if (inGroup || !cleanMenu(item.items).some(isActionable)) return null;
      const open = group?.index === index;
      return (
        <button
          key={`group-${index}`}
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={open}
          data-group={index}
          className={open ? 'open' : undefined}
          onClick={(event) => openGroup(index, event.currentTarget, event.detail === 0)}
        >
          <span className="context-menu-icon" aria-hidden="true">
            {item.icon}
          </span>
          <span className="context-menu-label">{t(item.label)}</span>
          <ChevronRight size={15} className="context-menu-chevron" aria-hidden="true" />
        </button>
      );
    }
    // 0.72.1 (review): which group too — two groups can have a toggle at the same place.
    const toggleKey = `${inGroup ? `group${group?.index}-` : ''}${index}`;
    if (item.type === 'check') {
      const checked = toggled[toggleKey] ?? item.checked;
      return (
        <button
          key={`${t(item.label)}-${index}`}
          type="button"
          role="menuitemcheckbox"
          aria-checked={checked}
          className={item.look === 'switch' ? 'context-menu-check switch' : 'context-menu-check'}
          disabled={item.disabled}
          onClick={() => {
            if (item.keepOpen) setToggled((current) => ({ ...current, [toggleKey]: !checked }));
            else closeContextMenu();
            item.onSelect();
          }}
        >
          <span className="context-menu-icon" aria-hidden="true">
            {item.look === 'switch' ? item.icon : checked && <Check size={15} strokeWidth={2.6} />}
          </span>
          <span className="context-menu-label">{t(item.label)}</span>
          {item.hint && <kbd>{item.hint}</kbd>}
          {item.look === 'switch' && <span className="context-menu-switch" aria-hidden="true" />}
        </button>
      );
    }
    return (
      <button
        key={`${t(item.label)}-${index}`}
        type="button"
        role="menuitem"
        className={item.danger ? 'danger' : undefined}
        disabled={item.disabled}
        onClick={() => {
          closeContextMenu();
          item.onSelect();
        }}
      >
        <span className="context-menu-icon" aria-hidden="true">
          {item.icon}
        </span>
        <span className="context-menu-label">{t(item.label)}</span>
        {item.hint && <kbd>{item.hint}</kbd>}
      </button>
    );
  };
  const openItem = group ? menu.items[group.index] : undefined;
  return (
    <>
      <div
        ref={ref}
        className="context-menu"
        role="menu"
        aria-orientation="vertical"
        style={{
          left: position?.left ?? menu.x,
          top: position?.top ?? menu.y,
          transformOrigin: position?.origin,
          visibility: position ? 'visible' : 'hidden',
        }}
        onKeyDown={keyDown}
        onContextMenu={(event) => event.preventDefault()}
        onPointerOver={(event) => {
          // A mouse resting on a group opens it; resting on anything else closes it.
          if (event.pointerType !== 'mouse') return;
          const target = (event.target as Element).closest<HTMLElement>('[role^="menuitem"]');
          if (!target) return;
          if (target.dataset.group === undefined) setGroup(null);
          else if (group?.index !== Number(target.dataset.group))
            openGroup(Number(target.dataset.group), target, false);
        }}
      >
        {menu.items.map((item, index) => entry(item, index, false))}
      </div>
      {group && openItem?.type === 'group' && (
        <MenuGroupPanel
          key={group.index}
          panelRef={groupRef}
          box={group.box}
          focus={group.focus}
          label={openItem.label}
          onBack={closeGroup}
        >
          {cleanMenu(openItem.items).map((item, index) => entry(item, index, true))}
        </MenuGroupPanel>
      )}
    </>
  );
}

/** A group's own small menu beside the main one: Left or Esc goes back to it. */
function MenuGroupPanel({
  panelRef,
  box,
  focus,
  label,
  onBack,
  children,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  box: DOMRect;
  focus: boolean;
  label: string;
  onBack: () => void;
  children: ReactNode;
}) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const element = panelRef.current;
    if (!element) return;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    // Beside the group's line: to the right when it fits, otherwise to the left.
    const left = box.right + 4 + width + 8 <= window.innerWidth ? box.right + 4 : Math.max(8, box.left - 4 - width);
    const top = Math.min(Math.max(8, box.top - 7), Math.max(8, window.innerHeight - height - 8));
    setPosition({ left, top });
    if (focus) element.querySelector<HTMLElement>(NAVIGABLE)?.focus();
  }, [box, focus, panelRef]);
  const keyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(panelRef.current?.querySelectorAll<HTMLElement>(NAVIGABLE) ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onBack();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      (event.key === 'Home' ? items[0] : items.at(-1))?.focus();
    } else if (event.key === 'Tab') {
      event.preventDefault();
    }
  };
  return (
    <div
      ref={panelRef}
      className="context-menu context-menu-group"
      role="menu"
      aria-label={t(label)}
      style={{ left: position?.left ?? box.right, top: position?.top ?? box.top, visibility: position ? 'visible' : 'hidden' }}
      onKeyDown={keyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}

function ContextMenuLayer() {
  const menu = useOverlays((state) => state.menu);
  // In fullscreen only the fullscreen element is visible, so menus render inside it.
  const [fullscreenHost, setFullscreenHost] = useState<Element | null>(() =>
    typeof document === 'undefined' ? null : document.fullscreenElement,
  );
  useEffect(() => {
    const changed = () => {
      setFullscreenHost(document.fullscreenElement);
      closeContextMenu();
    };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  useBackCloses(!!menu, closeContextMenu);
  if (!menu) return null;
  const panel = <MenuPanel key={menu.id} menu={menu} />;
  return fullscreenHost?.isConnected ? createPortal(panel, fullscreenHost) : panel;
}

function OverlayDialog({
  open,
  onClose,
  title,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  className?: string;
  children: ReactNode;
}) {
  useBackCloses(open, onClose);
  return (
    <Dialog.Root open={open} onOpenChange={(value) => !value && onClose()}>
      <Dialog.Portal container={shellContainer()}>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          aria-modal="true"
          className={`modal-content ${className ?? ''}`.trim()}
          {...dialogKeepsMenu}
        >
          <div className="modal-head">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="Close">
              <X size={19} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DialogLayer() {
  const dialog = useOverlays((state) => state.dialog);
  const [value, setValue] = useState('');
  useEffect(() => {
    if (dialog?.kind === 'prompt') setValue(dialog.initial);
  }, [dialog]);
  const finish = (result: boolean) => {
    if (!dialog) return;
    useOverlays.setState({ dialog: null });
    if (dialog.kind === 'confirm') dialog.resolve(result);
    else dialog.resolve(result && value.trim() ? value.trim() : null);
  };
  return (
    <OverlayDialog
      open={!!dialog}
      onClose={() => finish(false)}
      title={t(dialog?.title ?? '')}
      className="confirm-dialog"
    >
      {dialog && (
        <form
          className="modal-form"
          onSubmit={(event) => {
            event.preventDefault();
            finish(true);
          }}
        >
          {dialog.kind === 'confirm' ? (
            dialog.body && <div className="modal-copy">{dialog.body}</div>
          ) : (
            <>
              <label className="field">
                <span>{dialog.label}</span>
                <input
                  autoFocus
                  value={value}
                  maxLength={dialog.maxLength}
                  onChange={(event) => setValue(event.target.value)}
                />
              </label>
              {dialog.note && <p className="settings-help">{dialog.note}</p>}
            </>
          )}
          <div className="dialog-actions">
            {!(dialog.kind === 'confirm' && dialog.notice) && (
              <button type="button" className="secondary-button" onClick={() => finish(false)}>
                {t((dialog.kind === 'confirm' && dialog.cancelLabel) || 'Cancel')}
              </button>
            )}
            <button
              type="submit"
              autoFocus={dialog.kind === 'confirm'}
              className={
                dialog.kind === 'confirm' && dialog.danger ? 'danger-button solid' : 'primary-button'
              }
              disabled={dialog.kind === 'prompt' && !value.trim()}
            >
              {t(dialog.confirmLabel)}
            </button>
          </div>
        </form>
      )}
    </OverlayDialog>
  );
}

function LinkLayer() {
  const link = useOverlays((state) => state.link);
  const [trust, setTrust] = useState(false);
  useEffect(() => setTrust(false), [link]);
  const close = () => useOverlays.setState({ link: null });
  return (
    <OverlayDialog open={!!link} onClose={close} title="Leaving Orbit" className="confirm-dialog link-dialog">
      {link && (
        <form
          className="modal-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (trust) trustHost(link.hostname);
            close();
            launchExternal(link.href);
          }}
        >
          <p className="modal-copy">
            This link opens <strong>{link.hostname}</strong> in your browser. Only continue if you trust it.
          </p>
          <code className="link-dialog-url">{link.href}</code>
          <label className="check-row">
            <input type="checkbox" checked={trust} onChange={(event) => setTrust(event.target.checked)} />
            Always open links from {link.hostname} without asking
          </label>
          <div className="dialog-actions">
            <button type="button" className="secondary-button" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="primary-button" autoFocus>
              <ExternalLink size={16} /> Open link
            </button>
          </div>
        </form>
      )}
    </OverlayDialog>
  );
}

function LightboxLayer() {
  const lightbox = useOverlays((state) => state.lightbox);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const close = () => {
    setMenuAt(null);
    useOverlays.setState({ lightbox: null });
  };
  const fileName = lightbox?.name || lightbox?.alt || 'image.png';
  useBackCloses(!!lightbox, close);
  return (
    <Dialog.Root open={!!lightbox} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal container={shellContainer()}>
        <Dialog.Overlay className="lightbox-overlay" />
        <Dialog.Content
          className="lightbox"
          aria-describedby={undefined}
          onClick={() => (menuAt ? setMenuAt(null) : close())}
          onEscapeKeyDown={(event) => {
            if (!menuAt) return;
            event.preventDefault();
            setMenuAt(null);
          }}
        >
          <Dialog.Title className="visually-hidden">
            {lightbox?.name ?? lightbox?.alt ?? 'Image'}
          </Dialog.Title>
          {lightbox && (
            <>
              <img
                src={lightbox.src}
                alt={lightbox.alt}
                onClick={(event) => {
                  event.stopPropagation();
                  setMenuAt(null);
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setMenuAt({
                    x: Math.min(event.clientX, window.innerWidth - 230),
                    y: Math.min(event.clientY, window.innerHeight - 110),
                  });
                }}
              />
              {menuAt && (
                <div
                  className="context-menu lightbox-menu"
                  role="menu"
                  style={{ left: menuAt.x, top: menuAt.y }}
                  onClick={(event) => event.stopPropagation()}
                  onContextMenu={(event) => event.preventDefault()}
                >
                  {imageMenu(lightbox.src, fileName).map((item) =>
                    item.type === undefined || item.type === 'item' ? (
                      <button
                        key={t(item.label)}
                        type="button"
                        role="menuitem"
                        autoFocus={item.label === 'Copy image'}
                        onClick={() => {
                          setMenuAt(null);
                          item.onSelect();
                        }}
                      >
                        <span className="context-menu-icon" aria-hidden="true">
                          {item.icon}
                        </span>
                        <span className="context-menu-label">{t(item.label)}</span>
                      </button>
                    ) : null,
                  )}
                </div>
              )}
              <div className="lightbox-bar" onClick={(event) => event.stopPropagation()}>
                {lightbox.name && <span>{lightbox.name}</span>}
                <a
                  className="icon-button"
                  href={lightbox.src}
                  download={lightbox.name ?? ''}
                  title="Download"
                >
                  <Download size={18} />
                </a>
                <Dialog.Close className="icon-button" aria-label="Close image">
                  <X size={20} />
                </Dialog.Close>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ProfileLayer({
  users,
  me,
  presence,
  servers = [],
  currentServerId,
  features = [],
  onMessage,
  onEditProfile,
  userMenu,
}: {
  users: User[];
  me: User;
  presence: Set<string>;
  servers?: Server[];
  currentServerId?: string;
  onMessage: (user: User) => void;
  onEditProfile: () => void;
  /** 0.81: what this host can do (bootstrap features). */
  features?: string[];
  userMenu: (user: User) => (MenuItem | false)[];
}) {
  const requested = useOverlays((state) => state.profile);
  const user = requested ? (users.find((entry) => entry.id === requested.id) ?? requested) : null;
  const close = () => useOverlays.setState({ profile: null });
  useBackCloses(!!user, close);
  const state = user ? presenceOf(user, presence, me.id) : 'offline';
  // 0.59 bugs (#4): the bubble is the status text they set; the game they play shows under Games.
  const activity = user ? activityLine({ ...user, playing: null }, state) : '';
  const isMe = user?.id === me.id;
  // 0.50: server roles. 0.53 (#5): only inside a server, and only that server's roles.
  const roleGroups = user
    ? servers
        .filter((server) => !!currentServerId && server.id === currentServerId)
        .map((server) => ({
          server,
          owner: server.ownerId === user.id,
          roles: server.roles
            .filter((role) => role.memberIds.includes(user.id))
            .sort(
              (first, second) => first.position - second.position || first.name.localeCompare(second.name),
            ),
        }))
        .filter((group) => group.owner || group.roles.length)
    : [];
  const shape = user?.avatarShape && user.avatarShape !== 'rounded' ? user.avatarShape : undefined;
  return (
    <Dialog.Root open={!!user} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal container={shellContainer()}>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="modal-content profile-card" aria-describedby={undefined} {...dialogKeepsMenu}>
          {user && (
            <>
              <Dialog.Title className="visually-hidden">{`${user.displayName}'s profile`}</Dialog.Title>
              <div className="profile-card-banner">
                {user.bannerUrl && <img src={user.bannerUrl} alt="" />}
                <Dialog.Close className="icon-button profile-card-close" aria-label="Close profile">
                  <X size={18} />
                </Dialog.Close>
              </div>
              <div className="profile-card-head">
                <button
                  type="button"
                  className={`profile-card-avatar presence-${state}`}
                  data-shape={shape}
                  aria-label={user.avatarUrl ? `View ${user.displayName}'s picture` : user.displayName}
                  disabled={!user.avatarUrl}
                  onClick={() =>
                    user.avatarUrl && openLightbox(user.avatarUrl, user.displayName, `${user.username}.png`)
                  }
                >
                  <span className="profile-card-picture" data-shape={shape}>
                    {user.avatarUrl ? <img src={user.avatarUrl} alt="" /> : initialsOf(user.displayName)}
                  </span>
                  <i className="presence-dot" aria-hidden="true" title={presenceLabel[state]} />
                </button>
                {activity && (
                  <div className="activity-bubble" role="note" aria-label={`Activity: ${activity}`}>
                    <span>{activity}</span>
                  </div>
                )}
              </div>
              <div className="profile-card-body">
                <h2>
                  <span>{user.displayName}</span>
                </h2>
                <p className="profile-card-handle">@{user.username}</p>
                {/* 0.81 (Day 1, gap day) */}
                {user.pronouns && (
                  <p className="profile-card-handle profile-card-pronouns">{user.pronouns}</p>
                )}
                {/* 0.59 bugs (#11): the name above is your nickname for them. */}
                {user.realName && (
                  <p className="profile-card-handle profile-card-realname">
                    {user.realName} · your nickname for them is only for you
                  </p>
                )}
                {/* 0.65 (Day 1) */}
                <BadgeChips user={user} />
                <p className={`profile-card-status presence-${state}`}>
                  <i className="presence-dot" aria-hidden="true" />
                  {presenceLabel[state]}
                </p>
                {/* 0.60 bugs (#1): never "Playing now" for someone who shows as offline (invisible). */}
                {(isMe || state !== 'offline') && <ProfilePlaying user={user} />}
                <ProfileButtons key={user.id} user={user} showPlaying={isMe || state !== 'offline'} />
                {user.bio && (
                  <section>
                    <h3>About me</h3>
                    <p className="profile-card-bio">{user.bio}</p>
                  </section>
                )}
                {roleGroups.length > 0 && (
                  <section>
                    <h3>Roles</h3>
                    {roleGroups.map(({ server, owner, roles }) => (
                      <div
                        key={server.id}
                        className="profile-card-roles"
                        aria-label={`Roles in ${server.name}`}
                      >
                        {owner && (
                          <span className="profile-role owner">
                            <Crown size={11} aria-hidden="true" /> Owner
                          </span>
                        )}
                        {roles.map((role) => (
                          <span key={role.id} className="profile-role" title={role.name}>
                            {role.name}
                          </span>
                        ))}
                      </div>
                    ))}
                  </section>
                )}
                {/* 0.59 (#9): the day and month, when they show it (never the year). */}
                {user.birthday && (
                  <section>
                    <h3>Birthday</h3>
                    <p>
                      🎂{' '}
                      {new Date(2000, user.birthday.month - 1, user.birthday.day).toLocaleDateString(
                        undefined,
                        {
                          day: 'numeric',
                          month: 'long',
                        },
                      )}
                      {user.birthdayToday ? ' — today! 🎉' : ''}
                    </p>
                  </section>
                )}
                <section>
                  <h3>Member since</h3>
                  <p>{new Date(user.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</p>
                </section>
                {/* 0.81 (Day 1, gap day): never on your own card. */}
                {!isMe && features.includes('profile-extras') && (
                  <>
                    <ProfileMutuals
                      key={`mutuals:${user.id}`}
                      user={user}
                      users={users}
                      servers={servers}
                      onOpenUser={openProfile}
                      onClose={close}
                    />
                    <ProfileNote key={`note:${user.id}`} userId={user.id} />
                  </>
                )}
                <div className="profile-card-actions">
                  {isMe ? (
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => {
                        close();
                        onEditProfile();
                      }}
                    >
                      <Pencil size={16} /> Edit profile
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => {
                        close();
                        onMessage(user);
                      }}
                    >
                      <MessageCircle size={16} /> Message
                    </button>
                  )}
                  {!isMe && (
                    // A Radix menu nests inside the dialog's focus and dismiss layers.
                    <Dropdown.Root>
                      <Dropdown.Trigger
                        className="secondary-button icon-only"
                        aria-label={`More options for ${user.displayName}`}
                      >
                        <MoreHorizontal size={18} />
                      </Dropdown.Trigger>
                      <Dropdown.Portal container={shellContainer()}>
                        <Dropdown.Content className="context-menu in-dialog" align="end" sideOffset={6}>
                          {cleanMenu(
                            // Only plain actions and separators fit this compact menu (0.72.1: with a
                            // group's lines and the header's Copy username).
                            userMenu(user)
                              .flatMap((item): (MenuItem | false | null | undefined)[] =>
                                item && item.type === 'group'
                                  ? // Notifications' choices open a menu of their own, which this one can't (as before).
                                    item.label === 'Notifications'
                                    ? []
                                    : [{ type: 'separator' }, ...item.items]
                                  : item && item.type === 'header' && item.action
                                    ? [{ ...item.action }]
                                    : [item],
                              )
                              .filter(
                              (item): item is PlainMenuItem | { type: 'separator' } =>
                                !!item &&
                                (item.type === 'separator' ||
                                  (isPlainItem(item) && item.label !== 'Profile')),
                            ),
                          ).map((item, index) =>
                            item.type === 'separator' ? (
                              <Dropdown.Separator
                                key={`separator-${index}`}
                                className="context-menu-separator"
                              />
                            ) : (
                              <Dropdown.Item
                                key={t(item.label)}
                                asChild
                                disabled={item.disabled}
                                onSelect={() => {
                                  if (item.label === 'Message' || item.label === 'Block') close();
                                  item.onSelect();
                                }}
                              >
                                <button type="button" className={item.danger ? 'danger' : undefined}>
                                  <span className="context-menu-icon" aria-hidden="true">
                                    {item.icon}
                                  </span>
                                  <span className="context-menu-label">{t(item.label)}</span>
                                </button>
                              </Dropdown.Item>
                            ),
                          )}
                        </Dropdown.Content>
                      </Dropdown.Portal>
                    </Dropdown.Root>
                  )}
                </div>
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function initialsOf(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');
}

export function OverlayHost(props: {
  users: User[];
  me: User;
  presence: Set<string>;
  servers?: Server[];
  currentServerId?: string;
  onMessage: (user: User) => void;
  onEditProfile: () => void;
  /** 0.81: what this host can do (bootstrap features). */
  features?: string[];
  userMenu: (user: User) => (MenuItem | false)[];
}) {
  return (
    <>
      <ProfileLayer {...props} />
      <LightboxLayer />
      <LinkLayer />
      <DialogLayer />
      <ContextMenuLayer />
    </>
  );
}
