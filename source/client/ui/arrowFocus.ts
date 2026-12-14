import type { KeyboardEvent } from 'react';

const ITEMS = '[role="tab"], [role="radio"], [role="option"]';
const STEPS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * 0.78 (accessibility): on a tab list, radio group or list of options, the arrow keys (and Home, End) move focus to
 * the next, previous, first or last choice, as keyboard and screen-reader users expect. Tab still stops on each.
 */
export function arrowFocus(event: KeyboardEvent<HTMLElement>): void {
  const { key } = event;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  if (!(key in STEPS) && key !== 'Home' && key !== 'End') return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)].filter(
    (item) => !item.matches(':disabled, [aria-disabled="true"]'),
  );
  const at = items.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  // Right to left (Arabic), the right arrow goes back.
  const sideways = key === 'ArrowLeft' || key === 'ArrowRight';
  const flip = sideways && getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
  const next =
    key === 'Home'
      ? 0
      : key === 'End'
        ? items.length - 1
        : (at + STEPS[key]! * flip + items.length) % items.length;
  items[next]!.focus();
}
