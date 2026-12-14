// 0.57 (#3, #17): Server settings → Theme (owners and admins): the server's colours, a background picture, a
// colour per section and a font per channel. Members see it while they're in the server (they can switch
// server themes off in Settings → Appearance).
import { useEffect, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import type { ChannelFont, Server, ServerTheme } from '../shared/types';
import { api } from './api';
import {
  ACCENT_SWATCHES,
  COLOR_SWATCHES,
  STARTER_COLORS,
  Swatches,
  ThemePreview,
  type ThemeColors,
} from './customTheme';
import { Button } from './ui/button';
import { Select } from './pickers';

const FONTS: { id: ChannelFont; label: string }[] = [
  { id: 'default', label: 'Orbit default' },
  { id: 'serif', label: 'Serif' },
  { id: 'mono', label: 'Monospace' },
  { id: 'narrow', label: 'Narrow' },
  { id: 'hand', label: 'Handwriting' },
];
type Draft = Omit<ServerTheme, 'imageUrl'> & {
  enabled: boolean;
  imageId: string | null;
  preview: string | null;
};

const fromServer = (server: Server): Draft => {
  const theme = server.theme;
  const imageId = theme?.imageUrl?.split('/').pop() ?? null;
  return {
    enabled: !!theme,
    base: theme?.base ?? 'midnight',
    colors: theme?.colors ?? STARTER_COLORS.midnight,
    dim: theme?.dim ?? 40,
    sections: theme?.sections ?? {},
    fonts: theme?.fonts ?? {},
    imageId,
    preview: theme?.imageUrl ?? null,
  };
};

export function ServerThemeSettings({
  server,
  onChanged,
  notify,
}: {
  server: Server;
  onChanged: () => Promise<void>;
  notify: (text: string) => void;
}) {
  const [draft, setDraft] = useState(() => fromServer(server));
  const [busy, setBusy] = useState(false);
  // A new theme from another admin arrives with the server; show it unless you're mid-edit.
  const saved = JSON.stringify(server.theme ?? null);
  useEffect(() => setDraft(fromServer(server)), [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const categories = [...new Set(server.channels.map((channel) => channel.category))];
  const textChannels = server.channels.filter((channel) => channel.type === 'text');
  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  // Session-1 fix (#18): server colours come from the same solid swatches as your own theme.
  const palette = COLOR_SWATCHES[draft.base === 'light' ? 'light' : 'dark'];
  const color = (key: keyof ThemeColors, label: string) => (
    <Swatches
      key={key}
      label={label}
      value={draft.colors[key]}
      options={key === 'accent' ? ACCENT_SWATCHES : palette[key].map((value) => ({ color: value }))}
      gradient={key === 'accent'}
      onChange={(value) => change({ colors: { ...draft.colors, [key]: value } })}
    />
  );
  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type))
      return notify('Choose a PNG, JPEG, GIF or WebP picture.');
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const { id } = await api<{ id: string }>('/uploads', { method: 'POST', body: form });
      change({ imageId: id, preview: URL.createObjectURL(file) });
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Could not upload that picture.');
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      const { enabled, preview: _preview, ...theme } = draft;
      await api(`/servers/${server.id}/theme`, {
        method: 'PUT',
        body: JSON.stringify({ theme: enabled ? theme : null }),
      });
      await onChanged();
      notify(enabled ? 'Server theme saved' : 'Server theme removed');
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Could not save the server theme.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="server-theme-settings" aria-label="Server theme">
      <h3>Theme</h3>
      <p className="settings-help">
        Everyone sees it while they're in {server.name}, over their own theme. Each person can switch server
        themes off for themselves.
      </p>
      <label className="check-row">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(event) => change({ enabled: event.target.checked })}
        />{' '}
        Give this server its own theme
      </label>
      {draft.enabled && (
        <>
          <label className="field">
            <span>STARTS FROM</span>
            <Select
              value={draft.base}
              onChange={(event) => {
                const base = event.target.value as Draft['base'];
                change({ base, colors: STARTER_COLORS[base] });
              }}
            >
              <option value="midnight">Midnight</option>
              <option value="aurora">Aurora</option>
              <option value="light">Light</option>
            </Select>
          </label>
          {color('accent', 'ACCENT & GRADIENT')}
          {color('background', 'BACKGROUND')}
          {color('panel', 'PANELS')}
          {color('surface', 'BUTTONS & CARDS')}
          {color('text', 'TEXT')}
          <ThemePreview base={draft.base} colors={draft.colors} />
          <div className="settings-actions">
            <label className="secondary-button file-button">
              <ImagePlus size={16} />{' '}
              {draft.imageId ? 'Change background picture' : 'Add a background picture or GIF'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                hidden
                disabled={busy}
                onChange={(event) => {
                  void pickImage(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </label>
            {draft.imageId && (
              <Button
                type="button"
                className="secondary-button"
                onClick={() => change({ imageId: null, preview: null })}
              >
                <X size={16} /> Remove picture
              </Button>
            )}
          </div>
          {draft.preview && (
            <img className="server-theme-preview" src={draft.preview} alt="Background picture preview" />
          )}
          {draft.imageId && (
            <label className="field">
              <span>DIM THE PICTURE ({draft.dim}%)</span>
              <input
                type="range"
                min={0}
                max={90}
                step={5}
                value={draft.dim}
                onChange={(event) => change({ dim: Number(event.target.value) })}
              />
            </label>
          )}
          <h4>Section colours</h4>
          {categories.map((category) => (
            <Swatches
              key={category}
              label={category.toUpperCase()}
              value={draft.sections[category] ?? null}
              options={ACCENT_SWATCHES}
              gradient
              onChange={(value) => change({ sections: { ...draft.sections, [category]: value } })}
              extra={{
                label: 'Use the accent',
                selected: !draft.sections[category],
                color: draft.colors.accent,
                onSelect: () => {
                  const { [category]: _removed, ...rest } = draft.sections;
                  change({ sections: rest });
                },
              }}
            />
          ))}
          <h4>Fonts per channel</h4>
          {textChannels.map((channel) => (
            <label className="field" key={channel.id}>
              <span># {channel.name}</span>
              <Select
                value={draft.fonts[channel.id] ?? 'default'}
                onChange={(event) => {
                  const font = event.target.value as ChannelFont;
                  const { [channel.id]: _old, ...rest } = draft.fonts;
                  change({ fonts: font === 'default' ? rest : { ...rest, [channel.id]: font } });
                }}
              >
                {FONTS.map((font) => (
                  <option key={font.id} value={font.id}>
                    {font.label}
                  </option>
                ))}
              </Select>
            </label>
          ))}
        </>
      )}
      <Button type="button" className="primary-button" disabled={busy} onClick={() => void save()}>
        {busy ? 'Saving…' : 'Save theme'}
      </Button>
    </section>
  );
}
