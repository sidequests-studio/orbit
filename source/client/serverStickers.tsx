// 0.81 (release): a server's own stickers — Server settings → Stickers (owners and admins), the server's section in
// the sticker picker, and a sticker in a message (or "Sticker removed" once it's gone).
import { createContext, useContext, useRef, useState, type FormEvent } from 'react';
import { STICKER_LIMITS, STICKER_MIMES, stickerToken } from '../shared/serverStickers';
import type { Server } from '../shared/types';
import { post, remove } from './api';
import { confirmAction } from './overlays';
import { ImagePlus } from 'lucide-react';
import { Button } from './ui/button';
import { FeaturesContext } from './workspace/shared';
import './serverStickers.css';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const failed = (error: unknown, fallback: string) =>
  notify(error instanceof Error ? error.message : fallback);

export type StickerServer = Pick<Server, 'id' | 'name' | 'stickers'>;
/** The server whose channel is open (null in direct and group chats). */
export const StickerServerContext = createContext<StickerServer | null>(null);

/** A message that is one sticker: the picture while the server has it, then "Sticker removed". */
export function ServerStickerView({ id }: { id: string }) {
  const server = useContext(StickerServerContext);
  const sticker = server?.stickers?.find((entry) => entry.id === id);
  if (!sticker) return <p className="deleted-message">Sticker removed</p>;
  return (
    <img
      className="server-sticker"
      src={sticker.url}
      alt={`Sticker: ${sticker.name}`}
      title={sticker.name}
      loading="lazy"
      draggable={false}
    />
  );
}

/** The open server's stickers in the picker, under its name; a click sends one. */
export function ServerStickerPicker({
  server,
  onPick,
}: {
  server: StickerServer;
  onPick: (token: string) => void;
}) {
  if (!server.stickers?.length) return null;
  return (
    <section className="server-sticker-picker" aria-label={`${server.name} stickers`}>
      <h3>{server.name}</h3>
      <div className="saved-media-grid">
        {server.stickers.map((sticker) => (
          <div className="saved-media-card" key={sticker.id}>
            <Button
              className="saved-media-select"
              title={`Send ${sticker.name}`}
              aria-label={`Send ${sticker.name}`}
              onClick={() => onPick(stickerToken(sticker.id))}
            >
              <img src={sticker.url} alt="" loading="lazy" />
              <span>{sticker.name}</span>
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

const base64Of = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });

/** Server settings → Stickers: owners and admins add and remove the server's stickers. */
export function ServerStickerSettings({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const on = useContext(FeaturesContext).includes('server-stickers') && server.role !== 'member';
  const [name, setName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  if (!on) return null;
  const stickers = server.stickers ?? [];
  const full = stickers.length >= STICKER_LIMITS.perServer;

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!file || !name.trim()) return notify('Choose a picture and give it a name.');
    if (!(STICKER_MIMES as readonly string[]).includes(file.type))
      return notify('Choose a PNG, APNG, GIF or WebP picture.');
    if (file.size > STICKER_LIMITS.bytes) return notify('Choose a picture of 512 KB or smaller.');
    setBusy(true);
    try {
      await post(`/servers/${server.id}/stickers`, {
        name: name.trim(),
        mime: file.type,
        data: await base64Of(file),
      });
      setName('');
      setFile(null);
      if (input.current) input.current.value = '';
      onChanged();
      notify('Sticker added');
    } catch (error) {
      failed(error, 'Could not add the sticker');
    } finally {
      setBusy(false);
    }
  }
  async function drop(id: string, label: string) {
    const confirmed = await confirmAction({
      title: `Remove ${label}?`,
      body: 'Messages that sent it show “Sticker removed”.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await remove(`/servers/${server.id}/stickers/${id}`);
      onChanged();
      notify('Sticker removed');
    } catch (error) {
      failed(error, 'Could not remove the sticker');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-card server-sticker-settings" aria-label="Stickers">
      <h3>Stickers</h3>
      <p className="settings-help">
        Everyone in this server can send these in its channels. PNG, APNG, GIF or WebP, up to 512 KB; up to{' '}
        {STICKER_LIMITS.perServer} stickers ({stickers.length} now).
      </p>
      {!!stickers.length && (
        <ul className="server-sticker-list" aria-label="This server’s stickers">
          {stickers.map((sticker) => (
            <li key={sticker.id}>
              <img src={sticker.url} alt="" loading="lazy" />
              <span>{sticker.name}</span>
              <Button
                className="danger-button"
                aria-label={`Remove ${sticker.name}`}
                disabled={busy}
                onClick={() => void drop(sticker.id, sticker.name)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className="settings-help">
          This server has {STICKER_LIMITS.perServer} stickers. Remove one to add another.
        </p>
      ) : (
        <form className="server-sticker-add" onSubmit={(event) => void add(event)}>
          <input
            ref={input}
            type="file"
            accept={STICKER_MIMES.join(',')}
            hidden
            onChange={(event) => {
              const chosen = event.target.files?.[0] ?? null;
              setFile(chosen);
              if (chosen && !name.trim())
                setName(chosen.name.replace(/\.[a-z0-9]+$/i, '').slice(0, STICKER_LIMITS.name));
            }}
          />
          <div className="field">
            <span>PICTURE</span>
            <Button
              type="button"
              className="secondary-button sticker-choose"
              onClick={() => input.current?.click()}
            >
              <ImagePlus size={16} aria-hidden="true" /> {file ? file.name : 'Choose picture'}
            </Button>
          </div>
          <label className="field">
            <span>NAME</span>
            <input
              value={name}
              maxLength={STICKER_LIMITS.name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="settings-actions">
            <Button type="submit" className="primary-button" disabled={busy || !file || !name.trim()}>
              {busy ? 'Adding…' : 'Add sticker'}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
