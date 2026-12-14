// 0.66 (Day 1, old plan #10): server templates — start a new server from one (with a preview first), and
// Server settings → Template, where the owner publishes the server's layout for everyone on this host.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, Volume2 } from 'lucide-react';
import type { Server, ServerTemplate } from '../shared/types';
import { api, put, remove } from './api';
import { Select } from './pickers';
import { Button } from './ui/button';
import { TextField } from './ui/TextField';
import { Textarea } from './ui/textarea';

const KEY = ['server-templates'];
export function useServerTemplates(enabled: boolean) {
  return useQuery({ queryKey: KEY, queryFn: () => api<ServerTemplate[]>('/server-templates'), enabled });
}

/** What a template makes: its sections and channels, roles and colours. */
export function TemplatePreview({ template }: { template: ServerTemplate }) {
  const sections: [string, ServerTemplate['channels']][] = [];
  for (const channel of template.channels) {
    const section = sections.find(([name]) => name === channel.category);
    if (section) section[1].push(channel);
    else sections.push([channel.category, [channel]]);
  }
  const colors = template.theme?.colors;
  return (
    <div
      className="template-preview"
      aria-label={`Preview of ${template.name}`}
      style={
        colors
          ? ({ '--tp-bg': colors.background, '--tp-panel': colors.panel, '--tp-text': colors.text } as object)
          : undefined
      }
    >
      {template.description && <p className="template-description">{template.description}</p>}
      <div className="template-preview-body">
        <div className="template-channels">
          {sections.map(([section, channels]) => (
            <div key={section}>
              <small style={{ color: template.theme?.sections[section] }}>{section}</small>
              {channels.map((channel, index) => (
                <span key={`${channel.name}-${index}`}>
                  {channel.type === 'voice' ? <Volume2 size={13} /> : <Hash size={13} />} {channel.name}
                </span>
              ))}
            </div>
          ))}
        </div>
        <div className="template-extras">
          <small>ROLES</small>
          <span>{template.roles.length ? template.roles.map((role) => role.name).join(', ') : 'None'}</span>
          <small>THEME</small>
          {colors ? (
            <span className="template-swatches">
              {Object.values(colors).map((color, index) => (
                <i key={index} style={{ background: color }} />
              ))}
            </span>
          ) : (
            <span>Everyone’s own</span>
          )}
        </div>
      </div>
    </div>
  );
}

/** Create server → "Start from": an empty server (just #general) or a template, previewed below. */
export function TemplateChoice({
  enabled,
  value,
  onChange,
}: {
  enabled: boolean;
  value: string;
  onChange: (id: string) => void;
}) {
  const templates = useServerTemplates(enabled).data ?? [];
  if (!enabled || !templates.length) return null;
  const chosen = templates.find((template) => template.id === value);
  const ready = templates.filter((template) => template.builtIn);
  const shared = templates.filter((template) => !template.builtIn);
  return (
    <div className="template-choice">
      <label className="field">
        <span>START FROM</span>
        <Select value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">Empty (just #general)</option>
          {ready.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name}
            </option>
          ))}
          {shared.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name} · shared
            </option>
          ))}
        </Select>
      </label>
      {chosen && <TemplatePreview template={chosen} />}
    </div>
  );
}

/** Server settings → Template (owners): publish this server's layout, update it, or take it down. */
export function TemplateSettings({ server, notify }: { server: Server; notify: (text: string) => void }) {
  const queryClient = useQueryClient();
  const templates = useServerTemplates(true);
  const mine = templates.data?.find((template) => template.serverId === server.id);
  const [name, setName] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shownName = name ?? mine?.name ?? server.name;
  const shownDescription = description ?? mine?.description ?? '';
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: KEY });
      setName(null);
      setDescription(null);
      notify(done);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change the template');
    } finally {
      setBusy(false);
    }
  };
  if (templates.isError) return null; // an older server without templates
  return (
    <section className="template-settings" aria-label="Server template">
      <h3>Template</h3>
      <p className="settings-help">
        Share this server’s layout so anyone on this Orbit can start a server like it: its channels and
        sections, roles and theme. Messages, members, pictures and who-can-see-what aren’t included.
        {mine && ` Published ${new Date(mine.createdAt).toLocaleDateString()}; publish again to update it.`}
      </p>
      <TextField label="TEMPLATE NAME" value={shownName} onChange={setName} maxLength={60} />
      <label className="field">
        <span>WHAT IT’S FOR (OPTIONAL)</span>
        <Textarea
          value={shownDescription}
          maxLength={300}
          rows={2}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      <div className="template-actions">
        <Button
          className="primary-button"
          disabled={busy || shownName.trim().length < 2}
          onClick={() =>
            void run(
              () => put(`/servers/${server.id}/template`, { name: shownName, description: shownDescription }),
              mine ? 'Template updated' : 'Template published',
            )
          }
        >
          {mine ? 'Update template' : 'Publish as template'}
        </Button>
        {mine && (
          <Button
            className="secondary-button"
            disabled={busy}
            onClick={() => void run(() => remove(`/server-templates/${mine.id}`), 'Template removed')}
          >
            Remove template
          </Button>
        )}
      </div>
      {mine && <TemplatePreview template={mine} />}
    </section>
  );
}
