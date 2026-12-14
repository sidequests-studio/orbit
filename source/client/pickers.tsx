// 0.60 bugs (#7): Orbit's own pickers instead of the browser's and Windows' (white lists with white text, plain
// calendars). The closed control stays the real <select> / <input> — every place keeps its look, labels, keyboard
// and value — and only what opens from it is Orbit's: a list, a calendar or a clock, shown in the top layer (above
// dialogs, never cut off by a scrolling box) from inside the dialog the control is in, so the dialog keeps focus.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock } from 'lucide-react';

/** Where a panel lives: inside the dialog its control is in (clicks there don't close the dialog), else the app. */
const panelHost = (anchor: HTMLElement) =>
  anchor.closest<HTMLElement>('[role="dialog"]') ??
  anchor.closest<HTMLElement>('.app-shell') ??
  document.body;

/** Sets a control's value the way typing would, so React's onChange runs as usual. */
function setNativeValue(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype =
    element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Places an open panel under its control (above when there's more room there) and closes it on a click
 *  elsewhere, Escape, scrolling, resizing or leaving the window. */
function usePanel(anchor: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useLayoutEffect(() => {
    const element = panel.current;
    const target = anchor.current;
    if (!open || !element || !target) return;
    try {
      element.showPopover?.();
    } catch {
      // Already shown, or no top layer here: it still shows, placed below.
    }
    const box = target.getBoundingClientRect();
    element.style.minWidth = `${Math.round(box.width)}px`;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const below = window.innerHeight - box.bottom - 6;
    const up = below < height + 8 && box.top - 6 > below;
    element.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - width - 8, box.left)))}px`;
    element.style.top = `${Math.round(up ? Math.max(8, box.top - 6 - height) : Math.max(8, Math.min(window.innerHeight - height - 8, box.bottom + 6)))}px`;
    element.dataset.side = up ? 'top' : 'bottom';
  }, [open, anchor]);
  useEffect(() => {
    if (!open) return;
    const shut = () => closeRef.current();
    const outside = (event: Event) => {
      const target = event.target as Node;
      // The control's own field (with its calendar or clock button) isn't "outside": its click toggles the panel.
      const field = anchor.current?.closest('.orbit-picker-field') ?? anchor.current;
      if (panel.current?.contains(target) || field?.contains(target)) return;
      shut();
    };
    const scrolled = (event: Event) => {
      if (!panel.current?.contains(event.target as Node)) shut();
    };
    // Escape closes the panel only (a dialog around it hears it in its own capture listener, so stop it first).
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      shut();
      anchor.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('resize', shut);
    window.addEventListener('blur', shut);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', shut);
      window.removeEventListener('blur', shut);
    };
  }, [open, anchor]);
  return panel;
}

function Panel({
  anchor,
  panel,
  className,
  label,
  role,
  id,
  children,
}: {
  anchor: HTMLElement;
  panel: RefObject<HTMLDivElement | null>;
  className: string;
  label?: string;
  role?: string;
  id?: string;
  children: ReactNode;
}) {
  return createPortal(
    <div
      ref={panel}
      id={id}
      popover="manual"
      className={`orbit-picker ${className}`}
      role={role}
      aria-label={label}
      // Focus stays on the control (it handles the keys); clicks in here don't take it away.
      onMouseDown={(event) => event.preventDefault()}
    >
      {children}
    </div>,
    panelHost(anchor),
  );
}

type Choice = { value: string; label: string; disabled: boolean };

/** A <select> whose list is Orbit's. Use it like a <select> (same props, same onChange). */
export function Select({ onMouseDown, onKeyDown, ...props }: ComponentProps<'select'>) {
  const select = useRef<HTMLSelectElement>(null);
  const listId = useId();
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [active, setActive] = useState(0);
  // Typing letters while the list is open jumps to the first choice that starts with them.
  const typed = useRef({ text: '', at: 0 });
  const close = useCallback(() => setChoices(null), []);
  const panel = usePanel(select, !!choices, close);
  useEffect(() => {
    (panel.current?.children[active] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
  }, [active, choices, panel]);
  const open = () => {
    const element = select.current;
    if (!element || element.disabled) return;
    setChoices(
      [...element.options].map((option) => ({
        value: option.value,
        label: option.text,
        disabled: option.disabled,
      })),
    );
    setActive(Math.max(0, element.selectedIndex));
  };
  const choose = (choice: Choice | undefined) => {
    const element = select.current;
    if (!element || !choice || choice.disabled) return;
    close();
    element.focus({ preventScroll: true });
    if (element.value !== choice.value) setNativeValue(element, choice.value);
  };
  const typeAhead = (key: string) => {
    if (!choices) return;
    const now = Date.now();
    const text = (now - typed.current.at < 700 ? typed.current.text : '') + key.toLowerCase();
    typed.current = { text, at: now };
    // One letter again and again steps through the choices that start with it.
    const repeat = text.length > 1 && [...text].every((letter) => letter === text[0]);
    const prefix = repeat ? text[0]! : text;
    const start = repeat || text.length === 1 ? active + 1 : active;
    for (let offset = 0; offset < choices.length; offset++) {
      const index = (start + offset) % choices.length;
      const choice = choices[index]!;
      if (!choice.disabled && choice.label.toLowerCase().startsWith(prefix)) return setActive(index);
    }
  };
  const move = (from: number, step: number) => {
    if (!choices) return from;
    for (let index = from + step; index >= 0 && index < choices.length; index += step)
      if (!choices[index]!.disabled) return index;
    return from;
  };
  const keys = (event: KeyboardEvent<HTMLSelectElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const { key } = event;
    if (!choices) {
      if (
        key === 'Enter' ||
        key === ' ' ||
        key === 'F4' ||
        (event.altKey && (key === 'ArrowDown' || key === 'ArrowUp'))
      ) {
        event.preventDefault();
        open();
      }
      return;
    }
    if (key === 'Tab') return close();
    event.preventDefault();
    const typing = Date.now() - typed.current.at < 700 && typed.current.text;
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && (key !== ' ' || typing))
      typeAhead(key);
    else if (key === 'ArrowDown') setActive((index) => move(index, 1));
    else if (key === 'ArrowUp') setActive((index) => move(index, -1));
    else if (key === 'Home') setActive(move(-1, 1));
    else if (key === 'End') setActive(move(choices.length, -1));
    else if (key === 'PageDown') setActive((index) => Math.min(choices.length - 1, index + 8));
    else if (key === 'PageUp') setActive((index) => Math.max(0, index - 8));
    else if (key === 'Enter' || key === ' ') choose(choices[active]);
  };
  const current = select.current?.value;
  return (
    <>
      <select
        {...props}
        ref={select}
        data-orbit-picker=""
        aria-expanded={!!choices}
        aria-controls={choices ? listId : undefined}
        aria-activedescendant={choices ? `${listId}-${active}` : undefined}
        onMouseDown={(event) => {
          onMouseDown?.(event);
          if (event.defaultPrevented || event.button !== 0 || props.disabled) return;
          // The browser's own list never opens; Orbit's does.
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          if (choices) close();
          else open();
        }}
        onKeyDown={keys}
      />
      {choices && select.current && (
        <Panel
          anchor={select.current}
          panel={panel}
          className="orbit-select-list"
          role="listbox"
          label={props['aria-label']}
          id={listId}
        >
          {choices.map((choice, index) => (
            <div
              key={`${index}:${choice.value}`}
              id={`${listId}-${index}`}
              role="option"
              className="orbit-select-option"
              aria-selected={choice.value === current}
              aria-disabled={choice.disabled || undefined}
              data-active={index === active || undefined}
              onMouseEnter={() => !choice.disabled && setActive(index)}
              onClick={() => choose(choice)}
            >
              <span>{choice.label}</span>
              {choice.value === current && <Check size={14} aria-hidden="true" />}
            </div>
          ))}
        </Panel>
      )}
    </>
  );
}

const pad = (value: number) => String(value).padStart(2, '0');
/** 'YYYY-MM-DD' of a date in this PC's time zone. */
export const isoDay = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const parseDay = (value: string | undefined) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
};
/** The six weeks shown for a month, starting on `firstDay` (0 = Sunday, 1 = Monday). */
export function monthGrid(month: Date, firstDay: number) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() - firstDay + 7) % 7));
  return Array.from(
    { length: 42 },
    (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index),
  );
}
function weekStart() {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1;
    return first % 7;
  } catch {
    return 1;
  }
}

/** The wrapper of a date or time field: the real input (typed into as before) and the button that opens Orbit's panel. */
function PickerField({
  input,
  icon,
  label,
  open,
  setOpen,
  disabled,
  children,
}: {
  input: ReactNode;
  icon: ReactNode;
  label: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <span className="orbit-picker-field" data-open={open || undefined}>
      {input}
      {/* A mouse shortcut: keyboards open it with Alt+Down or F4 on the field, so it stays out of the label. */}
      <button
        type="button"
        className="orbit-picker-button"
        title={label}
        aria-hidden="true"
        tabIndex={-1}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen(!open)}
      >
        {icon}
      </button>
      {children}
    </span>
  );
}

/** An <input type="date"> whose calendar is Orbit's. Same props and onChange as the input. */
export function DateInput({ onKeyDown, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => new Date());
  const [focus, setFocus] = useState(() => new Date());
  const close = useCallback(() => setOpen(false), []);
  const panel = usePanel(input, open, close);
  // 'YYYY-MM-DD' compares as text, by whole days.
  const bound = (value: unknown) =>
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  const min = bound(props.min);
  const max = bound(props.max);
  const allowed = (day: Date) => (!min || isoDay(day) >= min) && (!max || isoDay(day) <= max);
  const show = (next: boolean) => {
    if (next) {
      const chosen = parseDay(input.current?.value) ?? new Date();
      setMonth(new Date(chosen.getFullYear(), chosen.getMonth(), 1));
      setFocus(chosen);
      // The keys (arrows, Enter) go to the field, which runs the calendar.
      input.current?.focus({ preventScroll: true });
    }
    setOpen(next);
  };
  const choose = (day: Date) => {
    if (!allowed(day) || !input.current) return;
    setOpen(false);
    input.current.focus({ preventScroll: true });
    setNativeValue(input.current, isoDay(day));
  };
  const step = (days: number, months = 0) => {
    // A month on from the 31st is that month's last day, not the start of the one after.
    const target = new Date(focus.getFullYear(), focus.getMonth() + months, 1);
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    const next = new Date(target.getFullYear(), target.getMonth(), Math.min(focus.getDate(), last) + days);
    setFocus(next);
    setMonth(new Date(next.getFullYear(), next.getMonth(), 1));
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    const { key } = event;
    if (!open) {
      if (key === 'F4' || (event.altKey && key === 'ArrowDown')) {
        event.preventDefault();
        show(true);
      }
      return;
    }
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [-7, 0],
      ArrowDown: [7, 0],
      PageUp: [0, -1],
      PageDown: [0, 1],
    };
    if (key === 'Tab') return close();
    if (moves[key]) {
      event.preventDefault();
      step(...moves[key]);
    } else if (key === 'Enter' || key === ' ') {
      event.preventDefault();
      choose(focus);
    }
  };
  const first = weekStart();
  const days = monthGrid(month, first);
  const chosen = input.current?.value;
  const today = isoDay(new Date());
  const weekdays = Array.from({ length: 7 }, (_, index) =>
    new Intl.DateTimeFormat(undefined, { weekday: 'narrow' }).format(new Date(2024, 0, 7 + first + index)),
  );
  return (
    <PickerField
      input={<input {...props} ref={input} type="date" onKeyDown={keys} />}
      icon={<CalendarDays size={15} />}
      label="Choose a date"
      open={open}
      setOpen={show}
      disabled={props.disabled}
    >
      {open && input.current && (
        <Panel
          anchor={input.current}
          panel={panel}
          className="orbit-calendar"
          role="dialog"
          label="Choose a date"
        >
          <div className="orbit-calendar-head">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
            >
              <ChevronLeft size={16} />
            </button>
            <strong>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
            >
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="orbit-calendar-grid">
            {weekdays.map((name, index) => (
              <span key={`w${index}`} className="orbit-calendar-weekday" aria-hidden="true">
                {name}
              </span>
            ))}
            {days.map((day) => {
              const iso = isoDay(day);
              return (
                <button
                  key={iso}
                  type="button"
                  className="orbit-calendar-day"
                  disabled={!allowed(day)}
                  aria-pressed={iso === chosen}
                  aria-label={day.toLocaleDateString(undefined, { dateStyle: 'full' })}
                  data-outside={day.getMonth() !== month.getMonth() || undefined}
                  data-today={iso === today || undefined}
                  data-focus={iso === isoDay(focus) || undefined}
                  onClick={() => choose(day)}
                >
                  {day.getDate()}
                </button>
              );
            })}
          </div>
          <div className="orbit-picker-foot">
            <button type="button" disabled={!allowed(new Date())} onClick={() => choose(new Date())}>
              Today
            </button>
          </div>
        </Panel>
      )}
    </PickerField>
  );
}

/** An <input type="time"> whose clock is Orbit's: an hour and a minute column. Same props and onChange. */
export function TimeInput({ onKeyDown, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const panel = usePanel(input, open, close);
  // A step of whole minutes (e.g. 300 = every 5 minutes) is kept; anything else lists every minute.
  const stepMinutes = Number(props.step) >= 60 && Number(props.step) % 60 === 0 ? Number(props.step) / 60 : 1;
  const value = /^(\d{2}):(\d{2})/.exec(input.current?.value ?? '');
  const hour = value ? Number(value[1]) : null;
  const minute = value ? Number(value[2]) : null;
  useLayoutEffect(() => {
    if (!open) return;
    panel.current
      ?.querySelectorAll<HTMLElement>('[aria-selected="true"]')
      .forEach((element) => element.scrollIntoView({ block: 'center' }));
  }, [open, panel]);
  const show = (next: boolean) => {
    if (next) input.current?.focus({ preventScroll: true });
    setOpen(next);
  };
  const set = (nextHour: number, nextMinute: number, done: boolean) => {
    if (!input.current) return;
    if (done) {
      setOpen(false);
      input.current.focus({ preventScroll: true });
    }
    setNativeValue(input.current, `${pad(nextHour)}:${pad(nextMinute)}`);
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (!open && (event.key === 'F4' || (event.altKey && event.key === 'ArrowDown'))) {
      event.preventDefault();
      show(true);
    } else if (open && event.key === 'Tab') close();
  };
  const now = new Date();
  return (
    <PickerField
      input={<input {...props} ref={input} type="time" onKeyDown={keys} />}
      icon={<Clock size={15} />}
      label="Choose a time"
      open={open}
      setOpen={show}
      disabled={props.disabled}
    >
      {open && input.current && (
        <Panel
          anchor={input.current}
          panel={panel}
          className="orbit-clock"
          role="dialog"
          label="Choose a time"
        >
          <div className="orbit-clock-columns">
            <div className="orbit-clock-column" role="listbox" aria-label="Hour">
              {Array.from({ length: 24 }, (_, index) => (
                <button
                  key={index}
                  type="button"
                  role="option"
                  aria-selected={index === hour}
                  onClick={() => set(index, minute ?? 0, false)}
                >
                  {pad(index)}
                </button>
              ))}
            </div>
            <div className="orbit-clock-column" role="listbox" aria-label="Minute">
              {Array.from({ length: Math.ceil(60 / stepMinutes) }, (_, index) => index * stepMinutes).map(
                (each) => (
                  <button
                    key={each}
                    type="button"
                    role="option"
                    aria-selected={each === minute}
                    onClick={() => set(hour ?? now.getHours(), each, true)}
                  >
                    {pad(each)}
                  </button>
                ),
              )}
            </div>
          </div>
          <div className="orbit-picker-foot">
            <button type="button" onClick={() => set(now.getHours(), now.getMinutes(), true)}>
              Now
            </button>
          </div>
        </Panel>
      )}
    </PickerField>
  );
}
