// 0.66.1 (settings redesign, concept A): Settings opens on a home screen — search, your profile, one card per
// topic and a few quick switches — and each topic is its own short page with a Back button. Every section stays
// mounted (so drafts and the Save bar keep working); the ones outside the open topic are only hidden.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  Activity,
  ArrowLeft,
  Bell,
  Check,
  ChevronRight,
  Laptop,
  LifeBuoy,
  Mic,
  Palette,
  Pin,
  Search,
  Shield,
  TriangleAlert,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import type { User } from '../shared/types';
import { t } from './i18n';
import { useUI } from './store';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { AnimatePresence, motion } from 'motion/react';

export type SettingsKnown = Record<string, { label: string; group: string; icon: LucideIcon }>;
export type SettingsSection = { label: string; group: string; icon: LucideIcon; element: HTMLElement };

/** Children of the settings pane that belong to no section (the home screen, the Save bar). */
const KEEP = '[data-settings-keep]';

/** The topics, in the order the home screen shows them. Section groups in SETTINGS_SECTIONS use these ids. */
export const SETTINGS_TOPICS: { id: string; icon: LucideIcon; about: string }[] = [
  { id: 'Account', icon: UserRound, about: 'Profile, picture, badges, password and devices' },
  { id: 'Look & feel', icon: Palette, about: 'Theme, colours, text size, language and emoji' },
  { id: 'Notifications', icon: Bell, about: 'Sounds, desktop notifications, focus and quiet hours' },
  {
    id: 'Privacy & safety',
    icon: Shield,
    about: 'Who can reach you, encryption, hidden chats and your birthday',
  },
  { id: 'Voice & video', icon: Mic, about: 'Microphone, camera, push-to-talk and screen sharing' },
  { id: 'This PC', icon: Laptop, about: 'Desktop app, games, updates, connection and storage' },
  { id: 'Help', icon: LifeBuoy, about: 'Report a problem or take the tour again' },
  { id: 'Server owner', icon: Activity, about: 'Health, accounts, sign-up, backups and app updates' },
];

export const settingsSectionOffset = (element: HTMLElement, pane: HTMLElement) =>
  element.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;

/** The sections of a settings pane: its first child (named `firstTitle`), then one per h3 heading. */
export function useSettingsSections(
  body: RefObject<HTMLElement | null>,
  known: SettingsKnown,
  firstTitle: string,
  /** The pane mounts after its dialog opens: pass it here so the sections are read once it's there. */
  pane: unknown = true,
) {
  const [sections, setSections] = useState<SettingsSection[]>([]);
  useEffect(() => {
    const pane = body.current;
    if (!pane) return;
    const read = () => {
      const first = [...pane.children].find((child) => !child.matches(KEEP)) as HTMLElement | undefined;
      if (!first) return;
      const next = [
        { title: firstTitle, element: first },
        ...[...pane.querySelectorAll<HTMLElement>('h3')]
          .filter((heading) => !heading.closest(KEEP))
          .map((heading) => ({ title: heading.textContent?.trim() ?? '', element: heading })),
      ].map(({ title, element }) => ({
        // "Reported chat messages (3)": the count isn't part of the section's name.
        ...(known[title.replace(/ \(\d+\)$/, '')] ?? { label: title, group: 'This PC', icon: Laptop }),
        element,
      }));
      setSections((previous) =>
        previous.length === next.length &&
        previous.every((section, index) => section.element === next[index].element)
          ? previous
          : next,
      );
    };
    read();
    // Desktop-only and permission-dependent sections appear after the first render.
    const observer = new MutationObserver(read);
    observer.observe(pane, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [body, known, firstTitle, pane]);
  return sections;
}

/**
 * Scrolls the pane to a section and lights it up. Sections still loading above it (lists, statuses) push it
 * down, so it follows until they're still for a second (5 s at most) or the person scrolls.
 */
export function jumpToSettingsSection(pane: HTMLElement, element: HTMLElement) {
  const jump = () => pane.scrollTo({ top: settingsSectionOffset(element, pane) - 18, behavior: 'instant' });
  jump();
  element.removeAttribute('data-jump');
  void element.offsetWidth;
  element.setAttribute('data-jump', '');
  const events = ['wheel', 'pointerdown', 'keydown', 'touchstart'];
  const follow = new ResizeObserver(() => {
    jump();
    window.clearTimeout(quiet);
    quiet = window.setTimeout(stop, 1000);
  });
  const stop = () => {
    follow.disconnect();
    window.clearTimeout(quiet);
    for (const type of events) pane.removeEventListener(type, stop);
  };
  let quiet = window.setTimeout(stop, 1000);
  for (const child of pane.children) follow.observe(child);
  for (const type of events) pane.addEventListener(type, stop);
  window.setTimeout(stop, 5000);
}

/** Which section each child of the pane belongs to: a child holding headings belongs to its first one. */
export function sectionsOfChildren(pane: HTMLElement, sections: SettingsSection[]) {
  const index = new Map<Element, number>(sections.map((section, position) => [section.element, position]));
  const owners = new Map<HTMLElement, number>();
  let current = 0;
  for (const child of pane.children) {
    if (child.matches(KEEP)) continue;
    const inside = [child, ...child.querySelectorAll('h3')].flatMap((element) => index.get(element) ?? []);
    owners.set(child as HTMLElement, inside[0] ?? current);
    if (inside.length) current = inside[inside.length - 1];
  }
  return owners;
}

/** Shows only the open topic's sections (none on the home screen) and opens Settings at a heading when asked. */
export function useSettingsTopic(
  body: RefObject<HTMLElement | null>,
  sections: SettingsSection[],
  topic: string | null,
  setTopic: (topic: string | null) => void,
) {
  const pending = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const pane = body.current;
    if (!pane) return;
    const apply = () => {
      for (const [child, owner] of sectionsOfChildren(pane, sections))
        child.toggleAttribute('data-topic-off', topic === null || sections[owner]?.group !== topic);
    };
    apply();
    // New children (a message under Storage, a section that loads late) get placed too.
    const observer = new MutationObserver(apply);
    observer.observe(pane, { childList: true });
    return () => observer.disconnect();
  }, [body, sections, topic]);
  // A topic opens at its top, or at the section that was asked for.
  useLayoutEffect(() => {
    const pane = body.current;
    if (!pane) return;
    const target = pending.current;
    pending.current = null;
    if (target) jumpToSettingsSection(pane, target);
    else pane.scrollTo({ top: 0, behavior: 'instant' });
  }, [body, topic]);
  const open = useCallback(
    (section: SettingsSection) => {
      const pane = body.current;
      const first = section.element === sections[0]?.element;
      if (section.group === topic && pane) {
        if (first) pane.scrollTo({ top: 0 });
        else jumpToSettingsSection(pane, section.element);
        return;
      }
      pending.current = first ? null : section.element;
      setTopic(section.group);
    },
    [body, sections, topic, setTopic],
  );
  // "Voice settings…" in the call menus and the tour's buttons open Settings at a heading.
  const focus = useUI((state) => state.settingsFocus);
  useEffect(() => {
    if (!focus || !sections.length) return;
    const target = sections.find((section) => section.element.textContent?.trim() === focus);
    if (!target) return;
    open(target);
    useUI.setState({ settingsFocus: null });
  }, [focus, sections, open]);
  return open;
}

/** Back to the home screen, the topic's name and its sections as chips to jump between. */
/** 0.66.3: the section being read: the last one whose heading has reached the top of the pane. */
export function sectionInView(pane: HTMLElement, sections: SettingsSection[]) {
  // The end of the page: its last section, however short.
  if (pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2)
    return sections.length - 1;
  const line = pane.getBoundingClientRect().top + 60;
  let reading = 0;
  sections.forEach((section, index) => {
    if (section.element.getBoundingClientRect().top <= line) reading = index;
  });
  return reading;
}

export function SettingsTopicBar({
  body,
  topic,
  sections,
  onBack,
  onOpen,
  extra,
  quickCount = 0,
  onQuickDrop,
}: {
  body: RefObject<HTMLElement | null>;
  topic: string;
  sections: SettingsSection[];
  onBack: () => void;
  onOpen: (section: SettingsSection) => void;
  /** Shown at the end of the title row (Look & feel's Simple / Everything switch). */
  extra?: ReactNode;
  /** How many quick settings there are, and what to do with a switch dropped on the bar. */
  quickCount?: number;
  onQuickDrop?: (label: string) => void;
}) {
  const Icon = SETTINGS_TOPICS.find((entry) => entry.id === topic)?.icon ?? Laptop;
  const inTopic = sections.filter((section) => section.group === topic);
  const [reading, setReading] = useState(0);
  useEffect(() => {
    const pane = body.current;
    if (!pane) return;
    const read = () =>
      setReading(
        sectionInView(
          pane,
          sections.filter((section) => section.group === topic),
        ),
      );
    read();
    pane.addEventListener('scroll', read, { passive: true });
    return () => pane.removeEventListener('scroll', read);
  }, [body, sections, topic]);
  return (
    <div className="settings-topic-bar">
      <div className="settings-topic-title">
        <Button type="button" className="secondary-button settings-back" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" /> {t('Settings')}
        </Button>
        <span className="settings-topic-icon" aria-hidden="true">
          <Icon size={18} />
        </span>
        <h2>{t(topic)}</h2>
        {onQuickDrop && (
          <div
            className="settings-quick-drop"
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes(SWITCH_DRAG)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
              event.currentTarget.setAttribute('data-drop', '');
            }}
            onDragLeave={(event) => event.currentTarget.removeAttribute('data-drop')}
            onDrop={(event) => {
              event.currentTarget.removeAttribute('data-drop');
              const label = event.dataTransfer.getData(SWITCH_DRAG);
              if (!label) return;
              event.preventDefault();
              onQuickDrop(label);
            }}
          >
            <Pin size={15} aria-hidden="true" /> {t('Drop here for quick settings')} · {quickCount}/
            {QUICK_MAX}
          </div>
        )}
        {extra}
      </div>
      {inTopic.length > 1 && (
        <nav className="settings-topic-chips" aria-label={t('On this page')}>
          {inTopic.map((section, index) => (
            <button
              key={section.label}
              type="button"
              aria-current={index === reading ? 'location' : undefined}
              onClick={() => onOpen(section)}
            >
              {t(section.label)}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}

type Result = { section: SettingsSection; line: string };
/** The visible text of an element, one entry per text node. */
function textLines(element: Element) {
  const lines: string[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.replace(/\s+/g, ' ').trim();
    if (text && text.length > 1 && !node.parentElement?.closest('script, style')) lines.push(text);
  }
  return lines;
}
/** Every section whose name or text has the words, with the first line that has them. */
export function searchSettings(pane: HTMLElement, sections: SettingsSection[], query: string): Result[] {
  const words = query.trim().toLowerCase();
  if (words.length < 2) return [];
  const texts = sections.map((): string[] => []);
  for (const [child, owner] of sectionsOfChildren(pane, sections)) texts[owner]?.push(...textLines(child));
  return sections.flatMap((section, index) => {
    const line = texts[index].find((text) => text.toLowerCase().includes(words));
    if (!line && !t(section.label).toLowerCase().includes(words)) return [];
    return [{ section, line: line ?? '' }];
  });
}
function Marked({ text, words }: { text: string; words: string }) {
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  const shown = text.length > 110 ? `${text.slice(0, 110)}…` : text;
  if (at < 0 || at + words.length > 110) return <>{shown}</>;
  return (
    <>
      {shown.slice(0, at)}
      <mark>{shown.slice(at, at + words.length)}</mark>
      {shown.slice(at + words.length)}
    </>
  );
}

export type QuickSwitch = {
  label: string;
  icon: LucideIcon;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
};

/**
 * 0.67.2: the quick settings are the switches you picked — right-click any switch in Settings → "Add to quick
 * settings" (four at most), right-click one on the home screen to take it off. Kept on this PC, by what the switch
 * says. shortcut: a switch pinned in one language isn't found after changing Orbit's language; pin it again.
 */
export const QUICK_MAX = 4;
export const QUICK_DEFAULT = ['Do not disturb', 'Desktop notifications', 'Reduce motion', 'Push-to-talk'];
/** What a switch's row says: its own words, without the smaller help text under them. */
export function switchLabel(row: Element) {
  const copy = row.cloneNode(true) as Element;
  copy.querySelectorAll('small, input, svg').forEach((node) => node.remove());
  return copy.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}
/** The quick settings after adding `label`, or taking it off if it's there (null: all four places are taken). */
export function quickAfter(list: string[], label: string) {
  if (list.includes(label)) return list.filter((entry) => entry !== label);
  return list.length >= QUICK_MAX ? null : [...list, label];
}
/** The quick settings with `label` moved to where `over` is (the same list when there's nothing to move). */
export function quickMoved(list: string[], label: string, over: string) {
  const from = list.indexOf(label);
  const to = list.indexOf(over);
  if (from < 0 || to < 0 || from === to) return list;
  const next = list.filter((entry) => entry !== label);
  next.splice(to, 0, label);
  return next;
}
/**
 * 0.67.2: switches can be dragged — a row in a section onto "Drop here for quick settings" in the topic's bar, and
 * the home screen's tiles onto each other to change their order. The page can't read what is being dragged until
 * it's dropped, so the label is kept here meanwhile.
 */
export const SWITCH_DRAG = 'application/x-orbit-switch';
let dragged = '';
let movedAt = 0;
/** A switch's row (a label holding a checkbox) in a section, for the element that was pressed or dragged. */
export function switchRowOf(target: EventTarget) {
  const row = target instanceof Element ? target.closest('label') : null;
  return row && !row.closest(KEEP) && row.querySelector('input[type="checkbox"]') ? row : null;
}
export function startSwitchDrag(event: DragEvent, label: string) {
  event.dataTransfer.setData(SWITCH_DRAG, label);
  event.dataTransfer.effectAllowed = 'copyMove';
  dragged = label;
  document.body.setAttribute('data-switch-dragging', '');
}
export function endSwitchDrag() {
  dragged = '';
  document.body.removeAttribute('data-switch-dragging');
}

export function useQuickSettings(userId: string) {
  const key = `orbit:quick-settings:${userId}`;
  const [list, setList] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      return Array.isArray(saved)
        ? saved.filter((entry): entry is string => typeof entry === 'string').slice(0, QUICK_MAX)
        : QUICK_DEFAULT;
    } catch {
      return QUICK_DEFAULT;
    }
  });
  const keep = (next: string[]) => {
    setList(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Without storage the choice lasts until Orbit restarts.
    }
  };
  /** Adds or takes off; false when it couldn't be added (full). */
  const toggle = (label: string) => {
    const next = quickAfter(list, label);
    if (next) keep(next);
    return !!next;
  };
  /** A dropped switch: added, already there, or no place left. */
  const add = (label: string): 'added' | 'there' | 'full' => {
    if (list.includes(label)) return 'there';
    if (list.length >= QUICK_MAX) return 'full';
    keep([...list, label]);
    return 'added';
  };
  const move = (label: string, over: string) => {
    const next = quickMoved(list, label, over);
    if (next !== list) keep(next);
  };
  return { list, toggle, add, move };
}
/** The switch a quick setting stands for: the first one in the settings pane whose row says `label`. */
function findSwitch(pane: HTMLElement | null, label: string) {
  for (const input of pane?.querySelectorAll<HTMLInputElement>('label input[type="checkbox"]') ?? []) {
    const row = input.closest('label');
    if (row && !row.closest(KEEP) && switchLabel(row) === label) return input;
  }
  return null;
}
/** The home screen: search, your profile, a card per topic, quick switches and Log out. */
export function SettingsHome({
  body,
  sections,
  me,
  onOpen,
  onTopic,
  onChangePicture,
  switches,
  quick,
  onQuickMenu,
  onQuickMove,
  now,
  footer,
}: {
  body: RefObject<HTMLElement | null>;
  sections: SettingsSection[];
  me: User;
  onOpen: (section: SettingsSection) => void;
  onTopic: (topic: string) => void;
  onChangePicture: () => void;
  /** The quick settings that aren't a row in a section (Do not disturb, Push-to-talk …), by label. */
  switches: QuickSwitch[];
  /** The labels picked, in order. One that is neither in `switches` nor a switch in the pane isn't shown. */
  quick: string[];
  onQuickMenu: (event: MouseEvent, label: string) => void;
  /** A tile was dragged over another: it takes that one's place. */
  onQuickMove: (label: string, over: string) => void;
  /** What each topic is set to now, in a few words (topics without one show what's inside). */
  now: Partial<Record<string, string>>;
  footer: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const results =
    body.current && query.trim().length > 1 ? searchSettings(body.current, sections, query) : [];
  const topics = SETTINGS_TOPICS.filter((topic) => sections.some((section) => section.group === topic.id));
  const status = { online: 'Online', idle: 'Idle', dnd: 'Do not disturb', invisible: 'Invisible' }[me.status];
  // A picked switch is the real one in its section (every section stays mounted): this clicks it for you.
  const [, redraw] = useState(0);
  const pane = body.current;
  const owners = pane ? sectionsOfChildren(pane, sections) : null;
  const shown = quick.flatMap((label): QuickSwitch[] => {
    const own = switches.find((entry) => entry.label === label);
    if (own) return [own];
    const input = findSwitch(pane, label);
    if (!input || !pane) return [];
    let child: HTMLElement = input;
    while (child.parentElement && child.parentElement !== pane) child = child.parentElement;
    const group = sections[owners?.get(child) ?? -1]?.group;
    return [
      {
        label,
        icon: SETTINGS_TOPICS.find((topic) => topic.id === group)?.icon ?? Laptop,
        checked: input.checked,
        disabled: input.disabled,
        onChange: () => {
          input.click();
          window.setTimeout(() => redraw((count) => count + 1));
        },
      },
    ];
  });
  return (
    <div className="settings-home" data-settings-keep="">
      <label className="settings-search">
        <Search size={18} aria-hidden="true" />
        <span className="visually-hidden">{t('Search settings')}</span>
        <input
          type="search"
          value={query}
          placeholder={t('Search settings — try “mic”, “theme” or “quiet hours”')}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {query.trim().length > 1 ? (
        <section className="settings-results" aria-label={t('Search results')}>
          {results.length ? (
            results.slice(0, 12).map(({ section, line }) => {
              const Icon = SETTINGS_TOPICS.find((topic) => topic.id === section.group)?.icon ?? Laptop;
              return (
                <button
                  key={`${section.group}:${section.label}`}
                  type="button"
                  onClick={() => onOpen(section)}
                >
                  <Icon size={18} aria-hidden="true" />
                  <span>
                    <small>
                      {t(section.group)} › {t(section.label)}
                    </small>
                    <strong>{line ? <Marked text={line} words={query.trim()} /> : t(section.label)}</strong>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              );
            })
          ) : (
            <p className="settings-help">{t('Nothing in Settings matches that.')}</p>
          )}
        </section>
      ) : (
        <>
          <div className="settings-home-profile">
            <Avatar user={me} size="large" />
            <span className="settings-home-name">
              <strong>{me.displayName}</strong>
              <small>
                @{me.username} · {t(status)}
              </small>
            </span>
            <Button type="button" className="secondary-button" onClick={onChangePicture}>
              {t('Change picture')}
            </Button>
            <Button type="button" className="primary-button" onClick={() => onTopic('Account')}>
              {t('Edit profile')}
            </Button>
          </div>
          <nav className="settings-topic-grid" aria-label={t('Settings topics')}>
            {topics.map(({ id, icon: Icon, about }, index) => (
              <button
                key={id}
                type="button"
                data-owner={id === 'Server owner' || undefined}
                style={{ '--i': index } as CSSProperties}
                onClick={() => onTopic(id)}
              >
                <span className="settings-topic-icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <strong>{t(id)}</strong>
                <small>{t(about)}</small>
                {now[id] && (
                  <span className="settings-topic-now" title={now[id]}>
                    {now[id]}
                  </span>
                )}
                <ChevronRight className="settings-topic-go" size={16} aria-hidden="true" />
              </button>
            ))}
          </nav>
          <section className="settings-quick" aria-label={t('Quick switches')}>
            <h2>{t('Quick switches')}</h2>
            <div>
              <AnimatePresence initial={false} mode="popLayout">
                {shown.map(({ label, icon: Icon, checked, disabled, onChange }) => (
                  <motion.div
                    key={label}
                    layout
                    className="settings-quick-tile"
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                  >
                    {/* The drag is the browser's own (motion keeps onDragStart for its gestures), on the label. */}
                    <label
                      className="check-row"
                      title={`${t(label)} — ${t('drag to move it, right-click to take it off')}`}
                      draggable
                      onDragStart={(event) => startSwitchDrag(event, label)}
                      onDragEnd={endSwitchDrag}
                      onDragOver={(event) => {
                        if (!dragged || !event.dataTransfer.types.includes(SWITCH_DRAG)) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        // The tiles slide as they swap: wait for that before swapping again, or two would trade
                        // places back and forth under the pointer.
                        if (dragged === label || Date.now() - movedAt < 260) return;
                        movedAt = Date.now();
                        onQuickMove(dragged, label);
                      }}
                      onDrop={(event) => event.preventDefault()}
                      onContextMenu={(event) => onQuickMenu(event, label)}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled}
                        onChange={(event) => onChange(event.target.checked)}
                      />
                      <span>
                        <Icon size={16} aria-hidden="true" />{' '}
                        <span className="settings-quick-name">{t(label)}</span>
                      </span>
                    </label>
                  </motion.div>
                ))}
                {shown.length < QUICK_MAX && (
                  <motion.p
                    key="hint"
                    layout
                    className="settings-quick-hint"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                  >
                    {t('Drag a switch here from any Settings page, or right-click it.')}
                  </motion.p>
                )}
              </AnimatePresence>
            </div>
          </section>
          <div className="settings-home-footer">{footer}</div>
        </>
      )}
    </div>
  );
}

/**
 * 0.66.1: changes save by themselves 1.2 s after the last one (a text field waits until you stop typing). Until
 * then Undo takes them back; a refusal stays on screen with Retry and isn't tried again until something changes.
 * close() saves what's left, then closes — or stays open to show why it couldn't.
 */
export function useAutosave({
  open,
  dirty,
  saving,
  draftKey,
  save,
  discard,
  close,
}: {
  open: boolean;
  dirty: boolean;
  saving: boolean;
  /** Changes whenever a draft changes, so the wait starts again. */
  draftKey: string;
  /** Saves everything; resolves with what went wrong (null = saved). */
  save: () => Promise<string | null>;
  discard: () => void;
  close: () => void;
}) {
  const [state, setState] = useState<AutosaveState>({ state: 'idle' });
  const [closing, setClosing] = useState(false);
  const failedKey = useRef('');
  const run = () => {
    const key = draftKey;
    setState({ state: 'saving' });
    void save().then((error) => {
      failedKey.current = error ? key : '';
      setState(error ? { state: 'failed', error } : { state: 'saved' });
      if (error) setClosing(false);
    });
  };
  const latest = useRef({ run, close });
  latest.current = { run, close };
  const shown = useRef(state);
  shown.current = state;
  const beforeWaiting = useRef<AutosaveState>(state);
  useEffect(() => {
    if (!open || !dirty || saving || draftKey === failedKey.current) {
      // 0.80.1: a change that stops being one before its save (switched back, or a section that reports its save a
      // render late) puts the note back as it was; it used to stay on "Saving…" for good.
      if (shown.current.state === 'waiting') setState(beforeWaiting.current);
      return;
    }
    if (shown.current.state !== 'waiting') beforeWaiting.current = shown.current;
    setState({ state: 'waiting' });
    const timer = window.setTimeout(() => latest.current.run(), 1200);
    return () => window.clearTimeout(timer);
  }, [open, dirty, saving, draftKey]);
  useEffect(() => {
    if (state.state !== 'saved') return;
    const timer = window.setTimeout(() => setState({ state: 'idle' }), 2500);
    return () => window.clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (!closing || saving) return;
    if (!dirty) {
      setClosing(false);
      latest.current.close();
    } else if (draftKey !== failedKey.current) latest.current.run();
    else setClosing(false);
  }, [closing, saving, dirty, draftKey]);
  return {
    state,
    undo() {
      discard();
      failedKey.current = '';
      setState({ state: 'idle' });
    },
    retry: run,
    close: () => setClosing(true),
    /** Something that saves at once (a quick switch) shows "Saved" too. */
    saved: () => setState({ state: 'saved' }),
  };
}

export type AutosaveState = { state: 'idle' | 'waiting' | 'saving' | 'saved' | 'failed'; error?: string };
/** 0.66.1: changes save by themselves; this says so, with Undo until they're sent (and Retry if they fail). */
export function SettingsAutosaveNote({
  state,
  onUndo,
  onRetry,
}: {
  state: AutosaveState;
  onUndo: () => void;
  onRetry: () => void;
}) {
  const text =
    state.state === 'saved'
      ? t('Saved')
      : state.state === 'failed'
        ? `${t('Couldn’t save')}: ${state.error ?? ''}`
        : t('Saving…');
  return (
    <AnimatePresence>
      {state.state !== 'idle' && (
        <motion.div
          data-settings-keep=""
          className="settings-autosave"
          data-state={state.state}
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          transition={{ type: 'spring', stiffness: 420, damping: 32 }}
        >
          {state.state === 'saved' && <Check size={16} aria-hidden="true" />}
          {state.state === 'failed' && <TriangleAlert size={16} aria-hidden="true" />}
          <span role="status">{text}</span>
          {(state.state === 'waiting' || state.state === 'failed') && (
            <Button type="button" className="secondary-button" onClick={onUndo}>
              {t('Undo')}
            </Button>
          )}
          {state.state === 'failed' && (
            <Button type="button" className="primary-button" onClick={onRetry}>
              {t('Retry')}
            </Button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
