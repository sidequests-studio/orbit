import { Input } from './ui/input';
import { Button } from './ui/button';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { searchEmoji, useEmojiCatalog } from './emoji';
import type { CustomEmoji } from '../shared/types';
import { Select } from './pickers';

const tones = [
  { value: 'default', label: 'Default skin tone' },
  { value: 'all', label: 'All skin tones' },
  { value: '🏻', label: 'Light skin tone' },
  { value: '🏼', label: 'Medium-light skin tone' },
  { value: '🏽', label: 'Medium skin tone' },
  { value: '🏾', label: 'Medium-dark skin tone' },
  { value: '🏿', label: 'Dark skin tone' },
];
const hasTone = (symbol: string) => /[\u{1F3FB}-\u{1F3FF}]/u.test(symbol);

export function EmojiPicker({
  onPick,
  onClose,
  anchor,
  disabled = false,
  action = 'Insert',
  selected = [],
  custom,
}: {
  onPick: (symbol: string) => void;
  /** 0.59 (#4): your own emoji, shown first; `value` is what picking one gives (:name: or its token). */
  custom?: { emoji: CustomEmoji[]; value: (emoji: CustomEmoji) => string };
  onClose?: () => void;
  anchor?: RefObject<HTMLElement | null>;
  disabled?: boolean;
  action?: 'Insert' | 'React with';
  selected?: string[];
}) {
  const data = useEmojiCatalog();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [tone, setTone] = useState('default');
  const [visibleCount, setVisibleCount] = useState(96);
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<number | null>(null);
  const categories = useMemo(
    () => [...new Set(data.catalog.map((emoji) => emoji.category ?? 'Common'))],
    [data.catalog],
  );
  const matches = useMemo(
    () =>
      searchEmoji(query, data.catalog.length, data.catalog).filter(
        (emoji) =>
          (category === 'all' || (emoji.category ?? 'Common') === category) &&
          (tone === 'all' || (tone === 'default' ? !hasTone(emoji.symbol) : emoji.symbol.includes(tone))),
      ),
    [query, data.catalog, category, tone],
  );
  const visible = matches.slice(0, visibleCount);
  const term = query.trim().toLowerCase().replace(/:/g, '');
  const yours = (custom?.emoji ?? []).filter((emoji) => !term || emoji.name.includes(term));
  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    setVisibleCount(96);
    pendingFocus.current = null;
  }, [query, category, tone]);
  useEffect(() => {
    if (category !== 'all' && !categories.includes(category)) setCategory('all');
  }, [categories, category]);
  useEffect(() => {
    if (!onClose) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !anchor?.current?.contains(event.target)
      )
        onClose();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [onClose, anchor]);
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const target = grid.current?.querySelectorAll<HTMLButtonElement>('button')[pendingFocus.current];
    if (target) {
      target.focus();
      pendingFocus.current = null;
    }
  }, [visible.length]);
  const description = (name: string, fallback: string) => name || fallback.replace(/_/g, ' ');
  return (
    <section
      className="emoji-catalog-picker"
      ref={root}
      aria-label="Emoji picker"
      role={onClose ? 'dialog' : 'region'}
      aria-modal={onClose ? false : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onClose) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          anchor?.current?.querySelector<HTMLButtonElement>('button')?.focus();
        }
      }}
    >
      <Input
        ref={input}
        aria-label="Search emoji"
        placeholder="Search names or aliases"
        type="search"
        value={query}
        disabled={disabled}
        maxLength={120}
        onChange={(event) => {
          setQuery(event.target.value);
          if (/skin|tone/i.test(event.target.value) && tone === 'default') setTone('all');
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            const first = grid.current?.querySelector<HTMLButtonElement>('button');
            if (first) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      />
      <div className="emoji-picker-filters">
        <Select
          aria-label="Emoji category"
          value={category}
          disabled={disabled}
          onChange={(event) => setCategory(event.target.value)}
        >
          <option value="all">All categories</option>
          {categories.map((value) => (
            <option value={value} key={value}>
              {value}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Emoji skin tone"
          value={tone}
          disabled={disabled}
          onChange={(event) => setTone(event.target.value)}
        >
          {tones.map((value) => (
            <option value={value.value} key={value.value}>
              {value.label}
            </option>
          ))}
        </Select>
      </div>
      {data.loading && <small role="status">Loading the full catalog…</small>}
      {data.error && (
        <p className="emoji-picker-note" role="status">
          {data.error}{' '}
          <Button type="button" disabled={disabled} onClick={data.retry}>
            Retry
          </Button>
        </p>
      )}
      {!!yours.length && (
        <div className="emoji-custom-row" role="group" aria-label="Your emoji">
          <small>Your emoji</small>
          <div className="emoji-custom-grid">
            {yours.map((emoji) => (
              <Button
                key={emoji.id}
                type="button"
                disabled={disabled}
                title={`:${emoji.name}:`}
                aria-label={`${action} :${emoji.name}:`}
                aria-pressed={action === 'React with' ? selected.includes(custom!.value(emoji)) : undefined}
                onClick={() => onPick(custom!.value(emoji))}
              >
                <img className="custom-emoji" src={emoji.url} alt="" />
              </Button>
            ))}
          </div>
        </div>
      )}
      <div
        className="emoji-catalog-grid"
        ref={grid}
        role="group"
        aria-label="Emoji choices"
        onKeyDown={(event) => {
          const buttons = [...(grid.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          if (index < 0) return;
          const firstTop = buttons[0]?.offsetTop;
          const columns = buttons.filter((button) => button.offsetTop === firstTop).length || 8;
          let next = index;
          if (event.key === 'ArrowLeft') next--;
          else if (event.key === 'ArrowRight') next++;
          else if (event.key === 'ArrowUp') {
            if (index < columns) {
              event.preventDefault();
              input.current?.focus();
              return;
            }
            next -= columns;
          } else if (event.key === 'ArrowDown') next += columns;
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = buttons.length - 1;
          else return;
          event.preventDefault();
          buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus();
        }}
      >
        {visible.map((emoji) => (
          <Button
            key={emoji.symbol}
            type="button"
            disabled={disabled}
            title={`:${emoji.name}:`}
            aria-label={`${action} ${description(emoji.description ?? '', emoji.name)} emoji`}
            aria-pressed={action === 'React with' ? selected.includes(emoji.symbol) : undefined}
            onClick={() => onPick(emoji.symbol)}
          >
            {emoji.symbol}
          </Button>
        ))}
      </div>
      {!matches.length && <p className="emoji-picker-note">No emoji match these filters.</p>}
      {matches.length > visible.length && (
        <Button
          type="button"
          className="emoji-picker-more"
          disabled={disabled}
          onClick={() => {
            pendingFocus.current = visible.length;
            setVisibleCount((count) => count + 96);
          }}
        >
          Show more emoji
        </Button>
      )}
      <small className="emoji-picker-note">
        {matches.length} matches · Newer emoji may need a newer system font.
      </small>
    </section>
  );
}
