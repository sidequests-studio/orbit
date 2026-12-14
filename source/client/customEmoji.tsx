// 0.59 (#4): your own emoji. You type or pick :name:; it is sent as <:name:id> so everyone sees the picture.
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, Pencil, Trash2 } from 'lucide-react';
import type { CustomEmoji } from '../shared/types';
import { api, patch, post, remove } from './api';
import { confirmAction, promptText } from './overlays';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';

export const CUSTOM_EMOJI_TOKEN = /^<:([a-z0-9_]{2,32}):([0-9a-f]{16})>$/;
const TOKENS = /<:([a-z0-9_]{2,32}):[0-9a-f]{16}>/g;
const NAMES = /(?<!<):([a-z0-9_]{2,32}):/g;
const CODE = /```[\s\S]*?```|`[^`\n]*`/g;
export const emojiToken = (emoji: Pick<CustomEmoji, 'id' | 'name'>) => `<:${emoji.name}:${emoji.id}>`;
const MAX_BYTES = 256 * 1024;

export function useMyEmoji(enabled: boolean) {
  return useQuery({
    queryKey: ['emoji'],
    queryFn: () => api<CustomEmoji[]>('/emoji'),
    enabled,
    staleTime: 5 * 60_000,
  });
}

type Range = { start: number; end: number };
/** Moves mention ranges by the text changes made before them. */
function shiftRanges<R extends Range>(refs: R[], shifts: [at: number, delta: number][]) {
  const move = (at: number) =>
    at + shifts.reduce((sum, [where, delta]) => (where < at ? sum + delta : sum), 0);
  return refs.map((ref) => ({ ...ref, start: move(ref.start), end: move(ref.end) }));
}

/** ":party:" → "<:party:id>" for your own emoji (never inside code); mentions move with the text. */
export function expandCustomEmoji<R extends Range>(body: string, refs: R[], emoji: CustomEmoji[]) {
  if (!emoji.length || !body.includes(':')) return { body, refs };
  const byName = new Map(emoji.map((item) => [item.name, item]));
  const code = [...body.matchAll(CODE)].map((match) => [match.index, match.index + match[0].length]);
  const shifts: [number, number][] = [];
  let out = '';
  let cursor = 0;
  for (const match of body.matchAll(NAMES)) {
    const item = byName.get(match[1]);
    if (
      !item ||
      match.index < cursor ||
      code.some(([start, end]) => match.index >= start && match.index < end)
    )
      continue;
    const token = emojiToken(item);
    out += body.slice(cursor, match.index) + token;
    shifts.push([match.index, token.length - match[0].length]);
    cursor = match.index + match[0].length;
  }
  if (!shifts.length) return { body, refs };
  return { body: out + body.slice(cursor), refs: shiftRanges(refs, shifts) };
}

/** The other way, for editing a message: "<:party:id>" → ":party:". */
export function collapseCustomEmoji<R extends Range>(body: string, refs: R[]) {
  const shifts: [number, number][] = [];
  const out = body.replace(TOKENS, (token, name: string, offset: number) => {
    shifts.push([offset, name.length + 2 - token.length]);
    return `:${name}:`;
  });
  return shifts.length ? { body: out, refs: shiftRanges(refs, shifts) } : { body, refs };
}

/** A reaction: a normal emoji, or one of someone's own emoji. */
export function ReactionEmoji({ value }: { value: string }) {
  const custom = CUSTOM_EMOJI_TOKEN.exec(value);
  if (!custom) return <>{value}</>;
  return (
    <img
      className="custom-emoji reaction-emoji"
      src={`/api/emoji/${custom[2]}`}
      alt={`:${custom[1]}:`}
      title={`:${custom[1]}:`}
    />
  );
}

async function fileData(file: File): Promise<{ mime: string; data: string }> {
  const read = (blob: Blob) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(new Error('Could not read the file'));
      reader.readAsDataURL(blob);
    });
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type))
    throw new Error('Choose a PNG, JPEG, GIF or WebP picture.');
  // A moving GIF keeps its frames, so it has to be small already.
  if (file.type === 'image/gif') {
    if (file.size > MAX_BYTES) throw new Error('That GIF is over 256 KB. Pick a smaller one.');
    return { mime: file.type, data: await read(file) };
  }
  // Other pictures are made 128 px at most (an emoji never shows bigger), as PNG.
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 128 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not read that picture.');
  if (blob.size > MAX_BYTES) throw new Error('That picture is too big even when made small.');
  return { mime: 'image/png', data: await read(blob) };
}

const cleanName = (value: string) =>
  value
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);

/** Settings → Emoji: add, rename and remove your own emoji. */
export function CustomEmojiSettings({ notify }: { notify: (text: string) => void }) {
  const queryClient = useQueryClient();
  const emoji = useMyEmoji(true);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['emoji'] });
  async function add(file: File) {
    const suggested = cleanName(file.name);
    const name = await promptText({
      title: 'Name your emoji',
      label: 'Type it as :name: in messages',
      initial: suggested.length >= 2 ? suggested : 'my_emoji',
      maxLength: 32,
      confirmLabel: 'Add emoji',
      note: 'Letters, numbers and _ (2–32).',
    });
    if (!name) return;
    setBusy(true);
    try {
      await post('/emoji', { name: name.trim().toLowerCase(), ...(await fileData(file)) });
      refresh();
      notify(`Added :${name.trim().toLowerCase()}:`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not add the emoji');
    } finally {
      setBusy(false);
    }
  }
  async function rename(item: CustomEmoji) {
    const name = await promptText({
      title: 'Rename emoji',
      label: 'New name',
      initial: item.name,
      maxLength: 32,
      confirmLabel: 'Rename',
    });
    if (!name || name === item.name) return;
    try {
      await patch(`/emoji/${item.id}`, { name: name.trim().toLowerCase() });
      refresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not rename it');
    }
  }
  async function drop(item: CustomEmoji) {
    if (
      !(await confirmAction({
        title: `Remove :${item.name}:?`,
        body: 'Messages that used it will show :' + item.name + ': as text.',
        confirmLabel: 'Remove',
        danger: true,
      }))
    )
      return;
    try {
      await remove(`/emoji/${item.id}`);
      refresh();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not remove it');
    }
  }
  return (
    <section className="settings-card custom-emoji-settings" aria-label="Your emoji">
      <p className="settings-help">
        Your own emoji (up to 100). Type <code>:name:</code> or pick them under “Your emoji” in the emoji
        picker — everyone sees them. Right-click someone else’s emoji in a message to add it to yours.
      </p>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void add(file);
        }}
      />
      <Button className="secondary-button" disabled={busy} onClick={() => input.current?.click()}>
        <ImagePlus size={16} /> {busy ? 'Adding…' : 'Add emoji'}
      </Button>
      {emoji.isError && (
        <p className="form-error">Could not load your emoji (this needs the 0.59 server update).</p>
      )}
      <div className="custom-emoji-grid">
        {emoji.data?.map((item) => (
          <span key={item.id} className="custom-emoji-tile">
            <img src={item.url} alt={`:${item.name}:`} />
            <code>:{item.name}:</code>
            <IconButton title={`Rename :${item.name}:`} onClick={() => void rename(item)}>
              <Pencil size={13} />
            </IconButton>
            <IconButton title={`Remove :${item.name}:`} className="danger" onClick={() => void drop(item)}>
              <Trash2 size={13} />
            </IconButton>
          </span>
        ))}
      </div>
    </section>
  );
}

/** Right-click on someone's emoji in a message → keep a copy as your own. */
export async function copyEmoji(
  id: string,
  name: string,
  notify: (text: string) => void,
  onDone: () => void,
) {
  const chosen = await promptText({
    title: 'Add to your emoji',
    label: 'Name',
    initial: name,
    maxLength: 32,
    confirmLabel: 'Add',
  });
  if (!chosen) return;
  try {
    await post(`/emoji/${id}/copy`, { name: chosen.trim().toLowerCase() });
    notify(`Added :${chosen.trim().toLowerCase()}: to your emoji`);
    onDone();
  } catch (error) {
    notify(error instanceof Error ? error.message : 'Could not add it');
  }
}
