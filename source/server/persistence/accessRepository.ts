import { and, eq, sql } from 'drizzle-orm';
import type { ChannelPermissionOverride, PermissionDecision, ServerRole } from '../../shared/types.js';
import { evaluateChannelPolicy, type ChannelPolicy } from '../channelPolicy.js';
import type { NexusDatabase } from '../db.js';
import {
  categoryPermissions,
  channelPermissions,
  channels,
  serverMembers,
  serverRoleMembers,
  serverRoles,
} from '../schema.js';

type MemberRole = typeof serverMembers.$inferSelect.role;
export interface AccessRepository {
  channelPolicy(userId: string, channelId: string): ChannelPolicy;
  memberRole(userId: string, serverId: string): MemberRole | undefined;
  roles(serverId: string): ServerRole[];
  channelOverrides(channelId: string): ChannelPermissionOverride[];
  categoryOverrides(serverId: string, category: string): ChannelPermissionOverride[];
  setChannelOverride(channelId: string, patch: PermissionPatch): void;
  setCategoryOverride(serverId: string, category: string, patch: PermissionPatch): void;
}
export interface PermissionPatch {
  subjectType: 'everyone' | 'role' | 'member';
  subjectId: string;
  view?: PermissionDecision;
  send?: PermissionDecision;
  join?: PermissionDecision;
}
const decisionValue = (value: PermissionDecision) => (value === 'allow' ? 1 : value === 'deny' ? 0 : -1);
const permissionValues = (
  current: { view: number; send: number; joinVoice: number } | undefined,
  patch: PermissionPatch,
) => ({
  view: patch.view === undefined ? (current?.view ?? -1) : decisionValue(patch.view),
  send: patch.send === undefined ? (current?.send ?? -1) : decisionValue(patch.send),
  joinVoice: patch.join === undefined ? (current?.joinVoice ?? -1) : decisionValue(patch.join),
});

const decision = (value: number) => (value === 1 ? 'allow' : value === 0 ? 'deny' : 'inherit');
const toOverride = (item: {
  subject_type: 'everyone' | 'role' | 'member';
  subject_id: string;
  view: number;
  send: number;
  join_voice: number;
}): ChannelPermissionOverride => ({
  subjectType: item.subject_type,
  subjectId: item.subject_id,
  view: decision(item.view),
  send: decision(item.send),
  join: decision(item.join_voice),
});

export function createAccessRepository(database: NexusDatabase): AccessRepository {
  const { orm } = database;
  const channelQuery = orm
    .select({ serverId: channels.serverId, type: channels.type, category: channels.category })
    .from(channels)
    .where(eq(channels.id, sql.placeholder('channelId')))
    .prepare();
  const membershipQuery = orm
    .select({ role: serverMembers.role })
    .from(serverMembers)
    .where(
      and(
        eq(serverMembers.serverId, sql.placeholder('serverId')),
        eq(serverMembers.userId, sql.placeholder('userId')),
      ),
    )
    .prepare();
  const roleIdsQuery = orm
    .select({ id: serverRoleMembers.roleId })
    .from(serverRoleMembers)
    .innerJoin(serverRoles, eq(serverRoles.id, serverRoleMembers.roleId))
    .where(
      and(
        eq(serverRoleMembers.userId, sql.placeholder('userId')),
        eq(serverRoles.serverId, sql.placeholder('serverId')),
      ),
    )
    .prepare();
  const channelRules = orm
    .select({
      subject_type: channelPermissions.subjectType,
      subject_id: channelPermissions.subjectId,
      view: channelPermissions.view,
      send: channelPermissions.send,
      join_voice: channelPermissions.joinVoice,
    })
    .from(channelPermissions)
    .where(eq(channelPermissions.channelId, sql.placeholder('channelId')))
    .orderBy(channelPermissions.subjectType, channelPermissions.subjectId)
    .prepare();
  const categoryRules = orm
    .select({
      subject_type: categoryPermissions.subjectType,
      subject_id: categoryPermissions.subjectId,
      view: categoryPermissions.view,
      send: categoryPermissions.send,
      join_voice: categoryPermissions.joinVoice,
    })
    .from(categoryPermissions)
    .where(
      and(
        eq(categoryPermissions.serverId, sql.placeholder('serverId')),
        eq(categoryPermissions.category, sql.placeholder('category')),
      ),
    )
    .orderBy(categoryPermissions.subjectType, categoryPermissions.subjectId)
    .prepare();
  const allRoles = orm
    .select({
      id: serverRoles.id,
      serverId: serverRoles.serverId,
      name: serverRoles.name,
      position: serverRoles.position,
      tempRooms: serverRoles.tempRooms,
      color: serverRoles.color,
      hoist: serverRoles.hoist,
      mentionable: serverRoles.mentionable,
      events: serverRoles.events,
      userId: serverRoleMembers.userId,
    })
    .from(serverRoles)
    .leftJoin(serverRoleMembers, eq(serverRoles.id, serverRoleMembers.roleId))
    .where(eq(serverRoles.serverId, sql.placeholder('serverId')))
    .orderBy(serverRoles.position, serverRoles.name)
    .prepare();
  const memberRole = (userId: string, serverId: string) => membershipQuery.get({ serverId, userId })?.role;
  return {
    channelPolicy(userId, channelId) {
      const channel = channelQuery.get({ channelId });
      const membershipRole = channel && memberRole(userId, channel.serverId);
      if (!channel || !membershipRole || membershipRole === 'owner' || membershipRole === 'admin')
        return evaluateChannelPolicy(userId, {
          channel,
          membershipRole,
          roleIds: [],
          categoryOverrides: [],
          channelOverrides: [],
        });
      const { serverId, category } = channel;
      return evaluateChannelPolicy(userId, {
        channel,
        membershipRole,
        roleIds: roleIdsQuery.all({ userId, serverId }).map((row) => row.id),
        categoryOverrides: categoryRules.all({ serverId, category }),
        channelOverrides: channelRules.all({ channelId }),
      });
    },
    memberRole,
    roles(serverId) {
      const result = new Map<string, ServerRole>();
      for (const row of allRoles.all({ serverId })) {
        let role = result.get(row.id);
        if (!role) {
          role = {
            id: row.id,
            serverId: row.serverId,
            name: row.name,
            position: row.position,
            memberIds: [],
            tempRooms: row.tempRooms,
            // The host only stores names from ROLE_COLORS (the route checks them).
            color: row.color as ServerRole['color'],
            hoist: row.hoist,
            mentionable: row.mentionable,
            events: row.events,
          };
          result.set(row.id, role);
        }
        if (row.userId) role.memberIds.push(row.userId);
      }
      return [...result.values()];
    },
    channelOverrides(channelId) {
      return channelRules.all({ channelId }).map(toOverride);
    },
    categoryOverrides(serverId, category) {
      return categoryRules.all({ serverId, category }).map(toOverride);
    },
    setChannelOverride(channelId, patch) {
      orm.transaction(
        () => {
          const where = and(
            eq(channelPermissions.channelId, channelId),
            eq(channelPermissions.subjectType, patch.subjectType),
            eq(channelPermissions.subjectId, patch.subjectId),
          );
          const current = orm.select().from(channelPermissions).where(where).get();
          const values = permissionValues(current, patch);
          if (Object.values(values).every((value) => value === -1))
            orm.delete(channelPermissions).where(where).run();
          else
            orm
              .insert(channelPermissions)
              .values({ channelId, subjectType: patch.subjectType, subjectId: patch.subjectId, ...values })
              .onConflictDoUpdate({
                target: [
                  channelPermissions.channelId,
                  channelPermissions.subjectType,
                  channelPermissions.subjectId,
                ],
                set: values,
              })
              .run();
        },
        { behavior: 'immediate' },
      );
    },
    setCategoryOverride(serverId, category, patch) {
      orm.transaction(
        () => {
          const where = and(
            eq(categoryPermissions.serverId, serverId),
            eq(categoryPermissions.category, category),
            eq(categoryPermissions.subjectType, patch.subjectType),
            eq(categoryPermissions.subjectId, patch.subjectId),
          );
          const current = orm.select().from(categoryPermissions).where(where).get();
          const values = permissionValues(current, patch);
          if (Object.values(values).every((value) => value === -1))
            orm.delete(categoryPermissions).where(where).run();
          else
            orm
              .insert(categoryPermissions)
              .values({
                serverId,
                category,
                subjectType: patch.subjectType,
                subjectId: patch.subjectId,
                ...values,
              })
              .onConflictDoUpdate({
                target: [
                  categoryPermissions.serverId,
                  categoryPermissions.category,
                  categoryPermissions.subjectType,
                  categoryPermissions.subjectId,
                ],
                set: values,
              })
              .run();
        },
        { behavior: 'immediate' },
      );
    },
  };
}
