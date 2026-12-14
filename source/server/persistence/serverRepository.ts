import { and, desc, eq, gt, inArray, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { NexusDatabase } from '../db.js';
import {
  categoryPermissions,
  channelPermissions,
  channels,
  messages,
  messageChanges,
  messageScopeHeads,
  serverBans,
  serverInvites,
  serverMembers,
  serverRoleMembers,
  serverRoles,
  servers,
  userReads,
  users,
} from '../schema.js';

const channelColumns = {
  id: channels.id,
  server_id: channels.serverId,
  name: channels.name,
  type: channels.type,
  category: channels.category,
  topic: channels.topic,
  position: channels.position,
  created_at: channels.createdAt,
};
export type StoredChannel = {
  id: string;
  server_id: string;
  name: string;
  type: 'text' | 'voice';
  category: string;
  topic: string;
  position: number;
  created_at: number;
};
export type StoredServerInvite = typeof serverInvites.$inferSelect;
type ServerMembershipRole = typeof serverMembers.$inferSelect.role;
export interface ServerRepository {
  listForUser(
    userId: string,
  ): { id: string; name: string; owner_id: string; icon_path: string | null; role: ServerMembershipRole }[];
  idsForUser(userId: string): string[];
  channel(id: string): StoredChannel | undefined;
  channels(serverId: string): StoredChannel[];
  memberIds(serverId: string): string[];
  adminIds(serverId: string): string[];
  members(serverId: string): { userId: string; role: ServerMembershipRole; roleIds: string[] }[];
  hasRole(serverId: string, roleId: string): boolean;
  hasCategory(serverId: string, category: string): boolean;
  /** 0.66: `channels` (from a template) replaces the one #general; the first gets `channelId`. */
  create(record: {
    id: string;
    name: string;
    ownerId: string;
    channelId: string;
    now: number;
    channels?: { name: string; type: 'text' | 'voice'; category: string; topic: string }[];
  }): string[];
  rename(id: string, name: string): void;
  invites(serverId: string): StoredServerInvite[];
  addInvite(invite: StoredServerInvite): boolean;
  revokeInvite(serverId: string, code: string): boolean;
  joinInvite(userId: string, code: string, now: number): { serverId: string; joined: boolean };
  addChannel(record: {
    id: string;
    serverId: string;
    name: string;
    type: 'text' | 'voice';
    category: string;
    private: boolean;
    now: number;
  }): void;
  orderChannels(serverId: string, ids: string[], categories: { id: string; category: string }[]): void;
  renameCategory(serverId: string, from: string, to: string): number;
  patchChannel(
    id: string,
    patch: { name?: string; category?: string; topic?: string; position?: number },
  ): void;
  removeChannel(id: string, releaseFiles: (messageId: string) => string[]): void;
  setMemberRole(serverId: string, userId: string, role: 'admin' | 'member'): boolean;
  removeMember(serverId: string, userId: string): void;
  /** Bans still in force (timed bans that have ended are left out). */
  bans(
    serverId: string,
    now?: number,
  ): { userId: string; actorId: string; reason: string; createdAt: number; expiresAt: number | null }[];
  isBanned(serverId: string, userId: string, now?: number): boolean;
  /** Adds a ban, or replaces an earlier (also ended) one for the same person. */
  ban(record: {
    serverId: string;
    userId: string;
    actorId: string;
    reason: string;
    createdAt: number;
    expiresAt?: number | null;
  }): void;
  unban(serverId: string, userId: string): boolean;
  /** 0.51: a new length (and optionally reason) for a ban that's in force. */
  changeBan(serverId: string, userId: string, patch: { expiresAt: number | null; reason?: string }): void;
  addRole(record: { id: string; serverId: string; name: string; now: number }): void;
  patchRole(
    serverId: string,
    roleId: string,
    // 0.81: colour (a ROLE_COLORS name or null), "show separately" and "anyone can mention".
    patch: {
      name?: string;
      position?: number;
      tempRooms?: boolean;
      color?: string | null;
      hoist?: boolean;
      mentionable?: boolean;
      // 0.81 (release): "Can make events".
      events?: boolean;
    },
  ): void;
  removeRole(serverId: string, roleId: string): void;
  assignRole(serverId: string, roleId: string, userId: string, assigned: boolean): void;
}
export class ServerStorageError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/** "12 minutes", "3 hours", "2 days" — how long a timed ban still runs. */
function timeLeft(ms: number) {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
  const days = Math.ceil(hours / 24);
  return `${days} days`;
}

export function createServerRepository(database: NexusDatabase): ServerRepository {
  const { orm } = database;
  const memberWhere = (serverId: string, userId: string) =>
    and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId));
  const roleWhere = (serverId: string, roleId: string) =>
    and(eq(serverRoles.serverId, serverId), eq(serverRoles.id, roleId));
  const channelQuery = orm
    .select(channelColumns)
    .from(channels)
    .where(eq(channels.id, sql.placeholder('id')))
    .prepare();
  const channelsQuery = orm
    .select(channelColumns)
    .from(channels)
    .where(eq(channels.serverId, sql.placeholder('serverId')))
    .orderBy(channels.position, channels.name, channels.id)
    .prepare();
  const roleQuery = orm
    .select()
    .from(serverRoles)
    .where(
      and(
        eq(serverRoles.serverId, sql.placeholder('serverId')),
        eq(serverRoles.id, sql.placeholder('roleId')),
      ),
    )
    .prepare();
  const banQuery = orm
    .select({ id: serverBans.userId, expiresAt: serverBans.expiresAt })
    .from(serverBans)
    .where(
      and(
        eq(serverBans.serverId, sql.placeholder('serverId')),
        eq(serverBans.userId, sql.placeholder('userId')),
        or(isNull(serverBans.expiresAt), gt(serverBans.expiresAt, sql.placeholder('now'))),
      ),
    )
    .prepare();
  const canonicalCategory = (serverId: string, requested: string) =>
    channelsQuery.all({ serverId }).find((entry) => entry.category.toLowerCase() === requested.toLowerCase())
      ?.category ?? requested;
  const clearEmptyCategories = (serverId: string) =>
    orm
      .delete(categoryPermissions)
      .where(
        and(
          eq(categoryPermissions.serverId, serverId),
          notInArray(
            categoryPermissions.category,
            orm.select({ category: channels.category }).from(channels).where(eq(channels.serverId, serverId)),
          ),
        ),
      )
      .run();
  const deleteMembership = (serverId: string, userId: string) => {
    orm
      .delete(serverRoleMembers)
      .where(
        and(
          eq(serverRoleMembers.userId, userId),
          inArray(
            serverRoleMembers.roleId,
            orm.select({ id: serverRoles.id }).from(serverRoles).where(eq(serverRoles.serverId, serverId)),
          ),
        ),
      )
      .run();
    orm
      .delete(channelPermissions)
      .where(
        and(
          eq(channelPermissions.subjectType, 'member'),
          eq(channelPermissions.subjectId, userId),
          inArray(
            channelPermissions.channelId,
            orm.select({ id: channels.id }).from(channels).where(eq(channels.serverId, serverId)),
          ),
        ),
      )
      .run();
    orm
      .delete(categoryPermissions)
      .where(
        and(
          eq(categoryPermissions.serverId, serverId),
          eq(categoryPermissions.subjectType, 'member'),
          eq(categoryPermissions.subjectId, userId),
        ),
      )
      .run();
    orm.delete(serverMembers).where(memberWhere(serverId, userId)).run();
  };
  const roleNameTaken = (serverId: string, name: string, exceptId?: string) =>
    !!orm
      .select({ id: serverRoles.id })
      .from(serverRoles)
      .where(
        and(
          eq(serverRoles.serverId, serverId),
          eq(serverRoles.name, name),
          exceptId ? ne(serverRoles.id, exceptId) : undefined,
        ),
      )
      .get();
  return {
    listForUser: (userId) =>
      orm
        .select({
          id: servers.id,
          name: servers.name,
          owner_id: servers.ownerId,
          icon_path: servers.iconPath,
          role: serverMembers.role,
        })
        .from(servers)
        .innerJoin(serverMembers, eq(serverMembers.serverId, servers.id))
        .where(eq(serverMembers.userId, userId))
        .orderBy(servers.createdAt, servers.id)
        .all(),
    idsForUser: (userId) =>
      orm
        .select({ id: serverMembers.serverId })
        .from(serverMembers)
        .where(eq(serverMembers.userId, userId))
        .all()
        .map((row) => row.id),
    channel: (id) => channelQuery.get({ id }),
    channels: (serverId) => channelsQuery.all({ serverId }),
    memberIds: (serverId) =>
      orm
        .select({ id: serverMembers.userId })
        .from(serverMembers)
        .innerJoin(users, eq(users.id, serverMembers.userId))
        .where(eq(serverMembers.serverId, serverId))
        .orderBy(sql`${users.username} COLLATE NOCASE`, users.id)
        .all()
        .map((row) => row.id),
    adminIds: (serverId) =>
      orm
        .select({ id: serverMembers.userId })
        .from(serverMembers)
        .where(and(eq(serverMembers.serverId, serverId), inArray(serverMembers.role, ['owner', 'admin'])))
        .all()
        .map((row) => row.id),
    members(serverId) {
      const members = orm
        .select({ userId: serverMembers.userId, role: serverMembers.role })
        .from(serverMembers)
        .where(eq(serverMembers.serverId, serverId))
        .orderBy(
          sql`CASE ${serverMembers.role} WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END`,
          serverMembers.joinedAt,
          serverMembers.userId,
        )
        .all();
      const assignments = orm
        .select({ userId: serverRoleMembers.userId, roleId: serverRoleMembers.roleId })
        .from(serverRoleMembers)
        .innerJoin(serverRoles, eq(serverRoles.id, serverRoleMembers.roleId))
        .where(eq(serverRoles.serverId, serverId))
        .all();
      const grouped = new Map<string, string[]>();
      for (const assignment of assignments) {
        const ids = grouped.get(assignment.userId) ?? [];
        ids.push(assignment.roleId);
        grouped.set(assignment.userId, ids);
      }
      return members.map((member) => ({ ...member, roleIds: grouped.get(member.userId) ?? [] }));
    },
    hasRole: (serverId, roleId) => !!roleQuery.get({ serverId, roleId }),
    hasCategory: (serverId, category) =>
      !!orm
        .select({ id: channels.id })
        .from(channels)
        .where(and(eq(channels.serverId, serverId), eq(channels.category, category)))
        .limit(1)
        .get(),
    create(record) {
      return orm.transaction(
        () => {
          orm
            .insert(servers)
            .values({ id: record.id, name: record.name, ownerId: record.ownerId, createdAt: record.now })
            .run();
          orm
            .insert(serverMembers)
            .values({ serverId: record.id, userId: record.ownerId, role: 'owner', joinedAt: record.now })
            .run();
          const layout = record.channels?.length
            ? record.channels
            : [{ name: 'general', type: 'text' as const, category: 'GENERAL', topic: '' }];
          return layout.map((channel, position) => {
            const id = position === 0 ? record.channelId : randomUUID();
            orm
              .insert(channels)
              .values({ id, serverId: record.id, ...channel, position, createdAt: record.now })
              .run();
            return id;
          });
        },
        { behavior: 'immediate' },
      );
    },
    rename: (id, name) => {
      orm.update(servers).set({ name }).where(eq(servers.id, id)).run();
    },
    invites: (serverId) =>
      orm
        .select()
        .from(serverInvites)
        .where(eq(serverInvites.serverId, serverId))
        .orderBy(desc(serverInvites.expiresAt), serverInvites.code)
        .all(),
    addInvite: (invite) => orm.insert(serverInvites).values(invite).onConflictDoNothing().run().changes > 0,
    revokeInvite: (serverId, code) =>
      orm
        .delete(serverInvites)
        .where(and(eq(serverInvites.serverId, serverId), eq(serverInvites.code, code)))
        .run().changes > 0,
    joinInvite(userId, code, now) {
      return orm.transaction(
        () => {
          const invite = orm
            .select()
            .from(serverInvites)
            .where(
              and(
                eq(serverInvites.code, code),
                gt(serverInvites.expiresAt, now),
                lt(serverInvites.uses, serverInvites.maxUses),
              ),
            )
            .get();
          if (!invite) throw new ServerStorageError(404, 'Invite expired or invalid');
          const activeBan = banQuery.get({ serverId: invite.serverId, userId, now });
          if (activeBan)
            throw new ServerStorageError(
              403,
              activeBan.expiresAt
                ? `You are banned from this server for another ${timeLeft(activeBan.expiresAt - now)}.`
                : 'You are banned from this server',
            );
          const joined =
            orm
              .insert(serverMembers)
              .values({ serverId: invite.serverId, userId, role: 'member', joinedAt: now })
              .onConflictDoNothing()
              .run().changes > 0;
          if (joined)
            orm
              .update(serverInvites)
              .set({ uses: sql`${serverInvites.uses}+1` })
              .where(eq(serverInvites.code, code))
              .run();
          return { serverId: invite.serverId, joined };
        },
        { behavior: 'immediate' },
      );
    },
    addChannel(record) {
      orm.transaction(
        () => {
          const position = orm
            .select({ next: sql<number>`COALESCE(MAX(${channels.position}),0)+1` })
            .from(channels)
            .where(eq(channels.serverId, record.serverId))
            .get()!.next;
          orm
            .insert(channels)
            .values({
              id: record.id,
              serverId: record.serverId,
              name: record.name,
              type: record.type,
              category: canonicalCategory(record.serverId, record.category),
              position,
              createdAt: record.now,
            })
            .run();
          if (record.private)
            orm
              .insert(channelPermissions)
              .values({ channelId: record.id, subjectType: 'everyone', subjectId: '', view: 0 })
              .run();
        },
        { behavior: 'immediate' },
      );
    },
    orderChannels(serverId, ids, categories) {
      orm.transaction(
        () => {
          const current = channelsQuery.all({ serverId });
          const currentIds = new Set(current.map((channel) => channel.id));
          if (
            ids.length !== currentIds.size ||
            new Set(ids).size !== currentIds.size ||
            ids.some((id) => !currentIds.has(id))
          )
            throw new ServerStorageError(400, 'Provide every channel exactly once');
          if (
            new Set(categories.map((update) => update.id)).size !== categories.length ||
            categories.some((update) => !currentIds.has(update.id))
          )
            throw new ServerStorageError(400, 'Category updates must name distinct channels in this server');
          const names = new Map<string, string>();
          for (const channel of current)
            if (!names.has(channel.category.toLowerCase()))
              names.set(channel.category.toLowerCase(), channel.category);
          for (const update of categories) {
            const category = names.get(update.category.toLowerCase()) ?? update.category;
            names.set(update.category.toLowerCase(), category);
            orm
              .update(channels)
              .set({ category })
              .where(and(eq(channels.id, update.id), eq(channels.serverId, serverId)))
              .run();
          }
          ids.forEach((id, position) =>
            orm
              .update(channels)
              .set({ position })
              .where(and(eq(channels.id, id), eq(channels.serverId, serverId)))
              .run(),
          );
          clearEmptyCategories(serverId);
        },
        { behavior: 'immediate' },
      );
    },
    renameCategory(serverId, from, to) {
      return orm.transaction(
        () => {
          const categories = [...new Set(channelsQuery.all({ serverId }).map((channel) => channel.category))];
          if (!categories.includes(from)) throw new ServerStorageError(404, 'Category not found');
          if (categories.some((name) => name !== from && name.toLowerCase() === to.toLowerCase()))
            throw new ServerStorageError(409, 'Category already exists');
          if (from === to) return 0;
          const changed = orm
            .update(channels)
            .set({ category: to })
            .where(and(eq(channels.serverId, serverId), eq(channels.category, from)))
            .run().changes;
          orm
            .update(categoryPermissions)
            .set({ category: to })
            .where(and(eq(categoryPermissions.serverId, serverId), eq(categoryPermissions.category, from)))
            .run();
          return Number(changed);
        },
        { behavior: 'immediate' },
      );
    },
    patchChannel(id, patch) {
      orm.transaction(
        () => {
          const channel = channelQuery.get({ id });
          if (!channel) throw new ServerStorageError(404, 'Channel not found');
          const values = {
            ...patch,
            ...(patch.category !== undefined
              ? { category: canonicalCategory(channel.server_id, patch.category) }
              : {}),
          };
          if (Object.keys(values).length) orm.update(channels).set(values).where(eq(channels.id, id)).run();
          clearEmptyCategories(channel.server_id);
        },
        { behavior: 'immediate' },
      );
    },
    removeChannel(id, releaseFiles) {
      orm.transaction(
        () => {
          const channel = channelQuery.get({ id });
          if (!channel) throw new ServerStorageError(404, 'Channel not found');
          const scope = and(eq(messages.scopeType, 'channel'), eq(messages.scopeId, id));
          let cursor: { id: string; createdAt: number } | undefined;
          for (;;) {
            const window = cursor
              ? or(
                  lt(messages.createdAt, cursor.createdAt),
                  and(eq(messages.createdAt, cursor.createdAt), lt(messages.id, cursor.id)),
                )
              : undefined;
            const batch: { id: string; createdAt: number }[] = orm
              .select({ id: messages.id, createdAt: messages.createdAt })
              .from(messages)
              .where(and(scope, window))
              .orderBy(desc(messages.createdAt), desc(messages.id))
              .limit(100)
              .all();
            if (!batch.length) break;
            for (const message of batch) releaseFiles(message.id);
            cursor = batch.at(-1)!;
          }
          const ids = orm.select({ id: messages.id }).from(messages).where(scope);
          orm.update(messages).set({ forwardedFrom: null }).where(inArray(messages.forwardedFrom, ids)).run();
          orm.update(messages).set({ replyTo: null }).where(inArray(messages.replyTo, ids)).run();
          orm.update(messages).set({ threadRootId: null }).where(inArray(messages.threadRootId, ids)).run();
          orm.delete(messages).where(scope).run();
          orm
            .delete(userReads)
            .where(and(eq(userReads.scopeType, 'channel'), eq(userReads.scopeId, id)))
            .run();
          orm.delete(channels).where(eq(channels.id, id)).run();
          orm
            .delete(messageChanges)
            .where(and(eq(messageChanges.scopeType, 'channel'), eq(messageChanges.scopeId, id)))
            .run();
          orm
            .delete(messageScopeHeads)
            .where(and(eq(messageScopeHeads.scopeType, 'channel'), eq(messageScopeHeads.scopeId, id)))
            .run();
          clearEmptyCategories(channel.server_id);
        },
        { behavior: 'immediate' },
      );
    },
    setMemberRole: (serverId, userId, role) =>
      orm.update(serverMembers).set({ role }).where(memberWhere(serverId, userId)).run().changes > 0,
    removeMember: (serverId, userId) => {
      orm.transaction(() => deleteMembership(serverId, userId), { behavior: 'immediate' });
    },
    bans: (serverId, now = Date.now()) =>
      orm
        .select({
          userId: serverBans.userId,
          actorId: serverBans.actorId,
          reason: serverBans.reason,
          createdAt: serverBans.createdAt,
          expiresAt: serverBans.expiresAt,
        })
        .from(serverBans)
        .where(
          and(
            eq(serverBans.serverId, serverId),
            or(isNull(serverBans.expiresAt), gt(serverBans.expiresAt, now)),
          ),
        )
        .orderBy(desc(serverBans.createdAt), serverBans.userId)
        .all(),
    isBanned: (serverId, userId, now = Date.now()) => !!banQuery.get({ serverId, userId, now }),
    ban(record) {
      const values = { ...record, expiresAt: record.expiresAt ?? null };
      orm.transaction(
        () => {
          orm
            .insert(serverBans)
            .values(values)
            .onConflictDoUpdate({
              target: [serverBans.serverId, serverBans.userId],
              set: {
                actorId: values.actorId,
                reason: values.reason,
                createdAt: values.createdAt,
                expiresAt: values.expiresAt,
              },
            })
            .run();
          deleteMembership(record.serverId, record.userId);
        },
        { behavior: 'immediate' },
      );
    },
    changeBan(serverId, userId, patch) {
      orm
        .update(serverBans)
        .set({ expiresAt: patch.expiresAt, ...(patch.reason !== undefined ? { reason: patch.reason } : {}) })
        .where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId)))
        .run();
    },
    unban: (serverId, userId) =>
      orm
        .delete(serverBans)
        .where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId)))
        .run().changes > 0,
    addRole(record) {
      orm.transaction(
        () => {
          if (roleNameTaken(record.serverId, record.name))
            throw new ServerStorageError(409, 'Role name already exists');
          const position = orm
            .select({ next: sql<number>`COALESCE(MAX(${serverRoles.position}),-1)+1` })
            .from(serverRoles)
            .where(eq(serverRoles.serverId, record.serverId))
            .get()!.next;
          orm
            .insert(serverRoles)
            .values({
              id: record.id,
              serverId: record.serverId,
              name: record.name,
              position,
              createdAt: record.now,
            })
            .run();
        },
        { behavior: 'immediate' },
      );
    },
    patchRole(serverId, roleId, patch) {
      orm.transaction(
        () => {
          if (!roleQuery.get({ serverId, roleId })) throw new ServerStorageError(404, 'Role not found');
          if (patch.name !== undefined && roleNameTaken(serverId, patch.name, roleId))
            throw new ServerStorageError(409, 'Role name already exists');
          if (Object.keys(patch).length)
            orm.update(serverRoles).set(patch).where(roleWhere(serverId, roleId)).run();
        },
        { behavior: 'immediate' },
      );
    },
    removeRole(serverId, roleId) {
      orm.transaction(
        () => {
          if (!roleQuery.get({ serverId, roleId })) throw new ServerStorageError(404, 'Role not found');
          orm
            .delete(channelPermissions)
            .where(
              and(
                eq(channelPermissions.subjectType, 'role'),
                eq(channelPermissions.subjectId, roleId),
                inArray(
                  channelPermissions.channelId,
                  orm.select({ id: channels.id }).from(channels).where(eq(channels.serverId, serverId)),
                ),
              ),
            )
            .run();
          orm
            .delete(categoryPermissions)
            .where(
              and(
                eq(categoryPermissions.serverId, serverId),
                eq(categoryPermissions.subjectType, 'role'),
                eq(categoryPermissions.subjectId, roleId),
              ),
            )
            .run();
          orm.delete(serverRoles).where(roleWhere(serverId, roleId)).run();
        },
        { behavior: 'immediate' },
      );
    },
    assignRole(serverId, roleId, userId, assigned) {
      orm.transaction(
        () => {
          if (!roleQuery.get({ serverId, roleId })) throw new ServerStorageError(404, 'Role not found');
          if (assigned) {
            if (
              !orm
                .select({ id: serverMembers.userId })
                .from(serverMembers)
                .where(memberWhere(serverId, userId))
                .get()
            )
              throw new ServerStorageError(404, 'Member not found');
            orm.insert(serverRoleMembers).values({ roleId, userId }).onConflictDoNothing().run();
          } else
            orm
              .delete(serverRoleMembers)
              .where(and(eq(serverRoleMembers.roleId, roleId), eq(serverRoleMembers.userId, userId)))
              .run();
        },
        { behavior: 'immediate' },
      );
    },
  };
}
