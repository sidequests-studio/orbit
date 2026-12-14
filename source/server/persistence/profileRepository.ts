import { eq, like, lte, ne, or, sql } from 'drizzle-orm';
import type { NexusDatabase } from '../db.js';
import { userSettings, users } from '../schema.js';

const profileColumns = {
  id: users.id,
  username: users.username,
  displayName: users.displayName,
  bio: users.bio,
  pronouns: users.pronouns,
  avatarPath: users.avatarPath,
  bannerPath: users.bannerPath,
  status: users.status,
  activityText: users.activityText,
  activityExpiresAt: users.activityExpiresAt,
  createdAt: users.createdAt,
  avatarShape: users.avatarShape,
  nameStyle: users.nameStyle,
  avatarReturnPath: users.avatarReturnPath,
  avatarReturnAt: users.avatarReturnAt,
};
export type StoredProfile = Pick<typeof users.$inferSelect, keyof typeof profileColumns>;
export type ProfilePatch = Partial<
  Pick<
    StoredProfile,
    | 'displayName'
    | 'bio'
    | 'pronouns'
    | 'status'
    | 'avatarPath'
    | 'bannerPath'
    | 'activityText'
    | 'activityExpiresAt'
    | 'avatarShape'
    | 'nameStyle'
    | 'avatarReturnPath'
    | 'avatarReturnAt'
  >
>;
export type StoredSettings = Omit<typeof userSettings.$inferSelect, 'userId'>;

export interface ProfileRepository {
  find(id: string): StoredProfile | undefined;
  list(): StoredProfile[];
  visibleIds(): string[];
  search(text: string): StoredProfile[];
  update(id: string, patch: ProfilePatch): void;
  updateWithReferences(id: string, patch: ProfilePatch, writeReferences: () => string[]): string[];
  settings(id: string): StoredSettings | undefined;
  updateSettings(id: string, patch: Partial<StoredSettings>): void;
  usesImage(imageId: string): boolean;
  nextActivityExpiration(): number | null;
  expireActivities(now: number): string[];
  /** 0.66: profiles whose temporary picture is due to change back. */
  dueAvatarReturns(now: number): StoredProfile[];
}

export function createProfileRepository(database: NexusDatabase): ProfileRepository {
  const { orm } = database;
  const find = orm
    .select(profileColumns)
    .from(users)
    .where(eq(users.id, sql.placeholder('id')))
    .prepare();
  const list = orm.select(profileColumns).from(users).orderBy(users.username).prepare();
  const visible = orm.select({ id: users.id }).from(users).where(ne(users.status, 'invisible')).prepare();
  const search = orm
    .select(profileColumns)
    .from(users)
    .where(
      or(
        like(users.username, sql.placeholder('pattern')),
        like(users.displayName, sql.placeholder('pattern')),
      ),
    )
    .orderBy(users.username)
    .limit(50)
    .prepare();
  const settings = orm
    .select({
      theme: userSettings.theme,
      accentColor: userSettings.accentColor,
      reduceMotion: userSettings.reduceMotion,
      notifications: userSettings.notifications,
    })
    .from(userSettings)
    .where(eq(userSettings.userId, sql.placeholder('id')))
    .prepare();
  const image = orm
    .select({ id: users.id })
    .from(users)
    .where(
      or(
        eq(users.avatarPath, sql.placeholder('imageId')),
        eq(users.bannerPath, sql.placeholder('imageId')),
        eq(users.avatarReturnPath, sql.placeholder('imageId')),
      ),
    )
    .limit(1)
    .prepare();
  const expiry = orm
    // 0.66: the same timer also brings back normal pictures after a temporary one.
    .select({
      activity: sql<number | null>`min(${users.activityExpiresAt})`,
      avatar: sql<number | null>`min(${users.avatarReturnAt})`,
    })
    .from(users)
    .prepare();
  return {
    visibleIds: () => visible.all().map((row) => row.id),
    updateWithReferences(id, patch, writeReferences) {
      return orm.transaction(
        () => {
          orm.update(users).set(patch).where(eq(users.id, id)).run();
          return writeReferences();
        },
        { behavior: 'immediate' },
      );
    },
    find(id) {
      return find.get({ id });
    },
    list() {
      return list.all();
    },
    search(text) {
      return search.all({ pattern: `%${text}%` });
    },
    update(id, patch) {
      if (Object.values(patch).some((value) => value !== undefined))
        orm.update(users).set(patch).where(eq(users.id, id)).run();
    },
    settings(id) {
      return settings.get({ id });
    },
    updateSettings(id, patch) {
      if (Object.values(patch).some((value) => value !== undefined))
        orm.update(userSettings).set(patch).where(eq(userSettings.userId, id)).run();
    },
    usesImage(imageId) {
      return !!image.get({ imageId });
    },
    nextActivityExpiration() {
      const row = expiry.get();
      const times = [row?.activity, row?.avatar].filter((time): time is number => time != null);
      return times.length ? Math.min(...times) : null;
    },
    expireActivities(now) {
      return orm
        .update(users)
        .set({ activityText: '', activityExpiresAt: null })
        .where(lte(users.activityExpiresAt, now))
        .returning({ id: users.id })
        .all()
        .map((row) => row.id);
    },
    dueAvatarReturns(now) {
      return orm.select(profileColumns).from(users).where(lte(users.avatarReturnAt, now)).all();
    },
  };
}
