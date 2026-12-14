export function auditMigration() {
  let sql = `CREATE TABLE audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, server_id TEXT NOT NULL,
    actor_id TEXT, request_id TEXT NOT NULL, operation TEXT NOT NULL,
    action TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT,
    before_json TEXT, after_json TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX audit_events_server_page_idx ON audit_events(server_id,id DESC);
  CREATE INDEX audit_events_request_idx ON audit_events(request_id);
  `;
  const descriptors = [
    {
      table: 'servers',
      type: 'server',
      server: (r: string) => `${r}.id`,
      target: (r: string) => `${r}.id`,
      fields: ['name', 'owner_id'],
      actions: ['created', 'updated', 'deleted'],
    },
    {
      table: 'channels',
      type: 'channel',
      server: (r: string) => `${r}.server_id`,
      target: (r: string) => `${r}.id`,
      fields: ['name', 'type', 'category', 'topic', 'position'],
      actions: ['created', 'updated', 'deleted'],
    },
    {
      table: 'server_members',
      type: 'member',
      server: (r: string) => `${r}.server_id`,
      target: (r: string) => `${r}.user_id`,
      fields: ['user_id', 'role'],
      actions: ['joined', 'role_changed', 'removed'],
    },
    {
      table: 'server_roles',
      type: 'role',
      server: (r: string) => `${r}.server_id`,
      target: (r: string) => `${r}.id`,
      fields: ['name', 'position'],
      actions: ['created', 'updated', 'deleted'],
    },
    {
      table: 'server_role_members',
      type: 'role_assignment',
      server: (r: string) => `(SELECT server_id FROM server_roles WHERE id=${r}.role_id)`,
      target: (r: string) => `${r}.user_id`,
      fields: ['role_id', 'user_id'],
      actions: ['added', 'updated', 'removed'],
    },
    {
      table: 'channel_overrides',
      type: 'channel_permission',
      server: (r: string) => `(SELECT server_id FROM channels WHERE id=${r}.channel_id)`,
      target: (r: string) => `${r}.channel_id`,
      fields: ['subject_type', 'subject_id', 'view', 'send', 'join_voice'],
      actions: ['added', 'changed', 'removed'],
    },
    {
      table: 'category_overrides',
      type: 'category_permission',
      server: (r: string) => `${r}.server_id`,
      target: (r: string) => `${r}.category`,
      fields: ['category', 'subject_type', 'subject_id', 'view', 'send', 'join_voice'],
      actions: ['added', 'changed', 'removed'],
    },
    {
      table: 'server_invites',
      type: 'invitation',
      server: (r: string) => `${r}.server_id`,
      target: () => 'NULL',
      fields: ['created_by', 'expires_at', 'max_uses', 'uses'],
      actions: ['created', 'used', 'revoked'],
    },
    {
      table: 'server_bans',
      type: 'ban',
      server: (r: string) => `${r}.server_id`,
      target: (r: string) => `${r}.user_id`,
      fields: ['user_id', 'actor_id', 'reason'],
      actions: ['added', 'changed', 'removed'],
    },
  ];
  for (const entry of descriptors) {
    const json = (r: string) =>
      `json_object(${entry.fields.map((field) => `'${field}',${r}.${field}`).join(',')})`;
    ['INSERT', 'UPDATE', 'DELETE'].forEach((operation, index) => {
      const ref = operation === 'DELETE' ? 'OLD' : 'NEW';
      const changed =
        operation === 'UPDATE'
          ? `WHEN ${entry.fields.map((field) => `OLD.${field} IS NOT NEW.${field}`).join(' OR ')}`
          : '';
      sql += `CREATE TRIGGER audit_${entry.table}_${operation.toLowerCase()} AFTER ${operation} ON ${entry.table} ${changed} BEGIN
        INSERT INTO audit_events(server_id,actor_id,request_id,operation,action,target_type,target_id,before_json,after_json,created_at)
          SELECT ${entry.server(ref)},nexus_audit_actor(),nexus_audit_request(),nexus_audit_operation(),
          '${entry.type}.${entry.actions[index]}','${entry.type}',${entry.target(ref)},
          ${operation === 'INSERT' ? 'NULL' : json('OLD')},${operation === 'DELETE' ? 'NULL' : json('NEW')},nexus_audit_time()
          WHERE ${entry.server(ref)} IS NOT NULL;
      END;`;
    });
  }
  sql += `CREATE TRIGGER audit_message_deleted AFTER UPDATE OF deleted_at ON messages
    WHEN OLD.scope_type='channel' AND OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL BEGIN
      INSERT INTO audit_events(server_id,actor_id,request_id,operation,action,target_type,target_id,before_json,after_json,created_at)
      SELECT c.server_id,nexus_audit_actor(),nexus_audit_request(),nexus_audit_operation(),'message.deleted','message',OLD.id,
        json_object('author_id',OLD.author_id),json_object('deleted_at',NEW.deleted_at),nexus_audit_time()
        FROM channels c WHERE c.id=OLD.scope_id;
    END;`;
  return sql;
}
