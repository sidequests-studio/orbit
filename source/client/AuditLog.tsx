import type { AuditEvent, ScopePanelPage } from '../shared/types';
import { api } from './api';
import { usePagedLiveQuery } from './usePagedLiveQuery';
import { Button } from './ui/button';
import { LoadingSpot } from './OrbitBrand';

const labels: Record<string, string> = {
  'server.created': 'Created the server', 'server.updated': 'Updated the server',
  'server.deleted': 'Deleted the server', 'channel.created': 'Created a channel',
  'channel.updated': 'Updated a channel', 'channel.deleted': 'Deleted a channel',
  'member.joined': 'Joined the server', 'member.role_changed': 'Changed a member’s role',
  'member.removed': 'Removed a member', 'role.created': 'Created a role',
  'role.updated': 'Updated a role', 'role.deleted': 'Deleted a role',
  'role_assignment.added': 'Assigned a role', 'role_assignment.removed': 'Removed a role assignment',
  'channel_permission.added': 'Added channel permissions',
  'channel_permission.changed': 'Changed channel permissions',
  'channel_permission.removed': 'Removed channel permissions',
  'category_permission.added': 'Added category permissions',
  'category_permission.changed': 'Changed category permissions',
  'category_permission.removed': 'Removed category permissions',
  'invitation.created': 'Created an invitation', 'invitation.used': 'Used an invitation',
  'invitation.revoked': 'Revoked an invitation', 'ban.added': 'Banned a member',
  'ban.changed': 'Changed a ban', 'ban.removed': 'Unbanned a member',
  'message.deleted': 'Deleted a message',
  // 0.62 (#4, #12, #21)
  'timeout.added': 'Timed out a member', 'timeout.changed': 'Changed a timeout',
  'timeout.removed': 'Ended a timeout', 'report.added': 'Reported a message',
  'report.removed': 'Closed a report', 'rules.updated': 'Changed the welcome and rules',
  'filter.updated': 'Changed the word and link filter',
};
const fields: Record<string, string> = {
  name: 'Name', owner_id: 'Owner', type: 'Channel type', category: 'Category', topic: 'Topic',
  position: 'Order', user_id: 'Member', role: 'Role', role_id: 'Role ID',
  subject_type: 'Applies to', subject_id: 'Member or role ID', view: 'View channel',
  send: 'Send messages', join_voice: 'Join calls', created_by: 'Created by',
  expires_at: 'Expires', max_uses: 'Maximum uses', uses: 'Uses', actor_id: 'Moderator',
  reason: 'Reason', author_id: 'Message author', deleted_at: 'Deleted at',
  until: 'Until', message_id: 'Message ID', reporter_id: 'Reported by', welcome: 'Welcome', rules: 'Rules',
  words: 'Blocked words', block_links: 'Block links', allowed_sites: 'Allowed sites',
};
function value(field: string, item: unknown) {
  if (item === null || item === undefined) return '—';
  if ((field.endsWith('_at') || field === 'until') && typeof item === 'number') return new Date(item).toLocaleString();
  if (field === 'block_links') return item === 1 ? 'On' : 'Off';
  if (['view', 'send', 'join_voice'].includes(field)) return item === 1 ? 'Allow' : item === 0 ? 'Deny' : 'Inherit';
  return String(item) || '—';
}
export function AuditLog({ serverId, userId }: { serverId: string; userId: string }) {
  const query = usePagedLiveQuery(
    ['server-audit', serverId], userId, true,
    (cursor, signal) => api<ScopePanelPage<AuditEvent>>(
      `/servers/${serverId}/audit${cursor ? `?before=${encodeURIComponent(cursor)}` : ''}`,
      { signal, headers: { 'X-Nexus-Account': userId } },
    ),
  );
  const entries = query.data?.pages.flatMap((page) => page.items) ?? [];
  return <section className="server-audit" aria-label="Moderation log">
    <h3>Moderation log</h3>
    <p className="settings-help">Changes to this server are recorded automatically. Only owners and admins can read this log. Records begin when this feature is installed.</p>
    {query.isPending && <LoadingSpot label="Loading moderation log" compact />}
    {query.error && <div className="message-error" role="alert">Could not load the log. <Button onClick={() => void query.refetch()}>Retry</Button></div>}
    {!query.isPending && !query.error && !entries.length && <p>No changes recorded yet.</p>}
    <div ref={query.rootRef} className="audit-list" tabIndex={0} aria-label="Recorded changes">
      {entries.map((entry) => <article className="audit-entry" key={entry.id} data-feed-item={entry.id}>
        <strong>{labels[entry.action] ?? 'Updated server settings'}</strong>
        <small>{entry.actorName ?? (entry.actorId ? 'Deleted account' : 'Host maintenance')} · <time dateTime={new Date(entry.createdAt).toISOString()}>{new Date(entry.createdAt).toLocaleString()}</time></small>
        <details><summary>Change details</summary>
          <dl className="audit-details">
            {Object.keys({ ...entry.before, ...entry.after }).map((field) => <div key={field}>
              <dt>{fields[field] ?? field}</dt>
              <dd>{value(field, entry.before?.[field])} → {value(field, entry.after?.[field])}</dd>
            </div>)}
          </dl>
        </details>
      </article>)}
    </div>
    {query.hasNextPage && <Button disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>{query.isFetching ? 'Loading…' : 'Load older changes'}</Button>}
  </section>;
}
