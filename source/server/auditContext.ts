import { AsyncLocalStorage } from 'node:async_hooks';
import type { DatabaseSync } from 'node:sqlite';
export const auditContext = new AsyncLocalStorage<{
  actorId: string | null;
  requestId: string;
  operation: string;
}>();
export function installAuditFunctions(sqlite: Pick<DatabaseSync, 'function'>) {
  sqlite.function('nexus_audit_actor', () => auditContext.getStore()?.actorId ?? null);
  sqlite.function('nexus_audit_request', () => auditContext.getStore()?.requestId ?? 'system');
  sqlite.function('nexus_audit_operation', () => auditContext.getStore()?.operation ?? 'system');
  sqlite.function('nexus_audit_time', () => Date.now());
}
