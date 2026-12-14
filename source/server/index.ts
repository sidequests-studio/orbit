import { registerGifCatalog } from './gifCatalog.js';
import { createGifCatalogStorage } from './gifCatalogStorage.js';
import { GifCatalogError, type CommonsGifProvider } from './gifCatalogProvider.js';
import { registerRecordingNotices } from './recordingNotices.js';
import { registerAudit } from './audit.js';
import { registerAccountSecurity } from './accountSecurity.js';
import { registerTwoStep } from './twoStep.js';
import { registerDataExport } from './dataExport.js';
import { registerProfileExtras } from './profileExtras.js';
import { registerGames } from './games.js';
import { registerServerThemes } from './serverThemes.js';
import { registerServerTemplates } from './serverTemplates.js';
import { badgeReader, registerBadges } from './badges.js';
import { registerProblemReports } from './problemReports.js';
import { registerAppUpdates } from './appUpdates.js';
import { registerPush } from './push.js';
import { registerEditHistory } from './editHistory.js';
import { registerMessageRequests } from './messageRequests.js';
import { firebaseFromFile, type FcmSender } from './fcm.js';
import { registerOwnerPage } from './ownerPage.js';
import { registerDatabaseBackups } from './backups.js';
import { MAX_TITLE, registerChannelModes } from './channelModes.js';
import { CUSTOM_EMOJI_TOKEN, registerMessageExtras, rollDice } from './messageExtras.js';
import { birthDateSchema, LOCKED, registerPeople } from './people.js';
import { createCallLive, registerCallExtras } from './callExtras.js';
import { registerChatGames } from './chatGames.js';
import { registerModeration } from './moderation.js';
import { registerBots } from './bots.js';
import { registerServerEvents } from './serverEvents.js';
import { registerServerStickers } from './serverStickers.js';
import { registerChannelRules, VOICE_FULL } from './channelRules.js';
import { BOT_LIMITS } from '../shared/bots.js';
import { registerVoiceExtras } from './voiceExtras.js';
import { registerGiphy } from './giphy.js';
import { boardRoom, createWhiteboards } from './whiteboards.js';
import { e2eePollSchema, envelopeSchema, registerE2ee } from './e2ee.js';
import {
  E2EE_CALLS_NEEDED,
  E2EE_FILES_NEEDED,
  E2EE_NEW_KEY_NEEDED,
  E2EE_PLACEHOLDER,
  SEALED_MIME,
  SEALED_TAG,
  sealedSize,
} from '../shared/e2ee.js';
import { MAX_ATTACHMENT_BYTES, MAX_SAVED_MEDIA_BYTES, storedMime } from '../shared/fileLimits.js';
import { downloadDisposition, storedFileName, withoutBidiControls } from './fileNames.js';
import { createNotificationRepository } from './persistence/notificationRepository.js';
import { createMessageChangeRepository } from './persistence/messageChangeRepository.js';
import { createCallRecordRepository } from './persistence/callRecordRepository.js';
import { createConversationCallRepository } from './persistence/conversationCallRepository.js';
import { createServerRepository, type StoredServerInvite } from './persistence/serverRepository.js';
import {
  createConversationRepository,
  ConversationStorageError,
} from './persistence/conversationRepository.js';
import { createMentionRepository, pingMentions } from './persistence/mentionRepository.js';
import { ROLE_COLORS } from '../shared/roleColors.js';
import {
  createMessageIndexRepository,
  MessageIndexCursorError,
} from './persistence/messageIndexRepository.js';
import { createReceiptRepository, ReceiptScopeError } from './persistence/receiptRepository.js';
import { createExtrasRepository } from './persistence/extrasRepository.js';
import { createBadgeRepository } from './persistence/badgeRepository.js';
import { createLinkPreviewer } from './linkPreview.js';
import { createGroupRepository } from './persistence/groupRepository.js';
import { AVATAR_SHAPES, isAvatarShape } from '../shared/avatarShapes.js';
import { createHiddenChatsRepository } from './persistence/hiddenChatsRepository.js';
import { createSocialRepository } from './persistence/socialRepository.js';
import { isPollReaction, parsePoll, pollEnded, POLL_KEYCAPS } from '../shared/pollFormat.js';
import { createFileRepository, FileStorageError, type SavedFile } from './persistence/fileRepository.js';
import {
  createMessageRepository,
  HistoryCursorError,
  MAX_REACTION_EMOJIS,
  type HistoryScope,
  type StoredMessage,
} from './persistence/messageRepository.js';
import { createAccessRepository } from './persistence/accessRepository.js';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { weakPasswordReason } from '../shared/passwordPolicy.js';
import { accountStrikes } from './accountStrikes.js';
import fastifyStatic from '@fastify/static';
import { Server as SocketServer } from 'socket.io';
import { attachLiveKitRelay, LIVEKIT_RELAY_PATH, relayValidate, upstreamPath } from './livekitRelay';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z, ZodError } from 'zod';
import { brandingFromEnv, resolveBranding, type AppBranding } from '../shared/branding.js';
import { registerLegal } from './legal.js';
import { openDatabase } from './db.js';
import { authRepository, RegistrationError } from './persistence/authRepository.js';
import {
  createProfileRepository,
  type ProfilePatch,
  type StoredProfile,
} from './persistence/profileRepository.js';
import {
  allowedMentionSpans,
  mentionInAllowedText,
  mentionRefsSchema,
  mentionTokenIsValid,
  structurallyValidMentionRefs,
} from './mentions.js';
import { advertiseNexusServer, discoverySettingsFromEnv, type DiscoverySettings } from './discovery.js';
import {
  isLoopbackAddress,
  publicOriginFromConfig,
  publicRequestKind,
  rateLimitClientKey,
} from './publicOrigin.js';
import {
  clearCookieHeader,
  cookieHeader,
  createSession,
  deviceLabel,
  newSession,
  hashPassword,
  readCookie,
  revokeSession,
  sessionFromRequest,
  sessionTokenHash,
  sessionUserId,
  sessionUserIdFromHash,
  verifyPassword,
} from './auth.js';
import type {
  Attachment,
  Bootstrap,
  BroadcastInfo,
  CallHistoryPage,
  Channel,
  Conversation,
  Message,
  LiveMessageWindow,
  MessageDelivery,
  MessageReceipts,
  GroupEvent,
  MentionRef,
  MessageMention,
  NotificationItem,
  NotificationPage,
  ChannelFont,
  Server,
  ScheduledMessage,
  JoinRequest,
  JoinRules,
  ScopePanelPage,
  SavedMedia,
  SharedFileItem,
  User,
  VoiceMemberState,
  VoiceRoomState,
} from '../shared/types.js';

declare module 'fastify' {
  interface FastifyRequest {
    userId: string | null;
  }
}
type ScopeType = 'channel' | 'conversation';
const idSchema = z.string().uuid();
// 0.81.1 (security): a name others see, without direction overrides or isolates ('Mod<U+202E> nimda' showed as
// 'Modadmin ' and flipped the text after it); right-to-left letters are kept.
const nameText = () => z.string().overwrite(withoutBidiControls).trim();
const scopeSchema = z.enum(['channel', 'conversation']);
const voiceSelfSchema = z
  .object({
    type: scopeSchema,
    id: idSchema,
    muted: z.boolean(),
    deafened: z.boolean(),
    cameraOn: z.boolean(),
    screenSharing: z.boolean(),
    watching: idSchema.nullable().optional(),
  })
  .strict();
const epochMillisSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,15})$/)
  .transform(Number)
  .pipe(z.number().int().safe().nonnegative());
const statusSchema = z.enum(['online', 'idle', 'dnd', 'invisible']);
const activityTextSchema = z
  .string()
  .trim()
  .max(140)
  .refine(
    (value) =>
      [...value].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127),
    'Activity text must be one line',
  );
const maxActivityLifetimeMs = 30 * 24 * 60 * 60 * 1000;
/** What this host can do beyond older versions (bootstrap `features`), so new apps degrade on old hosts. */
const SERVER_FEATURES = [
  'inbox-for-you',
  'receipts-list',
  'hidden-pin',
  'group-owner',
  'avatar-shape',
  'watching',
  'link-previews',
  'ban-length',
  // 0.53 (feedback 5)
  'group-members',
  'server-mute',
  'username-change',
  'scheduled-messages',
  'away',
  'notes-clear',
  'ring-member',
  'important-activity',
  // 0.81 (Day 1, gap day): GET /api/messages/:type/:id/at — the first message on or after a time ("Jump to date")
  'jump-to-date',
  // 0.57 (Day 1 features)
  'games',
  'whisper',
  'server-themes',
  'whiteboards',
  // 0.57.6 (Day 2 #1)
  'problem-reports',
  // 0.60 (Day 2 #2)
  'app-updates',
  // Day 2 #4
  'db-backups',
  // 0.62.3 (report 7)
  // 0.59 (Day 1 features)
  'channel-modes',
  'thread-list',
  'saved-messages',
  'custom-emoji',
  'soundboard',
  'nicknames',
  'birthdays',
  'status-timer',
  'reminders',
  'countdowns',
  'chat-games',
  'screen-draw',
  'join-approval',
  'decoy-pin',
  'invite-options',
  // 0.65 (Day 1 features)
  'server-icons',
  'badges',
  // 0.66 (Day 1 features)
  'temporary-avatars',
  'server-templates',
  'raise-hand',
  'anonymous-polls',
  'dice',
  // 0.59 bug list
  'voice-speaking',
  'friend-nicknames',
  // 0.62 (Day 1 features)
  'timeouts',
  'server-rules',
  'message-reports',
  'invite-tracking',
  'server-stats',
  'temp-rooms',
  'chat-reports',
  'call-chat',
  'watch-together',
  'listening',
  // 0.63.2: only owners, admins and roles with "Can make temporary rooms" make them.
  'temp-room-roles',
  // 0.68 (Day 1): end-to-end encrypted direct and group chats.
  'e2ee',
  // 0.68.1: their files too — sealed by the sender's app; this host keeps readable files out of encrypted chats.
  'e2ee-files',
  // 0.68.3: and their calls — this host pins every call in an encrypted chat to a chat key (apps then never fall back).
  'e2ee-calls',
  // 0.68.4: and server channels — every text channel's messages and every voice channel's calls.
  'e2ee-channels',
  // 0.81 (Day 1, gap day): pronouns, mutual servers and friends, private notes on people; deleting your account.
  'profile-extras',
  'delete-account',
  // 0.81 (Day 1): no-code bots — join, keyword and schedule triggers; posts and roles (server/bots.ts).
  'bots',
  // 0.81 (Day 1, gap day): role colours and roles shown apart in the member list; @Role and @here; replies that
  // don't ping the author.
  'role-colors',
  'role-mentions',
  'quiet-replies',
  // 0.81 (release): earlier versions of edited messages (GET /api/messages/:id/edits).
  'edit-history',
  // 0.81 (release): scheduled server events (server/serverEvents.ts) and server stickers (server/serverStickers.ts).
  'server-events',
  'server-stickers',
  // 0.81 (release): two-step sign-in with an authenticator app (server/twoStep.ts); Download my data (dataExport.ts).
  'two-step',
  'data-export',
  // 0.81 (release): a voice channel's user limit ("This voice channel is full"), and age-restricted (18+) channels.
  'voice-limits',
  'age-restricted',
];
/** Category holding live broadcast channels. */
const BROADCAST_CATEGORY = 'LIVE BROADCASTS';
const inviteCodeSchema = z.string().regex(/^(?:[A-F0-9]{8}|[A-F0-9]{32})$/);
const registrationInviteCodePattern = /^[A-Za-z0-9_-]{43}$/;
const registrationInviteHash = (code: string) =>
  createHash('sha256').update(`nexus-registration-invite-v1\0${code}`).digest('hex');
// 0.68.1: a sealed file is a little bigger than the file inside it (16 bytes per MiB), so the largest file still fits.
const maxUploadBytes = sealedSize(MAX_ATTACHMENT_BYTES);
const maxSavedMediaBytes = MAX_SAVED_MEDIA_BYTES;
const maxSavedMediaItems = 100;
const defaultAccountUploadQuotaBytes = 1024 * 1024 * 1024;
const defaultHostUploadQuotaBytes = 4 * 1024 * 1024 * 1024;
// 0.81.1 (security): each server brings its own 60 sounds and 30 stickers, so one account can't own without end.
const MAX_OWNED_SERVERS = 100;
// 0.81.1 (security): bootstrap and every socket connect walk each server you're in, so how many is capped too
// (the ones you own count).
const MAX_SERVER_MEMBERSHIPS = 200;
// 0.81.1 (security): every member's bootstrap and each channel change walk all of a server's channels and roles,
// so one server (or a template) can't make them grow without end.
const MAX_SERVER_CHANNELS = 200;
const MAX_SERVER_ROLES = 100;
// 0.81.1 (security): live connections per account (several devices and tabs fit) and new ones a minute.
const MAX_SOCKETS_PER_ACCOUNT = 20;
const MAX_SOCKET_HANDSHAKES_PER_MINUTE = 60;

function uploadQuota(value: number | undefined, env: string | undefined, fallback: number, name: string) {
  const configured = value ?? (env === undefined ? fallback : Number(env));
  if (!Number.isSafeInteger(configured) || configured <= 0)
    throw new Error(`${name} must be a positive safe integer number of bytes`);
  return configured;
}

const bytesText = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1024 ** 2).toFixed(1)} MB`;
/** 0.68.2: what to do when upload space runs out — the start says it's full; the tail is the way out. */
const accountFullText = (quota: number, start = true) =>
  `${start ? `Your upload storage is full (${bytesText(quota)}). ` : ''}Delete files you sent, or ask whoever runs this server to clear old files.`;
const hostFullText = (quota: number, start = true) =>
  `${start ? `This server’s upload storage is full (${bytesText(quota)}). ` : ''}Whoever runs it can free space in Settings → Server owner → Clear files.`;
function problem(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}
function detectedMediaMime(bytes: Buffer): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
  return null;
}
function mediaDimensions(bytes: Buffer, mime: string): { width: number; height: number } | null {
  if (mime === 'image/png') {
    if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (mime === 'image/gif') {
    if (bytes.length < 10) return null;
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (mime === 'image/webp') {
    if (bytes.length < 30) return null;
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8X')
      return {
        width: 1 + bytes.readUIntLE(24, 3),
        height: 1 + bytes.readUIntLE(27, 3),
      };
    if (chunk === 'VP8L' && bytes[20] === 0x2f)
      return {
        width: 1 + (bytes[21] | ((bytes[22] & 0x3f) << 8)),
        height: 1 + (((bytes[22] & 0xc0) >> 6) | (bytes[23] << 2) | ((bytes[24] & 0x0f) << 10)),
      };
    if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    return null;
  }
  if (mime === 'image/jpeg') {
    let position = 2;
    while (position + 4 <= bytes.length) {
      if (bytes[position++] !== 0xff) return null;
      while (bytes[position] === 0xff) position++;
      const marker = bytes[position++];
      if (marker === 0xd9 || marker === 0xda) return null;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (position + 2 > bytes.length) return null;
      const length = bytes.readUInt16BE(position);
      if (length < 2 || position + length > bytes.length) return null;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (length < 7) return null;
        return { width: bytes.readUInt16BE(position + 5), height: bytes.readUInt16BE(position + 3) };
      }
      position += length;
    }
  }
  return null;
}
function requiredUser(request: { userId: string | null }) {
  return request.userId ?? problem(401, 'Sign in required');
}
function room(type: ScopeType, id: string) {
  return `${type}:${id}`;
}
/** 0.68.5: the rooms of a chat or channel someone loses: its own and its whiteboard's (that one used to keep sending). */
function scopeRooms(type: ScopeType, id: string) {
  return [room(type, id), boardRoom({ type, id })];
}
function loopbackHost(host: string) {
  return isLoopbackAddress(host);
}
function livekitRoom(type: ScopeType, id: string) {
  return `nexus-${type}-${id}`;
}

export type NexusOptions = {
  gifCatalogProvider?: CommonsGifProvider;
  branding?: Partial<AppBranding>;
  dataDir?: string;
  staticDir?: string;
  host?: string;
  port?: number;
  tls?: { key: Buffer; cert: Buffer };
  livekit?: { httpUrl: string; wsUrl: string; apiKey: string; apiSecret: string };
  uploadQuotas?: { accountBytes?: number; hostBytes?: number };
  discovery?: DiscoverySettings | null;
  advertiseDiscovery?: typeof advertiseNexusServer;
  onDiscoveryError?: (error: Error) => void;
  developmentProxyOrigin?: boolean;
  publicOrigin?: string;
  registrationMode?: 'open' | 'invite';
  /** 0.57.6: usernames of the people who run this server (they get the problem reports); default NEXUS_OWNER. */
  owners?: string[];
  /** 0.60: tests only — update keys other than the app's built-in ones. */
  updatePublicKeys?: string[];
  /** 0.72: tests only — a stand-in push service (phone notifications). */
  pushEndpointAllowed?: (endpoint: string) => boolean;
  pushFetch?: typeof fetch;
  /** 0.74.0 tests: a stand-in for Firebase (else NEXUS_FIREBASE_SERVICE_ACCOUNT, server/fcm.ts). */
  pushFirebase?: FcmSender;
  /** 0.71.2: the desktop app patch this server offers (the cloud package's dist-patch folder). */
  patchDir?: string;
  /** 0.58: a Giphy key turns on Giphy GIF search; default NEXUS_GIPHY_API_KEY ('' = off, Wikimedia stays). */
  giphyApiKey?: string;
  callInviteTtlMs?: number;
  callInviteClaimTtlMs?: number;
  /** How long an empty conversation call stays open so people can rejoin it (default 15 s). */
  callEndGraceMs?: number;
  /** 0.81.1 (security): how long an upload may send nothing before its connection is closed (default 60 s). */
  uploadIdleMs?: number;
  /**
   * 0.40 privacy rules. Real hosts (the server entry point and the desktop app) switch both on;
   * the bare server factory leaves them off so a test kit can message anyone.
   */
  /** 0.50: more than 6 messages in 5 s pauses sending for 5 s (real hosts; tests leave it off). */
  spamCooldown?: boolean;
  /** Tests only: link previews may fetch from this machine and private networks. */
  linkPreviewAllowPrivate?: boolean;
  privacy?: {
    /** Only friends see your online status and activity. */
    friendsOnlyPresence?: boolean;
    /** Direct messages only between friends or people who share a server. */
    directMessagesNeedFriendship?: boolean;
  };
};
/** The privacy rules a real Orbit host runs with. */
export const HOST_PRIVACY = { friendsOnlyPresence: true, directMessagesNeedFriendship: true } as const;

export function registrationModeFromEnv(
  env: NodeJS.ProcessEnv,
  publicOriginConfigured = false,
  bindHost = '127.0.0.1',
): 'open' | 'invite' {
  const mode =
    env.NEXUS_REGISTRATION_MODE ?? (publicOriginConfigured || !loopbackHost(bindHost) ? 'invite' : 'open');
  if (mode !== 'open' && mode !== 'invite') throw new Error('NEXUS_REGISTRATION_MODE must be open or invite');
  return mode;
}

export function livekitConfigFromEnv(env: NodeJS.ProcessEnv): NexusOptions['livekit'] {
  const names = [
    'NEXUS_LIVEKIT_HTTP_URL',
    'NEXUS_LIVEKIT_WS_URL',
    'NEXUS_LIVEKIT_API_KEY',
    'NEXUS_LIVEKIT_API_SECRET',
  ] as const;
  const values = names.map((name) => env[name]?.trim());
  if (values.every((value) => !value)) return undefined;
  if (values.some((value) => !value))
    throw new Error(`Standalone LiveKit requires all of: ${names.join(', ')}`);
  return { httpUrl: values[0]!, wsUrl: values[1]!, apiKey: values[2]!, apiSecret: values[3]! };
}

export async function createNexusServer(options: NexusOptions = {}) {
  const branding = options.branding ? resolveBranding(options.branding) : brandingFromEnv(process.env);
  const callInviteTtlMs = options.callInviteTtlMs ?? 45_000;
  if (!Number.isInteger(callInviteTtlMs) || callInviteTtlMs < 1 || callInviteTtlMs > 45_000)
    throw new Error('Invalid call invitation lifetime');
  const callInviteClaimTtlMs = options.callInviteClaimTtlMs ?? 60_000;
  if (!Number.isInteger(callInviteClaimTtlMs) || callInviteClaimTtlMs < 1 || callInviteClaimTtlMs > 60_000)
    throw new Error('Invalid call invitation claim lifetime');
  // 0.40: once everyone has left, the call ends (and says so in the chat) after 15 s, which still
  // rides out a short reconnect.
  const callEndGraceMs = options.callEndGraceMs ?? 15_000;
  if (!Number.isInteger(callEndGraceMs) || callEndGraceMs < 0 || callEndGraceMs > 600_000)
    throw new Error('Invalid call end grace period');
  const uploadIdleMs = options.uploadIdleMs ?? 60_000;
  if (!Number.isInteger(uploadIdleMs) || uploadIdleMs < 1 || uploadIdleMs > 60_000)
    throw new Error('Invalid upload idle time');
  const discovery = options.discovery
    ? discoverySettingsFromEnv({
        NEXUS_DISCOVERY: '1',
        NEXUS_DISCOVERY_URL: options.discovery.url,
        NEXUS_DISCOVERY_NAME: options.discovery.name,
      })
    : null;
  const accountUploadQuotaBytes = uploadQuota(
    options.uploadQuotas?.accountBytes,
    process.env.NEXUS_UPLOAD_ACCOUNT_QUOTA_BYTES,
    defaultAccountUploadQuotaBytes,
    'Account upload quota',
  );
  const hostUploadQuotaBytes = uploadQuota(
    options.uploadQuotas?.hostBytes,
    process.env.NEXUS_UPLOAD_HOST_QUOTA_BYTES,
    defaultHostUploadQuotaBytes,
    'Host upload quota',
  );
  const bindHost = options.host ?? process.env.NEXUS_HOST ?? '127.0.0.1';
  if (!loopbackHost(bindHost) && !options.tls)
    throw new Error(
      'Remote binding requires HTTPS. Configure NEXUS_TLS_KEY and NEXUS_TLS_CERT, or bind to loopback behind a trusted HTTPS proxy.',
    );
  const publicOrigin = publicOriginFromConfig(options.publicOrigin, bindHost, !!options.tls);
  const startRegistrationMode =
    options.registrationMode ?? registrationModeFromEnv(process.env, !!publicOrigin, bindHost);
  if (startRegistrationMode !== 'open' && startRegistrationMode !== 'invite')
    throw new Error('NEXUS_REGISTRATION_MODE must be open or invite');
  const giphyApiKey = (options.giphyApiKey ?? process.env.NEXUS_GIPHY_API_KEY ?? '').trim();
  // 0.57.6: NEXUS_OWNER=username (or several, comma-separated) in the settings file.
  const owners = new Set(
    (options.owners ?? process.env.NEXUS_OWNER?.split(',') ?? [])
      .map((name) => name.trim().replace(/^@/, '').toLowerCase())
      .filter(Boolean),
  );
  const livekit = options.livekit;
  const livekitWs = livekit ? new URL(livekit.wsUrl) : null;
  const livekitHttp = livekit ? new URL(livekit.httpUrl) : null;
  if (
    livekit &&
    (!livekit.apiKey ||
      !livekit.apiSecret ||
      !['ws:', 'wss:'].includes(livekitWs!.protocol) ||
      !['http:', 'https:'].includes(livekitHttp!.protocol) ||
      (!loopbackHost(livekitWs!.hostname) && livekitWs!.protocol !== 'wss:') ||
      (!loopbackHost(livekitHttp!.hostname) && livekitHttp!.protocol !== 'https:') ||
      livekitWs!.username ||
      livekitWs!.password ||
      livekitWs!.hash ||
      livekitHttp!.username ||
      livekitHttp!.password ||
      livekitHttp!.hash)
  )
    throw new Error('Invalid LiveKit configuration');
  // The SDK's 10-second request timeout accommodates a remote LiveKit service.
  const livekitService = livekit
    ? new RoomServiceClient(livekit.httpUrl, livekit.apiKey, livekit.apiSecret)
    : null;
  // 0.70.3: LiveKit asks its server why a connection failed (and LiveKit Cloud where to connect) over https at the
  // websocket's own address. The page blocked that, so every failure read "couldn't join", whatever the reason.
  const livekitCheckOrigin = livekitWs
    ? ` ${livekitWs.protocol === 'wss:' ? 'https' : 'http'}://${livekitWs.host}`
    : '';
  const livekitUrlForRequest = (request: FastifyRequest) => {
    if (!livekitWs) return null;
    if (!loopbackHost(livekitWs.hostname)) return livekitWs.protocol === 'wss:' ? livekit!.wsUrl : null;
    const forwarded = request.headers['x-forwarded-for'] || request.headers.forwarded;
    if (forwarded || !loopbackHost(request.ip) || !loopbackHost(request.hostname)) return null;
    return livekit!.wsUrl;
  };
  // 0.70.6: the call server relay at this server (livekitRelay.ts), for a call that can't reach the call server straight.
  const livekitRelayUrlForRequest = (request: FastifyRequest) => {
    if (!livekitWs) return null;
    if (publicOrigin) return `wss://${publicOrigin.host}${LIVEKIT_RELAY_PATH}`;
    const forwarded = request.headers['x-forwarded-for'] || request.headers.forwarded;
    if (forwarded || !loopbackHost(request.ip) || !loopbackHost(request.hostname) || !request.headers.host) return null;
    return `ws://${request.headers.host}${LIVEKIT_RELAY_PATH}`;
  };
  const dataDir = resolve(
    options.dataDir ?? process.env.NEXUS_DATA_DIR ?? join(process.cwd(), '.nexus-data'),
  );
  const uploadDir = join(dataDir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });
  const logDir = join(dataDir, 'logs');
  mkdirSync(logDir, { recursive: true });
  const database = await openDatabase(dataDir);
  // Day 2 #6: the Owner page's sign-up switch wins over the settings file (which only sets the starting value).
  const storedRegistrationMode = (
    database.sqlite.prepare("SELECT value FROM host_settings WHERE key='registration_mode'").get() as
      | { value: string }
      | undefined
  )?.value;
  let registrationMode: 'open' | 'invite' =
    storedRegistrationMode === 'open' || storedRegistrationMode === 'invite'
      ? storedRegistrationMode
      : startRegistrationMode;
  const accounts = authRepository(database);
  const profiles = createProfileRepository(database);
  const permissions = createAccessRepository(database);
  const serverStore = createServerRepository(database);
  const conversationStore = createConversationRepository(database);
  const messageStore = createMessageRepository(database);
  const fileStore = createFileRepository(database);
  const receiptStore = createReceiptRepository(database);
  const messageIndex = createMessageIndexRepository(database);
  const mentionStore = createMentionRepository(database);
  const extrasStore = createExtrasRepository(database);
  const badgeStore = createBadgeRepository(database);
  const hiddenChats = createHiddenChatsRepository(database);
  const groups = createGroupRepository(database);
  /** Writes a group event line and tells everyone in the group (like a new message). */
  const postGroupEvent = (conversationId: string, actorId: string, event: GroupEvent) => {
    const name = (userId: string) => user(userId).displayName;
    const list = (names: string[]) =>
      names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
    const body =
      event.type === 'left'
        ? `${name(event.actorId)} left the group.${event.newOwnerId ? ` ${name(event.newOwnerId)} is now the owner.` : ''}`
        : event.type === 'removed'
          ? `${name(event.actorId)} removed ${name(event.targetId)} from the group.`
          : event.type === 'renamed'
            ? `${name(event.actorId)} renamed the group to “${event.name}”.`
            : event.type === 'icon'
              ? `${name(event.actorId)} ${event.removed ? 'removed the group picture' : 'changed the group picture'}.`
              : event.type === 'added'
                ? `${name(event.actorId)} added ${list(event.targetIds.map(name))} to the group.`
                : event.type === 'settings'
                  ? `${name(event.actorId)} changed the group settings: ${event.membersCanAdd ? 'everyone' : 'only the owner'} can add people, ${event.membersCanEdit ? 'everyone' : 'only the owner'} can change the name and picture.`
                  : `${name(event.actorId)} made ${name(event.targetId)} the group owner.`;
    const id = randomUUID();
    groups.addEvent({ id, conversationId, actorId, body, event, now: Date.now() });
    receiptStore.created(id, conversationId, actorId);
    emitMessageChanged(
      { scope_type: 'conversation', scope_id: conversationId, thread_root_id: null },
      id,
      'created',
      actorId,
    );
  };
  /** Takes someone out of a group's rooms, calls and voice lists after they left or were removed. */
  const dropFromGroup = (conversationId: string, memberId: string) => {
    io.in(`user:${memberId}`).socketsLeave(scopeRooms('conversation', conversationId));
    evictCallPeers('conversation', conversationId, memberId);
    scheduleLivekitReconcile('conversation', conversationId);
    emitVoiceStateToUser(memberId, 'conversation', conversationId, false);
    emitScope('conversation', conversationId, 'navigation:updated', {});
    io.to(`user:${memberId}`).emit('navigation:updated');
  };
  /** Hidden chats that are behind your PIN (none when you have no PIN). */
  const lockedHidden = (userId: string) =>
    new Set(hiddenChats.pinHash(userId) ? hiddenChats.hiddenIds(userId) : []);
  const socialStore = createSocialRepository(database);
  const notificationStore = createNotificationRepository(database);
  const messageChanges = createMessageChangeRepository(database);
  const callRecords = createCallRecordRepository(database);
  callRecords.recoverPending(Date.now());
  const conversationCalls = createConversationCallRepository(database);
  // Forwarded attachments share the original physical file. Deleted files
  // remain charged until their queued physical unlink has succeeded.
  const storedUploadBytes = fileStore.storedBytes;
  const releaseMessageAttachments = fileStore.releaseMessage;
  const releaseUnusedProfileImage = fileStore.releaseProfile;
  const unlinkStoredMedia = (sourceId: string) => {
    try {
      unlinkSync(join(uploadDir, sourceId));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      app.log.error({ err: error, sourceId }, 'Could not remove unused attachment file');
      return false;
    }
  };
  const inFlightUploads = new Map<string, number>();
  let inFlightHostBytes = 0;
  const availableUploadBytes = (userId: string) => ({
    account: accountUploadQuotaBytes - storedUploadBytes(userId) - (inFlightUploads.get(userId) ?? 0),
    host: hostUploadQuotaBytes - storedUploadBytes() - inFlightHostBytes,
  });
  // 0.81.1 (security): sounds, emoji and stickers are kept in the database but fill the same disk as uploads.
  const requireUploadSpace = (userId: string, bytes: number) => {
    const space = availableUploadBytes(userId);
    if (bytes > space.account) problem(413, accountFullText(accountUploadQuotaBytes));
    if (bytes > space.host) problem(507, hostFullText(hostUploadQuotaBytes));
  };
  const gifStorage = createGifCatalogStorage({
    database,
    files: fileStore,
    uploadDir,
    availableBytes: availableUploadBytes,
  });
  const livekitSessionProof = (sessionHash: string, nonce: string) =>
    createHmac('sha256', livekit!.apiSecret)
      .update(`nexus-livekit-session\0${sessionHash}\0${nonce}`)
      .digest('hex');
  const validLivekitSessionProof = (userId: string, nonce: string | undefined, proof: string | undefined) => {
    if (!livekit || !nonce || !idSchema.safeParse(nonce).success || !proof || !/^[a-f0-9]{64}$/.test(proof))
      return false;
    const provided = Buffer.from(proof, 'hex');
    return accounts
      .activeSessionHashes(userId, Date.now())
      .some((hash) => timingSafeEqual(provided, Buffer.from(livekitSessionProof(hash, nonce), 'hex')));
  };
  const app: FastifyInstance = Fastify({
    logger: {
      level: process.env.NEXUS_LOG_LEVEL ?? 'info',
      file: process.env.NEXUS_LOG_STDOUT === '1' ? undefined : join(logDir, 'nexus.log'),
      redact: ['req.headers.cookie', 'req.headers.authorization'],
      // 0.68.5: a link being previewed (or its picture) isn't written to the log with the request. 0.82 (legal): no
      // query string at all (GIF search words, message search words).
      serializers: {
        req: (request: { method: string; url: string; hostname?: string; ip?: string }) => ({
          method: request.method,
          url: request.url.replace(/\?.*$/, '?…'),
          hostname: request.hostname,
          remoteAddress: request.ip,
        }),
      },
    },
    ...(options.tls ? { https: options.tls } : {}),
  });
  const drainAttachmentGarbage = (sourceIds: string[]) => {
    for (const sourceId of sourceIds) {
      if (!fileStore.isQueued(sourceId)) continue;
      // A reference may have appeared after the file was queued. Keep its bytes.
      if (!idSchema.safeParse(sourceId).success || fileStore.hasReferences(sourceId)) continue;
      if (unlinkStoredMedia(sourceId)) fileStore.removeGarbageRecord(sourceId);
    }
  };
  const drainPendingAttachmentGarbage = async () => {
    let garbageCursor = '';
    for (;;) {
      const batch = fileStore.garbageBatch(garbageCursor);
      if (!batch.length) break;
      drainAttachmentGarbage(batch);
      garbageCursor = batch.at(-1)!;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  };
  // The old delete path left attachment rows behind. Process only once on an
  // upgraded database; each transaction handles at most 100 messages. If the
  // process stops midway, the next launch resumes from the remaining rows.
  if (!fileStore.legacyCleanupComplete()) {
    while (fileStore.cleanupLegacyBatch()) await new Promise<void>((resolve) => setImmediate(resolve));
    fileStore.finishLegacyCleanup();
  }
  await drainPendingAttachmentGarbage();
  const secure = !!options.tls;
  const secureCookie = (request: FastifyRequest) =>
    secure ||
    (!!publicOrigin &&
      publicRequestKind(publicOrigin, request.headers.host, request.raw.socket.remoteAddress) === 'public');
  const localHostAllowed = (host: string | undefined) => {
    if (!host || /[@\\/?#\s]/.test(host)) return false;
    try {
      return isLoopbackAddress(new URL(`http://${host}`).hostname);
    } catch {
      return false;
    }
  };
  const hostAllowed = (host: string | undefined) =>
    !!publicOrigin || !loopbackHost(bindHost) || localHostAllowed(host);
  const sameOrigin = (
    origin: string | undefined,
    host: string | undefined,
    remoteAddress: string | undefined,
  ) => {
    if (!origin || !host) return false;
    const kind = publicOrigin ? publicRequestKind(publicOrigin, host, remoteAddress) : null;
    if (publicOrigin && !kind) return false;
    if (kind === 'public') return origin === publicOrigin!.origin;
    try {
      const expected = new URL(`${secure ? 'https' : 'http'}://${host}`);
      return (
        new URL(origin).origin === expected.origin ||
        (options.developmentProxyOrigin === true &&
          !secure &&
          loopbackHost(bindHost) &&
          (!publicOrigin || kind === 'local') &&
          origin === 'http://127.0.0.1:5173')
      );
    } catch {
      return false;
    }
  };
  const clientRateLimitKey = (request: FastifyRequest) =>
    rateLimitClientKey(
      publicOrigin,
      request.headers.host,
      request.raw.socket.remoteAddress,
      request.headers['x-nexus-client-ip'],
    );
  await app.register(cors, {
    origin: false,
  });
  /** Rate limits count per account when signed in, else per address (0.68.5: the key routes use it too). */
  const accountRateKey = (request: FastifyRequest) => {
    const userId = sessionUserId(database, sessionFromRequest(request));
    return userId ? `account:${userId}` : clientRateLimitKey(request);
  };
  await app.register(rateLimit, {
    max: 600,
    timeWindow: '1 minute',
    keyGenerator: accountRateKey,
  });
  // 0.81.1 (security): a multipart request carries only the parts its route reads. An upload is one file and no
  // fields, so padding fields can't pin memory outside the upload quotas; a route that reads a field asks for it.
  await app.register(multipart, { limits: { fileSize: maxUploadBytes, files: 1, fields: 0, parts: 1 } });
  app.decorateRequest('userId', null);
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header(
      'Content-Security-Policy',
      `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: https:; frame-src https://www.youtube-nocookie.com; connect-src 'self' ws: wss:${livekitCheckOrigin}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
    );
    reply.header('X-Frame-Options', 'DENY').header('Referrer-Policy', 'no-referrer');
    // 0.81.1 (security): no MIME sniffing on any reply, the camera, microphone and screen only for Orbit's own pages,
    // and a browser that reached Orbit over HTTPS stays on HTTPS (never sent to plain-HTTP local development).
    reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=()');
    if (secureCookie(request)) reply.header('Strict-Transport-Security', 'max-age=31536000');
    // API answers are never stored, except routes that chose their own rule (files, preview pictures).
    if (request.url.startsWith('/api/') && !reply.hasHeader('Cache-Control'))
      reply.header('Cache-Control', 'no-store');
    return payload;
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof GifCatalogError) {
      if (error.retryAfter) reply.header('Retry-After', error.retryAfter);
      return reply.code(error.statusCode).send({ error: error.message });
    }
    // 0.62.1: a rule's own wording ("Use a YouTube link …") is shown as it is; type errors stay "Invalid request".
    if (error instanceof ZodError)
      return reply
        .code(400)
        .send({ error: error.issues.find((issue) => issue.code === 'custom')?.message ?? 'Invalid request', details: error.issues });
    const err = error as Error & { statusCode?: number };
    const status = typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (status >= 500) app.log.error(error);
    return reply.code(status).send({ error: status >= 500 ? 'Internal server error' : err.message });
  });
  // 0.73 (Day 2 item 11): an invite link's page works signed out — where the invite leads, and (with a valid invite
  // in the address) the PC app this server publishes. Nothing else opens without signing in.
  const inviteGuest = (request: { method: string; url: string }) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false;
    // The raw path, as the router sees it (new URL would fold '..' and '\' first).
    const [path, query = ''] = request.url.split('?', 2);
    if (/^\/api\/invites\/[A-F0-9]{8}(?:[A-F0-9]{24})?$/.test(path)) return true;
    const code = new URLSearchParams(query).get('invite') ?? '';
    return (
      /^\/api\/app-update(?:\/installer)?$/.test(path) &&
      inviteCodeSchema.safeParse(code).success &&
      !!extrasStore.invitePreview(code, Date.now())
    );
  };
  app.addHook('onRequest', async (request, reply) => {
    if (!hostAllowed(request.headers.host)) return reply.code(403).send({ error: 'Invalid host' });
    const kind = publicOrigin
      ? publicRequestKind(publicOrigin, request.headers.host, request.raw.socket.remoteAddress)
      : null;
    if (publicOrigin && !kind) return reply.code(403).send({ error: 'Invalid host' });
    if (kind === 'public' && request.headers.origin && request.headers.origin !== publicOrigin!.origin)
      return reply.code(403).send({ error: 'Invalid origin' });
    if (!request.url.startsWith('/api/')) return;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const origin = request.headers.origin;
      if (
        (kind === 'public' && origin !== publicOrigin!.origin) ||
        (origin && !sameOrigin(origin, request.headers.host, request.raw.socket.remoteAddress))
      )
        return reply.code(403).send({ error: 'Invalid origin' });
    }
    if (
      request.url === '/api/health' ||
      request.url.startsWith('/api/auth/') ||
      (request.url === '/api/branding' && ['GET', 'HEAD'].includes(request.method))
    )
      return;
    const token = sessionFromRequest(request);
    request.userId = sessionUserId(database, token);
    if (!request.userId) {
      if (inviteGuest(request)) return;
      return reply.code(401).send({ error: 'Sign in required' });
    }
    accounts.sessionSeen(sessionTokenHash(token!), Date.now()); // Day 2 #7: "Active …" in Signed-in devices
    const expectedAccount = request.headers['x-nexus-account'];
    if (expectedAccount !== undefined && expectedAccount !== request.userId)
      return reply
        .code(401)
        .send({ error: 'This queue belongs to a different account. Sign in to that account to send it.' });
  });

  // 0.65 (Day 1): titles and everywhere-badges travel with every profile.
  const badgeView = badgeReader(database);
  const profileDTO = (record: StoredProfile, badges = badgeView.profile(record.id)): User => {
    const activeActivity =
      !!record.activityText && (record.activityExpiresAt === null || record.activityExpiresAt > Date.now());
    return {
      id: record.id,
      username: record.username,
      displayName: record.displayName,
      bio: record.bio,
      pronouns: record.pronouns,
      avatarUrl: record.avatarPath ? `/api/attachments/${record.avatarPath}` : null,
      bannerUrl: record.bannerPath ? `/api/attachments/${record.bannerPath}` : null,
      status: record.status,
      activityText: activeActivity ? record.activityText : '',
      activityExpiresAt: activeActivity ? record.activityExpiresAt : null,
      createdAt: record.createdAt,
      avatarShape: isAvatarShape(record.avatarShape) ? record.avatarShape : 'rounded',
      ...(record.avatarReturnAt !== null ? { avatarUntil: record.avatarReturnAt } : {}),
      ...badges,
    };
  };
  const user = (id: string): User => {
    const record = profiles.find(id);
    return profileDTO(record ?? problem(404, 'User not found'));
  };
  const access = (userId: string, type: ScopeType, id: string) => {
    if (type === 'conversation') return conversationStore.hasMember(id, userId);
    return channelPolicy(userId, id).view;
  };
  const requireAccess = (userId: string, type: ScopeType, id: string) => {
    if (!access(userId, type, id)) problem(403, 'You cannot access this conversation');
  };
  const blockedBetween = conversationStore.blockedBetween;
  /** Day 4: someone who blocked you shows to you as offline, without activity. */
  /**
   * 0.40: only your friends see whether you're online and what you're doing (and never someone you
   * blocked). Everyone else sees you as offline with no activity, also in shared servers.
   */
  const friendsOnlyPresence = !!options.privacy?.friendsOnlyPresence;
  const directMessagesNeedFriendship = !!options.privacy?.directMessagesNeedFriendship;
  const features = [
    ...SERVER_FEATURES,
    ...(friendsOnlyPresence ? ['friends-only-presence'] : []),
    // 0.81 (release): message requests come with the friends rules for direct messages (every real host).
    ...(directMessagesNeedFriendship ? ['dm-rules', 'message-requests'] : []),
    ...(giphyApiKey ? ['giphy'] : []),
  ];
  // `known`: the viewer's friends and the people who blocked them, read once when checking many people.
  const seesPresence = (id: string, viewerId: string, known?: { friends: Set<string>; blockers: Set<string> }) =>
    id === viewerId ||
    (!(known ? known.blockers.has(id) : socialStore.blocked(id, viewerId)) &&
      (!friendsOnlyPresence || (known ? known.friends.has(id) : socialStore.areFriends(id, viewerId))));
  // 0.53 (#27): away — nobody touched the PC for a while. Each app reports it; you're away when every
  // app you have open says so. "Online" people who are away show as idle; the saved status stays.
  const awaySockets = new Map<string, Set<string>>();
  const isAway = (userId: string) => {
    const sockets = io.sockets.adapter.rooms.get(`user:${userId}`);
    const away = awaySockets.get(userId);
    return !!sockets?.size && !!away && [...sockets].every((socketId) => away.has(socketId));
  };
  // 0.72 (phone notifications): a browser tab in the background says so; it doesn't count as being here. You get
  // phone pushes when none of your apps is both in front and not away (the desktop app only goes away when the PC
  // has been idle, so working in another program on the PC doesn't send everything to the phone).
  const hiddenSockets = new Set<string>();
  const activeSomewhere = (userId: string) => {
    const away = awaySockets.get(userId);
    return [...(io.sockets.adapter.rooms.get(`user:${userId}`) ?? [])].some(
      (socketId) => !hiddenSockets.has(socketId) && !away?.has(socketId),
    );
  };
  /** `known`: what everyoneSeenBy read in bulk for this person (otherwise about ten reads each). */
  const userSeenBy = (
    id: string,
    viewerId: string,
    known?: { dto: User; sees: boolean; birthday: Pick<User, 'birthday' | 'birthdayToday'> },
  ): User => {
    const dto = known?.dto ?? user(id);
    return (known?.sees ?? seesPresence(id, viewerId))
      ? {
          ...dto,
          // 0.81.1 (security): idle shows only while you're visibly online (it gave invisible people away to friends).
          away: dto.status === 'invisible' && id !== viewerId ? false : isAway(id),
          // 0.59 bugs (#5): invisible means nobody sees what you're playing either.
          playing: dto.status === 'invisible' && id !== viewerId ? null : games.playing(id, viewerId),
          listening: dto.status === 'invisible' && id !== viewerId ? null : games.listening(id, viewerId),
          // 0.59 (#9): the day and month (if shown) and, for friends, "today".
          ...(known?.birthday ?? people.publicBirthday(id, id !== viewerId && socialStore.areFriends(id, viewerId))),
        }
      : { ...dto, status: 'invisible', activityText: '', activityExpiresAt: null };
  };
  /**
   * Day 2 #15 (capacity test): everyone on the server as `viewerId` sees them, for the start-up data. The apps fetch
   * it again after every new message, and per-person reads made it the first thing to give way (45 ms at 2000 people).
   */
  const everyoneSeenBy = (viewerId: string): User[] => {
    const known = {
      friends: new Set(socialStore.friendIds(viewerId)),
      blockers: new Set(socialStore.blockersOf(viewerId)),
    };
    const badges = badgeView.everyone();
    const birthday = people.birthdays();
    const now = new Date();
    // 1.0.2 (feedback: a new account must not "show the account to anyone, they have to add them as a friend to see
    // them"): with the friends rules, only the people this viewer may see (socialRepository visibleIds).
    const visible = directMessagesNeedFriendship ? new Set(socialStore.visibleIds(viewerId)) : null;
    return profiles
      .list()
      .filter((record) => !visible || visible.has(record.id))
      .map((record) =>
      userSeenBy(record.id, viewerId, {
        dto: profileDTO(record, badges(record.id)),
        sees: seesPresence(record.id, viewerId, known),
        birthday: people.publicBirthday(
          record.id,
          record.id !== viewerId && known.friends.has(record.id),
          now,
          birthday(record.id),
        ),
      }),
    );
  };
  /** Who sees your presence: your friends (or, without that rule, everyone you didn't block). */
  const presenceAudience = (userId: string) => {
    if (friendsOnlyPresence) return io.to([userId, ...socialStore.friendIds(userId)].map((id) => `user:${id}`));
    const hiddenFrom = conversationStore.blockedIds(userId).map((id) => `user:${id}`);
    return hiddenFrom.length ? io.except(hiddenFrom) : io;
  };
  /** Online/offline to the people who see your presence. */
  const emitPresence = (userId: string, online: boolean) =>
    presenceAudience(userId).emit('presence:changed', { userId, online });
  const announcedAway = new Set<string>();
  /** Tells people when someone's away-ness changed (and only then). */
  const refreshAway = (userId: string) => {
    const away = isAway(userId);
    if (announcedAway.has(userId) === away) return;
    if (away) announcedAway.add(userId);
    else announcedAway.delete(userId);
    emitAway(userId, away);
  };
  /** 0.53: away or back, to the same people who see you online. */
  const emitAway = (userId: string, away: boolean) => {
    if (user(userId).status === 'invisible') return;
    presenceAudience(userId).emit('presence:away', { userId, away });
  };
  const groupRulesQuery = database.sqlite.prepare(
    "SELECT members_can_add, members_can_edit FROM conversations WHERE id=? AND kind='group'",
  );
  /** 0.53 (#8): what members of a group may do besides the owner (both allowed unless the owner said no). */
  const groupRules = (conversationId: string) => {
    const row = groupRulesQuery.get(conversationId) as
      { members_can_add: number; members_can_edit: number } | undefined;
    return row ? { membersCanAdd: !!row.members_can_add, membersCanEdit: !!row.members_can_edit } : undefined;
  };
  const conversationDTO = (
    { memberIds, iconPath, ...record }: ReturnType<typeof conversationStore.list>[number],
    viewerId: string,
  ): Conversation => ({
    ...record,
    iconUrl: iconPath ? `/api/attachments/${iconPath}` : null,
    members: memberIds.map((memberId) => userSeenBy(memberId, viewerId)),
    mentions: record.unread ? badgeStore.conversationMentions(viewerId, record.id) : 0,
    ...(record.kind === 'group' ? groupRules(record.id) : {}),
    // 0.59 (#7)
    nicknames: people.nicknames('conversation', record.id),
    // 0.81 (release): a chat waiting under Message requests counts nowhere until it's accepted.
    ...(messageRequests.state(record.id, viewerId) === 'pending' ? { request: true, unread: 0, mentions: 0 } : {}),
  });
  // 0.65 (Day 1): a server's picture is visible to its members; an old one is cleaned up like a group picture.
  const serverIconOf = database.sqlite.prepare('SELECT icon_path FROM servers WHERE id=?');
  const serverIconQuery = database.sqlite.prepare(
    'SELECT 1 AS ok FROM servers s JOIN server_members m ON m.server_id=s.id AND m.user_id=? WHERE s.icon_path=? LIMIT 1',
  );
  const serverIconVisible = (imageId: string, viewerId: string) => !!serverIconQuery.get(viewerId, imageId);
  const releaseServerIcon = (imageId: string) => {
    const sourceId = releaseUnusedProfileImage(imageId);
    if (sourceId) drainAttachmentGarbage([sourceId]);
  };
  /** A group picture is visible to the group's members. */
  const groupIconVisible = (imageId: string, viewerId: string) =>
    !!database.sqlite
      .prepare(
        'SELECT 1 AS ok FROM conversations c JOIN conversation_members m ON m.conversation_id=c.id AND m.user_id=? WHERE c.icon_path=? LIMIT 1',
      )
      .get(viewerId, imageId);
  /**
   * 0.40: you can message your friends and people you share a server with; otherwise
   * "You're not friends".
   */
  const mayMessage = (userId: string, otherId: string) =>
    !directMessagesNeedFriendship ||
    userId === otherId ||
    socialStore.areFriends(userId, otherId) ||
    socialStore.sharesServer(userId, otherId);
  /** 0.53 (#9): only friends can be put into a group (on hosts with the friends rules on). */
  const mayAddToGroup = (userId: string, otherId: string) =>
    !directMessagesNeedFriendship || userId === otherId || socialStore.areFriends(userId, otherId);
  const visiblyOnline = (userId: string) =>
    (io.sockets.adapter.rooms.get(`user:${userId}`)?.size ?? 0) > 0 && user(userId).status !== 'invisible';
  const role = permissions.memberRole;
  const serverRoles = permissions.roles;
  const channelOverrides = permissions.channelOverrides;
  // 0.81 (release): a voice channel's user limit and age-restricted channels (channelRules.ts). Someone under 18, or
  // without a birth date yet, doesn't see an age-restricted channel at all — like a private one, so its messages,
  // voice and keys (whoever can see a channel holds its keys) are refused the same way.
  const channelRules = registerChannelRules(app, database, {
    user: requiredUser,
    role: (userId, serverId) => role(userId, serverId),
    channel: (id) => serverStore.channel(id),
    changed: (serverId) => {
      syncServerChannelRooms(serverId);
      io.to(`server:${serverId}`).emit('navigation:updated');
    },
  });
  const channelPolicy = (userId: string, channelId: string): ReturnType<typeof permissions.channelPolicy> => {
    const policy = permissions.channelPolicy(userId, channelId);
    return policy.view && channelRules.hidden(userId, channelId) ? { view: false, send: false, join: false } : policy;
  };
  const categoryOverrides = permissions.categoryOverrides;
  const requireAdmin = (userId: string, serverId: string) => {
    if (!['owner', 'admin'].includes(role(userId, serverId) ?? ''))
      problem(403, 'Administrator permission required');
  };
  /** @everyone: anyone in a direct or group chat; owners and admins in a server channel. */
  const mayEveryone = (authorId: string, scopeType: ScopeType, scopeId: string) => {
    if (scopeType === 'conversation') return true;
    const channel = serverStore.channel(scopeId);
    return !!channel && ['owner', 'admin'].includes(role(authorId, channel.server_id) ?? '');
  };
  const mayMentionEveryone = (authorId: string, scopeType: ScopeType, scopeId: string, text: string) =>
    /(^|[^\w@])@everyone\b/.test(text) && mayEveryone(authorId, scopeType, scopeId);
  // 0.81 (Day 1, gap day): @here — whoever may use @everyone; it pings only the people online now.
  const mayMentionHere = (authorId: string, scopeType: ScopeType, scopeId: string, text: string) =>
    /(^|[^\w@])@here\b/.test(text) && mayEveryone(authorId, scopeType, scopeId);
  /** 0.81: owners and admins may mention any role; others only one marked "Anyone can mention this role". */
  const mayMentionRole = (authorId: string, serverId: string, entry: { mentionable?: boolean }) =>
    !!entry.mentionable || ['owner', 'admin'].includes(role(authorId, serverId) ?? '');
  /**
   * 0.81: the mentions plus a ping (pingMentions) for each member of the @Roles in them or in `roleIds` (a sealed
   * message's) that the author may mention, and with `here` (already allowed) everyone online now. Only people who
   * can read the place, not the author, nobody blocked either way, nobody already named or pinged (`pingedBefore`:
   * an edit's message keeps its earlier pings).
   */
  const withPings = (
    authorId: string,
    scopeType: ScopeType,
    scopeId: string,
    mentions: MessageMention[],
    here: boolean,
    roleIds: string[] = [],
    pingedBefore: string[] = [],
  ): MessageMention[] => {
    const serverId = scopeType === 'channel' ? serverStore.channel(scopeId)?.server_id : undefined;
    const wanted = new Set([...roleIds, ...mentions.flatMap((mention) => (mention.kind === 'role' ? [mention.id] : []))]);
    const roles = serverId
      ? serverRoles(serverId).filter((entry) => wanted.has(entry.id) && mayMentionRole(authorId, serverId, entry))
      : [];
    const online = here
      ? (serverId ? serverStore.memberIds(serverId) : conversationStore.memberIds(scopeId)).filter(visiblyOnline)
      : [];
    const named = new Set([
      ...pingedBefore,
      ...mentions.flatMap((mention) => (mention.kind === 'user' ? [mention.id] : [])),
    ]);
    const pinged = [...new Set([...roles.flatMap((entry) => entry.memberIds), ...online])].filter(
      (memberId) =>
        memberId !== authorId &&
        !named.has(memberId) &&
        access(memberId, scopeType, scopeId) &&
        !blockedBetween(authorId, memberId),
    );
    return [...mentions, ...pingMentions(pinged, pingedBefore.length)];
  };
  const resolveMentionRefs = (
    authorId: string,
    scopeType: ScopeType,
    scopeId: string,
    rawBody: string,
    rawRefs: MentionRef[],
  ): MessageMention[] => {
    if (!structurallyValidMentionRefs(rawBody, rawRefs)) problem(400, 'Invalid mention ranges');
    if (!rawRefs.length) return [];
    const body = rawBody.trim();
    const leading = rawBody.length - rawBody.trimStart().length;
    // 0.81.1 (security): the mentions name the blocks of a long message the Markdown parser reads.
    const allowedSpans = allowedMentionSpans(
      body,
      rawRefs.map((ref) => ({ start: ref.start - leading, end: ref.end - leading })),
    );
    const sourceServerId = scopeType === 'channel' ? (serverStore.channel(scopeId)?.server_id ?? null) : null;
    const resolved: MessageMention[] = [];
    for (const ref of rawRefs) {
      const adjusted = { ...ref, start: ref.start - leading, end: ref.end - leading };
      if (
        adjusted.start < 0 ||
        adjusted.end > body.length ||
        !mentionTokenIsValid(body, adjusted) ||
        !mentionInAllowedText(adjusted, allowedSpans)
      )
        continue;
      if (ref.kind === 'user') {
        const target = profiles.find(ref.id);
        if (
          !target ||
          body.slice(adjusted.start + 1, adjusted.end).toLowerCase() !== target.username.toLowerCase()
        )
          continue;
        if (!access(ref.id, scopeType, scopeId) || blockedBetween(authorId, ref.id)) continue;
        resolved.push({ ...adjusted, label: `@${target.username}` });
      } else if (ref.kind === 'role') {
        // 0.81: a role of this server, written as its name, that the author may mention.
        const target = sourceServerId ? serverRoles(sourceServerId).find((entry) => entry.id === ref.id) : undefined;
        if (
          !sourceServerId ||
          !target ||
          body.slice(adjusted.start + 1, adjusted.end).toLowerCase() !== target.name.toLowerCase() ||
          !mayMentionRole(authorId, sourceServerId, target)
        )
          continue;
        resolved.push({ ...adjusted, label: `@${target.name}` });
      } else {
        if (!sourceServerId) continue;
        const target = serverStore.channel(ref.id);
        if (
          !target ||
          target.server_id !== sourceServerId ||
          target.type !== 'text' ||
          !channelPolicy(authorId, ref.id).view
        )
          continue;
        resolved.push({ ...adjusted, label: `#${target.name}` });
      }
    }
    return resolved.sort((a, b) => a.start - b.start);
  };
  const insertMessageMentions = mentionStore.insert;
  const insertMentionAlerts = (messageId: string, authorId: string, mentions: MessageMention[]) =>
    mentionStore.alert(messageId, authorId, mentions, Date.now());
  const message = (id: string, viewerId: string): Message => {
    const m = messageStore.withPin(id);
    if (!m) problem(404, 'Message not found');
    const attachments: Attachment[] = fileStore.forMessage(id).map((a) => ({
      id: a.id,
      name: a.file_name,
      mime: a.mime,
      size: a.size,
      url: `/api/attachments/${a.id}`,
      mediaKind: a.media_kind,
      provenance: gifStorage.provenance(a.id),
    }));
    const reactionUsers = extrasStore.reactionUsers(id);
    // 0.68: an encrypted message's envelope (the host can't open it) and, for a poll, its outside.
    const sealed = m.deleted_at === null ? e2ee.of(id) : null;
    // 0.59 (#12): an anonymous poll's votes are counted, but nobody learns who voted.
    const anonymousPoll = m.deleted_at === null && !!(sealed ? sealed.poll : parsePoll(m.body))?.anonymous;
    const reactions = messageStore.reactions(id, viewerId).map((reaction) => ({
      ...reaction,
      userIds:
        anonymousPoll && isPollReaction(reaction.emoji) ? [] : (reactionUsers.get(reaction.emoji) ?? []),
    }));
    const replied = m.reply_to ? messageStore.withPin(m.reply_to) : undefined;
    const repliedSealed = replied && replied.deleted_at === null ? e2ee.of(replied.id) : null;
    // 0.81 (release): a reply to a bot's post shows the bot, not the owner it's stored under.
    const repliedBot = replied ? bots.post(replied.id) : null;
    const replyPreview = replied
      ? {
          id: replied.id,
          author: userSeenBy(replied.author_id, viewerId),
          body: replied.deleted_at !== null || repliedSealed ? '' : replied.body.slice(0, 300),
          createdAt: replied.created_at,
          deleted: replied.deleted_at !== null,
          attachments: replied.deleted_at !== null ? 0 : fileStore.forMessage(replied.id).length,
          ...(repliedSealed ? { e2ee: repliedSealed.envelope } : {}),
          ...(repliedBot ? { bot: repliedBot } : {}),
        }
      : null;
    // An encrypted message's mentions travel inside it; the app works them out after opening it.
    const mentions: MessageMention[] =
      m.deleted_at !== null || sealed
        ? []
        : mentionStore.labelled(id).flatMap((ref): MessageMention[] => {
            if (
              ref.kind === 'user' &&
              ref.user_id &&
              ref.username &&
              access(ref.user_id, m.scope_type, m.scope_id) &&
              !blockedBetween(viewerId, ref.user_id)
            )
              return [
                {
                  kind: 'user' as const,
                  id: ref.user_id,
                  start: ref.start_offset,
                  end: ref.end_offset,
                  label: `@${ref.username}`,
                },
              ];
            if (ref.kind === 'role' && ref.role_id && ref.role_name)
              return [
                {
                  kind: 'role' as const,
                  id: ref.role_id,
                  start: ref.start_offset,
                  end: ref.end_offset,
                  label: `@${ref.role_name}`,
                },
              ];
            if (
              ref.kind === 'channel' &&
              ref.channel_id &&
              ref.channel_name &&
              channelPolicy(viewerId, ref.channel_id).view
            )
              return [
                {
                  kind: 'channel' as const,
                  id: ref.channel_id,
                  start: ref.start_offset,
                  end: ref.end_offset,
                  label: `#${ref.channel_name}`,
                },
              ];
            return [];
          });
    const storedCounts = m.scope_type === 'conversation' ? messageStore.deliveryCounts(id) : null;
    // Day 4: a read only counts if the reader shares read receipts with the author.
    // 0.40: and it works both ways — with your own receipts off you don't see anyone's.
    const readHidden = !!storedCounts && viewerId === m.author_id && !socialStore.readReceipts(viewerId);
    const deliveryCounts = storedCounts
      ? { ...storedCounts, readCount: readHidden ? 0 : socialStore.visibleReadCount(id, m.author_id) }
      : null;
    const delivery: MessageDelivery | null = deliveryCounts
      ? {
          state:
            deliveryCounts.recipientCount > 0 && deliveryCounts.readCount === deliveryCounts.recipientCount
              ? 'read'
              : deliveryCounts.recipientCount > 0 &&
                  deliveryCounts.deliveredCount === deliveryCounts.recipientCount
                ? 'delivered'
                : 'sent',
          ...deliveryCounts,
          ...(readHidden ? { readHidden: true } : {}),
        }
      : null;
    const call = m.kind === 'call' ? conversationCalls.info(id) : undefined;
    const event = m.scope_type === 'conversation' ? groups.event(id) : undefined;
    // 0.59: a forum post's title, and "Got it" on announcements.
    const title = m.scope_type === 'channel' && !m.thread_root_id ? channelModes.title(id) : null;
    const birthdayOf = m.scope_type === 'channel' && !m.thread_root_id ? people.birthdayPost(id) : null;
    const botOf = m.scope_type === 'channel' && !m.thread_root_id ? bots.post(id) : null;
    const game = m.deleted_at === null ? chatGames.state(id) : undefined;
    const acks =
      m.scope_type === 'channel' && !m.thread_root_id && m.deleted_at === null && m.kind !== 'call'
        ? channelModes.acks(id, m.scope_id, viewerId)
        : undefined;
    return {
      id: m.id,
      scopeType: m.scope_type,
      scopeId: m.scope_id,
      author: userSeenBy(m.author_id, viewerId),
      body: m.deleted_at !== null ? '' : m.body,
      mentions,
      replyTo: m.reply_to,
      replyPreview,
      mentionsEveryone: m.deleted_at === null && extrasStore.everyone(id),
      ...(m.deleted_at === null && extrasStore.here(id) ? { mentionsHere: true } : {}),
      ...(m.reply_to && extrasStore.quietReply(id) ? { quietReply: true } : {}),
      threadRootId: m.thread_root_id,
      threadReplyCount: m.thread_root_id ? 0 : messageStore.replyCount(id),
      forwardedFrom: m.forwarded_from,
      createdAt: m.created_at,
      editedAt: m.edited_at,
      deletedAt: m.deleted_at,
      pinned: !!m.pinned,
      attachments: m.deleted_at ? [] : attachments,
      reactions: m.deleted_at ? [] : reactions,
      delivery,
      ...(event ? { event } : {}),
      clientNonce: m.client_nonce,
      kind: m.kind,
      ...(call ? { call } : {}),
      ...(title && m.deleted_at === null ? { title } : {}),
      ...(acks ? { acks } : {}),
      ...(birthdayOf ? { birthday: { userId: birthdayOf } } : {}),
      ...(botOf ? { bot: botOf } : {}),
      ...(game ? { game } : {}),
      ...(sealed ? { e2ee: sealed.envelope, ...(sealed.poll ? { e2eePoll: sealed.poll } : {}) } : {}),
    };
  };
  if (livekitWs)
    attachLiveKitRelay(app.server, livekitWs, (status, path) => {
      const where = path.replace(/\?.*$/, ''); // never the pass in the address
      if (status === 101) app.log.info({ path: where }, 'call server relay: connected');
      else app.log.warn({ status, path: where }, 'call server relay: not connected');
    }, (req) =>
      rateLimitClientKey(publicOrigin, req.headers.host, req.socket.remoteAddress, req.headers['x-nexus-client-ip']),
    );
  // Any upgrade that is neither socket.io's nor the relay's is closed at once.
  app.server.on('upgrade', (req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex) => {
    const url = req.url ?? '';
    if (!url.startsWith('/socket.io/') && !(livekitWs && upstreamPath(url))) socket.destroy();
  });
  // 0.81.1 (security): engine.io answers /socket.io/ before Fastify, so its rate limit never saw new connections, and
  // one account could hold any number of them (each joins all its rooms). A refused handshake is tried again later.
  const liveSockets = (userId: string) => io.sockets.adapter.rooms.get(`user:${userId}`)?.size ?? 0;
  const socketHandshakes = new Map<string, { resetAt: number; count: number }>();
  const allowSocketHandshake = (userId: string) => {
    const now = Date.now();
    let usage = socketHandshakes.get(userId);
    if (!usage || now >= usage.resetAt) {
      usage = { resetAt: now + 60_000, count: 0 };
      socketHandshakes.set(userId, usage);
      if (socketHandshakes.size > 20_000) socketHandshakes.delete(socketHandshakes.keys().next().value!);
    }
    return ++usage.count <= MAX_SOCKET_HANDSHAKES_PER_MINUTE && liveSockets(userId) < MAX_SOCKETS_PER_ACCOUNT;
  };
  const io = new SocketServer(app.server, {
    path: '/socket.io',
    cors: { origin: false },
    maxHttpBufferSize: 64 * 1024,
    // 0.70.6: other upgrades are closed above at once, not after socket.io's 1 s (the call server relay needs longer).
    destroyUpgrade: false,
    allowRequest(
      req: import('node:http').IncomingMessage,
      callback: (error: string | null, success: boolean) => void,
    ) {
      const origin = req.headers.origin;
      const kind = publicOrigin
        ? publicRequestKind(publicOrigin, req.headers.host, req.socket.remoteAddress)
        : null;
      const pollingGetWithoutOrigin =
        !origin &&
        req.method === 'GET' &&
        new URL(req.url ?? '/', 'http://localhost').searchParams.get('transport') === 'polling';
      const userId = sessionUserId(database, readCookie(req.headers.cookie));
      if (!userId) {
        callback('Sign in required', false);
        return;
      }
      const allowed =
        hostAllowed(req.headers.host) &&
        (!publicOrigin || !!kind) &&
        (kind === 'public'
          ? origin === publicOrigin!.origin || pollingGetWithoutOrigin
          : !origin || sameOrigin(origin, req.headers.host, req.socket.remoteAddress));
      // 0.81.1 (security): only Orbit's own pages count, so another site can't use up someone's connections.
      if (allowed && !allowSocketHandshake(userId)) callback('Too many connections', false);
      else callback(null, allowed);
    },
  } as any);
  // 0.81.1 (security): engine.io answers /socket.io/ itself, before the onSend hook, so its replies get the safe
  // headers here (nosniff also stops an old-style JSONP poll, ?j=, being run as a script).
  io.engine.on('headers', (headers: Record<string, string>) => {
    headers['Content-Security-Policy'] = "default-src 'none'; frame-ancestors 'none'";
    headers['X-Frame-Options'] = 'DENY';
    headers['Referrer-Policy'] = 'no-referrer';
    headers['X-Content-Type-Options'] = 'nosniff';
  });
  // 0.68 (Day 1): end-to-end encryption for direct and group chats (server/e2ee.ts).
  // 0.68.4: who shares a chat or a server with whom (public keys, reset notices).
  const sharedScopeRead = database.sqlite.prepare(`SELECT 1 FROM conversation_members a JOIN conversation_members b
      ON a.conversation_id=b.conversation_id WHERE a.user_id=? AND b.user_id=?
    UNION ALL SELECT 1 FROM server_members a JOIN server_members b ON a.server_id=b.server_id
      WHERE a.user_id=? AND b.user_id=? LIMIT 1`);
  const peersRead = database.sqlite.prepare(`SELECT b.user_id FROM conversation_members a JOIN conversation_members b
      ON a.conversation_id=b.conversation_id WHERE a.user_id=?
    UNION SELECT b.user_id FROM server_members a JOIN server_members b ON a.server_id=b.server_id WHERE a.user_id=?`);
  const e2ee = registerE2ee(app, database, io, {
    user: requiredUser,
    // 0.68.4: a channel's members are whoever can read it, so losing access means a new key at the next message.
    members: (chatId) => {
      const channel = serverStore.channel(chatId);
      if (!channel) return conversationStore.memberIds(chatId);
      return serverStore.memberIds(channel.server_id).filter((memberId) => channelPolicy(memberId, chatId).view);
    },
    shareSomething: (userId, otherId) => !!sharedScopeRead.get(userId, otherId, userId, otherId),
    peersOf: (userId) => (peersRead.all(userId, userId) as { user_id: string }[]).map((row) => row.user_id),
    rateKey: accountRateKey,
    // 0.68.4 (security review): in a channel, only people who can post (or join, in a voice channel) make its keys.
    mayKey: (userId, chatId) => {
      if (!serverStore.channel(chatId)) return true;
      const policy = channelPolicy(userId, chatId);
      return policy.send || policy.join;
    },
    checkPassword: async (userId, password) => {
      const row = database.sqlite.prepare('SELECT password_hash FROM users WHERE id=?').get(userId) as
        | { password_hash: string }
        | undefined;
      return !!row && (await verifyPassword(password, row.password_hash));
    },
  });
  // 0.81 (release): edit history, and message requests from people who aren't your friends.
  const editHistory = registerEditHistory(app, database, {
    user: requiredUser,
    readable: (userId, messageId) => {
      const m = messageStore.active(messageId) ?? problem(404, 'Message not found');
      requireAccess(userId, m.scope_type, m.scope_id);
      return m;
    },
  });
  const messageRequests = registerMessageRequests(app, database, io, {
    enabled: directMessagesNeedFriendship,
    user: requiredUser,
    areFriends: (userId, otherId) => socialStore.areFriends(userId, otherId),
    displayName: (userId) => user(userId).displayName,
  });
  // 0.57 (#7): one shared board per chat or channel. Moderators: both people in a DM, a group's owner, a
  // server's owners and admins; everyone else asks to draw.
  const whiteboards = createWhiteboards(io, {
    access: (userId, scope) => access(userId, scope.type, scope.id),
    moderator: (userId, scope) => {
      if (scope.type === 'channel') {
        const channel = serverStore.channel(scope.id);
        return !!channel && ['owner', 'admin'].includes(role(userId, channel.server_id) ?? '');
      }
      const chat = database.sqlite
        .prepare('SELECT kind, owner_id FROM conversations WHERE id=?')
        .get(scope.id) as { kind: string; owner_id: string | null } | undefined;
      return (
        !!chat && access(userId, 'conversation', scope.id) && (chat.kind === 'dm' || chat.owner_id === userId)
      );
    },
    // 0.81.1 (security): drawing follows the posting rules (mayInteract); on a read-only or announcement channel's
    // board only its owners and admins draw, as only they post there.
    mayDraw: (userId, scope) => {
      if (!mayInteract(userId, scope.type, scope.id)) return false;
      const serverId = scope.type === 'channel' ? serverStore.channel(scope.id)?.server_id : undefined;
      return !serverId || !channelModes.postRefusal(userId, scope.id, serverId);
    },
  });
  app.addHook('onClose', async () => whiteboards.close());
  const callEventUsage = new Map<
    string,
    { resetAt: number; controlEvents: number; signalEvents: number; signalBytes: number }
  >();
  const callInviteCooldown = new Map<string, number>();
  type CallInvitation = {
    id: string;
    conversationId: string;
    callerUserId: string;
    callerSocketId: string;
    pendingRecipients: Set<string>;
    claims: Map<string, { socketId: string; expiresAt: number }>;
    expiresAt: number;
    timer: ReturnType<typeof setTimeout>;
    video: boolean;
    sentAt: number;
    /** 0.74.1: everyone it rings, also people offline (rung on their phones); out once they answer it. */
    rings: Set<string>;
    /** 0.81.1 (security): its key in latestCallInvitation, so it's removed with it (rings of a few people stayed). */
    replaceKey: string;
  };
  const callInvitations = new Map<string, CallInvitation>();
  const latestCallInvitation = new Map<string, string>();
  const finishCallInvitationRecord = (
    invitationId: string,
    recipientId: string,
    status: 'accepted' | 'declined' | 'missed' | 'cancelled',
  ) => {
    try {
      const changed = callRecords.finish(invitationId, recipientId, status, Date.now());
      if (changed && status === 'missed') io.to(`user:${recipientId}`).emit('call:history-changed');
      return changed;
    } catch (error) {
      app.log.error({ err: error, invitationId, recipientId }, 'Could not save call invitation outcome');
      return false;
    }
  };
  /** 0.72: whom a call rang by push (and who it was from), for "Missed call" when it ends without them. */
  const ringPushes = new Map<string, { caller: string; video: boolean; recipients: Set<string> }>();
  const pushMissedCalls = (invitation: CallInvitation) => {
    const rung = ringPushes.get(invitation.id);
    ringPushes.delete(invitation.id);
    if (!rung) return;
    const entry = voiceRooms.get(voiceKey('conversation', invitation.conversationId));
    const inCall = new Set(entry ? voiceState(entry).members.map((member) => member.userId) : []);
    for (const recipientId of rung.recipients) {
      if (inCall.has(recipientId)) continue;
      // The same tag: it takes the place of "… is calling you", quietly.
      push.notify(
        recipientId,
        {
          title: `Missed call from ${rung.caller}`.slice(0, 100),
          body: rung.video ? 'Missed video call' : 'Missed voice call',
          tag: 'orbit-call',
          scope: `conversation:${invitation.conversationId}`,
        },
        {
          ttl: 24 * 3600,
          urgency: 'normal',
          about: {
            scope: `conversation:${invitation.conversationId}`,
            authorId: invitation.callerUserId,
            mentioned: true,
          },
        },
      );
    }
  };
  const forgetCallInvitation = (invitation: CallInvitation) => {
    if (callInvitations.get(invitation.id) !== invitation) return;
    pushMissedCalls(invitation);
    clearTimeout(invitation.timer);
    callInvitations.delete(invitation.id);
    if (latestCallInvitation.get(invitation.replaceKey) === invitation.id)
      latestCallInvitation.delete(invitation.replaceKey);
  };
  /** 0.53 (#39): tells the caller someone stopped ringing (the call shows who's still being rung). */
  const ringEnded = (
    invitation: CallInvitation,
    recipientId: string,
    reason: 'accepted' | 'declined' | 'missed' | 'cancelled',
  ) =>
    io.to(invitation.callerSocketId).emit('call:ring-ended', {
      invitationId: invitation.id,
      conversationId: invitation.conversationId,
      userId: recipientId,
      reason,
    });
  const cancelCallInvitation = (
    invitation: CallInvitation,
    reason: 'cancelled' | 'caller-disconnected' | 'expired' | 'replaced' | 'access-revoked',
  ) => {
    if (callInvitations.get(invitation.id) !== invitation) return;
    // A new ring takes its place: no "Missed call" racing the new "is calling you".
    if (reason === 'replaced') ringPushes.delete(invitation.id);
    for (const recipientId of invitation.pendingRecipients) {
      ringEnded(invitation, recipientId, 'cancelled');
      finishCallInvitationRecord(invitation.id, recipientId, 'cancelled');
      io.to(`user:${recipientId}`).emit('call:cancelled', {
        invitationId: invitation.id,
        conversationId: invitation.conversationId,
        reason,
      });
    }
    forgetCallInvitation(invitation);
  };
  const currentCallClaim = (invitation: CallInvitation, recipientId: string) => {
    const claim = invitation.claims.get(recipientId);
    if (!claim) return null;
    const claimedSocket = io.sockets.sockets.get(claim.socketId);
    if (
      claim.expiresAt <= Date.now() ||
      !claimedSocket ||
      claimedSocket.data.userId !== recipientId ||
      sessionUserIdFromHash(database, claimedSocket.data.sessionHash) !== recipientId
    ) {
      invitation.claims.delete(recipientId);
      return null;
    }
    return claim;
  };
  const expireCallInvitation = (invitation: CallInvitation) => {
    if (callInvitations.get(invitation.id) !== invitation) return;
    const now = Date.now();
    let nextExpiry = invitation.expiresAt;
    if (now >= invitation.expiresAt) {
      nextExpiry = Number.POSITIVE_INFINITY;
      for (const recipientId of invitation.pendingRecipients) {
        const claim = currentCallClaim(invitation, recipientId);
        if (claim) {
          nextExpiry = Math.min(nextExpiry, claim.expiresAt);
          continue;
        }
        invitation.pendingRecipients.delete(recipientId);
        ringEnded(invitation, recipientId, 'missed');
        finishCallInvitationRecord(invitation.id, recipientId, 'missed');
        io.to(`user:${recipientId}`).emit('call:cancelled', {
          invitationId: invitation.id,
          conversationId: invitation.conversationId,
          reason: 'expired',
        });
      }
    }
    if (!invitation.pendingRecipients.size) {
      forgetCallInvitation(invitation);
      return;
    }
    clearTimeout(invitation.timer);
    invitation.timer = setTimeout(() => expireCallInvitation(invitation), Math.max(1, nextExpiry - now));
    invitation.timer.unref();
  };
  const allowCallEvent = (userId: string, event: string, bytes: number) => {
    const now = Date.now();
    let usage = callEventUsage.get(userId);
    if (!usage || now >= usage.resetAt) {
      usage = { resetAt: now + 10_000, controlEvents: 0, signalEvents: 0, signalBytes: 0 };
      callEventUsage.set(userId, usage);
    }
    if (event === 'call:signal') {
      usage.signalEvents++;
      usage.signalBytes += bytes;
      return usage.signalEvents <= 128 && usage.signalBytes <= 512 * 1024;
    }
    usage.controlEvents++;
    return usage.controlEvents <= 24;
  };
  const extraEventUsage = new Map<string, { resetAt: number; events: number; bytes: number }>();
  const allowExtraEvent = (userId: string, payload: unknown) => {
    const now = Date.now();
    let usage = extraEventUsage.get(userId);
    if (!usage || now >= usage.resetAt) {
      usage = { resetAt: now + 10_000, events: 0, bytes: 0 };
      extraEventUsage.set(userId, usage);
      if (extraEventUsage.size > 20_000) extraEventUsage.delete(extraEventUsage.keys().next().value!);
    }
    let bytes: number;
    try {
      bytes = Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8');
    } catch {
      return false;
    }
    usage.events++;
    usage.bytes += bytes;
    // A pointer sends ~30 a second; a pen ~12 batches a second.
    return usage.events <= 400 && usage.bytes <= 1024 * 1024;
  };
  // 0.66 (old plan #16): a temporary picture ran out (or was ended early) — the normal one comes back.
  const returnNormalAvatar = (record: StoredProfile) => {
    const released = profiles.updateWithReferences(
      record.id,
      { avatarPath: record.avatarReturnPath, avatarReturnPath: null, avatarReturnAt: null },
      () => {
        const sourceId = record.avatarPath ? releaseUnusedProfileImage(record.avatarPath) : null;
        return sourceId ? [sourceId] : [];
      },
    );
    drainAttachmentGarbage(released);
    io.emit('user:updated', { userId: record.id });
  };
  let activityExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleActivityExpiration = (minimumDelayMs = 1) => {
    if (activityExpiryTimer) clearTimeout(activityExpiryTimer);
    activityExpiryTimer = null;
    const next = profiles.nextActivityExpiration();
    if (next === null || next === undefined) return;
    const delay = Math.max(minimumDelayMs, Math.min(next - Date.now(), 2_147_483_647));
    activityExpiryTimer = setTimeout(() => {
      try {
        const expired = profiles.expireActivities(Date.now());
        for (const userId of expired) io.emit('user:updated', { userId });
        for (const record of profiles.dueAvatarReturns(Date.now())) returnNormalAvatar(record);
        scheduleActivityExpiration();
      } catch (error) {
        app.log.error({ err: error }, 'Could not clear expired user activity');
        scheduleActivityExpiration(60_000);
      }
    }, delay);
    activityExpiryTimer.unref();
  };
  scheduleActivityExpiration();
  // 0.82 (legal): expired sign-ins are deleted (with their phone notification subscriptions), not kept for ever.
  const expiredSessions = database.sqlite.prepare('DELETE FROM sessions WHERE expires_at<=?');
  const sessionSweep = setInterval(() => {
    for (const socket of io.sockets.sockets.values())
      if (!sessionUserIdFromHash(database, socket.data.sessionHash)) socket.disconnect(true);
    const now = Date.now();
    expiredSessions.run(now);
    for (const [userId, usage] of callEventUsage) if (usage.resetAt <= now) callEventUsage.delete(userId);
    for (const [userId, usage] of voiceEventUsage) if (usage.resetAt <= now) voiceEventUsage.delete(userId);
    for (const [userId, pending] of pendingVoiceSelf)
      if (pending.expiresAt <= now) pendingVoiceSelf.delete(userId);
    for (const [conversationId, expiresAt] of pendingCallVideo)
      if (expiresAt <= now) pendingCallVideo.delete(conversationId);
    // Keeps last_active_at current, so a call interrupted by a crash ends at about the right time.
    touchActiveCalls(now);
    endIdleCalls();
  }, 60_000);
  sessionSweep.unref();
  // 0.72 (Day 2 item 8, step 4): phone notifications (server/push.ts).
  const push = registerPush(app, {
    database,
    user: requiredUser,
    sessionHash: (request) => sessionTokenHash(sessionFromRequest(request)!),
    rateKey: accountRateKey,
    subject: publicOrigin?.origin ?? 'mailto:orbit@localhost.invalid',
    endpointAllowed: options.pushEndpointAllowed,
    fetchImpl: options.pushFetch,
    firebase: options.pushFirebase ?? firebaseFromFile(process.env.NEXUS_FIREBASE_SERVICE_ACCOUNT, app.log),
  });
  const pushChatKind = database.sqlite.prepare('SELECT kind, name FROM conversations WHERE id=?');
  const pushMemberMuted = database.sqlite.prepare(
    'SELECT muted FROM conversation_members WHERE conversation_id=? AND user_id=?',
  );
  const pushChannelPlace = database.sqlite.prepare(
    'SELECT c.name AS channel, s.name AS server FROM channels c JOIN servers s ON s.id=c.server_id WHERE c.id=?',
  );
  /**
   * 0.72: a new message's phone notification — direct and group chats, and @mentions in server channels — for the
   * people it's for who aren't using Orbit right now. The app's own rules: not in Do not disturb, not from someone
   * blocked, not for a chat hidden behind your PIN, a muted chat only when you're mentioned. Says who, never what.
   */
  const pushNewMessage = (
    type: ScopeType,
    id: string,
    authorId: string,
    mentionUserIds: string[],
    everyone: boolean,
    threadRootId: string | null,
  ) => {
    const recipients = type === 'conversation' ? conversationStore.memberIds(id) : mentionUserIds;
    let place = '';
    if (type === 'conversation') {
      const chat = pushChatKind.get(id) as { kind: string; name: string | null } | undefined;
      if (chat?.kind === 'group' && chat.name) place = ` · ${chat.name}`;
    } else {
      const where = pushChannelPlace.get(id) as { channel: string; server: string } | undefined;
      if (where) place = ` · #${where.channel} (${where.server})`;
    }
    for (const recipientId of new Set(recipients)) {
      if (recipientId === authorId || activeSomewhere(recipientId) || user(recipientId).status === 'dnd') continue;
      if (socialStore.blocked(recipientId, authorId) || socialStore.blocked(authorId, recipientId)) continue;
      if (type === 'conversation' && messageRequests.state(id, recipientId)) continue;
      const mentioned = everyone || mentionUserIds.includes(recipientId);
      if (type === 'conversation') {
        if (lockedHidden(recipientId).has(id)) continue;
        const muted = (pushMemberMuted.get(id, recipientId) as { muted: number } | undefined)?.muted;
        if (muted && !mentioned) continue;
      }
      const scope = `${type}:${id}`;
      push.notify(
        recipientId,
        {
          title: `${user(authorId).displayName}${place}`.slice(0, 100),
          body: mentioned ? 'Mentioned you' : threadRootId ? 'Replied in a thread' : 'Sent you a message',
          tag: `orbit-chat-${type}-${id}`,
          scope,
          renotify: true,
        },
        { ttl: 24 * 3600, urgency: 'high', about: { scope, authorId, mentioned } },
      );
    }
  };
  const emitScope = (type: ScopeType, id: string, event: string, payload: unknown) =>
    io.to(room(type, id)).emit(event, payload);
  const emitCreatedMessage = (
    type: ScopeType,
    id: string,
    announced: {
      type: ScopeType;
      id: string;
      messageId: string;
      threadRootId: string | null;
      kind: 'created';
      authorId: string;
      everyone?: boolean;
      /** 0.79: the author of the message this one replies to — the apps count "for you" badges themselves. */
      replyToAuthorId?: string;
      /** 0.79: the stored time (otherwise now), so the apps order their chat lists without the start-up data. */
      createdAt?: number;
      /** 0.81 (release): a bot's post — the apps' notifications name the bot, not the owner it's stored under. */
      botName?: string;
    },
    mentionUserIds: string[],
  ) => {
    const payload = { ...announced, createdAt: announced.createdAt ?? Date.now() };
    pushNewMessage(type, id, payload.authorId, mentionUserIds, !!payload.everyone, payload.threadRootId);
    // 0.81 (release): whoever this direct chat is still a request for hears of it quietly (declined: not at all).
    const asked = type === 'conversation' ? messageRequests.askedIn(id, payload.authorId) : [];
    for (const entry of asked)
      if (!entry.declined) io.to(`user:${entry.userId}`).emit('message:changed', { ...payload, request: true });
    const quietRooms = asked.map((entry) => `user:${entry.userId}`);
    const pinged = mentionUserIds.filter((userId) => !quietRooms.includes(`user:${userId}`));
    const recipientRooms = pinged.map((userId) => `user:${userId}`);
    io.to(room(type, id)).except([...recipientRooms, ...quietRooms]).emit('message:changed', payload);
    for (const userId of pinged)
      io.to(`user:${userId}`).emit('message:changed', { ...payload, mentionUserIds: [userId] });
  };
  const emitMessageChanged = (
    m: Pick<StoredMessage, 'scope_type' | 'scope_id' | 'thread_root_id'>,
    messageId: string,
    kind: 'created' | 'updated' = 'updated',
    authorId?: string,
    mentionUserIds: string[] = [],
    everyone = false,
    extra: { deleted?: true; replyToAuthorId?: string; createdAt?: number } = {},
  ) => {
    const type = m.scope_type;
    const id = m.scope_id;
    const threadRootId = m.thread_root_id;
    const rootId = threadRootId ?? messageId;
    const payload = {
      type,
      id,
      messageId: rootId,
      threadRootId,
      kind,
      ...(authorId ? { authorId } : {}),
      ...(extra.deleted ? { deleted: true } : {}),
    };
    if (kind === 'created' && authorId)
      emitCreatedMessage(
        type,
        id,
        {
          type,
          id,
          messageId: rootId,
          threadRootId,
          kind,
          authorId,
          ...(everyone ? { everyone: true } : {}),
          ...(extra.replyToAuthorId ? { replyToAuthorId: extra.replyToAuthorId } : {}),
          ...(extra.createdAt ? { createdAt: extra.createdAt } : {}),
        },
        mentionUserIds,
      );
    else emitScope(type, id, 'message:changed', payload);
    emitScope(type, id, 'thread:changed', { rootId, type, id });
  };
  const evictCallPeers = (type: ScopeType, id: string, userId?: string) => {
    const callRoom = `call:${type}:${id}`;
    for (const peerId of io.sockets.adapter.rooms.get(callRoom) ?? []) {
      const peer = io.sockets.sockets.get(peerId);
      if (!peer || (userId && peer.data.userId !== userId)) continue;
      peer.leave(callRoom);
      peer.to(callRoom).emit('call:peer-left', { peerId });
      peer.emit('call:removed', { type, id });
    }
  };
  let stopping = false;
  let livekitApiErrorLogged = false;
  const reportLivekitError = (error: unknown) => {
    const status = (error as { status?: number }).status;
    if (status === 404) return;
    if (!livekitApiErrorLogged) app.log.warn({ err: error }, 'LiveKit participant reconciliation failed');
    livekitApiErrorLogged = true;
  };

  // Voice presence: who is in each call room right now, kept in memory only.
  // Mesh users come from the socket.io adapter (rooms `call:<type>:<id>`), SFU
  // users from LiveKit listings. A person counts once even with several devices.
  type VoiceFlags = Pick<VoiceMemberState, 'muted' | 'deafened' | 'cameraOn' | 'screenSharing' | 'watching'>;
  type VoiceRoom = {
    type: ScopeType;
    id: string;
    /** socket id -> user id */
    mesh: Map<string, string>;
    sfu: Set<string>;
    /** Listing sequence of the SFU set, so a slow, older LiveKit listing never overwrites a newer one. */
    sfuSeq: number;
    members: Map<string, VoiceMemberState>;
    /** 0.68.3: the chat key an encrypted call is sealed with (0: not encrypted), the call's random value, and when a
     *  ticket last used them or the room was last seen occupied. */
    keyEpoch: number;
    keyNonce: string;
    keyPinnedAt: number;
  };
  const silentVoiceFlags: VoiceFlags = {
    muted: false,
    deafened: false,
    cameraOn: false,
    screenSharing: false,
  };
  const voiceRooms = new Map<string, VoiceRoom>();
  // voice:self can arrive just before the server sees an SFU join; keep it briefly.
  const pendingVoiceSelf = new Map<string, { key: string; flags: VoiceFlags; expiresAt: number }>();
  const voiceEventUsage = new Map<
    string,
    { resetAt: number; self: number; sync: number; speak: number; typing: number; away: number }
  >();
  let sfuListingSeq = 0;
  const voiceKey = (type: ScopeType, id: string) => `${type}:${id}`;
  // 0.81 (release): a voice channel's user limit counts everyone in it but you (owners and admins still join).
  // shortcut: it counts who is in the room now, so two people joining in the same second can both get in; give LiveKit
  // rooms maxParticipants if that ever matters.
  const voiceFull = (userId: string, channelId: string) =>
    channelRules.full(
      userId,
      channelId,
      [...(voiceRooms.get(voiceKey('channel', channelId))?.members.keys() ?? [])].filter((id) => id !== userId).length,
    );
  const voiceRoomFor = (type: ScopeType, id: string) => {
    const key = voiceKey(type, id);
    let entry = voiceRooms.get(key);
    if (!entry) {
      entry = {
        type,
        id,
        mesh: new Map(),
        sfu: new Set(),
        sfuSeq: 0,
        members: new Map(),
        keyEpoch: 0,
        keyNonce: '',
        keyPinnedAt: 0,
      };
      voiceRooms.set(key, entry);
    }
    return entry;
  };
  // 0.68.3: everyone in a call in an encrypted chat seals it with the same chat key: the chat's newest when the call
  // starts, with a new random value per call. It stays while anyone is in the call, or was handed a ticket in the last
  // minute (tickets last 60 s, so two people starting a call together get the same key).
  const CALL_KEY_GRACE_MS = 60_000;
  const callKeyPin = (type: ScopeType, id: string) => {
    // 0.68.4: voice channels too (their own chat key, held by whoever can see the channel).
    const entry = voiceRoomFor(type, id);
    const now = Date.now();
    if (!entry.members.size && now - entry.keyPinnedAt > CALL_KEY_GRACE_MS) {
      // 0.68.4 (security review): a new call never starts on a key that someone who lost access still holds.
      if (e2ee.stale(id)) return { epoch: e2ee.latest(id), nonce: '', needsNewKey: true };
      entry.keyEpoch = e2ee.latest(id);
      entry.keyNonce = randomUUID();
    }
    entry.keyPinnedAt = now;
    return { epoch: entry.keyEpoch, nonce: entry.keyNonce, needsNewKey: false };
  };
  const callKeyFields = (pin: { epoch: number; nonce: string }) =>
    pin.epoch ? { e2eeEpoch: pin.epoch, e2eeNonce: pin.nonce } : {};
  const voiceState = (entry: VoiceRoom): VoiceRoomState => ({
    type: entry.type,
    id: entry.id,
    members: [...entry.members.values()].map((member) => ({ ...member })),
  });
  const emitVoiceState = (entry: VoiceRoom) =>
    emitScope(entry.type, entry.id, 'voice:state', voiceState(entry));
  // Sends one room's state to a single user after their access to it changed.
  const emitVoiceStateToUser = (userId: string, type: ScopeType, id: string, visible: boolean) => {
    const entry = voiceRooms.get(voiceKey(type, id));
    if (!entry || (visible && !entry.members.size)) return;
    io.to(`user:${userId}`).emit('voice:state', visible ? voiceState(entry) : { type, id, members: [] });
  };
  const userInRoom = (userId: string, name: string) => {
    const members = io.sockets.adapter.rooms.get(name);
    if (!members?.size) return false;
    for (const socketId of io.sockets.adapter.rooms.get(`user:${userId}`) ?? [])
      if (members.has(socketId)) return true;
    return false;
  };
  const allowVoiceEvent = (userId: string, kind: 'self' | 'sync' | 'speak' | 'typing' | 'away') => {
    const now = Date.now();
    let usage = voiceEventUsage.get(userId);
    if (!usage || now >= usage.resetAt) {
      usage = { resetAt: now + 10_000, self: 0, sync: 0, speak: 0, typing: 0, away: 0 };
      voiceEventUsage.set(userId, usage);
    }
    usage[kind]++;
    // Apps send talking at most 4 times a second (every 250 ms).
    // 0.81.1 (security): typing ("still typing" every 3 s, "stopped" once per message) and away/back go
    // to a whole chat or everyone who sees you online, so they get a small budget of their own too.
    return usage[kind] <= { self: 40, sync: 12, speak: 60, typing: 30, away: 20 }[kind];
  };

  // Conversation call entries follow conversation presence: the first person in
  // starts the entry, later people are added, and an empty room ends it after a grace period.
  const callEndTimers = new Map<
    string,
    { callId: string; lastLeftAt: number; timer: ReturnType<typeof setTimeout> }
  >();
  const pendingCallVideo = new Map<string, number>();
  const emitCallEntry = (conversationId: string, messageId: string, kind: 'created' | 'updated') =>
    // No authorId: clients refresh the timeline without a "New message" notification.
    emitMessageChanged(
      { scope_type: 'conversation', scope_id: conversationId, thread_root_id: null },
      messageId,
      kind,
    );
  const cancelCallEnd = (conversationId: string) => {
    const pending = callEndTimers.get(conversationId);
    if (!pending) return;
    clearTimeout(pending.timer);
    callEndTimers.delete(conversationId);
  };
  const scheduleCallEnd = (conversationId: string, callId: string, lastLeftAt: number) => {
    if (callEndTimers.get(conversationId)?.callId === callId) return;
    cancelCallEnd(conversationId);
    const pending = {
      callId,
      lastLeftAt,
      timer: setTimeout(() => {
        if (callEndTimers.get(conversationId) !== pending) return;
        callEndTimers.delete(conversationId);
        if (stopping || voiceRooms.get(voiceKey('conversation', conversationId))?.members.size) return;
        try {
          const messageId = conversationCalls.end(callId, lastLeftAt);
          if (messageId) emitCallEntry(conversationId, messageId, 'updated');
        } catch (error) {
          app.log.error({ err: error, conversationId }, 'Could not end the conversation call entry');
        }
      }, callEndGraceMs),
    };
    pending.timer.unref();
    callEndTimers.set(conversationId, pending);
  };
  const syncConversationCall = (conversationId: string, presentIds: string[], now: number) => {
    if (stopping) return;
    try {
      const open = conversationCalls.open(conversationId);
      if (!presentIds.length) {
        if (!open) return;
        conversationCalls.touch(open.id, now);
        scheduleCallEnd(conversationId, open.id, now);
        return;
      }
      cancelCallEnd(conversationId);
      if (open) {
        if (conversationCalls.join(open.id, presentIds, now))
          emitCallEntry(conversationId, open.messageId, 'updated');
        return;
      }
      if (!conversationStore.kind(conversationId)) return;
      const video = (pendingCallVideo.get(conversationId) ?? 0) > now;
      pendingCallVideo.delete(conversationId);
      const { call, created } = conversationCalls.start({
        id: randomUUID(),
        messageId: randomUUID(),
        conversationId,
        starterId: presentIds[0],
        participantIds: presentIds,
        video,
        now,
      });
      emitCallEntry(conversationId, call.messageId, created ? 'created' : 'updated');
      if (created)
        for (const memberId of conversationStore.memberIds(conversationId))
          io.to(`user:${memberId}`).emit('navigation:updated', { reason: 'message' });
    } catch (error) {
      app.log.error({ err: error, conversationId }, 'Could not update the conversation call entry');
    }
  };
  // Best effort: a call started from a video invitation is shown as a video call.
  const markCallVideo = (conversationId: string) => {
    try {
      const open = conversationCalls.open(conversationId);
      if (!open) {
        pendingCallVideo.set(conversationId, Date.now() + 60_000);
        return;
      }
      const messageId = conversationCalls.markVideo(open.id);
      if (messageId) emitCallEntry(conversationId, messageId, 'updated');
    } catch (error) {
      app.log.error({ err: error, conversationId }, 'Could not mark the call as a video call');
    }
  };
  const touchActiveCalls = (now: number) => {
    for (const entry of voiceRooms.values()) {
      if (entry.type !== 'conversation' || !entry.members.size) continue;
      try {
        const open = conversationCalls.open(entry.id);
        if (open) conversationCalls.touch(open.id, now);
      } catch (error) {
        app.log.error({ err: error, conversationId: entry.id }, 'Could not record call activity');
      }
    }
  };
  // Safety net: an open call with nobody in it and no pending end (for example after a
  // failed write) still ends after the grace period.
  const endIdleCalls = () => {
    try {
      for (const call of conversationCalls.openCalls())
        if (
          !voiceRooms.get(voiceKey('conversation', call.conversationId))?.members.size &&
          !callEndTimers.has(call.conversationId)
        )
          scheduleCallEnd(call.conversationId, call.id, call.lastActiveAt);
    } catch (error) {
      app.log.error({ err: error }, 'Could not check open calls');
    }
  };
  // 0.62 (Day 1 #1, #11): a call's own text chat and watching a video together.
  const voiceExtras = registerVoiceExtras(app, {
    user: (request) => requiredUser(request),
    members: (type, id) => [...(voiceRooms.get(voiceKey(type, id))?.members.keys() ?? [])],
    emitUsers: (userIds, event, payload) => {
      for (const userId of userIds) io.to(`user:${userId}`).emit(event, payload);
    },
    // 0.81.1 (security): call chat in an encrypted chat or channel is sealed like its messages.
    encrypted: (id) => e2ee.encrypted(id),
    checkSealed: (envelope, at) => void e2ee.check(envelope, at),
    // 0.81.1 (security): the same timeout and rules gate as messages in the voice channel's server.
    postRefusal: (userId, type, id) => {
      const serverId = type === 'channel' ? serverStore.channel(id)?.server_id : undefined;
      return serverId ? moderation.postRefusal(userId, serverId) : undefined;
    },
  });
  // Recomputes the members of one room from its mesh and SFU sources.
  const refreshVoiceRoom = (entry: VoiceRoom) => {
    if (stopping) return;
    const now = Date.now();
    const key = voiceKey(entry.type, entry.id);
    const present = new Set([...entry.mesh.values(), ...entry.sfu]);
    // 0.68.3: an occupied call keeps its key, even if one LiveKit listing comes back late or empty.
    if (present.size) entry.keyPinnedAt = now;
    let changed = false;
    for (const userId of [...entry.members.keys()])
      if (!present.has(userId)) {
        entry.members.delete(userId);
        // Leaving (or dropping) ends their share, and with it who may draw on it.
        callLive.shareEnded(entry.type, entry.id, userId);
        changed = true;
      }
    for (const userId of present) {
      if (entry.members.has(userId)) continue;
      const pending = pendingVoiceSelf.get(userId);
      const flags = pending?.key === key && pending.expiresAt > now ? pending.flags : silentVoiceFlags;
      if (pending?.key === key) pendingVoiceSelf.delete(userId);
      entry.members.set(userId, { userId, ...flags, joinedAt: now });
      changed = true;
    }
    if (!changed) return;
    if (entry.type === 'conversation') syncConversationCall(entry.id, [...entry.members.keys()], now);
    emitVoiceState(entry);
    voiceExtras.roomChanged(entry.type, entry.id, [...entry.members.keys()]);
  };
  const applySfuPresence = (type: ScopeType, id: string, seq: number, userIds: string[]) => {
    if (stopping) return;
    const entry = voiceRoomFor(type, id);
    if (seq <= entry.sfuSeq) return;
    entry.sfuSeq = seq;
    entry.sfu = new Set(userIds);
    refreshVoiceRoom(entry);
  };
  // A verified LiveKit participant (call:invite) counts right away, ahead of the next listing.
  const markSfuPresent = (type: ScopeType, id: string, userId: string) => {
    if (stopping) return;
    const entry = voiceRoomFor(type, id);
    entry.sfuSeq = ++sfuListingSeq;
    if (entry.sfu.has(userId)) return;
    entry.sfu.add(userId);
    refreshVoiceRoom(entry);
  };
  const applyVoiceSelf = (userId: string, input: { type: ScopeType; id: string } & VoiceFlags) => {
    const key = voiceKey(input.type, input.id);
    const flags: VoiceFlags = {
      muted: input.muted,
      deafened: input.deafened,
      cameraOn: input.cameraOn,
      screenSharing: input.screenSharing,
      // Only apps that report it (0.40) carry it, so older apps see the same state as before.
      ...(input.watching !== undefined ? { watching: input.watching } : {}),
    };
    const entry = voiceRooms.get(key);
    const member = entry?.members.get(userId);
    if (!entry || !member) {
      pendingVoiceSelf.set(userId, { key, flags, expiresAt: Date.now() + 15_000 });
      return;
    }
    // 0.59 (#25): a share that stops takes its drawing permissions with it.
    if (member.screenSharing && !flags.screenSharing) callLive.shareEnded(input.type, input.id, userId);
    if (pendingVoiceSelf.get(userId)?.key === key) pendingVoiceSelf.delete(userId);
    if ((Object.keys(flags) as (keyof VoiceFlags)[]).every((name) => member[name] === flags[name])) return;
    Object.assign(member, flags);
    // 0.59 bugs (#2.3): muting ends talking.
    if (flags.muted || flags.deafened) delete member.speaking;
    emitVoiceState(entry);
  };
  const meshCallRoom = (name: string) => {
    const match = /^call:(channel|conversation):(.+)$/.exec(name);
    if (!match || !idSchema.safeParse(match[2]).success) return null;
    return { type: match[1] as ScopeType, id: match[2] };
  };
  // join-room / leave-room cover call:join, call:leave, eviction and disconnects in one place.
  io.sockets.adapter.on('join-room', (name: string, socketId: string) => {
    if (stopping || !name.startsWith('call:')) return;
    const scope = meshCallRoom(name);
    const userId = io.sockets.sockets.get(socketId)?.data.userId;
    if (!scope || typeof userId !== 'string') return;
    const entry = voiceRoomFor(scope.type, scope.id);
    entry.mesh.set(socketId, userId);
    refreshVoiceRoom(entry);
  });
  io.sockets.adapter.on('leave-room', (name: string, socketId: string) => {
    if (!name.startsWith('call:')) return;
    const scope = meshCallRoom(name);
    const entry = scope && voiceRooms.get(voiceKey(scope.type, scope.id));
    if (!entry?.mesh.delete(socketId)) return;
    refreshVoiceRoom(entry);
  });
  // Calls left open by a stop or crash end after the grace period unless people return.
  endIdleCalls();

  /** A one-to-one chat where one of you blocked the other. */
  const blockedDirect = (userId: string, conversationId: string) =>
    conversationStore.kind(conversationId) === 'dm' &&
    conversationStore
      .memberIds(conversationId)
      .some((memberId) => memberId !== userId && blockedBetween(userId, memberId));
  const conversationCallAllowed = (userId: string, id: string) =>
    access(userId, 'conversation', id) && !blockedDirect(userId, id);
  /**
   * 0.81.1 (security): may this person act in the chat now — play a game, draw on its whiteboard, play a sound in its
   * call? A timeout, the rules gate, a denied send (join, in a voice channel) or a block stops it, as it stops posting.
   */
  const mayInteract = (userId: string, type: ScopeType, id: string) => {
    if (type !== 'channel') return access(userId, type, id) && !blockedDirect(userId, id);
    const channel = serverStore.channel(id);
    const policy = channelPolicy(userId, id);
    return (
      !!channel &&
      (channel.type === 'voice' ? policy.join : policy.send) &&
      !moderation.postRefusal(userId, channel.server_id)
    );
  };
  /** 0.81.1 (security): a block stops edits, reactions and pins in that chat too, not only new messages. */
  const refuseBlockedDirect = (userId: string, conversationId: string) => {
    if (blockedDirect(userId, conversationId))
      problem(
        403,
        conversationStore
          .memberIds(conversationId)
          .some((participantId) => socialStore.blocked(userId, participantId))
          ? 'You blocked this person. Unblock them to send messages.'
          : 'Message failed to send.',
      );
  };
  const pendingCallInvitationFor = (invitationId: string, recipientId: string) => {
    const invitation = callInvitations.get(invitationId);
    if (!invitation?.pendingRecipients.has(recipientId)) return null;
    if (Date.now() >= invitation.expiresAt) expireCallInvitation(invitation);
    if (!callInvitations.has(invitationId) || !invitation.pendingRecipients.has(recipientId)) return null;
    const callerSocket = io.sockets.sockets.get(invitation.callerSocketId);
    if (
      !callerSocket ||
      callerSocket.data.userId !== invitation.callerUserId ||
      sessionUserIdFromHash(database, callerSocket.data.sessionHash) !== invitation.callerUserId
    ) {
      cancelCallInvitation(invitation, 'caller-disconnected');
      return null;
    }
    if (!conversationCallAllowed(invitation.callerUserId, invitation.conversationId)) {
      cancelCallInvitation(invitation, 'access-revoked');
      return null;
    }
    if (!conversationCallAllowed(recipientId, invitation.conversationId)) {
      invitation.pendingRecipients.delete(recipientId);
      ringEnded(invitation, recipientId, 'cancelled');
      finishCallInvitationRecord(invitation.id, recipientId, 'cancelled');
      io.to(`user:${recipientId}`).emit('call:cancelled', {
        invitationId,
        conversationId: invitation.conversationId,
        reason: 'access-revoked',
      });
      if (!invitation.pendingRecipients.size) forgetCallInvitation(invitation);
      return null;
    }
    return invitation;
  };
  // Removes LiveKit participants without a valid Orbit session or access, updates
  // SFU presence and returns the user ids that stay (a missing room counts as empty).
  const reconcileLivekitRoom = async (type: ScopeType, id: string): Promise<string[] | null> => {
    if (!livekitService || stopping) return null;
    const roomName = livekitRoom(type, id);
    const seq = ++sfuListingSeq;
    let participants: Awaited<ReturnType<RoomServiceClient['listParticipants']>>;
    try {
      participants = await livekitService.listParticipants(roomName);
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
      participants = [];
    }
    if (stopping) return null;
    const present = new Set<string>();
    const invalid: string[] = [];
    // 0.81.1 (security): the user limit is a hard cap. A token is checked before its holder is in the room, so people
    // who raced that check or kept an early token are removed here. Those already in stay (a lowered limit sends no
    // one out), then the oldest newcomers fill what is left; owners and admins always fit (channelRules.full).
    const known = voiceRooms.get(voiceKey(type, id))?.sfu;
    const isKnown = (identity: string) => Number(!!known?.has(identity.slice('nexus-user-'.length)));
    const ordered = [...participants].sort(
      (a, b) => isKnown(b.identity) - isKnown(a.identity) || Number(a.joinedAt - b.joinedAt),
    );
    for (const participant of ordered) {
      let metadata: { nexusUserId?: string; sessionNonce?: string; sessionProof?: string } = {};
      try {
        metadata = JSON.parse(participant.metadata || '{}');
      } catch {
        /* An unrecognized participant has no valid Orbit session. */
      }
      const userId = metadata.nexusUserId;
      if (
        typeof userId === 'string' &&
        participant.identity === `nexus-user-${userId}` &&
        validLivekitSessionProof(userId, metadata.sessionNonce, metadata.sessionProof) &&
        (type === 'channel'
          ? channelPolicy(userId, id).join && (!!known?.has(userId) || !channelRules.full(userId, id, present.size))
          : conversationCallAllowed(userId, id))
      ) {
        present.add(userId);
        // 0.81.1 (security): a token from before a timeout or new server rules can't keep someone speaking.
        if (type === 'channel' && participant.permission?.canPublish && !maySpeakInChannel(userId, id))
          setLivekitSpeaking(id, userId, false);
      } else invalid.push(participant.identity);
    }
    const userIds = [...present];
    applySfuPresence(type, id, seq, userIds);
    await Promise.all(invalid.map((identity) => livekitService.removeParticipant(roomName, identity)));
    livekitApiErrorLogged = false;
    return userIds;
  };
  const scheduleLivekitReconcile = (type: ScopeType, id: string) => {
    if (livekitService) void reconcileLivekitRoom(type, id).catch(reportLivekitError);
  };
  const reconcileActiveLivekitRooms = async () => {
    if (!livekitService || stopping) return;
    const sweepSeq = ++sfuListingSeq;
    const rooms = await livekitService.listRooms();
    if (stopping) return;
    const listed: { type: ScopeType; id: string }[] = [];
    for (const activeRoom of rooms) {
      const name = activeRoom.name ?? '';
      const type: ScopeType | null = name.startsWith('nexus-channel-')
        ? 'channel'
        : name.startsWith('nexus-conversation-')
          ? 'conversation'
          : null;
      if (!type) continue;
      const id = name.slice(`nexus-${type}-`.length);
      if (idSchema.safeParse(id).success) listed.push({ type, id });
    }
    // Rooms LiveKit no longer lists have no SFU participants (unless a newer listing says otherwise).
    const listedKeys = new Set(listed.map((entry) => voiceKey(entry.type, entry.id)));
    for (const [key, entry] of voiceRooms)
      if (entry.sfu.size && !listedKeys.has(key)) applySfuPresence(entry.type, entry.id, sweepSeq, []);
    await Promise.all(listed.map((entry) => reconcileLivekitRoom(entry.type, entry.id)));
  };
  let livekitSweepBusy = false;
  const livekitSweep = livekitService
    ? setInterval(() => {
        if (livekitSweepBusy || stopping) return;
        livekitSweepBusy = true;
        void (async () => {
          try {
            await reconcileActiveLivekitRooms();
          } catch (error) {
            reportLivekitError(error);
          } finally {
            livekitSweepBusy = false;
          }
        })();
      }, 5000)
    : null;
  livekitSweep?.unref();
  const syncUserChannelRooms = (serverId: string, userId: string, reconcile = true) => {
    for (const channel of serverStore.channels(serverId)) {
      const permissions = channelPolicy(userId, channel.id);
      const channelRoom = room('channel', channel.id);
      const couldView = channel.type === 'voice' && userInRoom(userId, channelRoom);
      if (permissions.view) io.in(`user:${userId}`).socketsJoin(channelRoom);
      else io.in(`user:${userId}`).socketsLeave(scopeRooms('channel', channel.id));
      if (channel.type === 'voice' && !permissions.join) evictCallPeers('channel', channel.id, userId);
      if (channel.type === 'voice' && reconcile) scheduleLivekitReconcile('channel', channel.id);
      if (channel.type === 'voice' && couldView !== permissions.view)
        emitVoiceStateToUser(userId, 'channel', channel.id, permissions.view);
    }
    io.to(`user:${userId}`).emit('navigation:updated');
  };
  const syncServerChannelRooms = (serverId: string) => {
    for (const memberId of serverStore.memberIds(serverId)) syncUserChannelRooms(serverId, memberId, false);
    for (const channel of serverStore.channels(serverId).filter((channel) => channel.type === 'voice'))
      scheduleLivekitReconcile('channel', channel.id);
  };

  registerRecordingNotices(app, {
    rateKey: (request) => {
      const userId = sessionUserId(database, sessionFromRequest(request));
      return userId ? `account:${userId}` : clientRateLimitKey(request);
    },
    authorize: (request, type, id) => {
      const userId = requiredUser(request);
      if (sessionUserId(database, sessionFromRequest(request)) !== userId) problem(401, 'Sign in required');
      requireAccess(userId, type, id);
      if (
        type === 'channel' &&
        (serverStore.channel(id)?.type !== 'voice' || !channelPolicy(userId, id).join)
      )
        problem(403, 'Call access denied');
      if (type === 'conversation' && !conversationCallAllowed(userId, id)) problem(403, 'Call access denied');
      return userId;
    },
    participant: async (userId, type, id) => {
      for (const peerId of io.sockets.adapter.rooms.get(`call:${type}:${id}`) ?? []) {
        const peer = io.sockets.sockets.get(peerId);
        if (peer?.data.userId === userId && sessionUserIdFromHash(database, peer.data.sessionHash) === userId)
          return true;
      }
      if (!livekitService) return false;
      try {
        const peers = await livekitService.listParticipants(livekitRoom(type, id));
        return peers.some((peer) => {
          try {
            const metadata = JSON.parse(peer.metadata || '{}');
            return (
              peer.identity === `nexus-user-${userId}` &&
              metadata.nexusUserId === userId &&
              validLivekitSessionProof(userId, metadata.sessionNonce, metadata.sessionProof)
            );
          } catch {
            return false;
          }
        });
      } catch {
        return false;
      }
    },
    changed: (type, id) => emitScope(type, id, 'call:recording-changed', { type, id }),
  });

  registerAudit(app, database, {
    requireAdmin,
    changed: (serverId) => {
      for (const member of serverStore.members(serverId))
        if (member.role === 'owner' || member.role === 'admin')
          io.to(`user:${member.userId}`).emit('audit:changed', { serverId });
    },
  });

  app.get('/api/health', async () => ({ ok: true, time: Date.now() }));
  app.get('/api/auth/config', async () => ({ registrationMode }));
  app.get('/api/branding', async () => branding);
  app.post(
    '/api/auth/register',
    {
      config: {
        rateLimit: { max: 8, timeWindow: '1 minute', keyGenerator: clientRateLimitKey },
      },
    },
    async (request, reply) => {
      const body = z
        .object({
          username: z
            .string()
            .min(3)
            .max(24)
            .regex(/^[a-zA-Z0-9_]+$/),
          displayName: nameText().min(1).max(40),
          password: z.string().min(10).max(128),
          invitationCode: z.string().max(128).optional(),
          // 0.59 (#9): new apps send the birth date; only the day and month are kept.
          birthDate: birthDateSchema.optional(),
          // 0.82 (legal): the Terms version the person agreed to on the sign-up screen.
          acceptedTerms: z.string().max(40).optional(),
        })
        .parse(request.body);
      const weakPassword = weakPasswordReason(body.password, body.username);
      if (weakPassword) problem(400, weakPassword);
      people.checkSignUp(people.readDevice(request), body.birthDate);
      const id = randomUUID();
      if (
        registrationMode === 'invite' &&
        (!body.invitationCode || !registrationInviteCodePattern.test(body.invitationCode))
      )
        problem(403, 'Invalid or expired invitation code');
      const passwordHash = await hashPassword(body.password);
      const session = newSession(id, deviceLabel(request.headers['user-agent']));
      try {
        accounts.registerAccount({
          id,
          username: body.username,
          displayName: body.displayName,
          passwordHash,
          createdAt: session.record.createdAt,
          session: session.record,
          // 0.81.1 (security): an owner name kept for the account that runs the server (it renamed away) stays taken.
          reserved: owners.has(body.username.toLowerCase()) && !!ownerOf(body.username.toLowerCase()),
          ...(registrationMode === 'invite'
            ? { inviteHash: registrationInviteHash(body.invitationCode!) }
            : {}),
        });
      } catch (error) {
        if (error instanceof RegistrationError)
          problem(
            error.reason === 'username-taken' ? 409 : 403,
            error.reason === 'username-taken'
              ? 'Username already taken'
              : 'Invalid or expired invitation code',
          );
        throw error;
      }
      if (body.birthDate) people.saveSignUpBirthday(id, body.birthDate);
      legal.accept(id, body.acceptedTerms);
      const token = session.token;
      reply.header('Set-Cookie', cookieHeader(token, secureCookie(request)));
      return { user: user(id) };
    },
  );
  // 0.81 (release): where a sign-in ends once its password (and two-step code) were right.
  const finishSignIn = (request: FastifyRequest, reply: FastifyReply, userId: string) => {
    if (people.locked(userId)) problem(403, LOCKED);
    const token = createSession(database, userId, deviceLabel(request.headers['user-agent']));
    // Day 2 #7: the account's other devices check their list and note a new sign-in.
    io.to(`user:${userId}`).emit('account:sessions');
    reply.header('Set-Cookie', cookieHeader(token, secureCookie(request)));
    return { user: user(userId) };
  };
  const twoStep = registerTwoStep(app, database, {
    user: requiredUser,
    rateKey: clientRateLimitKey,
    signIn: finishSignIn,
  });
  const signInStrikes = accountStrikes();
  let missingAccountHash: Promise<string> | undefined;
  app.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: { max: 12, timeWindow: '1 minute', keyGenerator: clientRateLimitKey },
      },
    },
    async (request, reply) => {
      // 0.81 (release): apps that can ask for a two-step code say so; older ones get a reason, not a broken screen.
      // 0.81.1 (security): no longer than any account's name and password can be (as at sign-up), so a huge name
      // can't fill the try counts' memory.
      const body = z
        .object({
          username: z.string().max(24),
          password: z.string().max(128),
          twoStep: z.literal(true).optional(),
        })
        .parse(request.body);
      // 0.81.1 (security): tries per account from every address together (bots switch addresses).
      const strikeKey = body.username.trim().toLowerCase();
      const record = accounts.credentials(body.username);
      const device = people.readDevice(request);
      const wait = signInStrikes.waitFor(strikeKey);
      // 0.81.1 (security): a device that signed in to this account before isn't stopped by its lock, so strangers
      // who know only the name can't lock its owner out (the per-address limit still applies).
      if (wait && !(record && signInStrikes.trusted(record.id, device))) {
        reply.header('Retry-After', String(Math.ceil(wait / 1000)));
        problem(429, 'Too many sign-in attempts for this account. Wait 15 minutes, then try again.');
      }
      // 0.81.1 (security): counted before the first await, so tries sent all at once can't all pass the check
      // above while their password checks run; a right password takes it back below.
      signInStrikes.fail(strikeKey);
      // 0.81.1 (security): an unknown name is checked against a spare hash, so it takes as long as a wrong password
      // and the timing doesn't tell which accounts exist.
      const matches = await verifyPassword(
        body.password,
        record?.passwordHash ?? (await (missingAccountHash ??= hashPassword(randomUUID()))),
      );
      if (!record || !matches) problem(401, 'Invalid username or password');
      // A right password starts the count over, unless the account was locked (a trusted device got in): then the
      // lock stays for everyone else.
      if (!wait) signInStrikes.clear(strikeKey);
      signInStrikes.trust(record.id, device);
      if (people.locked(record.id)) problem(403, LOCKED);
      if (twoStep.on(record.id)) {
        if (!body.twoStep) problem(401, 'This account uses two-step sign-in. Update Orbit to sign in.');
        return twoStep.challenge(record.id, record.passwordHash);
      }
      return finishSignIn(request, reply, record.id);
    },
  );
  app.post('/api/auth/logout', async (request, reply) => {
    const token = sessionFromRequest(request);
    if (token) {
      const hash = sessionTokenHash(token);
      revokeSession(database, token);
      for (const socket of io.sockets.sockets.values())
        if (socket.data.sessionHash === hash) socket.disconnect(true);
      // A LiveKit token can outlive this cookie briefly; remove active participants
      // whose signed session proof no longer matches a live Orbit session.
      if (livekitService) await reconcileActiveLivekitRooms().catch(reportLivekitError);
    }
    reply.header('Set-Cookie', clearCookieHeader(secureCookie(request)));
    return { ok: true };
  });

  // 0.57 (#1): the game each person plays now, and their games library.
  // Registered here, after the sign-in and rate-limit hooks, like the account routes.
  const games = registerGames(app, database, {
    user: requiredUser,
    sees: seesPresence,
    invisible: (id) => profiles.find(id)?.status === 'invisible',
    exists: (id) => !!profiles.find(id),
    // 0.81.1 (security): what someone plays (and closing the app while playing) is presence: it went to every
    // socket, blocked people and non-friends too, and gave invisible people away. Now it reaches the people who see
    // their presence, and only their own apps while they're invisible.
    changed: (userId) => {
      const invisible = profiles.find(userId)?.status === 'invisible';
      (invisible ? io.to(`user:${userId}`) : presenceAudience(userId)).emit('user:updated', { userId });
    },
  });
  // 0.66 (old plan #10): server templates (owners publish; anyone starts a new server from one).
  const tempChannelIds = database.sqlite.prepare(
    'SELECT t.channel_id FROM temp_channels t JOIN channels c ON c.id=t.channel_id WHERE c.server_id=?',
  );
  const serverTemplates = registerServerTemplates(app, database, {
    user: requiredUser,
    isOwner: (userId, serverId) => role(userId, serverId) === 'owner',
    runsServer: (userId) => runsServer(userId),
    channels: (serverId) => {
      const temporary = new Set(
        (tempChannelIds.all(serverId) as { channel_id: string }[]).map((row) => row.channel_id),
      );
      return serverStore
        .channels(serverId)
        .filter((channel) => !temporary.has(channel.id) && channel.category !== BROADCAST_CATEGORY);
    },
    roles: serverRoles,
    theme: (serverId) => serverThemes.theme(serverId),
  });
  // 0.57 (#3, #17): server themes (owners and admins change them; members get them with the server).
  const serverThemes = registerServerThemes(app, database, {
    user: requiredUser,
    requireAdmin,
    ownedImage: fileStore.ownedImage,
    released: (imageId) => {
      const sourceId = releaseUnusedProfileImage(imageId);
      if (sourceId) drainAttachmentGarbage([sourceId]);
    },
    changed: (serverId) => io.to(`server:${serverId}`).emit('navigation:updated'),
  });
  // 0.65 (Day 1): badges (owners and admins make and give them; holders pick where they show).
  registerBadges(app, database, {
    user: requiredUser,
    requireAdmin,
    isMember: (userId, serverId) => !!role(userId, serverId),
    serverChanged: (serverId) => io.to(`server:${serverId}`).emit('navigation:updated'),
    userChanged: (userId) => io.emit('user:updated', { userId }),
  });
  // 0.59 (#1, #2, #6, #21): forums, slow mode, read-only and announcement channels.
  const isServerAdmin = (userId: string, serverId: string) =>
    ['owner', 'admin'].includes(role(userId, serverId) ?? '');
  const channelModes = registerChannelModes(app, database, {
    user: requiredUser,
    serverOf: (channelId) => serverStore.channel(channelId)?.server_id,
    isAdmin: isServerAdmin,
    requireAccess,
    canReact: (userId, channelId) => channelPolicy(userId, channelId).send,
    message,
    changed: (serverId) => io.to(`server:${serverId}`).emit('navigation:updated'),
    messageChanged: (messageId) => {
      const m = messageStore.find(messageId);
      if (m) emitMessageChanged(m, messageId);
    },
  });
  // 0.59: where a message was said, for lists that gather messages from everywhere (saved messages).
  const serverNameQuery = database.sqlite.prepare('SELECT name FROM servers WHERE id=?');
  const conversationNameQuery = database.sqlite.prepare('SELECT name FROM conversations WHERE id=?');
  const whereOf = (type: ScopeType, id: string, viewerId: string) => {
    if (type === 'channel') {
      const channel = serverStore.channel(id);
      if (!channel) return 'a channel';
      const server = serverNameQuery.get(channel.server_id) as { name: string } | undefined;
      return `#${channel.name}${server ? ` · ${server.name}` : ''}`;
    }
    const named = (conversationNameQuery.get(id) as { name: string | null } | undefined)?.name;
    if (named) return named;
    const others = conversationStore.memberIds(id).filter((memberId) => memberId !== viewerId);
    return others.length
      ? others.map((memberId) => profiles.find(memberId)?.displayName ?? 'Someone').join(', ')
      : 'Notes to self';
  };
  // 0.59 (#4, #5, #20, #22, #24): saved messages, personal emoji, reminders and countdowns.
  const messageExtras = registerMessageExtras(app, database, {
    user: requiredUser,
    access,
    message,
    whereOf,
    channelAdmin: (userId, channelId) =>
      isServerAdmin(userId, serverStore.channel(channelId)?.server_id ?? ''),
    blockedDirect,
    isImage: (bytes, mime) => {
      const size = detectedMediaMime(bytes) === mime ? mediaDimensions(bytes, mime) : null;
      return !!size && size.width >= 1 && size.height >= 1 && size.width <= 1024 && size.height <= 1024;
    },
    emitScope,
    emitUser: (userId, event, payload) => io.to(`user:${userId}`).emit(event, payload),
    online: (userId) => (io.sockets.adapter.rooms.get(`user:${userId}`)?.size ?? 0) > 0,
    requireSpace: requireUploadSpace,
  });
  // 0.57.6 (Day 2 #1): problem reports, for the person who runs the server.
  // 0.81.1 (security): a NEXUS_OWNER name gives the power to the account that first held it, kept by id in
  // host_settings, so renaming away keeps it and whoever takes the name later gets nothing.
  const ownerIdRead = database.sqlite.prepare('SELECT value FROM host_settings WHERE key=?');
  const ownerIdWrite = database.sqlite.prepare(
    'INSERT INTO host_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
  );
  const usernameHolder = database.sqlite.prepare('SELECT id FROM users WHERE username=?');
  /** The account a NEXUS_OWNER name belongs to: the one kept for it, else (the first time) whoever holds it now. */
  const ownerOf = (name: string) => {
    const kept = (ownerIdRead.get(`owner_id:${name}`) as { value: string } | undefined)?.value;
    if (kept) return kept;
    const holder = (usernameHolder.get(name) as { id: string } | undefined)?.id;
    if (holder) ownerIdWrite.run(`owner_id:${name}`, holder);
    return holder;
  };
  // Hosts from before 0.81.1: the accounts holding the names now are the ones that run the server.
  for (const name of owners) ownerOf(name);
  const runsServer = (userId: string) => [...owners].some((name) => ownerOf(name) === userId);
  // 0.67.2: publishers — accounts the owner lets publish app updates. Their ids are one host setting.
  const publisherWrite = database.sqlite.prepare(
    `INSERT INTO host_settings (key, value) VALUES ('publishers', ?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
  );
  const publishers = new Set<string>();
  try {
    const saved: unknown = JSON.parse(
      (
        database.sqlite.prepare("SELECT value FROM host_settings WHERE key='publishers'").get() as
          | { value: string }
          | undefined
      )?.value ?? '[]',
    );
    if (Array.isArray(saved)) for (const id of saved) if (typeof id === 'string') publishers.add(id);
  } catch {
    // An unreadable list means nobody but the owner publishes.
  }
  const publishes = (userId: string) => runsServer(userId) || publishers.has(userId);
  // 0.67.2: problem reports are read by the owner and by anyone who is in a group chat.
  const inGroupChat = database.sqlite.prepare(
    `SELECT 1 FROM conversation_members m JOIN conversations c ON c.id=m.conversation_id
     WHERE m.user_id=? AND c.kind='group' LIMIT 1`,
  );
  // 0.67.4: publishers delete reports, so they always see them too.
  const readsReports = (userId: string) => publishes(userId) || !!inGroupChat.get(userId);
  // 0.59 (#7, #9, #11): nicknames, birthdays and the 13+ check, locked accounts, status timers.
  const sessionsOfUser = database.sqlite.prepare('DELETE FROM sessions WHERE user_id=?');
  const conversationInfo = database.sqlite.prepare('SELECT kind, owner_id FROM conversations WHERE id=?');
  const people = registerPeople(app, database, {
    user: requiredUser,
    blockedDirect,
    areFriends: (userId, otherId) => socialStore.areFriends(userId, otherId),
    profile: (userId) => (profiles.find(userId) ? user(userId) : undefined),
    serverRole: (userId, serverId) => role(userId, serverId),
    conversation: (id) => {
      const row = conversationInfo.get(id) as { kind: 'dm' | 'group'; owner_id: string | null } | undefined;
      return row
        ? { kind: row.kind, ownerId: row.owner_id, memberIds: conversationStore.memberIds(id) }
        : undefined;
    },
    serverMemberIds: (serverId) => serverStore.memberIds(serverId),
    channelServer: (channelId) => {
      const channel = serverStore.channel(channelId);
      return channel ? { serverId: channel.server_id, type: channel.type } : undefined;
    },
    runsServer,
    navigationChanged: (userIds, serverId) => {
      if (serverId) io.to(`server:${serverId}`).emit('navigation:updated');
      for (const userId of userIds) io.to(`user:${userId}`).emit('navigation:updated');
    },
    userChanged: (userId) => io.emit('user:updated', { userId }),
    signOutEverywhere: (userId) => {
      sessionsOfUser.run(userId);
      for (const socket of io.sockets.sockets.values())
        if (socket.data.userId === userId) socket.disconnect(true);
    },
    setStatus: (userId, status) => {
      const previous = profiles.find(userId);
      if (!previous || previous.status === status) return;
      profiles.updateWithReferences(userId, { status }, () => []);
      if (io.sockets.adapter.rooms.get(`user:${userId}`)?.size) {
        if (previous.status === 'invisible') emitPresence(userId, true);
        if (status === 'invisible') emitPresence(userId, false);
      }
      io.emit('user:updated', { userId });
    },
    // 0.81 (release): whether they're 18 yet; age-restricted channels they may now see open for them at once.
    birthDateGiven: (userId, date) => {
      channelRules.noteBirthDate(userId, date);
      for (const serverId of serverStore.idsForUser(userId)) syncUserChannelRooms(serverId, userId);
    },
    // 0.81.1 (security): once given, the birth date (and so 18+ access) is fixed.
    birthDateKnown: (userId) => channelRules.knowsBirthDate(userId),
    postBirthday: (channelId, userId, body) => {
      const messageId = randomUUID();
      messageStore.create(
        {
          id: messageId,
          scope_type: 'channel',
          scope_id: channelId,
          author_id: userId,
          body,
          reply_to: null,
          forwarded_from: null,
          client_nonce: messageId,
          created_at: Date.now(),
          thread_root_id: null,
          edited_at: null,
          deleted_at: null,
          kind: 'text',
        },
        () => [],
      );
      emitCreatedMessage(
        'channel',
        channelId,
        { type: 'channel', id: channelId, messageId, threadRootId: null, kind: 'created', authorId: userId },
        [],
      );
      return messageId;
    },
  });
  // 0.59 (#8): games in a chat (tic-tac-toe, chess, drawing guess).
  const chatGames = registerChatGames(app, database, io, {
    user: requiredUser,
    access,
    // 0.81.1 (security): a timeout and the rules gate stop joining, moves and drawing-game guesses too (like
    // reactions); a guess is shown to the whole channel.
    mayPlay: mayInteract,
    postMessage: (userId, type, id, body) =>
      sendMessage(userId, type, id, { body, clientNonce: randomUUID() }, null, { serverMade: true }).id,
    messageChanged: (messageId) => {
      const m = messageStore.find(messageId);
      if (m) emitMessageChanged(m, messageId);
    },
    name: (userId) => profiles.find(userId)?.displayName ?? 'Someone',
    room,
    message: (messageId, viewerId) => message(messageId, viewerId),
  });
  app.addHook('onClose', async () => chatGames.close());
  // 0.62 (Day 1 #4, #12, #14, #21, #22): timeouts, rules, stats, reports, invite tracking.
  const moderation = registerModeration(app, database, {
    user: requiredUser,
    role: (userId, serverId) => role(userId, serverId) ?? undefined,
    channelServer: (channelId) => serverStore.channel(channelId)?.server_id,
    canView: (userId, channelId) => channelPolicy(userId, channelId).view,
    changed: (serverId, userId) =>
      io.to(userId ? `user:${userId}` : `server:${serverId}`).emit('navigation:updated'),
    setSpeaking: (serverId, userId, speak) => {
      for (const channel of serverStore.channels(serverId))
        if (channel.type === 'voice') {
          setLivekitSpeaking(channel.id, userId, speak && maySpeakInChannel(userId, channel.id));
          // 0.81.1 (security): a direct (mesh) call can't keep someone to listening, so a timeout drops them from it.
          if (!speak) evictCallPeers('channel', channel.id, userId);
        }
    },
    inConversation: (userId, conversationId) => conversationStore.hasMember(conversationId, userId),
    runsServer: (userId) => runsServer(userId),
    chatName: (conversationId) => whereOf('conversation', conversationId, ''),
    ownersChanged: () => {
      // 0.81.1 (security): the accounts kept for the owner names, not whoever holds those names now.
      for (const name of owners) {
        const id = ownerOf(name);
        if (id) io.to(`user:${id}`).emit('navigation:updated');
      }
    },
  });
  // 0.81 (Day 1, bot builder): bots that greet, answer keywords and post on a schedule. Their posts are written here,
  // readable (like birthday posts), as the admin who made the bot; bot_posts marks them.
  const bots = registerBots(app, database, {
    user: requiredUser,
    requireAdmin,
    postMessage: (channelId, authorId, body, mentions, mark) => {
      const messageId = randomUUID();
      const createdAt = Date.now();
      messageStore.create(
        {
          id: messageId,
          scope_type: 'channel',
          scope_id: channelId,
          author_id: authorId,
          body,
          reply_to: null,
          forwarded_from: null,
          client_nonce: messageId,
          created_at: createdAt,
          thread_root_id: null,
          edited_at: null,
          deleted_at: null,
          kind: 'text',
        },
        () => {
          insertMessageMentions(messageId, mentions);
          mark(messageId);
          return [];
        },
      );
      emitCreatedMessage(
        'channel',
        channelId,
        {
          type: 'channel',
          id: channelId,
          messageId,
          threadRootId: null,
          kind: 'created',
          authorId,
          createdAt,
          botName: bots.post(messageId)?.name,
        },
        [],
      );
    },
    assignRole: (serverId, roleId, userId) => {
      serverStore.assignRole(serverId, roleId, userId, true);
      syncUserChannelRooms(serverId, userId);
      io.to(`server:${serverId}`).emit('navigation:updated');
    },
    changed: (serverId) => io.to(`server:${serverId}`).emit('navigation:updated'),
  });
  // 0.81 (release): scheduled server events. Interested people hear when one starts or is cancelled — their open
  // apps, and like a mention the phones of those not using Orbit (not in Do not disturb, by each device's rules).
  const serverEvents = registerServerEvents(app, database, {
    user: requiredUser,
    role,
    mayMake: (userId, serverId) =>
      role(userId, serverId) === 'owner' ||
      role(userId, serverId) === 'admin' ||
      serverRoles(serverId).some((entry) => entry.events && entry.memberIds.includes(userId)),
    changed: (serverId) => io.to(`server:${serverId}`).emit('server-events:changed', { serverId }),
    alert: (userIds, alert, about) => {
      for (const userId of userIds) {
        io.to(`user:${userId}`).emit('server-event:alert', alert);
        if (activeSomewhere(userId) || user(userId).status === 'dnd') continue;
        push.notify(
          userId,
          {
            title: `${alert.kind === 'started' ? 'Starting now' : 'Cancelled'}: ${alert.title}`.slice(0, 100),
            body: `Event in ${alert.serverName}`.slice(0, 100),
            tag: `orbit-event-${alert.kind}-${alert.eventId}`,
          },
          {
            ttl: 3600,
            urgency: 'high',
            about: { scope: `server:${alert.serverId}`, authorId: about.authorId ?? '', mentioned: true },
          },
        );
      }
    },
  });
  // 0.81 (release): a server's own stickers; the host checks what each picture really is.
  const serverStickers = registerServerStickers(app, database, {
    user: requiredUser,
    role,
    requireAdmin,
    imageSize: (bytes, mime) => (detectedMediaMime(bytes) === mime ? mediaDimensions(bytes, mime) : null),
    changed: (serverId) => io.to(`server:${serverId}`).emit('navigation:updated'),
    requireSpace: requireUploadSpace,
  });
  // 0.59 (#13): soundboard sounds (yours and each server's).
  const soundStore = registerCallExtras(app, database, {
    user: requiredUser,
    serverRole: (userId, serverId) => role(userId, serverId),
    requireSpace: requireUploadSpace,
  });
  registerProblemReports(app, database, {
    user: requiredUser,
    names: (userId) => {
      const profile = profiles.find(userId);
      return { username: profile?.username ?? 'unknown', displayName: profile?.displayName ?? 'Unknown' };
    },
    deleter: publishes,
    reader: readsReports,
    // 0.81.1 (security): per account, so a new address gives no fresh allowance.
    rateKey: accountRateKey,
  });
  // Day 2 #4: a database backup about once a day (the newest 7 kept), listed and downloaded by whoever runs the server.
  registerDatabaseBackups(app, database.sqlite, {
    dataDir,
    user: requiredUser,
    owner: runsServer,
    rateKey: clientRateLimitKey,
  });
  // 0.60 (Day 2 #2): the newest desktop app installer, uploaded by whoever runs the server.
  registerAppUpdates(app, {
    dataDir,
    user: requiredUser,
    guest: (request) => !request.userId && inviteGuest(request),
    publisher: publishes,
    rateKey: clientRateLimitKey,
    publicKeys: options.updatePublicKeys,
    patchDir: options.patchDir,
  });
  // Day 2 #6: the Owner page. Removing an account keeps its messages under "Deleted user" (messages need their
  // author's row): the name, picture, password and personal data go, it leaves its groups and servers.
  const ownedServerNames = database.sqlite.prepare('SELECT name FROM servers WHERE owner_id=?');
  const groupIdsOf = database.sqlite.prepare(
    `SELECT c.id FROM conversations c JOIN conversation_members m ON m.conversation_id=c.id
     WHERE m.user_id=? AND c.kind='group'`,
  );
  const forgetAccount = database.sqlite.prepare(
    'UPDATE users SET username=?, password_hash=?, recovery_hash=NULL WHERE id=?',
  );
  const forgetPersonal = [
    'DELETE FROM friendships WHERE user_a=?1 OR user_b=?1 OR requester_id=?1',
    'DELETE FROM friend_nicknames WHERE user_id=?1 OR target_id=?1',
    'DELETE FROM birthdays WHERE user_id=?1',
    'DELETE FROM adult_status WHERE user_id=?1',
    'DELETE FROM user_titles WHERE user_id=?1',
    'DELETE FROM badge_holders WHERE user_id=?1',
    // 0.81: notes they wrote, and notes others kept on them.
    'DELETE FROM person_notes WHERE user_id=?1 OR target_id=?1',
    // 0.81 (release): two-step sign-in's secret and backup codes.
    'DELETE FROM two_step_backup_codes WHERE user_id=?1',
    'DELETE FROM two_step WHERE user_id=?1',
    // 0.82 (legal): what only they had — their reminders, scheduled messages (they would still be sent), game
    // history, saved messages, personal emoji and sounds, settings for message requests, status timer, server
    // mutes, and the problem reports they sent (with their names). Their messages stay, under "Deleted user".
    'DELETE FROM reminders WHERE user_id=?1',
    'DELETE FROM scheduled_messages WHERE user_id=?1',
    'DELETE FROM user_games WHERE user_id=?1',
    'DELETE FROM saved_messages WHERE user_id=?1',
    'DELETE FROM custom_emoji WHERE owner_id=?1',
    "DELETE FROM sounds WHERE owner_type='user' AND owner_id=?1",
    'DELETE FROM message_request_rules WHERE user_id=?1',
    'DELETE FROM status_timers WHERE user_id=?1',
    'DELETE FROM server_mutes WHERE user_id=?1',
    'DELETE FROM problem_reports WHERE user_id=?1',
  ].map((text) => database.sqlite.prepare(text));
  const markRemoved = database.sqlite.prepare(
    "INSERT OR REPLACE INTO account_locks (user_id, reason, locked_at) VALUES (?, 'removed', ?)",
  );
  const signOutAccount = async (userId: string) => {
    sessionsOfUser.run(userId);
    for (const socket of io.sockets.sockets.values())
      if (socket.data.userId === userId) socket.disconnect(true);
    if (livekitService) await reconcileActiveLivekitRooms().catch(reportLivekitError);
  };
  const removeAccount = async (userId: string) => {
    const owned = (ownedServerNames.all(userId) as { name: string }[]).map((row) => row.name);
    if (owned.length)
      problem(
        409,
        `They own ${owned.length === 1 ? 'a server' : 'servers'} (${owned.join(', ')}). They have to hand ${
          owned.length === 1 ? 'it' : 'them'
        } to someone else first — or turn the account off instead.`,
      );
    const passwordHash = await hashPassword(randomBytes(32).toString('base64url'));
    await signOutAccount(userId);
    for (const { id } of groupIdsOf.all(userId) as { id: string }[]) leaveGroup(id, userId);
    for (const serverId of serverStore.idsForUser(userId)) {
      serverStore.removeMember(serverId, userId);
      syncRemovedServerMember(serverId, userId);
    }
    const previous = profiles.find(userId);
    const released = profiles.updateWithReferences(
      userId,
      {
        displayName: 'Deleted user',
        bio: '',
        pronouns: '',
        status: 'invisible',
        avatarPath: null,
        bannerPath: null,
        avatarReturnPath: null,
        avatarReturnAt: null,
        activityText: '',
        activityExpiresAt: null,
        avatarShape: 'rounded',
        nameStyle: 'plain',
      },
      () => {
        // 0.81.1 (security): "deleted-" and the whole id. Sign-up and renaming can't make it ("-" isn't allowed), so
        // nobody can take it first and make the removal fail (it was "deleted_" and 12 characters of the public id).
        forgetAccount.run(`deleted-${userId}`, passwordHash, userId);
        for (const statement of forgetPersonal) statement.run(userId);
        markRemoved.run(userId, Date.now());
        return [
          ...new Set([previous?.avatarPath, previous?.bannerPath, previous?.avatarReturnPath]),
        ].flatMap((imageId) => {
          const sourceId = imageId ? releaseUnusedProfileImage(imageId) : null;
          return sourceId ? [sourceId] : [];
        });
      },
    );
    drainAttachmentGarbage(released);
    io.emit('user:updated', { userId });
  };
  const hostSettingWrite = database.sqlite.prepare(
    'INSERT INTO host_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  );
  // 0.82 (legal): who runs the server (Owner page), and who agreed to which Terms.
  const legal = registerLegal(app, database, { user: requiredUser, owner: runsServer, rateKey: clientRateLimitKey });
  registerOwnerPage(app, database, {
    user: requiredUser,
    owner: runsServer,
    publisher: (userId) => publishers.has(userId),
    setPublisher: (userId, publisher) => {
      if (publisher) publishers.add(userId);
      else publishers.delete(userId);
      publisherWrite.run(JSON.stringify([...publishers]));
      // Their Settings shows or hides "Publish an update" at once.
      io.emit('user:updated', { userId });
    },
    rateKey: clientRateLimitKey,
    dataDir,
    profile: (userId) => (profiles.find(userId) ? user(userId) : undefined),
    online: (userId) => (io.sockets.adapter.rooms.get(`user:${userId}`)?.size ?? 0) > 0,
    onlineCount: () => [...io.sockets.adapter.rooms.keys()].filter((name) => name.startsWith('user:')).length,
    storedBytes: storedUploadBytes,
    hostQuotaBytes: hostUploadQuotaBytes,
    registrationMode: () => registrationMode,
    setRegistrationMode: (mode) => {
      hostSettingWrite.run('registration_mode', mode);
      registrationMode = mode;
    },
    signOutEverywhere: signOutAccount,
    removeAccount,
    clearableFiles: (before) => {
      const { files, bytes, kept } = fileStore.clearable(before);
      return { files, bytes, kept };
    },
    // 0.68.2: like deleting the messages, except they stay — only their files go. Open chats update.
    clearFiles: async (before) => {
      const startBytes = storedUploadBytes();
      const { messageIds } = fileStore.clearable(before);
      let files = 0;
      for (let at = 0; at < messageIds.length; at += 100) {
        const batch = fileStore.clearMessages(messageIds.slice(at, at + 100), before);
        files += batch.files;
        drainAttachmentGarbage(batch.sources);
        for (const id of batch.messageIds) {
          const stored = messageStore.active(id);
          if (stored) emitMessageChanged(stored, id);
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return { files, freedBytes: Math.max(0, startBytes - storedUploadBytes()) };
    },
  });
  // 0.81 (Day 1, gap day): mutual servers and friends, and private notes, on profile cards.
  registerProfileExtras(app, database, {
    user: requiredUser,
    exists: (userId) => !!profiles.find(userId),
    friendIds: (userId) => socialStore.friendIds(userId),
    blockedBetween,
  });
  // 0.81 (release): Settings → Account → Download my data.
  registerDataExport(app, database, { user: requiredUser, profile: user });
  registerAccountSecurity(app, database, {
    user: requiredUser,
    secure: secureCookie,
    rateKey: clientRateLimitKey,
    runsServer,
    ownedServers: (userId) => (ownedServerNames.all(userId) as { name: string }[]).map((row) => row.name),
    removeAccount,
    revoked: async (userId) => {
      for (const socket of io.sockets.sockets.values())
        if (socket.data.userId === userId) socket.disconnect(true);
      if (livekitService) await reconcileActiveLivekitRooms().catch(reportLivekitError);
    },
    endSessions: async (userId, hashes) => {
      const ended = new Set(hashes);
      for (const socket of io.sockets.sockets.values())
        if (ended.has(socket.data.sessionHash)) socket.disconnect(true);
      io.to(`user:${userId}`).emit('account:sessions');
      if (ended.size && livekitService) await reconcileActiveLivekitRooms().catch(reportLivekitError);
    },
  });

  // 0.53 (#20): mute a server for a while or until you unmute it. Pings (mentions, @everyone, replies)
  // still reach you; the app decides what to stay quiet about.
  const serverMuteRead = database.sqlite.prepare(
    'SELECT until FROM server_mutes WHERE user_id=? AND server_id=?',
  );
  const serverMuteDelete = database.sqlite.prepare(
    'DELETE FROM server_mutes WHERE user_id=? AND server_id=?',
  );
  const serverMuteWrite = database.sqlite.prepare(
    'INSERT INTO server_mutes (user_id, server_id, until) VALUES (?, ?, ?) ON CONFLICT(user_id, server_id) DO UPDATE SET until=excluded.until',
  );
  const serverMute = (userId: string, serverId: string) => {
    const row = serverMuteRead.get(userId, serverId) as { until: number | null } | undefined;
    if (!row) return undefined;
    if (row.until !== null && row.until <= Date.now()) {
      serverMuteDelete.run(userId, serverId);
      return undefined;
    }
    return { muted: true, mutedUntil: row.until };
  };
  app.put('/api/servers/:id/mute', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    if (!role(userId, id)) problem(403, "You're not in this server.");
    const { muted, until } = z
      .object({ muted: z.boolean(), until: z.number().int().safe().nullable().optional() })
      .parse(request.body);
    const now = Date.now();
    if (!muted) serverMuteDelete.run(userId, id);
    else {
      if (until != null && (until <= now || until > now + 366 * 24 * 60 * 60_000))
        problem(400, 'Choose a time within the next year.');
      serverMuteWrite.run(userId, id, until ?? null);
    }
    io.to(`user:${userId}`).emit('navigation:updated');
    return { muted, mutedUntil: muted ? (until ?? null) : null };
  });
  const tempRoomIs = database.sqlite.prepare('SELECT created_by, private FROM temp_channels WHERE channel_id=?');
  app.get('/api/bootstrap', async (request) => {
    const userId = requiredUser(request);
    const servers: Server[] = serverStore.listForUser(userId).map((s) => ({
      id: s.id,
      name: s.name,
      iconUrl: s.icon_path ? `/api/attachments/${s.icon_path}` : null,
      ownerId: s.owner_id,
      role: s.role,
      ...serverMute(userId, s.id),
      theme: serverThemes.theme(s.id),
      nicknames: people.nicknames('server', s.id),
      nicknamesLocked: people.nicknamesLocked(s.id),
      ...moderation.serverView(s.id, userId),
      ...bots.serverView(s.id),
      ...serverStickers.serverView(s.id),
      ...(s.role === 'owner' || s.role === 'admin'
        ? {
            joinRules: joinRules(s.id),
            joinRequests: (requestCount.get(s.id) as { n: number }).n,
          }
        : {}),
      ...(s.role === 'owner' || s.role === 'admin'
        ? { birthdayChannelId: people.birthdayChannel(s.id) }
        : {}),
      roles: serverRoles(s.id),
      badges: badgeView.forServer(s.id),
      channels: serverStore.channels(s.id).flatMap((c): Channel[] => {
        const permissions = channelPolicy(userId, c.id);
        if (!permissions.view) return [];
        const modes = channelModes.modes(c.id);
        return [
          {
            ...(() => {
              const temp =
                c.type === 'voice'
                  ? (tempRoomIs.get(c.id) as { created_by: string | null; private: number } | undefined)
                  : undefined;
              return temp
                ? {
                    temporary: true,
                    ...(temp.private ? { privateRoom: true } : {}),
                    ...(temp.created_by === userId ? { tempMine: true } : {}),
                  }
                : {};
            })(),
            id: c.id,
            serverId: c.server_id,
            name: c.name,
            type: c.type,
            category: c.category,
            topic: c.topic,
            position: c.position,
            canView: permissions.view,
            canSend: permissions.send && !channelModes.postRefusal(userId, c.id, c.server_id),
            canJoin: permissions.join,
            ...channelRules.view(c.id),
            ...(c.type === 'text' ? { ...modes, canReact: permissions.send } : {}),
            overrides: s.role === 'owner' || s.role === 'admin' ? channelOverrides(c.id) : [],
            unread: c.type === 'text' ? receiptStore.channelUnread(userId, c.id) : 0,
            mentions: c.type === 'text' ? badgeStore.channelMentions(userId, c.id) : 0,
          },
        ];
      }),
    }));
    const locked = lockedHidden(userId);
    const conversations: Conversation[] = conversationStore
      .list(userId)
      .filter((record) => !locked.has(record.id) && messageRequests.shown(record.id, userId))
      .map((record) => conversationDTO(record, userId));
    const settings = profiles.settings(userId);
    const result: Bootstrap = {
      me: { ...user(userId), statusUntil: people.statusUntil(userId) },
      users: everyoneSeenBy(userId),
      servers,
      conversations,
      broadcasts: [...broadcasts.values()]
        .filter((entry) => !!role(userId, entry.serverId))
        .map(broadcastInfo),
      calling: {
        sfuAvailable: !!livekitUrlForRequest(request),
        callMessages: true,
        voicePresence: true,
        recordingConsent: true,
        broadcasts: true,
      },
      settings: {
        theme: settings?.theme ?? 'midnight',
        accentColor: settings?.accentColor ?? null,
        reduceMotion: !!settings?.reduceMotion,
        notifications: !!settings?.notifications,
        readReceipts: socialStore.readReceipts(userId),
        receiptsHiddenFrom: socialStore.receiptsHiddenFrom(userId),
        // Only ids, so the app can stay quiet about them while they're locked.
        hiddenChats: { pinSet: !!hiddenChats.pinHash(userId), ids: [...locked] },
        decoyPin: !!decoyHash(userId),
        usernameChangedAt: usernameChangedAt(userId),
        birthday: people.ownBirthday(userId),
        // 0.81 (release): also asked once by someone in a server with an age-restricted channel, if the host has
        // never had their full birth date (it kept only the day and month before).
        needsBirthDate: !people.birthday(userId) || channelRules.mustAsk(userId),
        friendNicknames: people.friendNicknames(userId),
        // 0.81 (release)
        messageRequests: messageRequests.mode(userId),
      },
      social: { friends: true, notesToSelf: true },
      features,
      owner: runsServer(userId),
      problemReports: readsReports(userId),
      publisher: publishes(userId),
      ...(runsServer(userId) ? { chatReports: moderation.chatReports() } : {}),
    };
    return result;
  });
  app.get('/api/notifications', async (request): Promise<NotificationPage> => {
    const userId = requiredUser(request);
    const { before, unread, mentions, summary, forYou } = z
      .object({
        before: idSchema.optional(),
        unread: z.enum(['1']).optional(),
        mentions: z.enum(['1']).optional(),
        summary: z.enum(['1']).optional(),
        forYou: z.enum(['1']).optional(),
      })
      .strict()
      .refine((query) => !query.summary || (!query.before && !query.unread && !query.mentions))
      .parse(request.query);
    const sources = notificationStore.sources(userId);
    const channels = sources.channels.filter((channel) => channelPolicy(userId, channel.id).view);
    const conversations = sources.conversations.filter(
      (conversation) =>
        !(conversation.others.length === 1 && blockedBetween(userId, conversation.others[0].id)) &&
        // 0.81 (release): a message request isn't in your inbox until you accept it.
        !messageRequests.state(conversation.id, userId),
    );
    const contexts = new Map<string, Omit<NotificationItem, 'message' | 'unread' | 'mentioned'>>();
    for (const channel of channels)
      contexts.set(`channel:${channel.id}`, {
        scopeLabel: `#${channel.name}`,
        serverName: channel.serverName,
        serverId: channel.serverId,
      });
    for (const conversation of conversations)
      contexts.set(`conversation:${conversation.id}`, {
        scopeLabel:
          conversation.name ||
          conversation.others.map((member) => member.displayName).join(', ') ||
          'Conversation',
        serverName: null,
        serverId: null,
      });
    const { rows, ...pagination } = notificationStore.page(
      userId,
      {
        channelIds: channels.map((channel) => channel.id),
        conversationIds: conversations.map((conversation) => conversation.id),
      },
      { before, unread: !!unread, mentions: !!mentions, summary: !!summary, forYou: !!forYou },
    );
    const items = rows.map((row): NotificationItem => ({
      message: message(row.id, userId),
      ...contexts.get(`${row.scope_type}:${row.scope_id}`)!,
      unread: !!row.unread,
      mentioned: !!row.mentioned,
    }));
    const last = rows.at(-1);
    return { items, ...pagination, ...(last ? { rangeEnd: { time: last.sort_at, ids: [last.id] } } : {}) };
  });
  // 0.50: link previews, and their pictures through the host.
  const linkPreviews = createLinkPreviewer({ allowPrivate: options.linkPreviewAllowPrivate });
  // 0.58 (session 2 #5): Giphy GIF search when the server has a key.
  if (giphyApiKey)
    registerGiphy(app, {
      key: giphyApiKey,
      user: requiredUser,
      picture: linkPreviews.picture,
      rateKey: clientRateLimitKey,
    });
  app.get(
    '/api/link-preview',
    { config: { rateLimit: { max: 90, timeWindow: '1 minute', keyGenerator: clientRateLimitKey } } },
    async (request) => {
      requiredUser(request);
      const { url } = z.object({ url: z.string().url().max(2000) }).parse(request.query);
      if (!/^https?:\/\//i.test(url)) problem(400, 'Only web links have previews');
      const preview = await linkPreviews.preview(url);
      if (!preview) problem(404, 'No preview for this link');
      return preview;
    },
  );
  app.get('/api/link-preview/image', async (request, reply) => {
    requiredUser(request);
    const { u, s } = z.object({ u: z.string().url().max(2500), s: z.string().max(64) }).parse(request.query);
    const image = await linkPreviews.image(u, s);
    if (!image) problem(404, 'Picture unavailable');
    return (
      reply
        .header('Content-Type', image.type)
        .header('X-Content-Type-Options', 'nosniff')
        // 0.55: a preview picture may change on its site, so a day; private like every signed-in answer.
        .header('Cache-Control', 'private, max-age=86400')
        .send(image.body)
    );
  });
  // 0.40: "Clear all" in the inbox.
  app.post('/api/notifications/clear', async (request) => {
    const userId = requiredUser(request);
    notificationStore.clear(userId, Date.now());
    io.to(`user:${userId}`).emit('navigation:updated', { reason: 'read' });
    return { ok: true };
  });
  app.get('/api/call-history', async (request): Promise<CallHistoryPage> => {
    const userId = requiredUser(request);
    const { before } = z.object({ before: idSchema.optional() }).strict().parse(request.query);
    return callRecords.history(userId, before);
  });
  app.patch('/api/me', async (request) => {
    const userId = requiredUser(request);
    const body = z
      .object({
        displayName: nameText().min(1).max(40).optional(),
        bio: z.string().max(300).optional(),
        // 0.81 (Day 1, gap day): one line, like the activity text.
        pronouns: z
          .string()
          .trim()
          .max(40)
          .refine((value) => !/\p{Cc}/u.test(value), 'Pronouns must be one line')
          .optional(),
        status: statusSchema.optional(),
        activityText: activityTextSchema.optional(),
        activityExpiresAt: z.number().int().safe().nullable().optional(),
        avatarId: idSchema.nullable().optional(),
        bannerId: idSchema.nullable().optional(),
        avatarShape: z.enum(AVATAR_SHAPES).optional(),
        // 0.66 (old plan #16): with avatarId — show it for this long, then the normal picture comes back.
        avatarFor: z.number().int().min(60_000).max(30 * 86_400_000).optional(),
        // 0.66: bring the normal picture back now.
        endTemporaryAvatar: z.literal(true).optional(),
        // 0.59 (#11): with a status — when it goes back to what it was (null = it stays).
        statusUntil: z.number().int().safe().nullable().optional(),
      })
      .parse(request.body);
    const previous = profiles.find(userId);
    if (body.avatarFor !== undefined && !body.avatarId) problem(400, 'Choose the temporary picture.');
    if (body.endTemporaryAvatar && body.avatarId !== undefined)
      problem(400, 'Change the picture or end the temporary one, not both.');
    if (
      body.statusUntil != null &&
      (body.statusUntil <= Date.now() || body.statusUntil > Date.now() + 8 * 86_400_000)
    )
      problem(400, 'Pick a time within the next week.');
    const values: ProfilePatch = {};
    if (body.displayName !== undefined) values.displayName = body.displayName;
    if (body.bio !== undefined) values.bio = body.bio;
    if (body.pronouns !== undefined) values.pronouns = body.pronouns;
    if (body.status !== undefined) values.status = body.status;
    if (body.avatarShape !== undefined) values.avatarShape = body.avatarShape;
    if (body.activityText !== undefined || body.activityExpiresAt !== undefined) {
      const now = Date.now();
      const previousActivityText =
        previous?.activityExpiresAt === null || (previous?.activityExpiresAt ?? 0) > now
          ? (previous?.activityText ?? '')
          : '';
      const activityText = body.activityText ?? previousActivityText;
      const activityExpiresAt =
        body.activityExpiresAt !== undefined
          ? body.activityExpiresAt
          : body.activityText !== undefined
            ? null
            : (previous?.activityExpiresAt ?? null);
      if (activityExpiresAt !== null) {
        if (!activityText || activityExpiresAt <= now || activityExpiresAt > now + maxActivityLifetimeMs)
          problem(400, 'Activity expiration must be in the future and within 30 days');
      }
      values.activityText = activityText;
      values.activityExpiresAt = activityText ? activityExpiresAt : null;
    }
    for (const [field, id] of [
      ['avatarPath', body.avatarId],
      ['bannerPath', body.bannerId],
    ] as const) {
      if (id === undefined) continue;
      values[field] = id;
    }
    const wasTemporary = previous?.avatarReturnAt != null;
    if (body.avatarFor !== undefined) {
      // The normal picture waits on the side; a second temporary one keeps the same normal one waiting.
      if (!wasTemporary) values.avatarReturnPath = previous?.avatarPath ?? null;
      values.avatarReturnAt = Date.now() + body.avatarFor;
    } else if (body.avatarId !== undefined && wasTemporary) {
      // A normal picture change ends the temporary one; the waiting picture is let go.
      values.avatarReturnPath = null;
      values.avatarReturnAt = null;
    }
    if (Object.keys(values).length) {
      const previousImages = [
        ...new Set([previous?.avatarPath, previous?.bannerPath, previous?.avatarReturnPath]),
      ].filter(
        (sourceId): sourceId is string => !!sourceId,
      );
      const previousSources = profiles.updateWithReferences(userId, values, () => {
        for (const imageId of [body.avatarId, body.bannerId]) {
          if (imageId && !fileStore.ownedImage(imageId, userId))
            problem(400, 'Choose an image upload of 25 MiB or smaller that belongs to your account');
        }
        return previousImages.flatMap((imageId) => {
          const sourceId = releaseUnusedProfileImage(imageId);
          return sourceId ? [sourceId] : [];
        });
      });
      drainAttachmentGarbage(previousSources);
    }
    if (body.endTemporaryAvatar && previous && wasTemporary) returnNormalAvatar(previous);
    if (
      body.activityText !== undefined ||
      body.activityExpiresAt !== undefined ||
      body.avatarFor !== undefined
    )
      scheduleActivityExpiration();
    // A status with an end goes back to the one before; any other status change cancels the timer.
    if (body.status !== undefined)
      people.setStatusTimer(
        userId,
        body.statusUntil ?? null,
        previous && previous.status !== body.status ? previous.status : 'online',
      );
    if (
      body.status !== undefined &&
      previous?.status !== body.status &&
      io.sockets.adapter.rooms.get(`user:${userId}`)?.size
    ) {
      if (previous?.status === 'invisible') emitPresence(userId, true);
      if (body.status === 'invisible') emitPresence(userId, false);
    }
    io.emit('user:updated', { userId });
    return user(userId);
  });
  // 0.53 (#46): change your username, once every 7 days.
  const USERNAME_CHANGE_GAP_MS = 7 * 24 * 60 * 60_000;
  const usernameChangedAt = (userId: string) =>
    (
      database.sqlite.prepare('SELECT username_changed_at FROM users WHERE id=?').get(userId) as
        { username_changed_at: number | null } | undefined
    )?.username_changed_at ?? null;
  app.put('/api/me/username', async (request) => {
    const userId = requiredUser(request);
    const { username } = z
      .object({
        username: z
          .string()
          .trim()
          .min(3, 'Use at least 3 characters.')
          .max(24, 'Use at most 24 characters.')
          .regex(/^[a-zA-Z0-9_]+$/, 'Use only letters, numbers and _.'),
      })
      .parse(request.body);
    const current = user(userId);
    if (current.username === username) problem(400, "That's already your username.");
    const last = usernameChangedAt(userId);
    const now = Date.now();
    if (last !== null && now - last < USERNAME_CHANGE_GAP_MS)
      problem(
        429,
        `You can change your username again on ${new Date(last + USERNAME_CHANGE_GAP_MS).toUTCString()}.`,
      );
    const taken = database.sqlite
      .prepare('SELECT id FROM users WHERE username=? AND id<>?')
      .get(username, userId);
    // 0.81.1 (security): owner names are only for the people who run the server.
    if (taken || (owners.has(username.toLowerCase()) && !runsServer(userId)))
      problem(409, 'That username is taken.');
    database.sqlite
      .prepare('UPDATE users SET username=?, username_changed_at=? WHERE id=?')
      .run(username, now, userId);
    io.emit('user:updated', { userId });
    return { user: user(userId), usernameChangedAt: now };
  });
  app.patch('/api/settings', async (request) => {
    const userId = requiredUser(request);
    const body = z
      .object({
        theme: z.enum(['midnight', 'aurora', 'light']).optional(),
        accentColor: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .transform((value) => value.toUpperCase())
          .nullable()
          .optional(),
        reduceMotion: z.boolean().optional(),
        notifications: z.boolean().optional(),
        readReceipts: z.boolean().optional(),
      })
      .parse(request.body);
    const { readReceipts, ...appearance } = body;
    if (Object.keys(appearance).length) profiles.updateSettings(userId, appearance);
    if (readReceipts !== undefined) {
      socialStore.setReadReceipts(userId, readReceipts);
      for (const conversationId of conversationStore.idsForUser(userId))
        emitScope('conversation', conversationId, 'receipts:changed', {
          type: 'conversation',
          id: conversationId,
        });
    }
    return { ok: true };
  });
  app.get('/api/users', async (request) => {
    const viewerId = requiredUser(request);
    const { q } = z.object({ q: z.string().max(50).optional() }).parse(request.query);
    // 1.0.2: the search finds only people you may see (with the friends rules), never every account.
    const visible = directMessagesNeedFriendship ? new Set(socialStore.visibleIds(viewerId)) : null;
    return profiles
      .search(q ?? '')
      .filter((record) => !visible || visible.has(record.id))
      .map((record) => userSeenBy(record.id, viewerId));
  });

  app.post('/api/conversations', async (request) => {
    const userId = requiredUser(request);
    const body = z
      .object({ userIds: z.array(idSchema).min(1).max(9), name: nameText().max(60).optional() })
      .parse(request.body);
    const members = [...new Set([userId, ...body.userIds])];
    if (members.length < 2) problem(400, 'Choose at least one other user');
    for (const id of members) {
      if (!profiles.find(id)) problem(404, 'User not found');
      if (id !== userId && blockedBetween(userId, id))
        problem(
          403,
          socialStore.blocked(userId, id)
            ? 'You blocked this person. Unblock them to message them.'
            : "Couldn't start a conversation with that person.",
        );
      // 1.0.2 (feedback: "they have to add them as a friend to see them and start conversations with them"): with the
      // friends rules a new chat, direct or group, is only with friends; a direct chat you already have still opens.
      if (
        id !== userId &&
        !mayAddToGroup(userId, id) &&
        !(members.length === 2 && socialStore.shareDirectChat(userId, id))
      )
        problem(403, 'You can only start a chat with your friends. Add them as a friend first (Friends, then Add friend).');
    }
    if (members.length === 2 && hiddenChats.pinHash(userId)) {
      const other = members.find((memberId) => memberId !== userId)!;
      if (hiddenChats.hiddenDirectWith(userId, other))
        problem(423, 'This chat is hidden. Open it from Hidden chats with your PIN.');
    }
    // 0.81 (release): a new direct chat with someone who isn't your friend goes to their Message requests (or is
    // refused here, when they take none).
    const directWith = members.length === 2 ? members.find((memberId) => memberId !== userId)! : null;
    if (directWith) messageRequests.refuseNew(userId, directWith);
    const { id, created } = conversationStore.start(
      {
        id: randomUUID(),
        name: body.name ?? null,
        memberIds: members,
        createdAt: Date.now(),
      },
      userId,
    );
    if (created && directWith) messageRequests.started(id, userId, directWith);
    if (created) {
      for (const member of members) io.in(`user:${member}`).socketsJoin(room('conversation', id));
      for (const member of members) io.to(`user:${member}`).emit('navigation:updated');
    } else io.to(`user:${userId}`).emit('navigation:updated');
    return { id };
  });
  app.patch('/api/conversations/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAccess(userId, 'conversation', id);
    const body = z
      .object({
        name: nameText().min(1).max(60).optional(),
        muted: z.boolean().optional(),
        hidden: z.boolean().optional(),
        iconId: idSchema.nullable().optional(),
        // 0.53 (#8): the owner decides what the other members may do.
        membersCanAdd: z.boolean().optional(),
        membersCanEdit: z.boolean().optional(),
      })
      .parse(request.body);
    const group = database.sqlite
      .prepare(
        "SELECT owner_id, icon_path, members_can_add, members_can_edit FROM conversations WHERE id=? AND kind='group'",
      )
      .get(id) as
      | {
          owner_id: string | null;
          icon_path: string | null;
          members_can_add: number;
          members_can_edit: number;
        }
      | undefined;
    const isOwner = !group?.owner_id || group.owner_id === userId;
    // 0.53 (#23): everyone in a group may rename it and change its picture, unless the owner turned that off.
    if (
      (body.name !== undefined || body.iconId !== undefined) &&
      group &&
      !isOwner &&
      !group.members_can_edit
    )
      problem(403, 'Only the group owner can change its name and picture.');
    if (body.membersCanAdd !== undefined || body.membersCanEdit !== undefined) {
      if (!group) problem(400, 'Only group chats have these settings.');
      if (!isOwner) problem(403, 'Only the group owner can change what members may do.');
      const membersCanAdd = body.membersCanAdd ?? !!group.members_can_add;
      const membersCanEdit = body.membersCanEdit ?? !!group.members_can_edit;
      if (membersCanAdd !== !!group.members_can_add || membersCanEdit !== !!group.members_can_edit) {
        database.sqlite
          .prepare('UPDATE conversations SET members_can_add=?, members_can_edit=? WHERE id=?')
          .run(membersCanAdd ? 1 : 0, membersCanEdit ? 1 : 0, id);
        postGroupEvent(id, userId, { type: 'settings', actorId: userId, membersCanAdd, membersCanEdit });
        emitScope('conversation', id, 'navigation:updated', {});
      }
    }
    if (body.iconId !== undefined) {
      if (!group) problem(400, 'Only group chats have a picture.');
      if (body.iconId && !fileStore.ownedImage(body.iconId, userId))
        problem(400, 'Choose an image upload of 25 MiB or smaller that belongs to your account');
      database.sqlite.prepare('UPDATE conversations SET icon_path=? WHERE id=?').run(body.iconId, id);
      if (group.icon_path && group.icon_path !== body.iconId) {
        const sourceId = releaseUnusedProfileImage(group.icon_path);
        if (sourceId) drainAttachmentGarbage([sourceId]);
      }
    }
    try {
      conversationStore.patch(id, userId, { name: body.name, muted: body.muted, hidden: body.hidden });
    } catch (error) {
      if (error instanceof ConversationStorageError) problem(400, error.message);
      throw error;
    }
    if (group && body.name !== undefined)
      postGroupEvent(id, userId, { type: 'renamed', actorId: userId, name: body.name });
    if (group && body.iconId !== undefined)
      postGroupEvent(id, userId, { type: 'icon', actorId: userId, removed: body.iconId === null });
    if (group && body.hidden !== undefined && (body.name !== undefined || body.iconId !== undefined))
      conversationStore.patch(id, userId, { hidden: body.hidden });
    if (body.name !== undefined || body.iconId !== undefined)
      emitScope('conversation', id, 'navigation:updated', {});
    else io.to(`user:${userId}`).emit('navigation:updated');
    return { ok: true };
  });
  const leaveGroup = (id: string, userId: string, silent = false) => {
    // 0.50: an owner who leaves hands the group to whoever joined first.
    const group = groups.group(id);
    const newOwnerId =
      group && (group.ownerId === userId || !group.ownerId) ? groups.earliestMember(id, userId) : undefined;
    try {
      conversationStore.leave(id, userId);
    } catch (error) {
      if (error instanceof ConversationStorageError) problem(400, error.message);
      throw error;
    }
    if (group && newOwnerId) groups.setOwner(id, newOwnerId);
    if (!silent && conversationStore.memberIds(id).length)
      postGroupEvent(id, userId, { type: 'left', actorId: userId, ...(newOwnerId ? { newOwnerId } : {}) });
    dropFromGroup(id, userId);
    return newOwnerId ?? null;
  };
  app.post('/api/conversations/:id/leave', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { silent } = z.object({ silent: z.boolean().optional() }).optional().parse(request.body) ?? {};
    requireAccess(userId, 'conversation', id);
    return { ok: true, newOwnerId: leaveGroup(id, userId, silent) };
  });
  // 0.53 (#8): add your friends to a group (owner, or anyone when the owner allows it). Up to 10 people.
  app.post('/api/conversations/:id/members', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { userIds } = z.object({ userIds: z.array(idSchema).min(1).max(9) }).parse(request.body);
    requireAccess(userId, 'conversation', id);
    const group = groups.group(id);
    if (!group) problem(400, 'People can only be added to group chats.');
    if (group.ownerId && group.ownerId !== userId && !groupRules(id)?.membersCanAdd)
      problem(403, 'Only the group owner can add people to this group.');
    const current = new Set(conversationStore.memberIds(id));
    const adding = [...new Set(userIds)].filter((memberId) => !current.has(memberId));
    if (!adding.length) problem(400, "They're already in the group.");
    if (current.size + adding.length > 10) problem(400, 'A group can have up to 10 people.');
    for (const memberId of adding) {
      if (!profiles.find(memberId)) problem(404, 'User not found');
      if (blockedBetween(userId, memberId)) problem(403, "Couldn't add that person to the group.");
      if (!mayAddToGroup(userId, memberId))
        problem(
          403,
          `You can only add friends to a group. You're not friends with ${user(memberId).displayName}.`,
        );
    }
    const insert = database.sqlite.prepare(
      'INSERT OR IGNORE INTO conversation_members (conversation_id, user_id) VALUES (?, ?)',
    );
    database.sqlite.exec('BEGIN IMMEDIATE');
    try {
      for (const memberId of adding) insert.run(id, memberId);
      database.sqlite.exec('COMMIT');
    } catch (error) {
      database.sqlite.exec('ROLLBACK');
      throw error;
    }
    for (const memberId of adding) io.in(`user:${memberId}`).socketsJoin(room('conversation', id));
    postGroupEvent(id, userId, { type: 'added', actorId: userId, targetIds: adding });
    emitScope('conversation', id, 'navigation:updated', {});
    for (const memberId of adding) io.to(`user:${memberId}`).emit('navigation:updated');
    return { ok: true, added: adding };
  });
  // 0.50: the group owner can remove people and hand the group to someone else.
  app.post('/api/conversations/:id/members/:memberId/remove', async (request) => {
    const userId = requiredUser(request);
    const { id, memberId } = z.object({ id: idSchema, memberId: idSchema }).parse(request.params);
    requireAccess(userId, 'conversation', id);
    const group = groups.group(id);
    if (!group) problem(400, 'Only group chats have members to remove.');
    if (group.ownerId !== userId) problem(403, 'Only the group owner can remove people.');
    if (memberId === userId) problem(400, 'Leave the group instead.');
    if (!conversationStore.hasMember(id, memberId)) problem(404, "They aren't in this group.");
    conversationStore.leave(id, memberId);
    postGroupEvent(id, userId, { type: 'removed', actorId: userId, targetId: memberId });
    dropFromGroup(id, memberId);
    return { ok: true };
  });
  app.post('/api/conversations/:id/owner', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { userId: targetId } = z.object({ userId: idSchema }).parse(request.body);
    requireAccess(userId, 'conversation', id);
    const group = groups.group(id);
    if (!group) problem(400, 'Only group chats have an owner.');
    if (group.ownerId !== userId) problem(403, 'Only the group owner can hand the group over.');
    if (targetId === userId || !conversationStore.hasMember(id, targetId))
      problem(400, 'Choose someone in the group.');
    groups.setOwner(id, targetId);
    postGroupEvent(id, userId, { type: 'owner', actorId: userId, targetId });
    emitScope('conversation', id, 'navigation:updated', {});
    return { ok: true };
  });
  app.post('/api/conversations/:id/unread', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAccess(userId, 'conversation', id);
    conversationStore.markUnread(id, userId);
    io.to(`user:${userId}`).emit('navigation:updated');
    return { ok: true };
  });
  app.post('/api/blocks/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    if (id === userId) problem(400, 'Cannot block yourself');
    if (!profiles.find(id)) problem(404, 'User not found');
    // 0.81 (release): blocking someone declines their message requests too (unblocking leaves them declined).
    messageRequests.declineFrom(userId, id);
    for (const conversationId of conversationStore.block(userId, id)) {
      if (conversationStore.kind(conversationId) !== 'dm') continue;
      evictCallPeers('conversation', conversationId, userId);
      evictCallPeers('conversation', conversationId, id);
      scheduleLivekitReconcile('conversation', conversationId);
    }
    if (socialStore.remove(userId, id))
      for (const person of [userId, id]) io.to(`user:${person}`).emit('friends:changed');
    io.to(`user:${id}`).emit('presence:changed', { userId, online: false });
    io.to(`user:${id}`).emit('user:updated', { userId });
    io.to(`user:${userId}`).emit('navigation:updated');
    return { ok: true };
  });
  app.delete('/api/blocks/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    conversationStore.unblock(userId, id);
    io.to(`user:${id}`).emit('presence:changed', {
      userId,
      online: visiblyOnline(userId) && seesPresence(userId, id),
    });
    io.to(`user:${id}`).emit('user:updated', { userId });
    io.to(`user:${userId}`).emit('navigation:updated');
    return { ok: true };
  });
  app.get('/api/blocks', async (request) => conversationStore.blockedIds(requiredUser(request)));

  // ── Day 4: friends (separate from sharing a server) ──
  const friendsChanged = (...people: string[]) => {
    // 0.81 (release): friends now — a message request between them is settled for good.
    if (people.length === 2 && socialStore.areFriends(people[0], people[1]))
      messageRequests.forgetBetween(people[0], people[1]);
    for (const person of people) io.to(`user:${person}`).emit('friends:changed');
    // 0.40: becoming (or no longer being) friends changes whether you see each other online.
    for (const person of people)
      for (const other of people)
        if (person !== other) {
          io.to(`user:${other}`).emit('presence:changed', {
            userId: person,
            online: visiblyOnline(person) && seesPresence(person, other),
          });
          io.to(`user:${other}`).emit('user:updated', { userId: person });
        }
  };
  app.get('/api/friends', async (request) => socialStore.friends(requiredUser(request)));
  app.post(
    '/api/friends/requests',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: clientRateLimitKey } } },
    async (request) => {
      const userId = requiredUser(request);
      const { username } = z.object({ username: z.string().trim().min(1).max(40) }).parse(request.body);
      const otherId = socialStore.userIdByUsername(username);
      if (!otherId) problem(404, 'No one here has that username. Check the spelling.');
      if (otherId === userId) problem(400, "That's you!");
      // Don't reveal a block: the same answer as for a request that can't be sent.
      if (blockedBetween(userId, otherId)) problem(403, "Couldn't send a friend request to that person.");
      const result = socialStore.request(userId, otherId, Date.now());
      if (result === 'already-friends') problem(409, "You're already friends.");
      if (result === 'already-sent') problem(409, 'You already sent them a request.');
      friendsChanged(userId, otherId);
      if (result === 'sent')
        io.to(`user:${otherId}`).emit('friends:request', {
          fromId: userId,
          displayName: user(userId).displayName,
        });
      return { status: result, userId: otherId };
    },
  );
  app.post('/api/friends/:id/accept', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    if (!socialStore.accept(userId, id, Date.now())) problem(404, 'That request is gone.');
    friendsChanged(userId, id);
    io.to(`user:${id}`).emit('friends:accepted', { userId, displayName: user(userId).displayName });
    return { ok: true };
  });
  app.delete('/api/friends/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    socialStore.remove(userId, id);
    friendsChanged(userId, id);
    return { ok: true };
  });
  // 0.40: hidden chats behind a PIN.
  const pinSchema = z.string().regex(/^\d{4,8}$/, 'Use 4 to 8 digits for your PIN.');
  const pinLimit = {
    config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: clientRateLimitKey } },
  };
  const checkPin = async (userId: string, pin: string | undefined) => {
    const stored = hiddenChats.pinHash(userId);
    if (!stored) return true;
    return !!pin && /^\d{4,8}$/.test(pin) && (await verifyPassword(pin, stored));
  };
  app.put('/api/hidden-chats/pin', pinLimit, async (request) => {
    const userId = requiredUser(request);
    const { pin, currentPin } = z
      .object({ pin: pinSchema, currentPin: z.string().max(8).optional() })
      .parse(request.body);
    if (!(await checkPin(userId, currentPin))) problem(403, 'That PIN is wrong.');
    // The decoy must never open the real chats.
    const decoy = decoyHash(userId);
    if (decoy && (await verifyPassword(pin, decoy)))
      problem(400, 'That is your decoy PIN — pick a different one.');
    hiddenChats.setPinHash(userId, await hashPassword(pin));
    io.to(`user:${userId}`).emit('navigation:updated', { reason: 'hidden' });
    return { ok: true };
  });
  app.post('/api/hidden-chats/pin/remove', pinLimit, async (request) => {
    const userId = requiredUser(request);
    const { pin } = z.object({ pin: z.string().max(8) }).parse(request.body);
    if (!(await checkPin(userId, pin))) problem(403, 'That PIN is wrong.');
    hiddenChats.setPinHash(userId, null);
    decoyWrite.run(userId, null);
    io.to(`user:${userId}`).emit('navigation:updated', { reason: 'hidden' });
    return { ok: true };
  });
  // 0.50: forgot the PIN? Your account password sets a new one.
  app.post('/api/hidden-chats/pin/reset', pinLimit, async (request) => {
    const userId = requiredUser(request);
    const { password, pin } = z
      .object({ password: z.string().min(1).max(200), pin: pinSchema })
      .parse(request.body);
    const row = database.sqlite.prepare('SELECT password_hash FROM users WHERE id=?').get(userId) as
      { password_hash: string } | undefined;
    if (!row || !(await verifyPassword(password, row.password_hash))) problem(403, 'That password is wrong.');
    hiddenChats.setPinHash(userId, await hashPassword(pin));
    // A forgotten PIN starts over: the decoy PIN goes too (it could be the new PIN).
    decoyWrite.run(userId, null);
    io.to(`user:${userId}`).emit('navigation:updated', { reason: 'hidden' });
    return { ok: true };
  });
  // 0.59 (#26): a decoy PIN opens made-up chats (the app makes them) instead of the hidden ones.
  const decoyRead = database.sqlite.prepare('SELECT decoy_pin_hash FROM user_settings WHERE user_id=?');
  const decoyWrite = database.sqlite.prepare(
    'INSERT INTO user_settings (user_id, decoy_pin_hash) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET decoy_pin_hash=excluded.decoy_pin_hash',
  );
  const decoyHash = (userId: string) =>
    (decoyRead.get(userId) as { decoy_pin_hash: string | null } | undefined)?.decoy_pin_hash ?? null;
  /** Which PIN this is: the real one, the decoy, or neither (both are always checked, so it takes as long). */
  let spareHash: Promise<string> | undefined;
  const whichPin = async (userId: string, pin: string) => {
    const real = hiddenChats.pinHash(userId);
    const decoy = decoyHash(userId);
    const valid = /^\d{4,8}$/.test(pin);
    // A missing PIN is checked against a spare hash, so having a decoy or not takes the same time.
    const spare = await (spareHash ??= hashPassword('spare-pin'));
    const [isReal, isDecoy] = await Promise.all([
      valid && verifyPassword(pin, real ?? spare),
      valid && verifyPassword(pin, decoy ?? spare),
    ]);
    return isReal && real ? 'real' : isDecoy && decoy ? 'decoy' : null;
  };
  const hiddenConversations = (userId: string) => {
    const ids = new Set(hiddenChats.hiddenIds(userId));
    return conversationStore
      .list(userId)
      .filter((record) => ids.has(record.id))
      .map((record) => conversationDTO(record, userId));
  };
  app.post('/api/hidden-chats/open', pinLimit, async (request): Promise<Conversation[]> => {
    const userId = requiredUser(request);
    const { pin } = z.object({ pin: z.string().max(8) }).parse(request.body);
    if (!hiddenChats.pinHash(userId)) problem(400, 'Set a PIN for hidden chats first (Settings → Privacy).');
    const which = await whichPin(userId, pin);
    if (!which) problem(403, 'That PIN is wrong.');
    // Older apps don't know decoys: the decoy PIN shows them no hidden chats at all.
    return which === 'real' ? hiddenConversations(userId) : [];
  });
  app.post('/api/hidden-chats/unlock', pinLimit, async (request) => {
    const userId = requiredUser(request);
    const { pin } = z
      .object({ pin: z.string().max(8) })
      .strict()
      .parse(request.body);
    if (!hiddenChats.pinHash(userId)) problem(400, 'Set a PIN for hidden chats first (Settings → Privacy).');
    const which = await whichPin(userId, pin);
    if (!which) problem(403, 'That PIN is wrong.');
    return which === 'real'
      ? { conversations: hiddenConversations(userId), decoy: false }
      : { conversations: [], decoy: true };
  });
  app.put('/api/hidden-chats/decoy', pinLimit, async (request) => {
    const userId = requiredUser(request);
    const { pin, realPin } = z
      .object({ pin: pinSchema, realPin: z.string().max(8) })
      .strict()
      .parse(request.body);
    if (!hiddenChats.pinHash(userId)) problem(400, 'Set your real PIN first.');
    if (!(await checkPin(userId, realPin))) problem(403, 'Your real PIN is wrong.');
    if (await checkPin(userId, pin)) problem(400, 'The decoy PIN must be different from your real PIN.');
    decoyWrite.run(userId, await hashPassword(pin));
    io.to(`user:${userId}`).emit('navigation:updated', { reason: 'hidden' });
    return { ok: true };
  });
  app.post('/api/hidden-chats/decoy/remove', pinLimit, async (request) => {
    const userId = requiredUser(request);
    const { realPin } = z
      .object({ realPin: z.string().max(8) })
      .strict()
      .parse(request.body);
    if (!(await checkPin(userId, realPin))) problem(403, 'Your real PIN is wrong.');
    decoyWrite.run(userId, null);
    io.to(`user:${userId}`).emit('navigation:updated', { reason: 'hidden' });
    return { ok: true };
  });
  // Day 4: hide (or show again) your read receipts from one person.
  app.put('/api/privacy/read-receipts/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { hidden } = z.object({ hidden: z.boolean() }).parse(request.body);
    if (id === userId || !profiles.find(id)) problem(400, 'Choose someone else');
    socialStore.setReceiptsHidden(userId, id, hidden);
    for (const conversationId of conversationStore.idsForUser(userId))
      if (conversationStore.memberIds(conversationId).includes(id))
        emitScope('conversation', conversationId, 'receipts:changed', {
          type: 'conversation',
          id: conversationId,
        });
    return { receiptsHiddenFrom: socialStore.receiptsHiddenFrom(userId) };
  });
  // Day 4: notes to self — a direct conversation with only you in it.
  app.post('/api/conversations/self', async (request) => {
    const userId = requiredUser(request);
    let id = socialStore.selfConversation(userId);
    if (id) socialStore.unhide(id, userId);
    else {
      id = randomUUID();
      socialStore.createSelfConversation(id, userId, Date.now());
      io.in(`user:${userId}`).socketsJoin(room('conversation', id));
    }
    io.to(`user:${userId}`).emit('navigation:updated');
    return { id };
  });
  // 0.53 (#26): empty Notes to self in one go (pictures and files included).
  app.post('/api/conversations/self/clear', async (request) => {
    const userId = requiredUser(request);
    const id = socialStore.selfConversation(userId);
    if (!id) return { ok: true, removed: 0 };
    const ids = (
      database.sqlite
        .prepare(
          "SELECT id FROM messages WHERE scope_type='conversation' AND scope_id=? AND deleted_at IS NULL AND (kind IS NULL OR kind<>'call')",
        )
        .all(id) as { id: string }[]
    ).map((row) => row.id);
    const now = Date.now();
    let last: StoredMessage | undefined;
    for (const messageId of ids) {
      const stored = messageStore.active(messageId);
      if (!stored || stored.author_id !== userId) continue;
      const fileSources = messageStore.remove(messageId, now, () => {
        mentionStore.clear(messageId, true);
        return releaseMessageAttachments(messageId);
      });
      drainAttachmentGarbage(fileSources);
      last = stored;
      emitMessageChanged(stored, messageId);
    }
    if (last) io.to(`user:${userId}`).emit('navigation:updated');
    return { ok: true, removed: ids.length };
  });

  const membershipCount = database.sqlite.prepare('SELECT COUNT(*) AS n FROM server_members WHERE user_id=?');
  const membershipsFull = (userId: string) =>
    (membershipCount.get(userId) as { n: number }).n >= MAX_SERVER_MEMBERSHIPS;
  const membershipsFullText = `You're in ${MAX_SERVER_MEMBERSHIPS} servers, the most one account can. Leave one first.`;
  app.post('/api/servers', async (request) => {
    const userId = requiredUser(request);
    const { name, templateId } = z
      .object({
        name: nameText().min(2).max(60),
        // 0.66 (old plan #10): start from a template (its channels, sections, roles and theme).
        templateId: z.string().min(1).max(64).optional(),
      })
      .parse(request.body);
    const template = templateId ? (serverTemplates.find(templateId) ?? problem(404, 'Template not found')) : null;
    // 0.81.1 (security): templates published before the caps can hold more.
    if (template && (template.channels.length > MAX_SERVER_CHANNELS || template.roles.length > MAX_SERVER_ROLES))
      problem(
        400,
        `This template has more than ${MAX_SERVER_CHANNELS} channels or ${MAX_SERVER_ROLES} roles, the most a server can have`,
      );
    if (ownedServerNames.all(userId).length >= MAX_OWNED_SERVERS)
      problem(
        403,
        `You own ${MAX_OWNED_SERVERS} servers, the most one account can. Delete one or hand it to someone first.`,
      );
    if (membershipsFull(userId)) problem(403, membershipsFullText);
    const id = randomUUID(),
      now = Date.now();
    const channelIds = serverStore.create({
      id,
      name,
      ownerId: userId,
      channelId: randomUUID(),
      now,
      channels: template?.channels,
    });
    if (template) {
      for (const entry of template.roles) {
        const roleId = randomUUID();
        serverStore.addRole({ id: roleId, serverId: id, name: entry.name, now });
        if (entry.tempRooms) serverStore.patchRole(id, roleId, { tempRooms: true });
      }
      if (template.theme) {
        const fonts: Record<string, ChannelFont> = {};
        for (const [position, font] of Object.entries(template.theme.fonts)) {
          const channelId = channelIds[Number(position)];
          if (channelId) fonts[channelId] = font;
        }
        serverThemes.start(id, { ...template.theme, fonts });
      }
    }
    const channelId =
      channelIds.find((_, index) => (template?.channels[index]?.type ?? 'text') === 'text') ?? channelIds[0];
    io.in(`user:${userId}`).socketsJoin(`server:${id}`);
    for (const each of channelIds) io.in(`user:${userId}`).socketsJoin(room('channel', each));
    io.to(`user:${userId}`).emit('navigation:updated');
    return { id, channelId };
  });
  app.patch('/api/servers/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    // 0.65 (Day 1): owners and admins also set the server's picture (null takes it away).
    const body = z
      .object({ name: nameText().min(2).max(60).optional(), iconId: idSchema.nullable().optional() })
      .strict()
      .refine((value) => value.name !== undefined || value.iconId !== undefined, 'Nothing to change')
      .parse(request.body);
    if (body.name !== undefined) serverStore.rename(id, body.name);
    if (body.iconId !== undefined) {
      const current = (serverIconOf.get(id) as { icon_path: string | null } | undefined)?.icon_path ?? null;
      // Another admin may keep the picture someone else chose; a new one must be your own upload.
      if (body.iconId && body.iconId !== current && !fileStore.ownedImage(body.iconId, userId))
        problem(400, 'Choose a picture of 25 MiB or smaller that you uploaded');
      database.sqlite.prepare('UPDATE servers SET icon_path=? WHERE id=?').run(body.iconId, id);
      if (current && current !== body.iconId) releaseServerIcon(current);
    }
    io.to(`server:${id}`).emit('navigation:updated');
    return { ok: true };
  });
  // 0.59 (#18): "never ends" and "no limit" are stored as far-away numbers and shown as null.
  const INVITE_NEVER = Date.UTC(9999, 0, 1);
  const INVITE_UNLIMITED = 1_000_000_000;
  const INVITE_MINUTES = [30, 60, 360, 720, 1440, 10_080, 43_200];
  const INVITE_USES = [1, 5, 10, 20, 25, 50, 100];
  const inviteSummary = (invite: StoredServerInvite, now: number) => ({
    code: invite.code,
    createdBy: invite.createdBy,
    expiresAt: invite.expiresAt >= INVITE_NEVER ? null : invite.expiresAt,
    maxUses: invite.maxUses >= INVITE_UNLIMITED ? null : invite.maxUses,
    uses: invite.uses,
    remainingUses: invite.maxUses >= INVITE_UNLIMITED ? null : Math.max(0, invite.maxUses - invite.uses),
    active: invite.expiresAt > now && invite.uses < invite.maxUses,
  });
  const emitInvitesChanged = (serverId: string) => {
    for (const userId of serverStore.adminIds(serverId))
      io.to(`user:${userId}`).emit('invites:changed', { serverId });
  };
  app.get('/api/servers/:id/invites', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const now = Date.now();
    return serverStore.invites(id).map((invite) => inviteSummary(invite, now));
  });
  app.post('/api/servers/:id/invites', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    // 0.59 (#18): temporary links — how long they work and how many people can use them (null = no limit).
    const options = z
      .object({
        minutes: z
          .number()
          .int()
          .refine((value) => INVITE_MINUTES.includes(value))
          .nullable()
          .optional(),
        maxUses: z
          .number()
          .int()
          .refine((value) => INVITE_USES.includes(value))
          .nullable()
          .optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const now = Date.now();
    const expiresAt =
      options.minutes === null ? INVITE_NEVER : now + (options.minutes ?? 7 * 24 * 60) * 60_000;
    const maxUses = options.maxUses === null ? INVITE_UNLIMITED : (options.maxUses ?? 20);
    let code = '';
    let inserted = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      code = randomBytes(16).toString('hex').toUpperCase();
      inserted = serverStore.addInvite({
        code,
        serverId: id,
        createdBy: userId,
        expiresAt,
        maxUses,
        uses: 0,
      });
      if (inserted) break;
    }
    if (!inserted) problem(503, 'Could not create an invite code');
    emitInvitesChanged(id);
    return inviteSummary({ code, serverId: id, createdBy: userId, expiresAt, maxUses, uses: 0 }, now);
  });
  app.delete('/api/servers/:id/invites/:code', async (request) => {
    const userId = requiredUser(request);
    const { id, code } = z.object({ id: idSchema, code: inviteCodeSchema }).parse(request.params);
    requireAdmin(userId, id);
    if (!serverStore.revokeInvite(id, code)) problem(404, 'Invite not found');
    emitInvitesChanged(id);
    return { ok: true };
  });
  app.post('/api/invites/:code/join', async (request, reply) => {
    const userId = requiredUser(request);
    const { code } = z.object({ code: inviteCodeSchema }).parse(request.params);
    // 0.59 (#27): a question to answer first, and/or an admin who lets people in.
    const { answer } = z.object({ answer: z.string().trim().max(200).optional() }).parse(request.body ?? {});
    // 0.81.1 (security): before the join rules, so a full account doesn't wait for an approval it can't use.
    const target = inviteByCode.get(code) as { server_id: string } | undefined;
    if (target && !role(userId, target.server_id) && membershipsFull(userId)) problem(403, membershipsFullText);
    const gate = joinGate(userId, code, answer);
    if (gate) return reply.code(gate.status).send(gate.body);
    const inviter = moderation.inviter(code);
    const { serverId, joined } = serverStore.joinInvite(userId, code, Date.now());
    if (joined) {
      moderation.recordJoin(serverId, userId, code, inviter);
      emitInvitesChanged(serverId);
      io.to(`server:${serverId}`).emit('navigation:updated');
    }
    io.in(`user:${userId}`).socketsJoin(`server:${serverId}`);
    syncUserChannelRooms(serverId, userId);
    if (joined) bots.joined(serverId, userId);
    return { serverId };
  });
  // 0.59 (#27): join rules — admins' approval, and a question (with an expected answer, or one they read).
  const joinRulesRead = database.sqlite.prepare(
    'SELECT approval, question, answer FROM server_join_rules WHERE server_id=?',
  );
  const joinRulesWrite = database.sqlite.prepare(
    `INSERT INTO server_join_rules (server_id, approval, question, answer) VALUES (?, ?, ?, ?)
     ON CONFLICT(server_id) DO UPDATE SET approval=excluded.approval, question=excluded.question, answer=excluded.answer`,
  );
  const inviteByCode = database.sqlite.prepare(
    'SELECT server_id, expires_at, uses, max_uses FROM server_invites WHERE code=?',
  );
  const useInvite = database.sqlite.prepare(
    'UPDATE server_invites SET uses=uses+1 WHERE code=? AND uses<max_uses AND expires_at>?',
  );
  const requestWrite = database.sqlite.prepare(
    'INSERT OR IGNORE INTO server_join_requests (server_id, user_id, answer, created_at) VALUES (?, ?, ?, ?)',
  );
  const requestRead = database.sqlite.prepare(
    'SELECT 1 FROM server_join_requests WHERE server_id=? AND user_id=?',
  );
  const requestList = database.sqlite.prepare(
    'SELECT user_id, answer, created_at FROM server_join_requests WHERE server_id=? ORDER BY created_at',
  );
  const requestCount = database.sqlite.prepare(
    'SELECT COUNT(*) AS n FROM server_join_requests WHERE server_id=?',
  );
  const requestDelete = database.sqlite.prepare(
    'DELETE FROM server_join_requests WHERE server_id=? AND user_id=?',
  );
  const memberAdd = database.sqlite.prepare(
    "INSERT OR IGNORE INTO server_members (server_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
  );
  const serverName = database.sqlite.prepare('SELECT name FROM servers WHERE id=?');
  const joinRules = (serverId: string): JoinRules => {
    const row = joinRulesRead.get(serverId) as
      { approval: number; question: string; answer: string } | undefined;
    return { approval: !!row?.approval, question: row?.question ?? '', answer: row?.answer ?? '' };
  };
  const sameAnswer = (a: string, b: string) =>
    a.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') ===
    b.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  const wrongAnswers = new Map<string, number[]>();
  const emitJoinRequests = (serverId: string, added = false) => {
    for (const adminId of serverStore.adminIds(serverId)) {
      io.to(`user:${adminId}`).emit('join-requests:changed', { serverId, added });
      io.to(`user:${adminId}`).emit('navigation:updated');
    }
  };
  /** Stops a join that must answer a question or wait for approval; null lets it through. */
  const joinGate = (userId: string, code: string, answer: string | undefined) => {
    const invite = inviteByCode.get(code) as
      { server_id: string; expires_at: number; uses: number; max_uses: number } | undefined;
    const now = Date.now();
    if (!invite || invite.expires_at <= now || invite.uses >= invite.max_uses) return null; // the normal refusal
    const serverId = invite.server_id;
    if (role(userId, serverId) || serverStore.isBanned(serverId, userId, now)) return null;
    const rules = joinRules(serverId);
    if (!rules.question && !rules.approval) return null;
    const name = (serverName.get(serverId) as { name: string } | undefined)?.name ?? 'this server';
    if (requestRead.get(serverId, userId))
      return { status: 202, body: { pending: true, serverId, serverName: name } };
    if (rules.question) {
      if (!answer)
        return {
          status: 428,
          body: { error: 'Answer the question to join.', question: rules.question, serverName: name },
        };
      if (rules.answer) {
        // Counted before comparing, so after 5 wrong tries even the right answer waits (no guessing oracle).
        const recent = (wrongAnswers.get(`${userId}:${serverId}`) ?? []).filter(
          (at) => now - at < 10 * 60_000,
        );
        if (recent.length >= 5)
          return {
            status: 429,
            body: { error: 'Too many tries — wait a few minutes.', question: rules.question },
          };
        if (!sameAnswer(answer, rules.answer)) {
          recent.push(now);
          wrongAnswers.set(`${userId}:${serverId}`, recent);
          if (wrongAnswers.size > 10_000) wrongAnswers.delete(wrongAnswers.keys().next().value!);
          return {
            status: 403,
            body: { error: "That's not the answer they're looking for.", question: rules.question },
          };
        }
      }
    }
    if (!rules.approval) return null;
    // Waiting for an admin uses up one use of the link, like joining would.
    if (!useInvite.run(code, now).changes) return null;
    requestWrite.run(serverId, userId, answer ?? '', now);
    emitInvitesChanged(serverId);
    emitJoinRequests(serverId, true);
    return { status: 202, body: { pending: true, serverId, serverName: name } };
  };
  app.put('/api/servers/:id/join-rules', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const body = z
      .object({
        approval: z.boolean(),
        question: z.string().trim().max(200),
        answer: z.string().trim().max(100),
      })
      .strict()
      .parse(request.body);
    if (body.answer && !body.question) problem(400, 'Write the question too.');
    joinRulesWrite.run(id, +body.approval, body.question, body.answer);
    io.to(`server:${id}`).emit('navigation:updated');
    return joinRules(id);
  });
  app.get('/api/servers/:id/join-requests', async (request): Promise<JoinRequest[]> => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    return (requestList.all(id) as { user_id: string; answer: string; created_at: number }[]).flatMap(
      (row) =>
        profiles.find(row.user_id)
          ? [{ user: user(row.user_id), answer: row.answer, createdAt: row.created_at }]
          : [],
    );
  });
  app.post('/api/servers/:id/join-requests/:memberId', async (request) => {
    const userId = requiredUser(request);
    const { id, memberId } = z.object({ id: idSchema, memberId: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const { approve } = z.object({ approve: z.boolean() }).strict().parse(request.body);
    // 0.81.1 (security): the request stays, so they can be let in once they've left a server.
    if (approve && requestRead.get(id, memberId) && !role(memberId, id) && membershipsFull(memberId))
      problem(409, `They're in ${MAX_SERVER_MEMBERSHIPS} servers, the most one account can, so they must leave one first.`);
    if (!requestDelete.run(id, memberId).changes) problem(404, 'That request is gone.');
    const name = (serverName.get(id) as { name: string } | undefined)?.name ?? 'the server';
    if (approve && !serverStore.isBanned(id, memberId, Date.now())) {
      const added = memberAdd.run(id, memberId, Date.now()).changes;
      io.in(`user:${memberId}`).socketsJoin(`server:${id}`);
      syncUserChannelRooms(id, memberId);
      io.to(`server:${id}`).emit('navigation:updated');
      if (added) bots.joined(id, memberId);
    }
    io.to(`user:${memberId}`).emit('join-request:answered', {
      serverId: id,
      serverName: name,
      approved: approve,
    });
    io.to(`user:${memberId}`).emit('navigation:updated');
    emitJoinRequests(id);
    return { ok: true };
  });
  // Session 5: what an invite code leads to, for the preview card in chats.
  app.get(
    '/api/invites/:code',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: clientRateLimitKey } } },
    async (request) => {
      // 0.73: signed out too — an invite link's page shows where it leads (Day 2 item 11).
      const userId = request.userId;
      const { code } = z.object({ code: inviteCodeSchema }).parse(request.params);
      const preview = extrasStore.invitePreview(code, Date.now());
      if (!preview) problem(404, 'Invite expired or invalid');
      const memberIds = extrasStore.memberIds(preview.serverId);
      return {
        serverId: preview.serverId,
        name: preview.name,
        members: preview.members,
        online: memberIds.filter((id) => (io.sockets.adapter.rooms.get(`user:${id}`)?.size ?? 0) > 0).length,
        joined: !!userId && memberIds.includes(userId),
      };
    },
  );
  // Session 5: the owner deletes a server after confirming their password.
  app.delete(
    '/api/servers/:id',
    { config: { rateLimit: { max: 6, timeWindow: '1 minute', keyGenerator: clientRateLimitKey } } },
    async (request) => {
      const userId = requiredUser(request);
      const { id } = z.object({ id: idSchema }).parse(request.params);
      const { password } = z.object({ password: z.string().min(1).max(128) }).parse(request.body);
      if (role(userId, id) !== 'owner') problem(403, 'Only the owner can delete this server');
      const credential = accounts.credentialForId(userId);
      if (!credential || !(await verifyPassword(password, credential.passwordHash)))
        problem(401, 'That password is not right');
      const memberIds = extrasStore.memberIds(id);
      const icon = (serverIconOf.get(id) as { icon_path: string | null } | undefined)?.icon_path;
      for (const channel of serverStore.channels(id)) {
        serverStore.removeChannel(channel.id, releaseMessageAttachments);
        io.in(`server:${id}`).socketsLeave(scopeRooms('channel', channel.id));
        evictCallPeers('channel', channel.id);
        if (livekitService)
          void livekitService.deleteRoom(livekitRoom('channel', channel.id)).catch(reportLivekitError);
      }
      extrasStore.deleteServer(id);
      if (icon) releaseServerIcon(icon);
      await drainPendingAttachmentGarbage();
      io.in(`server:${id}`).socketsLeave(`server:${id}`);
      for (const memberId of memberIds) io.to(`user:${memberId}`).emit('navigation:updated');
      return { ok: true };
    },
  );
  // ── Session 5: broadcasts ──
  // A broadcast is a temporary voice channel in a "LIVE" category: everyone in the server is told,
  // anyone can watch and listen, only the host, owners/admins and people they allow can talk.
  // State lives in memory; the channel is removed when the broadcast ends (or after a restart).
  type Broadcast = {
    channelId: string;
    serverId: string;
    name: string;
    hostId: string;
    startedAt: number;
    speakers: Set<string>;
    emptySince: number | null;
    /** 0.59 (#15): listeners who raised a hand to speak. */
    hands: Set<string>;
  };
  const broadcasts = new Map<string, Broadcast>();
  const broadcastInfo = (entry: Broadcast): BroadcastInfo => ({
    channelId: entry.channelId,
    serverId: entry.serverId,
    name: entry.name,
    hostId: entry.hostId,
    startedAt: entry.startedAt,
    speakerIds: [...entry.speakers],
    hands: [...entry.hands],
  });
  // 0.81.1 (security): the controls follow the current role, so a host who was kicked, banned or made a plain member
  // mid-broadcast loses them (only owners and admins start one; hostId is only shown).
  const broadcastStaff = (userId: string, entry: Broadcast) =>
    ['owner', 'admin'].includes(role(userId, entry.serverId) ?? '');
  const canSpeakInChannel = (userId: string, channelId: string) => {
    const entry = broadcasts.get(channelId);
    return !entry || broadcastStaff(userId, entry) || entry.speakers.has(userId);
  };
  // 0.81.1 (security): LiveKit lets someone speak only as the direct (mesh) path lets them in: not while timed out or
  // before they accept the server rules (they still listen).
  const maySpeakInChannel = (userId: string, channelId: string) => {
    const serverId = serverStore.channel(channelId)?.server_id;
    return !!serverId && canSpeakInChannel(userId, channelId) && !moderation.postRefusal(userId, serverId);
  };
  const endBroadcast = async (entry: Broadcast) => {
    if (broadcasts.get(entry.channelId) !== entry) return;
    broadcasts.delete(entry.channelId);
    io.to(`server:${entry.serverId}`).emit('broadcast:ended', {
      channelId: entry.channelId,
      serverId: entry.serverId,
    });
    try {
      serverStore.removeChannel(entry.channelId, releaseMessageAttachments);
    } catch {
      // Already gone with its server.
    }
    await drainPendingAttachmentGarbage();
    io.in(`server:${entry.serverId}`).socketsLeave(scopeRooms('channel', entry.channelId));
    evictCallPeers('channel', entry.channelId);
    if (livekitService)
      void livekitService.deleteRoom(livekitRoom('channel', entry.channelId)).catch(reportLivekitError);
    io.to(`server:${entry.serverId}`).emit('navigation:updated');
  };
  // Leftover broadcast channels from before a restart, and broadcasts nobody watches for 5 minutes.
  for (const channelId of extrasStore.voiceChannelsIn(BROADCAST_CATEGORY))
    try {
      serverStore.removeChannel(channelId, releaseMessageAttachments);
    } catch {
      // Ignore: cleanup only.
    }
  const broadcastSweep = setInterval(() => {
    for (const entry of broadcasts.values()) {
      const watching = voiceRooms.get(voiceKey('channel', entry.channelId))?.members.size ?? 0;
      if (watching) entry.emptySince = null;
      else if (entry.emptySince === null) entry.emptySince = Date.now();
      else if (Date.now() - entry.emptySince > 5 * 60_000) void endBroadcast(entry);
    }
  }, 30_000);
  broadcastSweep.unref();
  const setLivekitSpeaking = (channelId: string, userId: string, speak: boolean) => {
    if (!livekitService) return;
    void livekitService
      .updateParticipant(livekitRoom('channel', channelId), `nexus-user-${userId}`, undefined, {
        canPublish: speak,
        canSubscribe: true,
        canPublishData: false,
      })
      .catch(() => undefined);
  };
  app.post('/api/servers/:id/broadcasts', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(request.body);
    if ([...broadcasts.values()].filter((entry) => entry.serverId === id).length >= 3)
      problem(409, 'This server already has three live broadcasts');
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'broadcast';
    const channelId = randomUUID();
    serverStore.addChannel({
      id: channelId,
      serverId: id,
      name: slug,
      type: 'voice',
      category: BROADCAST_CATEGORY,
      private: false,
      now: Date.now(),
    });
    const entry: Broadcast = {
      channelId,
      serverId: id,
      name,
      hostId: userId,
      startedAt: Date.now(),
      speakers: new Set(),
      emptySince: null,
      hands: new Set(),
    };
    broadcasts.set(channelId, entry);
    syncServerChannelRooms(id);
    io.to(`server:${id}`).emit('broadcast:started', broadcastInfo(entry));
    io.to(`server:${id}`).emit('navigation:updated');
    return broadcastInfo(entry);
  });
  app.delete('/api/broadcasts/:channelId', async (request) => {
    const userId = requiredUser(request);
    const { channelId } = z.object({ channelId: idSchema }).parse(request.params);
    const entry = broadcasts.get(channelId);
    if (!entry) problem(404, 'This broadcast already ended');
    if (!broadcastStaff(userId, entry)) problem(403, 'Only the host or an admin can end the broadcast');
    await endBroadcast(entry);
    return { ok: true };
  });
  app.post('/api/broadcasts/:channelId/speakers/:memberId', async (request) => {
    const userId = requiredUser(request);
    const { channelId, memberId } = z
      .object({ channelId: idSchema, memberId: idSchema })
      .parse(request.params);
    const { speak } = z.object({ speak: z.boolean() }).parse(request.body);
    const entry = broadcasts.get(channelId);
    if (!entry) problem(404, 'This broadcast already ended');
    if (!broadcastStaff(userId, entry)) problem(403, 'Only the host or an admin can choose speakers');
    if (speak && !role(memberId, entry.serverId)) problem(404, 'Member not found');
    if (speak) entry.speakers.add(memberId);
    else entry.speakers.delete(memberId);
    entry.hands.delete(memberId);
    setLivekitSpeaking(channelId, memberId, maySpeakInChannel(memberId, channelId));
    io.to(`server:${entry.serverId}`).emit('broadcast:state', broadcastInfo(entry));
    return broadcastInfo(entry);
  });
  // 0.59 (#15): listeners raise a hand; the host (or an owner/admin) lets them speak or lowers it.
  app.post('/api/broadcasts/:channelId/hand', async (request) => {
    const userId = requiredUser(request);
    const { channelId } = z.object({ channelId: idSchema }).parse(request.params);
    const body = z.object({ raised: z.boolean(), userId: idSchema.optional() }).strict().parse(request.body);
    const entry = broadcasts.get(channelId);
    if (!entry) problem(404, 'This broadcast already ended');
    const target = body.userId ?? userId;
    if (target !== userId && !broadcastStaff(userId, entry))
      problem(403, 'Only the host or an admin can lower hands');
    if (!role(target, entry.serverId)) problem(403, "You're not in this server.");
    if (body.raised) {
      if (target !== userId) problem(400, 'Only you can raise your own hand');
      if (canSpeakInChannel(userId, channelId)) problem(400, 'You can already speak');
      if (entry.hands.size >= 200) problem(429, 'Too many hands are up');
      entry.hands.add(userId);
    } else entry.hands.delete(target);
    io.to(`server:${entry.serverId}`).emit('broadcast:state', broadcastInfo(entry));
    return broadcastInfo(entry);
  });
  app.post('/api/servers/:id/channels', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const body = z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .regex(/^[a-zA-Z0-9_-]+$/),
        type: z.enum(['text', 'voice']),
        category: z.string().trim().min(1).max(40).default('GENERAL'),
        private: z.boolean().default(false),
      })
      .parse(request.body);
    if (body.category.toUpperCase() === BROADCAST_CATEGORY)
      problem(400, 'That category name is kept for live broadcasts');
    if (serverStore.channels(id).length >= MAX_SERVER_CHANNELS)
      problem(409, `A server can have up to ${MAX_SERVER_CHANNELS} channels`);
    const channelId = randomUUID();
    serverStore.addChannel({ id: channelId, serverId: id, ...body, now: Date.now() });
    syncServerChannelRooms(id);
    io.to(`server:${id}`).emit('navigation:updated');
    return { id: channelId };
  });
  app.post('/api/servers/:id/channels/order', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const { channelIds, categoryUpdates = [] } = z
      .object({
        channelIds: z.array(idSchema),
        categoryUpdates: z
          .array(
            z.object({
              id: idSchema,
              category: z.string().trim().min(1).max(40),
            }),
          )
          .optional(),
      })
      .parse(request.body);
    serverStore.orderChannels(id, channelIds, categoryUpdates);
    syncServerChannelRooms(id);
    io.to(`server:${id}`).emit('navigation:updated');
    return { ok: true };
  });
  app.patch('/api/servers/:id/categories', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const { from, to } = z
      .object({
        from: z.string().trim().min(1).max(40),
        to: z.string().trim().min(1).max(40),
      })
      .parse(request.body);
    const changed = serverStore.renameCategory(id, from, to);
    if (changed) io.to(`server:${id}`).emit('navigation:updated');
    return { ok: true, changed };
  });
  app.patch('/api/channels/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const channel = serverStore.channel(id);
    if (!channel) problem(404, 'Channel not found');
    requireAdmin(userId, channel.server_id);
    const body = z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(40)
          .regex(/^[a-zA-Z0-9_-]+$/)
          .optional(),
        category: z.string().trim().min(1).max(40).optional(),
        topic: z.string().max(300).optional(),
        position: z.number().int().min(0).max(1000).optional(),
      })
      .parse(request.body);
    serverStore.patchChannel(id, body);
    syncServerChannelRooms(channel.server_id);
    io.to(`server:${channel.server_id}`).emit('navigation:updated');
    return { ok: true };
  });
  app.get('/api/channels/:id/mentionable-users', async (request): Promise<User[]> => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const channel = serverStore.channel(id);
    if (!channel) problem(404, 'Channel not found');
    if (!channelPolicy(userId, id).view) problem(403, 'You cannot access this channel');
    if (channel.type !== 'text') problem(400, 'Text channel required');
    return serverStore
      .memberIds(channel.server_id)
      .filter((memberId) => channelPolicy(memberId, id).view && !blockedBetween(userId, memberId))
      .map((memberId) => userSeenBy(memberId, userId));
  });
  const categoryPermissionTarget = (request: FastifyRequest) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const { category } = z.object({ category: z.string().min(1).max(40) }).parse(request.query);
    if (!serverStore.hasCategory(id, category)) problem(404, 'Category not found');
    return { id, category };
  };
  app.get('/api/servers/:id/category-permissions', async (request) => {
    const { id, category } = categoryPermissionTarget(request);
    return { category, overrides: categoryOverrides(id, category) };
  });
  app.put('/api/servers/:id/category-permissions', async (request) => {
    const { id, category } = categoryPermissionTarget(request);
    const input = z
      .object({
        subjectType: z.enum(['everyone', 'role', 'member']),
        subjectId: idSchema.optional(),
        view: z.enum(['allow', 'deny', 'inherit']).optional(),
        send: z.enum(['allow', 'deny', 'inherit']).optional(),
        join: z.enum(['allow', 'deny', 'inherit']).optional(),
      })
      .strict()
      .parse(request.body);
    if (input.view === undefined && input.send === undefined && input.join === undefined)
      problem(400, 'Choose a permission to update');
    const subjectId = input.subjectType === 'everyone' ? '' : input.subjectId;
    if (input.subjectType === 'everyone' && input.subjectId)
      problem(400, 'Everyone does not use a subject ID');
    if (subjectId === undefined) problem(400, 'Subject ID required');
    if (input.subjectType === 'role' && !serverStore.hasRole(id, subjectId))
      problem(400, 'Role does not belong to this server');
    if (input.subjectType === 'member' && !role(subjectId, id))
      problem(400, 'Member does not belong to this server');
    permissions.setCategoryOverride(id, category, { ...input, subjectId });
    syncServerChannelRooms(id);
    io.to(`server:${id}`).emit('navigation:updated');
    return { category, overrides: categoryOverrides(id, category) };
  });
  app.get('/api/channels/:id/permissions', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const channel = serverStore.channel(id);
    if (!channel) problem(404, 'Channel not found');
    requireAdmin(userId, channel.server_id);
    return { channelId: id, overrides: channelOverrides(id) };
  });
  app.put('/api/channels/:id/permissions', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const channel = serverStore.channel(id);
    if (!channel) problem(404, 'Channel not found');
    requireAdmin(userId, channel.server_id);
    const input = z
      .object({
        subjectType: z.enum(['everyone', 'role', 'member']),
        subjectId: idSchema.optional(),
        view: z.enum(['allow', 'deny', 'inherit']).optional(),
        send: z.enum(['allow', 'deny', 'inherit']).optional(),
        join: z.enum(['allow', 'deny', 'inherit']).optional(),
      })
      .parse(request.body);
    if (input.view === undefined && input.send === undefined && input.join === undefined)
      problem(400, 'Choose a permission to update');
    const subjectId = input.subjectType === 'everyone' ? '' : input.subjectId;
    if (input.subjectType === 'everyone' && input.subjectId)
      problem(400, 'Everyone does not use a subject ID');
    if (subjectId === undefined) problem(400, 'Subject ID required');
    if (input.subjectType === 'role' && !serverStore.hasRole(channel.server_id, subjectId))
      problem(400, 'Role does not belong to this server');
    if (input.subjectType === 'member' && !role(subjectId, channel.server_id))
      problem(400, 'Member does not belong to this server');
    if (channel.type === 'text' && input.join && input.join !== 'inherit')
      problem(400, 'Join permission applies to voice channels');
    if (channel.type === 'voice' && input.send && input.send !== 'inherit')
      problem(400, 'Send permission applies to text channels');
    permissions.setChannelOverride(id, { ...input, subjectId });
    syncServerChannelRooms(channel.server_id);
    io.to(`server:${channel.server_id}`).emit('navigation:updated');
    return { channelId: id, overrides: channelOverrides(id) };
  });
  const dropChannel = async (id: string, serverId: string) => {
    serverStore.removeChannel(id, releaseMessageAttachments);
    await drainPendingAttachmentGarbage();
    io.in(`server:${serverId}`).socketsLeave(scopeRooms('channel', id));
    evictCallPeers('channel', id);
    if (livekitService) void livekitService.deleteRoom(livekitRoom('channel', id)).catch(reportLivekitError);
    io.to(`server:${serverId}`).emit('navigation:updated');
  };
  app.delete('/api/channels/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const channel = serverStore.channel(id);
    if (!channel) problem(404, 'Channel not found');
    requireAdmin(userId, channel.server_id);
    await dropChannel(id, channel.server_id);
    return { ok: true };
  });
  // 0.62 (Day 1 #2): temporary voice rooms. One each, ten per server; it goes a minute after the last person leaves,
  // or two minutes after it was made if nobody came. 0.63.2 (report 2): owners, admins and people with a role that
  // allows it make them (was: anyone in the server).
  const mayMakeTempRoom = (userId: string, serverId: string) =>
    role(userId, serverId) === 'owner' ||
    role(userId, serverId) === 'admin' ||
    serverRoles(serverId).some((entry) => entry.tempRooms && entry.memberIds.includes(userId));
  const tempRoomList = database.sqlite.prepare(
    'SELECT t.channel_id, c.server_id FROM temp_channels t JOIN channels c ON c.id=t.channel_id',
  );
  const tempRoomCount = database.sqlite.prepare(
    `SELECT COUNT(*) AS n, SUM(t.created_by=?) AS mine FROM temp_channels t JOIN channels c ON c.id=t.channel_id
     WHERE c.server_id=?`,
  );
  const tempRoomAdd = database.sqlite.prepare(
    'INSERT INTO temp_channels (channel_id, created_by, created_at, private) VALUES (?, ?, ?, ?)',
  );
  const tempRoomOf = database.sqlite.prepare(
    'SELECT t.created_by, t.private, c.server_id FROM temp_channels t JOIN channels c ON c.id=t.channel_id WHERE t.channel_id=?',
  );
  // 0.62.1 (report 2): people let into a private temporary room (they must be in the server).
  const letIntoRoom = (channelId: string, serverId: string, userIds: string[]) => {
    for (const memberId of new Set(userIds))
      if (role(memberId, serverId))
        permissions.setChannelOverride(channelId, { subjectType: 'member', subjectId: memberId, view: 'allow', join: 'allow' });
  };
  const roomPeople = z.array(idSchema).max(50).default([]);
  const tempEmptySince = new Map<string, number>();
  app.post('/api/servers/:id/temp-rooms', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    if (!role(userId, id)) problem(403, "You're not in this server");
    if (!mayMakeTempRoom(userId, id)) problem(403, 'Ask an admin for a role that can make temporary rooms');
    const { name, private: isPrivate, invite } = z
      .object({
        name: z.string().trim().min(1).max(40).regex(/^[\p{L}\p{N} _'-]+$/u),
        private: z.boolean().default(false),
        invite: roomPeople,
      })
      .parse(request.body);
    const counts = tempRoomCount.get(userId, id) as { n: number; mine: number | null };
    if (counts.mine) problem(409, 'You already have a temporary room here');
    if (counts.n >= 10) problem(409, 'This server already has ten temporary rooms');
    const channelId = randomUUID();
    const now = Date.now();
    serverStore.addChannel({
      id: channelId,
      serverId: id,
      name,
      type: 'voice',
      category: 'TEMPORARY ROOMS',
      private: isPrivate,
      now,
    });
    tempRoomAdd.run(channelId, userId, now, isPrivate ? 1 : 0);
    if (isPrivate) letIntoRoom(channelId, id, [userId, ...invite]);
    tempEmptySince.set(channelId, now + 60_000);
    syncServerChannelRooms(id);
    io.to(`server:${id}`).emit('navigation:updated');
    return { id: channelId };
  });
  app.post('/api/temp-rooms/:id/invite', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { userIds } = z.object({ userIds: roomPeople }).parse(request.body);
    const room = tempRoomOf.get(id) as { created_by: string | null; private: number; server_id: string } | undefined;
    if (!room) problem(404, 'Room not found');
    if (room.created_by !== userId) problem(403, 'Only the person who made this room can invite people to it');
    // 0.81.1 (security): not after they left or were removed from the server.
    if (!role(userId, room.server_id)) problem(403, "You're not in this server.");
    if (!room.private) problem(400, 'Everyone in the server can already join this room');
    letIntoRoom(id, room.server_id, userIds);
    syncServerChannelRooms(room.server_id);
    io.to(`server:${room.server_id}`).emit('navigation:updated');
    return { ok: true };
  });
  const tempRoomSweep = setInterval(() => {
    const now = Date.now();
    for (const { channel_id: id, server_id: serverId } of tempRoomList.all() as {
      channel_id: string;
      server_id: string;
    }[]) {
      if (voiceRooms.get(voiceKey('channel', id))?.members.size) tempEmptySince.delete(id);
      else if (!tempEmptySince.has(id)) tempEmptySince.set(id, now);
      else if (now - tempEmptySince.get(id)! >= 60_000) {
        tempEmptySince.delete(id);
        void dropChannel(id, serverId).catch((error) => app.log.error({ err: error }, 'Could not remove a room'));
      }
    }
  }, 15_000);
  tempRoomSweep.unref();
  app.addHook('onClose', async () => clearInterval(tempRoomSweep));
  app.patch('/api/servers/:serverId/members/:memberId', async (request) => {
    const userId = requiredUser(request);
    const { serverId, memberId } = z.object({ serverId: idSchema, memberId: idSchema }).parse(request.params);
    if (role(userId, serverId) !== 'owner') problem(403, 'Only the server owner can change roles');
    if (memberId === userId) problem(400, 'Owner role cannot be changed');
    const { memberRole } = z.object({ memberRole: z.enum(['admin', 'member']) }).parse(request.body);
    if (!serverStore.setMemberRole(serverId, memberId, memberRole)) problem(404, 'Member not found');
    syncUserChannelRooms(serverId, memberId);
    io.to(`server:${serverId}`).emit('navigation:updated');
    return { ok: true };
  });
  const syncRemovedServerMember = (serverId: string, memberId: string) => {
    io.in(`user:${memberId}`).socketsLeave(`server:${serverId}`);
    for (const channel of serverStore.channels(serverId)) {
      const couldView = channel.type === 'voice' && userInRoom(memberId, room('channel', channel.id));
      io.in(`user:${memberId}`).socketsLeave(scopeRooms('channel', channel.id));
      evictCallPeers('channel', channel.id, memberId);
      if (channel.type === 'voice') scheduleLivekitReconcile('channel', channel.id);
      if (couldView) emitVoiceStateToUser(memberId, 'channel', channel.id, false);
    }
    io.to(`user:${memberId}`).emit('navigation:updated');
    io.to(`server:${serverId}`).emit('navigation:updated');
  };
  app.delete('/api/servers/:serverId/members/:memberId', async (request) => {
    const userId = requiredUser(request);
    const { serverId, memberId } = z.object({ serverId: idSchema, memberId: idSchema }).parse(request.params);
    const actorRole = role(userId, serverId),
      targetRole = role(memberId, serverId);
    if (!targetRole) problem(404, 'Member not found');
    if (!(memberId === userId && actorRole !== 'owner')) {
      if (actorRole !== 'owner' && !(actorRole === 'admin' && targetRole === 'member'))
        problem(403, 'Cannot remove this member');
      if (targetRole === 'owner') problem(403, 'The owner cannot be removed');
    }
    serverStore.removeMember(serverId, memberId);
    syncRemovedServerMember(serverId, memberId);
    return { ok: true };
  });
  app.get('/api/servers/:id/bans', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    return serverStore.bans(id).map((entry) => ({
      user: userSeenBy(entry.userId, userId),
      actorName: user(entry.actorId).displayName,
      reason: entry.reason,
      createdAt: entry.createdAt,
      expiresAt: entry.expiresAt,
    }));
  });
  app.put('/api/servers/:id/bans/:memberId', async (request) => {
    const userId = requiredUser(request);
    const { id, memberId } = z.object({ id: idSchema, memberId: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const actorRole = role(userId, id),
      targetRole = role(memberId, id);
    if (memberId === userId || targetRole === 'owner' || (actorRole === 'admin' && targetRole === 'admin'))
      problem(403, 'Cannot ban this member');
    // 0.51: `minutes` makes a timed ban (up to five years); leaving it out bans until removed.
    const { reason, minutes } = z
      .object({
        reason: z.string().trim().max(300).default(''),
        minutes: z
          .number()
          .int()
          .min(1)
          .max(5 * 365 * 24 * 60)
          .nullable()
          .optional(),
      })
      .strict()
      .parse(request.body ?? {});
    const now = Date.now();
    const expiresAt = minutes ? now + minutes * 60_000 : null;
    if (serverStore.isBanned(id, memberId, now)) {
      // Already banned: a request without `minutes` changes nothing (a repeat click, an older app).
      // With `minutes` (null = forever) it changes how long the ban lasts; who banned them stays, and the
      // reason only changes when a new one is given.
      if (minutes === undefined) return { ok: true };
      serverStore.changeBan(id, memberId, { expiresAt, reason: reason || undefined });
      io.to(`server:${id}`).emit('bans:changed', { serverId: id });
      return { ok: true };
    }
    if (!targetRole) problem(404, 'Member not found');
    serverStore.ban({ serverId: id, userId: memberId, actorId: userId, reason, createdAt: now, expiresAt });
    syncRemovedServerMember(id, memberId);
    io.to(`server:${id}`).emit('bans:changed', { serverId: id });
    return { ok: true };
  });
  app.delete('/api/servers/:id/bans/:memberId', async (request) => {
    const userId = requiredUser(request);
    const { id, memberId } = z.object({ id: idSchema, memberId: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    if (!serverStore.unban(id, memberId)) problem(404, 'Ban not found');
    io.to(`server:${id}`).emit('bans:changed', { serverId: id });
    return { ok: true };
  });
  app.get('/api/servers/:id/members', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    if (!role(userId, id)) problem(403, 'Not a server member');
    return serverStore
      .members(id)
      .map(({ userId: memberId, ...membership }) => ({ user: userSeenBy(memberId, userId), ...membership }));
  });
  app.get('/api/servers/:id/roles', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    if (!role(userId, id)) problem(403, 'Not a server member');
    return serverRoles(id);
  });
  app.post('/api/servers/:id/roles', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    const { name } = z.object({ name: z.string().trim().min(1).max(32) }).parse(request.body);
    if (serverRoles(id).length >= MAX_SERVER_ROLES) problem(409, `A server can have up to ${MAX_SERVER_ROLES} roles`);
    const roleId = randomUUID();
    serverStore.addRole({ id: roleId, serverId: id, name, now: Date.now() });
    io.to(`server:${id}`).emit('navigation:updated');
    return serverRoles(id).find((entry) => entry.id === roleId);
  });
  app.patch('/api/servers/:id/roles/:roleId', async (request) => {
    const userId = requiredUser(request);
    const { id, roleId } = z.object({ id: idSchema, roleId: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    if (!serverStore.hasRole(id, roleId)) problem(404, 'Role not found');
    const body = z
      .object({
        name: z.string().trim().min(1).max(32).optional(),
        position: z.number().int().min(0).max(1000).optional(),
        // 0.63.2 (report 2): "Can make temporary rooms".
        tempRooms: z.boolean().optional(),
        // 0.81 (Day 1, gap day): the name colour (null: none), "Show members separately in the member list" and
        // "Anyone can mention this role".
        color: z.enum(ROLE_COLORS).nullable().optional(),
        hoist: z.boolean().optional(),
        mentionable: z.boolean().optional(),
        // 0.81 (release): "Can make events".
        events: z.boolean().optional(),
      })
      .parse(request.body);
    serverStore.patchRole(id, roleId, body);
    io.to(`server:${id}`).emit('navigation:updated');
    return serverRoles(id).find((entry) => entry.id === roleId);
  });
  app.delete('/api/servers/:id/roles/:roleId', async (request) => {
    const userId = requiredUser(request);
    const { id, roleId } = z.object({ id: idSchema, roleId: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    serverStore.removeRole(id, roleId);
    syncServerChannelRooms(id);
    io.to(`server:${id}`).emit('navigation:updated');
    return { ok: true };
  });
  app.put('/api/servers/:id/roles/:roleId/members/:memberId', async (request) => {
    const userId = requiredUser(request);
    const { id, roleId, memberId } = z
      .object({ id: idSchema, roleId: idSchema, memberId: idSchema })
      .parse(request.params);
    requireAdmin(userId, id);
    serverStore.assignRole(id, roleId, memberId, true);
    syncUserChannelRooms(id, memberId);
    io.to(`server:${id}`).emit('navigation:updated');
    return { ok: true };
  });
  app.delete('/api/servers/:id/roles/:roleId/members/:memberId', async (request) => {
    const userId = requiredUser(request);
    const { id, roleId, memberId } = z
      .object({ id: idSchema, roleId: idSchema, memberId: idSchema })
      .parse(request.params);
    requireAdmin(userId, id);
    serverStore.assignRole(id, roleId, memberId, false);
    syncUserChannelRooms(id, memberId);
    io.to(`server:${id}`).emit('navigation:updated');
    return { ok: true };
  });

  const historyCursorSchema = z
    .object({ before: idSchema.optional(), after: idSchema.optional(), around: idSchema.optional() })
    .refine(({ before, after, around }) => [before, after, around].filter(Boolean).length <= 1, {
      message: 'Choose one history cursor',
    });
  const historyWindow = (
    scope: HistoryScope,
    cursor: z.infer<typeof historyCursorSchema>,
    userId: string,
  ) => {
    try {
      const { ids, ...pagination } = messageStore.history(scope, cursor);
      const source = 'rootId' in scope ? messageStore.find(scope.rootId)! : null;
      const changeScope = source
        ? { type: source.scope_type, id: source.scope_id }
        : (scope as { type: ScopeType; id: string });
      return {
        messages: ids.map((id) => message(id, userId)),
        ...pagination,
        revision: messageChanges.revision(changeScope),
      };
    } catch (error) {
      if (error instanceof HistoryCursorError) problem(400, error.message);
      throw error;
    }
  };
  app.get('/api/messages/:type/:id', async (request) => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    requireAccess(userId, type, id);
    const cursor = historyCursorSchema.parse(request.query);
    return historyWindow({ type, id }, cursor, userId);
  });
  // 0.81 (Day 1, gap day): "Jump to date" — checked like the history above; the app then opens the message with ?around=.
  // Only an id for a time: the host knows when messages were sent, not what they say.
  app.get('/api/messages/:type/:id/at', async (request) => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    requireAccess(userId, type, id);
    const { time } = z.object({ time: epochMillisSchema }).strict().parse(request.query);
    return { id: messageStore.firstFrom(type, id, time) ?? null };
  });
  const loadMessageIndex = <T>(load: () => T): T => {
    try {
      return load();
    } catch (error) {
      if (error instanceof MessageIndexCursorError) problem(400, error.message);
      throw error;
    }
  };
  const requirePanelAccess = (userId: string, type: ScopeType, id: string) => {
    requireAccess(userId, type, id);
    if (type === 'channel' && serverStore.channel(id)?.type !== 'text')
      problem(400, 'Panels are only available for text channels');
  };
  app.get('/api/messages/:type/:id/activity', async (request): Promise<ScopePanelPage<Message>> => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    requirePanelAccess(userId, type, id);
    const { before, important } = z
      .object({ before: idSchema.optional(), important: z.enum(['1']).optional() })
      .parse(request.query);
    // 0.53 (#36): ?important=1 — only pings, calls and polls (all messages made the panel laggy).
    const { ids, ...pagination } = loadMessageIndex(() =>
      messageIndex.activity({ type, id }, before, important === '1'),
    );
    const items = ids.map((messageId) => message(messageId, userId));
    const last = items.at(-1);
    return { items, ...pagination, ...(last ? { rangeEnd: { time: last.createdAt, ids: [last.id] } } : {}) };
  });
  app.get('/api/messages/:type/:id/files', async (request): Promise<ScopePanelPage<SharedFileItem>> => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    requirePanelAccess(userId, type, id);
    const { before } = z.object({ before: idSchema.optional() }).parse(request.query);
    const { rows, ...pagination } = loadMessageIndex(() => messageIndex.files({ type, id }, before));
    const messages = new Map<string, Message>();
    const items = rows.map((row): SharedFileItem => {
      let item = messages.get(row.messageId);
      if (!item) {
        item = message(row.messageId, userId);
        messages.set(row.messageId, item);
      }
      const attachment = item.attachments.find((entry) => entry.id === row.attachmentId);
      if (!attachment) problem(500, 'File metadata is unavailable');
      return { message: item, attachment };
    });
    const last = items.at(-1);
    return {
      items,
      ...pagination,
      ...(last
        ? { rangeEnd: { time: last.message.createdAt, ids: [last.message.id, last.attachment.id] } }
        : {}),
    };
  });
  app.get('/api/messages/:type/:id/search', async (request): Promise<Message[] | ScopePanelPage<Message>> => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    requireAccess(userId, type, id);
    const {
      q,
      authorId,
      after,
      before,
      pageSize,
      cursor: cursorId,
    } = z
      .object({
        q: z.string().trim().min(2).max(100).optional(),
        authorId: idSchema.optional(),
        after: epochMillisSchema.optional(),
        before: epochMillisSchema.optional(),
        pageSize: z
          .string()
          .regex(/^(?:[1-9]|[1-4][0-9]|50)$/)
          .transform(Number)
          .optional(),
        cursor: idSchema.optional(),
      })
      .strict()
      .refine(
        (filters) =>
          [filters.q, filters.authorId, filters.after, filters.before].some((value) => value !== undefined),
        {
          message: 'Choose at least one search filter',
        },
      )
      .refine((filters) => !filters.cursor || filters.pageSize !== undefined, {
        message: 'A search cursor requires pageSize',
      })
      .refine(
        (filters) =>
          filters.after === undefined || filters.before === undefined || filters.after <= filters.before,
        {
          message: 'After must not be later than before',
        },
      )
      .parse(request.query);
    const { ids, ...pagination } = loadMessageIndex(() =>
      messageIndex.search({ type, id }, { q, authorId, after, before, pageSize, cursor: cursorId }),
    );
    const items = ids.map((messageId) => message(messageId, userId));
    const last = items.at(-1);
    return pageSize === undefined
      ? items
      : { items, ...pagination, ...(last ? { rangeEnd: { time: last.createdAt, ids: [last.id] } } : {}) };
  });
  const threadRoot = (rootId: string, userId: string) => {
    const root = messageStore.find(rootId);
    if (!root) problem(404, 'Thread root not found');
    requireAccess(userId, root.scope_type, root.scope_id);
    if (root.thread_root_id) problem(400, 'A thread reply cannot start another thread');
    if (root.kind === 'call') problem(400, 'Calls cannot have threads');
    return root;
  };
  const liveWindowSchema = z
    .object({
      since: z.number().int().safe().nonnegative().optional(),
      after: idSchema.optional(),
      knownIds: z.array(idSchema).max(100).default([]),
      newer: z.boolean().default(true),
    })
    .strict();
  const liveWindow = (
    userId: string,
    scope: { type: ScopeType; id: string },
    input: z.infer<typeof liveWindowSchema>,
    rootId?: string,
  ): LiveMessageWindow => {
    const delta = messageChanges.page(scope, input.since, rootId);
    const ids = [...new Set([...delta.messageIds, ...input.knownIds])];
    const changed: Message[] = [];
    const missingIds: string[] = [];
    for (const id of ids) {
      const row = messageStore.find(id);
      if (
        row &&
        row.scope_type === scope.type &&
        row.scope_id === scope.id &&
        (rootId ? row.id === rootId || row.thread_root_id === rootId : row.thread_root_id === null)
      )
        changed.push(message(id, userId));
      else if (input.knownIds.includes(id)) missingIds.push(id);
    }
    const historyScope = rootId ? { rootId } : scope;
    const after = input.after ? messageStore.find(input.after) : null;
    const validAfter =
      after &&
      after.scope_type === scope.type &&
      after.scope_id === scope.id &&
      (rootId ? after.thread_root_id === rootId : after.thread_root_id === null);
    const newer = input.newer
      ? historyWindow(historyScope, validAfter ? { after: input.after } : {}, userId)
      : null;
    return {
      revision: delta.revision,
      observedRevision: messageChanges.revision(scope),
      reset: delta.reset,
      hasMoreChanges: delta.hasMore,
      changed,
      missingIds,
      newer: newer?.messages ?? [],
      hasMoreNewer: !!newer?.hasMoreAfter,
      hasMoreBeforeNewer: !!newer?.hasMoreBefore,
      ...(rootId ? { root: message(rootId, userId) } : {}),
    };
  };
  app.post('/api/messages/:type/:id/live', async (request): Promise<LiveMessageWindow> => {
    const userId = requiredUser(request);
    const scope = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    requireAccess(userId, scope.type, scope.id);
    return liveWindow(userId, scope, liveWindowSchema.parse(request.body));
  });
  app.post('/api/threads/:rootId/live', async (request): Promise<LiveMessageWindow> => {
    const userId = requiredUser(request);
    const { rootId } = z.object({ rootId: idSchema }).parse(request.params);
    const root = threadRoot(rootId, userId);
    return liveWindow(
      userId,
      { type: root.scope_type, id: root.scope_id },
      liveWindowSchema.parse(request.body),
      rootId,
    );
  });
  app.get('/api/threads/:rootId', async (request) => {
    const userId = requiredUser(request);
    const { rootId } = z.object({ rootId: idSchema }).parse(request.params);
    threadRoot(rootId, userId);
    const cursor = historyCursorSchema.parse(request.query);
    return {
      root: message(rootId, userId),
      ...historyWindow({ rootId }, cursor, userId),
    };
  });
  const sendMessage = (
    userId: string,
    type: ScopeType,
    id: string,
    rawBody: unknown,
    threadRootId: string | null = null,
    // 0.68: serverMade — the host writes it (game cards), so it stays readable in an encrypted chat;
    // scheduled — sealed when it was scheduled, so it may use the chat's key from then.
    how: { serverMade?: boolean; scheduled?: boolean } = {},
  ) => {
    requireAccess(userId, type, id);
    if (type === 'channel' && serverStore.channel(id)?.type !== 'text')
      problem(400, 'Cannot send text to a voice channel');
    if (type === 'channel' && !channelPolicy(userId, id).send)
      problem(403, 'You cannot send messages in this channel');
    const channelServerId = type === 'channel' ? serverStore.channel(id)!.server_id : null;
    if (channelServerId) {
      // 0.59 (#6, #21): read-only and announcement channels; slow mode.
      // 0.81.1 (security): not the word and link filter: channel text is sealed, so the sender's app checks it
      // before sealing. A changed app can skip it; admins delete and time out.
      const refusal =
        channelModes.postRefusal(userId, id, channelServerId) ?? moderation.postRefusal(userId, channelServerId);
      if (refusal) problem(403, refusal);
    }
    const body = z
      .object({
        body: z.string().max(4000).default(''),
        // 0.59 (#1): a forum post's title (forum channels, new posts only).
        title: z.string().trim().max(MAX_TITLE).optional(),
        replyTo: idSchema.nullable().optional(),
        forwardedFrom: idSchema.nullable().optional(),
        attachmentIds: z.array(idSchema).max(10).default([]),
        mediaLibraryIds: z.array(idSchema).max(10).default([]),
        mentionRefs: mentionRefsSchema,
        clientNonce: idSchema,
        // 0.68: an end-to-end encrypted message (direct and group chats). Its text, mentions and link preview
        // are inside; the host is told only who to alert, whether it mentions @everyone, and a poll's outside.
        e2ee: envelopeSchema.optional(),
        mentionUserIds: z.array(idSchema).max(50).default([]),
        everyone: z.boolean().optional(),
        // 0.81: beside an envelope, the @Roles and @here inside it (the host checks who may use them).
        mentionRoleIds: z.array(idSchema).max(20).default([]),
        here: z.boolean().optional(),
        // 0.81: a reply sent with "@ Off" doesn't ping the author it replies to.
        replyPing: z.boolean().optional(),
        poll: e2eePollSchema.optional(),
        // 0.81 (Day 1, bot builder): the keyword bots the sender's app matched before sealing (the host can't read it).
        botTriggers: z.array(idSchema).max(BOT_LIMITS.triggers).optional(),
      })
      .parse(rawBody);
    const sealedText = body.e2ee ?? null;
    if (sealedText) {
      if (body.body.trim() || body.mentionRefs.length)
        problem(400, 'An encrypted message carries its text inside the envelope.');
      // 0.68.4: a forum post's title is sealed with its text.
      if (body.title) problem(400, 'An encrypted post carries its title inside the envelope.');
    } else if (
      !how.serverMade &&
      e2ee.encrypted(id) &&
      (body.forwardedFrom || !rollDice(body.body.trim()))
    )
      problem(400, 'This chat is end-to-end encrypted. Update Orbit to send messages in it.');
    if (body.attachmentIds.length + body.mediaLibraryIds.length > 10)
      problem(400, 'A message can have at most 10 attachments');
    if (
      !sealedText &&
      !body.body.trim() &&
      !body.attachmentIds.length &&
      !body.mediaLibraryIds.length &&
      !body.forwardedFrom
    )
      problem(400, 'Message is empty');
    const existing = messageStore.byNonce(userId, type, id, body.clientNonce);
    if (existing) {
      if (existing.thread_root_id !== threadRootId)
        problem(409, 'Idempotency key belongs to another message context');
      return message(existing.id, userId);
    }
    // 0.81.1 (security): every send for someone (thread replies and game cards too) shares the spam cooldown;
    // scheduled sends are charged to it in sendDueScheduled, which holds back the ones over it.
    if (!how.scheduled) checkSpam(userId);
    if (channelServerId) channelModes.checkSlowMode(userId, id, channelServerId);
    const forumTitle =
      channelServerId && !threadRootId && body.title && channelModes.modes(id).forum ? body.title : null;
    let replyToAuthorId: string | undefined;
    let botReply = false;
    if (body.replyTo) {
      const ref = messageStore.find(body.replyTo);
      if (
        !ref ||
        ref.scope_type !== type ||
        ref.scope_id !== id ||
        ref.deleted_at !== null ||
        (threadRootId
          ? ref.id !== threadRootId && ref.thread_root_id !== threadRootId
          : ref.thread_root_id !== null)
      )
        problem(400, 'Referenced message is unavailable');
      if (ref.kind === 'call') problem(400, 'You cannot reply to a call');
      // 0.81: apps count a reply to you as "for you" from this; a quiet reply leaves it out.
      // 0.81 (release): a bot's post is stored under the owner, so a reply to it never pings them.
      botReply = !!bots.post(ref.id);
      replyToAuthorId = body.replyPing === false || botReply ? undefined : (ref.author_id ?? undefined);
    }
    let forwardedBody: string | null = null;
    if (body.forwardedFrom) {
      const ref = messageStore.find(body.forwardedFrom);
      if (!ref || ref.deleted_at !== null || !access(userId, ref.scope_type, ref.scope_id))
        problem(400, 'Forwarded message is unavailable');
      if (ref.kind === 'call') problem(400, 'Calls cannot be forwarded');
      forwardedBody = ref.body;
    }
    // 0.68.1: in an encrypted chat every file is sealed by the sender's app (this host can't open it), and a
    // sealed file is only of use next to the message that carries its key. Saved GIFs and stickers are readable
    // here, so the app seals a copy instead of naming them.
    if (
      (sealedText || (!how.serverMade && e2ee.encrypted(id))) &&
      body.mediaLibraryIds.length
    )
      problem(400, E2EE_FILES_NEEDED);
    for (const attachmentId of body.attachmentIds) {
      const upload = fileStore.pendingUpload(attachmentId, userId);
      if (!upload) problem(400, 'Upload is unavailable');
      if (sealedText ? upload.mime !== SEALED_MIME : e2ee.encrypted(id))
        problem(400, E2EE_FILES_NEEDED);
      if (!sealedText && upload.mime === SEALED_MIME)
        problem(400, 'An encrypted file can only be sent in an encrypted chat.');
    }
    for (const mediaId of body.mediaLibraryIds) {
      const saved = fileStore.savedForSend(mediaId, userId);
      if (!saved || !existsSync(join(uploadDir, saved.relative_path)))
        problem(400, 'Saved media is unavailable');
    }
    if (type === 'conversation') refuseBlockedDirect(userId, id);
    if (type === 'conversation' && conversationStore.kind(id) === 'dm') {
      const others = conversationStore.memberIds(id).filter((memberId) => memberId !== userId);
      if (others.length === 1 && !mayMessage(userId, others[0]))
        problem(403, "You're not friends. Add them as a friend (or share a server) to message them.");
      // 0.81 (release): someone who takes no new chats from non-friends hasn't accepted this one.
      if (others.length === 1) messageRequests.checkSend(id, others[0]);
    }
    const envelope = sealedText
      ? e2ee.check(sealedText, { chatId: id, authorId: userId, nonce: body.clientNonce, scheduled: how.scheduled })
      : null;
    // 0.59 (#22): /roll and /coin — the host rolls, so the result is fair.
    const rolled = body.forwardedFrom || envelope ? null : rollDice(body.body.trim());
    if (rolled) {
      body.body = rolled;
      body.mentionRefs = [];
    }
    const forwardedLeadingWhitespace = body.body.length - body.body.trimStart().length;
    const refs =
      body.forwardedFrom && forwardedBody === body.body.trim()
        ? mentionStore.raw(body.forwardedFrom).flatMap((mention): MentionRef[] => {
            const mentionId =
              mention.kind === 'user' ? mention.user_id : mention.kind === 'role' ? mention.role_id : mention.channel_id;
            return mentionId
              ? [
                  {
                    kind: mention.kind,
                    id: mentionId,
                    start: mention.start_offset + forwardedLeadingWhitespace,
                    end: mention.end_offset + forwardedLeadingWhitespace,
                  },
                ]
              : [];
          })
        : body.forwardedFrom
          ? []
          : body.mentionRefs;
    // An encrypted message names the people it mentions; only members who may be alerted are.
    const mentions: MessageMention[] = envelope
      ? [...new Set(body.mentionUserIds)]
          .filter((memberId) => memberId !== userId && access(memberId, type, id) && !blockedBetween(userId, memberId))
          // Positions only keep the rows apart (the real ones are inside the envelope).
          .map((memberId, index) => ({ kind: 'user' as const, id: memberId, start: index, end: index + 1, label: '' }))
      : resolveMentionRefs(userId, type, id, body.body, refs);
    const everyone =
      !body.forwardedFrom &&
      (envelope ? !!body.everyone && mayEveryone(userId, type, id) : mayMentionEveryone(userId, type, id, body.body));
    // 0.81: @here and @Roles ping people (not in a forward, like @everyone).
    const here =
      !body.forwardedFrom &&
      (envelope ? !!body.here && mayEveryone(userId, type, id) : mayMentionHere(userId, type, id, body.body));
    const pinging = body.forwardedFrom
      ? mentions
      : withPings(userId, type, id, mentions, here, envelope ? body.mentionRoleIds : []);
    const quietReply = !!body.replyTo && (body.replyPing === false || botReply);
    const messageId = randomUUID();
    const createdAt = Date.now();
    const mentionUserIds = messageStore.create(
      {
        id: messageId,
        scope_type: type,
        scope_id: id,
        author_id: userId,
        body: envelope ? E2EE_PLACEHOLDER : body.body.trim(),
        reply_to: body.replyTo ?? null,
        forwarded_from: body.forwardedFrom ?? null,
        client_nonce: body.clientNonce,
        created_at: createdAt,
        thread_root_id: threadRootId,
        edited_at: null,
        deleted_at: null,
        kind: 'text',
      },
      () => {
        insertMessageMentions(messageId, pinging);
        if (sealedText) e2ee.save(messageId, sealedText, body.poll ?? null);
        const mentionUserIds = body.forwardedFrom ? [] : insertMentionAlerts(messageId, userId, pinging);
        for (const attachmentId of body.attachmentIds)
          if (!fileStore.linkUpload(attachmentId, userId, messageId)) problem(400, 'Upload is unavailable');
        for (const mediaId of body.mediaLibraryIds) {
          const saved = fileStore.savedForSend(mediaId, userId);
          if (!saved) problem(400, 'Saved media is unavailable');
          fileStore.insert({
            ...saved,
            id: randomUUID(),
            owner_id: userId,
            message_id: messageId,
            created_at: Date.now(),
            library_origin: 0,
            media_kind: saved.kind,
          });
        }
        if (body.forwardedFrom)
          for (const attachment of fileStore.forMessage(body.forwardedFrom)) {
            // 0.68.1: a sealed file goes along only into an encrypted message (which carries its key), a readable
            // one only into a readable message. For the other cases the app sends its own copy.
            if ((attachment.mime === SEALED_MIME) !== !!sealedText) continue;
            fileStore.insert({
              ...attachment,
              id: randomUUID(),
              owner_id: userId,
              message_id: messageId,
              created_at: Date.now(),
              library_origin: 0,
            });
          }
        if (type === 'conversation') receiptStore.created(messageId, id, userId);
        if (everyone) extrasStore.setEveryone(messageId, true);
        if (here) extrasStore.setHere(messageId, true);
        if (quietReply) extrasStore.setQuietReply(messageId);
        if (forumTitle) channelModes.setTitle(messageId, forumTitle);
        return mentionUserIds;
      },
    );
    // 0.81 (release): replying to a message request accepts it.
    if (type === 'conversation' && messageRequests.replied(id, userId)) io.to(`user:${userId}`).emit('navigation:updated');
    if (channelServerId) channelModes.noteSent(userId, id);
    if (threadRootId)
      emitMessageChanged(
        { scope_type: type, scope_id: id, thread_root_id: threadRootId },
        messageId,
        'created',
        userId,
        mentionUserIds,
        everyone,
        { createdAt, ...(replyToAuthorId ? { replyToAuthorId } : {}) },
      );
    else
      emitCreatedMessage(
        type,
        id,
        {
          type,
          id,
          messageId,
          threadRootId: null,
          kind: 'created',
          authorId: userId,
          ...(everyone ? { everyone: true } : {}),
          ...(replyToAuthorId ? { replyToAuthorId } : {}),
          createdAt,
        },
        mentionUserIds,
      );
    // 0.81: never from a thread reply, a scheduled send or what the host writes itself (bots' posts can't loop).
    if (type === 'channel' && !threadRootId && !how.serverMade && !how.scheduled && body.botTriggers?.length)
      bots.keyword(userId, id, body.botTriggers);
    // 0.79: naming the chat lets apps that already list it skip a reload (the message notice updates their badges).
    if (type === 'conversation')
      conversationStore
        .memberIds(id)
        .filter((memberId) => messageRequests.state(id, memberId) !== 'declined')
        .forEach((memberId) =>
          io.to(`user:${memberId}`).emit('navigation:updated', { reason: 'message', type: 'conversation', id }),
        );
    return message(messageId, userId);
  };
  app.post('/api/threads/:rootId', async (request) => {
    const userId = requiredUser(request);
    const { rootId } = z.object({ rootId: idSchema }).parse(request.params);
    const root = threadRoot(rootId, userId);
    return sendMessage(userId, root.scope_type, root.scope_id, request.body, rootId);
  });
  // 0.50: spam cooldown. More than 6 messages within 5 s pauses sending for 5 s.
  const sendBursts = new Map<string, { times: number[]; until: number }>();
  const checkSpam = (userId: string) => {
    if (!options.spamCooldown) return;
    const now = Date.now();
    const entry = sendBursts.get(userId) ?? { times: [], until: 0 };
    if (entry.until > now)
      problem(429, `Cooling down — you can send again in ${Math.ceil((entry.until - now) / 1000)} s.`);
    entry.times = entry.times.filter((at) => now - at < 5000);
    entry.times.push(now);
    if (entry.times.length > 6) {
      entry.until = now + 5000;
      entry.times = [];
    }
    sendBursts.set(userId, entry);
    if (sendBursts.size > 5000) sendBursts.delete(sendBursts.keys().next().value!);
    if (entry.until > now) problem(429, 'Cooling down — you can send again in 5 s.');
  };
  app.post('/api/messages/:type/:id', async (request) => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    return sendMessage(userId, type, id, request.body);
  });
  // 0.53 (#37): /schedule — a message the host sends for you later (up to 7 days ahead), even while
  // your app is closed. Its id doubles as the send's idempotency key, so it can never go out twice.
  const SCHEDULE_AHEAD_MS = 7 * 24 * 60 * 60_000;
  type ScheduledRow = {
    id: string;
    user_id: string;
    scope_type: ScopeType;
    scope_id: string;
    body: string;
    send_at: number;
    created_at: number;
    e2ee?: string | null;
    e2ee_poll?: string | null;
  };
  const scheduledDTO = (row: ScheduledRow): ScheduledMessage => ({
    id: row.id,
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    body: row.body,
    sendAt: row.send_at,
    createdAt: row.created_at,
    ...(row.e2ee ? { e2ee: row.e2ee } : {}),
  });
  app.get('/api/scheduled', async (request) => {
    const userId = requiredUser(request);
    return (
      database.sqlite
        .prepare('SELECT * FROM scheduled_messages WHERE user_id=? ORDER BY send_at')
        .all(userId) as ScheduledRow[]
    ).map(scheduledDTO);
  });
  app.post('/api/scheduled', async (request) => {
    const userId = requiredUser(request);
    const input = z
      .object({
        scopeType: scopeSchema,
        scopeId: idSchema,
        body: z.string().trim().max(4000).default(''),
        sendAt: z.number().int().safe(),
        // 0.68: sealed now, sent later. The envelope's nonce is the id the app picked for it.
        id: idSchema.optional(),
        e2ee: envelopeSchema.optional(),
        poll: e2eePollSchema.optional(),
      })
      .parse(request.body);
    requireAccess(userId, input.scopeType, input.scopeId);
    if (input.e2ee) {
      if (!input.id) problem(400, 'An encrypted message needs its id.');
      e2ee.check(input.e2ee, { chatId: input.scopeId, authorId: userId, nonce: input.id!, scheduled: true });
    } else if (e2ee.encrypted(input.scopeId))
      problem(400, 'This chat is end-to-end encrypted. Update Orbit to schedule messages in it.');
    if (!input.e2ee && !input.body) problem(400, 'Write the message first.');
    if (input.scopeType === 'channel' && serverStore.channel(input.scopeId)?.type !== 'text')
      problem(400, 'Messages can only be scheduled in text channels.');
    if (input.scopeType === 'channel' && !channelPolicy(userId, input.scopeId).send)
      problem(403, 'You cannot send messages in this channel');
    const now = Date.now();
    if (input.sendAt < now + 30_000) problem(400, 'Pick a time at least a minute from now.');
    if (input.sendAt > now + SCHEDULE_AHEAD_MS) problem(400, 'You can schedule up to 7 days ahead.');
    const waiting = database.sqlite
      .prepare('SELECT COUNT(*) AS count FROM scheduled_messages WHERE user_id=?')
      .get(userId) as { count: number };
    if (waiting.count >= 50) problem(400, 'You already have 50 scheduled messages waiting.');
    const row: ScheduledRow = {
      id: input.e2ee ? input.id! : randomUUID(),
      user_id: userId,
      scope_type: input.scopeType,
      scope_id: input.scopeId,
      body: input.e2ee ? E2EE_PLACEHOLDER : input.body,
      send_at: input.sendAt,
      created_at: now,
      e2ee: input.e2ee ?? null,
      e2ee_poll: input.poll ? JSON.stringify(input.poll) : null,
    };
    if (database.sqlite.prepare('SELECT 1 FROM scheduled_messages WHERE id=?').get(row.id))
      problem(409, 'That scheduled message already exists.');
    database.sqlite
      .prepare(
        'INSERT INTO scheduled_messages (id, user_id, scope_type, scope_id, body, send_at, created_at, e2ee, e2ee_poll) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        row.id,
        row.user_id,
        row.scope_type,
        row.scope_id,
        row.body,
        row.send_at,
        row.created_at,
        row.e2ee ?? null,
        row.e2ee_poll ?? null,
      );
    io.to(`user:${userId}`).emit('scheduled:changed');
    return scheduledDTO(row);
  });
  app.delete('/api/scheduled/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const result = database.sqlite
      .prepare('DELETE FROM scheduled_messages WHERE id=? AND user_id=?')
      .run(id, userId);
    if (!result.changes) problem(404, 'That scheduled message was already sent or removed.');
    io.to(`user:${userId}`).emit('scheduled:changed');
    return { ok: true };
  });
  /** Sends what's due. A message whose chat you can't post in any more is dropped. */
  const sendDueScheduled = () => {
    const due = database.sqlite
      .prepare('SELECT * FROM scheduled_messages WHERE send_at<=? ORDER BY send_at LIMIT 50')
      .all(Date.now()) as ScheduledRow[];
    for (const row of due) {
      // 0.81.1 (security): scheduled sends share the person's spam cooldown, so 50 rows due at once can't go out
      // in one burst. One over it waits out the cooldown and goes on a later tick; it isn't dropped.
      try {
        checkSpam(row.user_id);
      } catch {
        database.sqlite.prepare('UPDATE scheduled_messages SET send_at=? WHERE id=?').run(Date.now() + 5_000, row.id);
        continue;
      }
      database.sqlite.prepare('DELETE FROM scheduled_messages WHERE id=?').run(row.id);
      try {
        sendMessage(
          row.user_id,
          row.scope_type,
          row.scope_id,
          row.e2ee
            ? { e2ee: row.e2ee, clientNonce: row.id, ...(row.e2ee_poll ? { poll: JSON.parse(row.e2ee_poll) } : {}) }
            : { body: row.body, clientNonce: row.id },
          null,
          { scheduled: true },
        );
      } catch (error) {
        app.log.warn({ err: error, scheduledId: row.id }, 'A scheduled message could not be sent');
      }
      io.to(`user:${row.user_id}`).emit('scheduled:changed');
    }
  };
  const scheduledTimer = setInterval(() => {
    try {
      sendDueScheduled();
    } catch (error) {
      app.log.error({ err: error }, 'Scheduled messages failed');
    }
  }, 10_000);
  scheduledTimer.unref();
  app.addHook('onClose', (_instance, done) => {
    clearInterval(scheduledTimer);
    done();
  });
  app.patch('/api/messages/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const m = messageStore.active(id);
    if (!m) problem(404, 'Message not found');
    requireAccess(userId, m.scope_type, m.scope_id);
    if (m.kind === 'call') problem(400, 'Calls cannot be edited');
    if (groups.event(id)) problem(400, 'Group updates cannot be edited');
    if (bots.post(id)) problem(400, "A bot's post can't be edited");
    if (m.author_id !== userId) problem(403, 'Only the author can edit this message');
    if (m.scope_type === 'channel' && !channelPolicy(userId, m.scope_id).send)
      problem(403, 'You cannot edit messages in this channel');
    // 0.81.1 (security): an edit is new text, so the posting rules hold too: a timeout, the rules gate,
    // read-only channels and a block (slow mode is for new messages).
    if (m.scope_type === 'channel') {
      const serverId = serverStore.channel(m.scope_id)!.server_id;
      const refusal =
        channelModes.postRefusal(userId, m.scope_id, serverId) ?? moderation.postRefusal(userId, serverId);
      if (refusal) problem(403, refusal);
    } else refuseBlockedDirect(userId, m.scope_id);
    const edited = z
      .object({
        body: z.string().max(4000).default(''),
        mentionRefs: mentionRefsSchema,
        // 0.68: an edit of an encrypted message is a new envelope (same nonce as the message).
        e2ee: envelopeSchema.optional(),
        mentionUserIds: z.array(idSchema).max(50).default([]),
        everyone: z.boolean().optional(),
        // 0.81: as on a new message.
        mentionRoleIds: z.array(idSchema).max(20).default([]),
        here: z.boolean().optional(),
        poll: e2eePollSchema.optional(),
      })
      .parse(request.body);
    const { body, mentionRefs } = edited;
    // 0.81.1 (security): edits share the spam cooldown of sends, so they can't go out faster than messages.
    checkSpam(userId);
    // 0.81.1 (security): votes are number reactions kept apart from the poll, so once someone voted the author
    // may change only when it closes (End now, more time, open again), never what the votes stand for.
    const voted = () => messageStore.reactions(id, userId).some((reaction) => isPollReaction(reaction.emoji));
    const POLL_VOTED = 'People already voted in this poll, so only when it closes can change.';
    if (edited.e2ee || e2ee.encrypted(m.scope_id)) {
      if (!edited.e2ee) problem(400, 'This chat is end-to-end encrypted. Update Orbit to edit messages in it.');
      if (body.trim() || mentionRefs.length) problem(400, 'An encrypted message carries its text inside the envelope.');
      e2ee.check(edited.e2ee!, { chatId: m.scope_id, authorId: userId, nonce: m.client_nonce ?? m.id });
      // A poll's outside: from the edit (a new end time), else what it was. An anonymous poll stays anonymous.
      const before = e2ee.of(id);
      const plainPoll = before ? null : parsePoll(m.body);
      const wasAnonymous = before ? !!before.poll?.anonymous : !!plainPoll?.anonymous;
      // 0.81.1 (security): nor loses its outside copy, which is what keeps the host from naming its voters.
      if (wasAnonymous && !edited.poll?.anonymous) problem(400, 'An anonymous poll stays anonymous.');
      // 0.81.1 (security): the host can't read an encrypted poll, but holds it to its number of choices.
      const oldChoices = before ? before.poll?.choices : plainPoll?.choices.length;
      if ((oldChoices || edited.poll) && edited.poll?.choices !== oldChoices && voted()) problem(400, POLL_VOTED);
      const mentions: MessageMention[] = [...new Set(edited.mentionUserIds)]
        .filter((memberId) => memberId !== userId && access(memberId, m.scope_type, m.scope_id) && !blockedBetween(userId, memberId))
        .map((memberId, index) => ({ kind: 'user' as const, id: memberId, start: index, end: index + 1, label: '' }));
      // 0.81: its @Roles and @here ping like a new message's (only people not alerted for it before).
      const here = !!edited.here && mayEveryone(userId, m.scope_type, m.scope_id);
      const pinging = withPings(userId, m.scope_type, m.scope_id, mentions, here, edited.mentionRoleIds, mentionStore.pinged(id));
      const alerted = messageStore.edit(id, E2EE_PLACEHOLDER, Date.now(), () => {
        editHistory.keep(m, before?.envelope ?? null);
        mentionStore.clear(id);
        insertMessageMentions(id, pinging);
        extrasStore.setHere(id, here);
        e2ee.save(
          id,
          edited.e2ee!,
          edited.poll ??
            (plainPoll
              ? { anonymous: !!plainPoll.anonymous, endsAt: plainPoll.endsAt, choices: plainPoll.choices.length }
              : null),
        );
        // 0.68.4 (security review): an edit can't turn on @everyone where the author may not use it.
        extrasStore.setEveryone(id, !!edited.everyone && mayEveryone(userId, m.scope_type, m.scope_id));
        return insertMentionAlerts(id, userId, pinging);
      });
      emitMessageChanged(m, id);
      // 0.81 (release): not for someone this chat is still a message request for.
      for (const mentionedUserId of alerted.filter((memberId) => !messageRequests.state(m.scope_id, memberId)))
        io.to(`user:${mentionedUserId}`).emit('mention:created', {
          type: m.scope_type,
          id: m.scope_id,
          messageId: id,
          authorId: userId,
          threadRootId: m.thread_root_id,
        });
      return message(id, userId);
    }
    if (!body.trim()) problem(400, 'Message is empty');
    if (parsePoll(m.body)?.anonymous && !parsePoll(body.trim())?.anonymous)
      problem(400, 'An anonymous poll stays anonymous.');
    // 0.81.1 (security): the poll without its end time (parsePoll's keys keep one order, so the JSON compares).
    // A plain message with number reactions can't become a poll either (they'd count as votes).
    const pollShape = (text: string) => {
      const poll = parsePoll(text);
      return poll && JSON.stringify({ ...poll, endsAt: null });
    };
    if (pollShape(m.body) !== pollShape(body.trim()) && voted()) problem(400, POLL_VOTED);
    const mentions = resolveMentionRefs(userId, m.scope_type, m.scope_id, body, mentionRefs);
    // 0.53 (#30): saving without changing anything isn't an edit (no "edited" label). The same text with
    // different mentions (plain "@name" turned into a real mention) still is.
    const mentionKey = (items: { kind: string; id: string; start: number; end: number }[]) =>
      items
        .map((item) => `${item.kind}:${item.id}:${item.start}:${item.end}`)
        .sort()
        .join('|');
    if (
      body.trim() === m.body.trim() &&
      mentionKey(mentions) ===
        mentionKey(
          mentionStore.raw(id).map((stored) => ({
            kind: stored.kind,
            id: stored.user_id ?? stored.channel_id ?? stored.role_id ?? '',
            start: stored.start_offset,
            end: stored.end_offset,
          })),
        )
    )
      return message(id, userId);
    const here = mayMentionHere(userId, m.scope_type, m.scope_id, body);
    const pinging = withPings(userId, m.scope_type, m.scope_id, mentions, here, [], mentionStore.pinged(id));
    const newMentionUserIds = messageStore.edit(id, body.trim(), Date.now(), () => {
      editHistory.keep(m, null);
      mentionStore.clear(id);
      insertMessageMentions(id, pinging);
      extrasStore.setEveryone(id, mayMentionEveryone(userId, m.scope_type, m.scope_id, body));
      extrasStore.setHere(id, here);
      return insertMentionAlerts(id, userId, pinging);
    });
    emitMessageChanged(m, id);
    for (const mentionedUserId of newMentionUserIds.filter((memberId) => !messageRequests.state(m.scope_id, memberId)))
      io.to(`user:${mentionedUserId}`).emit('mention:created', {
        type: m.scope_type,
        id: m.scope_id,
        messageId: id,
        authorId: userId,
        threadRootId: m.thread_root_id,
      });
    return message(id, userId);
  });
  app.delete('/api/messages/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const m = messageStore.active(id);
    if (!m) problem(404, 'Message not found');
    requireAccess(userId, m.scope_type, m.scope_id);
    // Call entries are shared history for everyone in the conversation.
    if (m.kind === 'call') problem(400, 'Calls cannot be deleted');
    const serverId = m.scope_type === 'channel' ? serverStore.channel(m.scope_id)?.server_id : undefined;
    if (m.author_id !== userId && (!serverId || !['owner', 'admin'].includes(role(userId, serverId) ?? '')))
      problem(403, 'Cannot delete this message');
    const fileSources = messageStore.remove(id, Date.now(), () => {
      mentionStore.clear(id, true);
      e2ee.forget(id);
      moderation.forgetShownText(id);
      return releaseMessageAttachments(id);
    });
    drainAttachmentGarbage(fileSources);
    emitMessageChanged(m, id, 'updated', undefined, [], false, { deleted: true });
    return { ok: true };
  });
  app.post('/api/messages/:id/reactions', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    // 0.59 (#4): or a personal emoji (<:name:id>).
    const { emoji } = z
      .object({
        emoji: z
          .string()
          .min(1)
          .max(60)
          .refine((value) => value.length <= 16 || CUSTOM_EMOJI_TOKEN.test(value)),
      })
      .parse(request.body);
    const m = messageStore.active(id);
    if (!m) problem(404, 'Message not found');
    requireAccess(userId, m.scope_type, m.scope_id);
    if (m.scope_type === 'channel' && !channelPolicy(userId, m.scope_id).send)
      problem(403, 'You cannot react in this channel');
    // 0.81.1 (security): a timeout, the rules gate and a block stop reactions too (read-only channels take them).
    if (m.scope_type === 'channel') {
      const refusal = moderation.postRefusal(userId, serverStore.channel(m.scope_id)!.server_id);
      if (refusal) problem(403, refusal);
    } else refuseBlockedDirect(userId, m.scope_id);
    // 0.68: an encrypted poll's outside says when it ends and how many choices it has.
    const sealedPoll = isPollReaction(emoji) ? (e2ee.of(id)?.poll ?? null) : null;
    const poll = isPollReaction(emoji)
      ? sealedPoll
        ? { endsAt: sealedPoll.endsAt, count: sealedPoll.choices }
        : (() => {
            const plain = parsePoll(m.body);
            return plain ? { endsAt: plain.endsAt, count: plain.choices.length, plain } : null;
          })()
      : null;
    if (poll) {
      if ('plain' in poll && poll.plain ? pollEnded(poll.plain) : poll.endsAt !== null && poll.endsAt <= Date.now())
        problem(403, 'This poll has ended');
      if (POLL_KEYCAPS.indexOf(emoji as (typeof POLL_KEYCAPS)[number]) >= poll.count)
        problem(400, 'That poll has no such choice');
      // 0.81.1 (security): one answer in a single-choice poll; apps take the old vote back before the new one.
      // shortcut: a sealed poll's outside doesn't say whether it takes one answer, so only apps hold it there;
      // add the flag to e2eePollSchema once older hosts don't matter (it is strict, so they'd refuse it).
      if ('plain' in poll && poll.plain && !poll.plain.multiple) {
        const votes = messageStore
          .reactions(id, userId)
          .filter((entry) => entry.mine && isPollReaction(entry.emoji));
        if (votes.length && !votes.some((entry) => entry.emoji === emoji))
          problem(409, 'This poll takes one answer. Take your vote back first.');
      }
    }
    if (!messageStore.toggleReaction(id, userId, emoji))
      problem(409, `A message can have up to ${MAX_REACTION_EMOJIS} different reactions.`);
    emitMessageChanged(m, id);
    return message(id, userId);
  });
  app.post('/api/messages/:id/pin', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const m = messageStore.active(id);
    if (!m) problem(404, 'Message not found');
    requireAccess(userId, m.scope_type, m.scope_id);
    if (m.kind === 'call') problem(400, 'Calls cannot be pinned');
    // 0.81.1 (security): in a direct chat, not after one of you blocked the other.
    if (m.scope_type === 'channel') requireAdmin(userId, serverStore.channel(m.scope_id)?.server_id ?? '');
    else refuseBlockedDirect(userId, m.scope_id);
    messageStore.togglePin(id, userId, Date.now());
    emitMessageChanged(m, id);
    return message(id, userId);
  });
  // 0.40: who got and read your message. Only the sender may ask; privacy settings apply.
  app.get('/api/messages/:id/receipts', async (request): Promise<MessageReceipts> => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const m = messageStore.active(id);
    if (!m || m.scope_type !== 'conversation') problem(404, 'Message not found');
    requireAccess(userId, 'conversation', m.scope_id);
    if (m.author_id !== userId) problem(403, 'Only the sender can see who read a message');
    const readHidden = !socialStore.readReceipts(userId);
    return {
      readHidden,
      receipts: socialStore.receiptsFor(id, userId).map((row) => ({
        userId: row.user_id,
        deliveredAt: row.delivered_at,
        readAt: readHidden || !row.visible ? null : row.read_at,
      })),
    };
  });
  app.get('/api/messages/:type/:id/pins', async (request) => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    requireAccess(userId, type, id);
    return messageStore.pinnedIds(type, id).map((messageId) => message(messageId, userId));
  });
  /** 0.79: a chat's unread and "for you" counts for one person after they read it (two small counts, not a reload). */
  const emitRead = (userId: string, type: ScopeType, id: string) => {
    const unread =
      type === 'channel'
        ? receiptStore.channelUnread(userId, id)
        : // 0.81 (release): a message request has no unread count until it's accepted.
          messageRequests.state(id, userId)
          ? 0
          : conversationStore.unreadFor(userId, id);
    const mentions = !unread
      ? 0
      : type === 'channel'
        ? badgeStore.channelMentions(userId, id)
        : badgeStore.conversationMentions(userId, id);
    io.to(`user:${userId}`).emit('navigation:updated', { reason: 'read', type, id, unread, mentions });
  };
  const acknowledgeConversationMessages = (
    userId: string,
    conversationId: string,
    rawBody: unknown,
    read: boolean,
  ) => {
    requireAccess(userId, 'conversation', conversationId);
    const { messageIds, all } = z
      .object({ messageIds: z.array(idSchema).max(100), all: z.boolean().optional() })
      .refine((value) => value.messageIds.length > 0 || (read && value.all), 'Choose messages')
      .parse(rawBody);
    if (read && all) {
      // Session 5: everything in the conversation, also when it has no messages.
      const changed = extrasStore.readConversation(userId, conversationId, Date.now());
      if (changed)
        emitScope('conversation', conversationId, 'receipts:changed', {
          type: 'conversation',
          id: conversationId,
        });
      emitRead(userId, 'conversation', conversationId);
      return { acknowledged: messageIds.length, changed, all: true };
    }
    let result: { acknowledged: number; changed: number };
    try {
      result = receiptStore.acknowledge(userId, conversationId, messageIds, read, Date.now());
    } catch (error) {
      if (error instanceof ReceiptScopeError) problem(400, error.message);
      throw error;
    }
    const { changed } = result;
    if (changed)
      emitScope('conversation', conversationId, 'receipts:changed', {
        type: 'conversation',
        id: conversationId,
      });
    if (read) emitRead(userId, 'conversation', conversationId);
    return result;
  };
  app.post('/api/receipts/conversation/:id/delivered', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return acknowledgeConversationMessages(userId, id, request.body, false);
  });
  app.post('/api/reads/:type/:id', async (request) => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    requireAccess(userId, type, id);
    if (type === 'conversation') return acknowledgeConversationMessages(userId, id, request.body, true);
    receiptStore.markChannel(userId, id, Date.now());
    emitRead(userId, 'channel', id);
    return { ok: true };
  });

  const mutateFiles = <T>(operation: () => T): T => {
    try {
      return operation();
    } catch (error) {
      if (error instanceof FileStorageError) problem(error.status, error.message);
      throw error;
    }
  };
  const savedMedia = (row: SavedFile): SavedMedia => ({
    id: row.id,
    name: row.file_name,
    mime: row.mime,
    size: row.size,
    kind: row.kind,
    url: `/api/attachments/${row.attachment_id}`,
    createdAt: row.created_at,
    provenance: gifStorage.provenance(row.attachment_id),
  });
  registerGifCatalog(app, {
    requiredUser,
    save: gifStorage.save,
    provider: options.gifCatalogProvider,
    savedExists: (userId, id) => fileStore.listSaved(userId).some((item) => item.id === id),
  });
  app.get('/api/media-library', async (request) => {
    const userId = requiredUser(request);
    return fileStore.listSaved(userId).map(savedMedia);
  });
  app.post('/api/media-library', async (request) => {
    const userId = requiredUser(request);
    const { uploadId, kind } = z
      .object({ uploadId: idSchema, kind: z.enum(['gif', 'sticker']) })
      .parse(request.body);
    const upload = fileStore.libraryCandidate(uploadId, userId);
    if (!upload) problem(400, 'Choose an upload that belongs to your account');
    if (fileStore.isSaved(uploadId)) problem(409, 'This image is already saved');
    if (
      upload.size <= 0 ||
      upload.size > maxSavedMediaBytes ||
      (kind === 'gif' && upload.mime !== 'image/gif') ||
      (kind === 'sticker' && !['image/png', 'image/jpeg', 'image/webp'].includes(upload.mime))
    )
      problem(400, 'Choose a GIF or PNG, JPEG, or WebP sticker up to 10 MiB');
    const path = join(uploadDir, uploadId);
    if (!existsSync(path) || statSync(path).size !== upload.size)
      problem(400, 'The uploaded image is missing or incomplete');
    const bytes = readFileSync(path);
    const dimensions = mediaDimensions(bytes, upload.mime);
    if (
      detectedMediaMime(bytes) !== upload.mime ||
      !dimensions ||
      dimensions.width < 1 ||
      dimensions.height < 1 ||
      dimensions.width > 8192 ||
      dimensions.height > 8192 ||
      dimensions.width * dimensions.height > 16_777_216
    )
      problem(400, 'The uploaded image is invalid or its dimensions are too large');
    const id = randomUUID();
    mutateFiles(() => fileStore.commitLibrary(id, userId, uploadId, kind, Date.now(), maxSavedMediaItems));
    const item = fileStore.saved(id);
    return savedMedia(item!);
  });
  app.delete('/api/media-library/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const sourceToRemove = mutateFiles(() => fileStore.deleteLibrary(id, userId));
    if (sourceToRemove) drainAttachmentGarbage([sourceToRemove]);
    return {
      ok: true,
      fileRemoved: !!sourceToRemove && !fileStore.isQueued(sourceToRemove),
    };
  });

  app.post(
    '/api/uploads',
    {
      config: {
        rateLimit: {
          max: 12,
          timeWindow: '1 minute',
          keyGenerator: (request) => {
            // The limiter runs before the authorization hook. Resolve the cookie
            // directly so proxying several users through loopback does not merge
            // their limits; invalid sessions retain a separate per-IP bucket.
            const userId = sessionUserId(database, sessionFromRequest(request));
            return userId ? `account:${userId}` : clientRateLimitKey(request);
          },
        },
      },
    },
    async (request) => {
      const userId = requiredUser(request);
      // 0.81.1 (security): the space reserved below is held until the body ends, and Fastify turns Node's own timeouts
      // off, so a client that sent the headers and then went quiet held up to 500 MB of the host's upload space for as
      // long as it kept the connection open. A minute with nothing sent now closes it: the read fails and the finally
      // gives the space back. Each chunk resets the clock, so a slow upload that keeps going still works. Only this
      // request: Node puts the server's own setting back for the next request on a kept-alive connection, so
      // downloads and live connections keep theirs. (app.inject's stand-in socket has no timer.)
      request.raw.socket.setTimeout?.(uploadIdleMs);
      const accountAvailable =
        accountUploadQuotaBytes - storedUploadBytes(userId) - (inFlightUploads.get(userId) ?? 0);
      if (accountAvailable <= 0) problem(413, accountFullText(accountUploadQuotaBytes));
      const hostAvailable = hostUploadQuotaBytes - storedUploadBytes() - inFlightHostBytes;
      if (hostAvailable <= 0) problem(507, hostFullText(hostUploadQuotaBytes));
      // Reserve the entire per-file maximum when space allows. Near a quota, lower
      // the per-request stream limit to the reserved bytes so concurrent uploads
      // cannot write beyond either allowance.
      const reservation = Math.min(maxUploadBytes, accountAvailable, hostAvailable);
      inFlightUploads.set(userId, (inFlightUploads.get(userId) ?? 0) + reservation);
      inFlightHostBytes += reservation;
      let target: string | undefined;
      try {
        const file = await request.file({ limits: { fileSize: reservation } });
        if (!file) problem(400, 'Choose a file');
        // 0.68.1: a file for an encrypted chat arrives sealed by the sender's app, under a random name. This host
        // can't tell what it is; it only keeps the bytes.
        const sealed = file.mimetype === SEALED_MIME;
        if (sealed && !SEALED_TAG.test(file.filename)) problem(400, 'An encrypted file needs its random name');
        const mime = sealed ? SEALED_MIME : storedMime(file.mimetype);
        const id = randomUUID();
        target = join(uploadDir, id);
        await pipeline(file.file, createWriteStream(target, { flags: 'wx' }));
        const size = statSync(target).size;
        if (!sealed && size > MAX_ATTACHMENT_BYTES) problem(413, 'Files can be up to 500 MB.');
        // 0.68.2: say which space ran out (the old "File exceeds available upload storage" read like a bug).
        if (file.file.truncated || size > reservation)
          problem(
            413,
            reservation >= maxUploadBytes
              ? 'Files can be up to 500 MB.'
              : reservation === accountAvailable
                ? `Only ${bytesText(accountAvailable)} of your upload storage is left, and this file is bigger. ${accountFullText(accountUploadQuotaBytes, false)}`
                : `This server has only ${bytesText(hostAvailable)} of upload storage left, and this file is bigger. ${hostFullText(hostUploadQuotaBytes, false)}`,
          );
        if (size === 0) problem(400, 'File is empty');
        const name = storedFileName(file.filename);
        fileStore.insert({
          id,
          owner_id: userId,
          message_id: null,
          file_name: name,
          mime,
          size,
          relative_path: id,
          created_at: Date.now(),
          library_origin: 0,
          media_kind: null,
        });
        return { id, name, mime, size, url: `/api/attachments/${id}` };
      } catch (error) {
        if (target && existsSync(target)) {
          try {
            unlinkSync(target);
          } catch (cleanupError) {
            app.log.error({ err: cleanupError }, 'Could not remove failed upload');
          }
        }
        throw error;
      } finally {
        const remaining = (inFlightUploads.get(userId) ?? 0) - reservation;
        if (remaining > 0) inFlightUploads.set(userId, remaining);
        else inFlightUploads.delete(userId);
        inFlightHostBytes -= reservation;
      }
    },
  );
  app.delete('/api/uploads/:id', async (request) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    mutateFiles(() => fileStore.deleteUpload(id, userId));
    drainAttachmentGarbage([id]);
    return {
      ok: true,
      fileRemoved: !fileStore.isQueued(id),
    };
  });
  app.get('/api/attachments/:id', async (request, reply) => {
    const userId = requiredUser(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const a = fileStore.download(id);
    if (!a) problem(404, 'File not found');
    const profileImage =
      profiles.usesImage(id) ||
      groupIconVisible(id, userId) ||
      serverThemes.imageVisible(id, userId) ||
      serverIconVisible(id, userId);
    if (
      !profileImage &&
      (a.message_id
        ? a.deleted_at !== null || !a.scope_type || !a.scope_id || !access(userId, a.scope_type, a.scope_id)
        : a.owner_id !== userId)
    )
      problem(403, 'File is unavailable');
    const path = join(uploadDir, a.relative_path);
    if (!existsSync(path)) problem(404, 'File is missing from host storage');
    reply
      .header('Content-Type', a.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Length', a.size)
      .header('Accept-Ranges', 'bytes');
    reply.header(
      'Content-Disposition',
      /^(image|audio|video)\//.test(a.mime) ? 'inline' : downloadDisposition(a.file_name),
    );
    // 0.55: an upload's id never gets other content (a new picture is a new upload), so the viewer's PC may keep
    // it. "private": only that PC, never a shared cache — files need a login. Refusals above stay no-store.
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    // 0.65.2: just the part a player asks for, so jumping far ahead in a video doesn't download everything before it
    // first, and the desktop app's relay passes on the file's size. One range only; other requests get it all.
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, a.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), a.size - 1) : a.size - 1;
      if (start > end) return reply.code(416).header('Content-Range', `bytes */${a.size}`).send();
      reply
        .code(206)
        .header('Content-Range', `bytes ${start}-${end}/${a.size}`)
        .header('Content-Length', end - start + 1);
      return reply.send(createReadStream(path, { start, end }));
    }
    return reply.send(createReadStream(path));
  });

  // 0.70.6: LiveKit's "why didn't the websocket open" check, for a call going through the relay (livekitRelay.ts).
  app.get(`${LIVEKIT_RELAY_PATH}/rtc/*`, async (request, reply) => {
    if (!livekitWs) return reply.code(404).send({ error: 'Not found' });
    const { status, text } = await relayValidate(livekitWs, request.url);
    return reply.code(status).type('text/plain; charset=utf-8').send(text);
  });
  app.post('/api/calls/:type/:id/token', async (request, reply) => {
    const userId = requiredUser(request);
    const { type, id } = z.object({ type: scopeSchema, id: idSchema }).parse(request.params);
    if (type === 'channel') {
      const channel = serverStore.channel(id);
      if (!channel) problem(404, 'Channel not found');
      if (channel.type !== 'voice') problem(400, 'Channel is not a voice channel');
      if (!channelPolicy(userId, id).join) problem(403, 'Voice channel access denied');
      if (voiceFull(userId, id)) problem(403, VOICE_FULL);
    } else if (!conversationCallAllowed(userId, id)) {
      problem(403, 'Conversation call access denied');
    }
    if (!livekit) return reply.code(503).send({ error: 'Voice server is unavailable' });
    const url = livekitUrlForRequest(request);
    if (!url)
      return reply.code(503).send({ error: 'Voice server needs a public WSS URL for remote callers' });
    // 0.68.3: a call in an encrypted chat is sealed end to end; apps that can't (0.68.2 and older) stay out of it.
    const sealing = z.object({ e2ee: z.boolean().optional() }).parse(request.body ?? {}).e2ee;
    const pin = callKeyPin(type, id);
    if (pin.epoch && !sealing) problem(409, E2EE_CALLS_NEEDED);
    if (pin.needsNewKey) problem(409, E2EE_NEW_KEY_NEEDED);
    const session = sessionFromRequest(request);
    if (!session) problem(401, 'Sign in required');
    const sessionNonce = randomUUID();
    const token = new AccessToken(livekit.apiKey, livekit.apiSecret, {
      // LiveKit replaces an older connection with the same identity in this room.
      // One account therefore cannot multiply active participants in one call.
      identity: `nexus-user-${userId}`,
      name: user(userId).displayName,
      metadata: JSON.stringify({
        nexusUserId: userId,
        sessionNonce,
        sessionProof: livekitSessionProof(sessionTokenHash(session), sessionNonce),
      }),
      ttl: 60,
    });
    token.addGrant({
      roomJoin: true,
      room: livekitRoom(type, id),
      canPublish: type !== 'channel' || maySpeakInChannel(userId, id),
      canSubscribe: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });
    const relayUrl = livekitRelayUrlForRequest(request);
    return { url, token: await token.toJwt(), ...(relayUrl ? { relayUrl } : {}), ...callKeyFields(pin) };
  });

  io.use((socket, next) => {
    const token = readCookie(socket.handshake.headers.cookie);
    const hash = token ? sessionTokenHash(token) : undefined;
    const userId = sessionUserIdFromHash(database, hash);
    if (!userId) return next(new Error('Sign in required'));
    accounts.sessionSeen(hash!, Date.now());
    socket.data.userId = userId;
    socket.data.sessionHash = hash;
    next();
  });
  // Session 5: nobody records a call until everyone else in it has said yes.
  type RecordingRequest = {
    id: string;
    type: ScopeType;
    scopeId: string;
    requesterId: string;
    allowed: Set<string>;
    timer: ReturnType<typeof setTimeout>;
  };
  const recordingRequests = new Map<string, RecordingRequest>();
  const callMemberIds = (type: ScopeType, id: string) => [
    ...(voiceRooms.get(voiceKey(type, id))?.members.keys() ?? []),
  ];
  // 0.59 (#13, #25): playing soundboard sounds and drawing on shared screens, live.
  const callLive = createCallLive(io, {
    members: callMemberIds,
    sharing: (type, id, userId) => !!voiceRooms.get(voiceKey(type, id))?.members.get(userId)?.screenSharing,
    channelServer: (channelId) => serverStore.channel(channelId)?.server_id,
    sound: soundStore.sound,
    // 0.81.1 (security): the whole call hears a sound, so playing one needs the posting rules (mayInteract) and, in a
    // broadcast, being a speaker.
    mayPlay: (userId, type, id) =>
      mayInteract(userId, type, id) && (type !== 'channel' || canSpeakInChannel(userId, id)),
  });
  const finishRecordingRequest = (request: RecordingRequest, approved: boolean, declinedBy?: string) => {
    if (recordingRequests.get(request.id) !== request) return;
    recordingRequests.delete(request.id);
    clearTimeout(request.timer);
    io.to(`user:${request.requesterId}`).emit('recording:decision', {
      requestId: request.id,
      approved,
      ...(declinedBy ? { declinedBy } : {}),
    });
    for (const memberId of callMemberIds(request.type, request.scopeId))
      if (memberId !== request.requesterId)
        io.to(`user:${memberId}`).emit('recording:closed', { requestId: request.id });
  };
  const checkRecordingRequest = (request: RecordingRequest) => {
    const members = callMemberIds(request.type, request.scopeId);
    if (!members.includes(request.requesterId)) return finishRecordingRequest(request, false);
    if (members.every((memberId) => memberId === request.requesterId || request.allowed.has(memberId)))
      finishRecordingRequest(request, true);
  };

  io.on('connection', (socket) => {
    const userId = socket.data.userId as string;
    // 0.81.1 (security): handshakes that come in together all pass the count above; past the cap they're closed here
    // (the count and the join below run without a break). Closing the transport, not the socket, lets apps retry.
    if (liveSockets(userId) >= MAX_SOCKETS_PER_ACCOUNT) {
      socket.conn.close();
      return;
    }
    socket.use((packet, next) => {
      const event = packet[0];
      // 0.59: game, screen-drawing and soundboard events get their own budget; extra ones are dropped.
      // 0.81.1 (security): so do typing, whiteboard, presence and recording events (they had no limit).
      if (
        typeof event === 'string' &&
        (event === 'typing' || /^(game|draw|soundboard|board|presence|recording):/.test(event))
      )
        return allowExtraEvent(userId, packet[1]) ? next() : undefined;
      if (typeof event !== 'string' || !event.startsWith('call:')) return next();
      let bytes: number;
      try {
        bytes = Buffer.byteLength(JSON.stringify(packet[1] ?? null), 'utf8');
      } catch {
        socket.disconnect(true);
        return next(new Error('Invalid call event'));
      }
      if (!allowCallEvent(userId, event, bytes)) {
        socket.disconnect(true);
        return next(new Error('Call event rate exceeded'));
      }
      next();
    });
    const before = io.sockets.adapter.rooms.get(`user:${userId}`)?.size ?? 0;
    socket.join(`user:${userId}`);
    // 0.59 (#22): reminders that came due while you were away.
    messageExtras.deliverWaiting(userId);
    for (const serverId of serverStore.idsForUser(userId)) {
      socket.join(`server:${serverId}`);
      for (const c of serverStore.channels(serverId))
        if (channelPolicy(userId, c.id).view) socket.join(room('channel', c.id));
    }
    for (const id of conversationStore.idsForUser(userId)) socket.join(room('conversation', id));
    // Only rooms this socket may see: it joined exactly the scope rooms it has access to.
    socket.emit(
      'voice:snapshot',
      [...voiceRooms.values()]
        .filter((entry) => entry.members.size && socket.rooms.has(room(entry.type, entry.id)))
        .map(voiceState),
    );
    // Day 2 #15: friends and blockers read once, not twice for every person online (a restart reconnects everyone).
    const known = { friends: new Set(socialStore.friendIds(userId)), blockers: new Set(socialStore.blockersOf(userId)) };
    socket.emit(
      'presence:snapshot',
      profiles
        .visibleIds()
        .filter(
          (id) => (io.sockets.adapter.rooms.get(`user:${id}`)?.size ?? 0) > 0 && seesPresence(id, userId, known),
        ),
    );
    if (before === 0 && user(userId).status !== 'invisible') emitPresence(userId, true);
    // 0.53: a newly opened app counts as "here", so someone who was away is back.
    refreshAway(userId);
    socket.on('presence:hidden', (raw: unknown) => {
      if ((raw as { hidden?: unknown } | null)?.hidden === true) hiddenSockets.add(socket.id);
      else hiddenSockets.delete(socket.id);
    });
    socket.on('presence:away', (raw: unknown) => {
      const away = (raw as { away?: unknown } | null)?.away === true;
      const sockets = awaySockets.get(userId) ?? new Set<string>();
      if (away) sockets.add(socket.id);
      else sockets.delete(socket.id);
      if (sockets.size) awaySockets.set(userId, sockets);
      else awaySockets.delete(userId);
      // 0.81.1 (security): flipping away/back in a loop was announced every time. The state above stays right
      // (phone pushes read it); a skipped announcement catches up on the next event or reconnect.
      if (allowVoiceEvent(userId, 'away')) refreshAway(userId);
    });

    socket.on('call:invite', async (raw: unknown, ack?: (value: unknown) => void) => {
      if (sessionUserIdFromHash(database, socket.data.sessionHash) !== userId)
        return ack?.({ error: 'Sign in required' });
      const parsed = z
        .object({
          conversationId: idSchema,
          video: z.boolean(),
          // 0.53 (#39): ring only these people (someone not in the call yet), not the whole chat.
          userIds: z.array(idSchema).min(1).max(10).optional(),
        })
        .strict()
        .safeParse(raw);
      if (!parsed.success) return ack?.({ error: 'Invalid call invitation' });
      const { conversationId, video, userIds: targets } = parsed.data;
      if (!conversationCallAllowed(userId, conversationId))
        return ack?.({ error: 'Conversation call access denied' });
      if (!socket.rooms.has(`call:conversation:${conversationId}`)) {
        if (!livekitService) return ack?.({ error: 'Join the call before inviting others' });
        try {
          const participant = await livekitService.getParticipant(
            livekitRoom('conversation', conversationId),
            `nexus-user-${userId}`,
          );
          const metadata = JSON.parse(participant.metadata || '{}') as {
            nexusUserId?: unknown;
            sessionNonce?: unknown;
            sessionProof?: unknown;
          };
          const nonce = typeof metadata.sessionNonce === 'string' ? metadata.sessionNonce : '';
          const proof = typeof metadata.sessionProof === 'string' ? metadata.sessionProof : '';
          if (
            metadata.nexusUserId !== userId ||
            !idSchema.safeParse(nonce).success ||
            !/^[a-f0-9]{64}$/.test(proof) ||
            !socket.data.sessionHash ||
            !timingSafeEqual(
              Buffer.from(proof, 'hex'),
              Buffer.from(livekitSessionProof(socket.data.sessionHash, nonce), 'hex'),
            )
          )
            return ack?.({ error: 'Join the call before inviting others' });
        } catch (error) {
          if ((error as { status?: number }).status !== 404)
            app.log.warn({ err: error, conversationId }, 'Could not verify call participant');
          return ack?.({ error: 'Join the call before inviting others' });
        }
        if (
          !socket.connected ||
          sessionUserIdFromHash(database, socket.data.sessionHash) !== userId ||
          !conversationCallAllowed(userId, conversationId)
        )
          return ack?.({ error: 'Call invitation is no longer available' });
        markSfuPresent('conversation', conversationId, userId);
      }
      const memberIds = conversationStore.memberIds(conversationId);
      // 0.81.1 (security): only people in this chat. Made-up ids gave every ring its own cooldown (a ring flood).
      if (targets?.some((id) => !memberIds.includes(id))) return ack?.({ error: 'Invalid call invitation' });
      const targetSet = targets ? new Set(targets) : null;
      const replaceKey = `${userId}:${conversationId}${targetSet ? `:${[...targetSet].sort().join(',')}` : ''}`;
      const sentAt = Date.now();
      const voiceEntry = voiceRooms.get(voiceKey('conversation', conversationId));
      const alreadyIn = new Set(
        voiceEntry ? voiceState(voiceEntry).members.map((member) => member.userId) : [],
      );
      const candidates = memberIds.filter(
        (memberId) =>
          memberId !== userId &&
          conversationCallAllowed(memberId, conversationId) &&
          // 0.81 (release): a chat still waiting under someone's Message requests doesn't ring them.
          !messageRequests.state(conversationId, memberId) &&
          (!targetSet || (targetSet.has(memberId) && !alreadyIn.has(memberId))),
      );
      if (targetSet && !candidates.length) return ack?.({ error: "They're already in the call." });
      // 0.81.1 (security): the 20 s wait is per person rung, so another list of people (or the whole chat) can't ring
      // them again sooner.
      const ringKey = (memberId: string) => `${userId}:${conversationId}:${memberId}`;
      const eligibleRecipients = candidates.filter(
        (memberId) => (callInviteCooldown.get(ringKey(memberId)) ?? 0) <= sentAt,
      );
      if (candidates.length && !eligibleRecipients.length)
        return ack?.({
          error: targets
            ? 'Wait a moment before ringing them again'
            : 'Wait before inviting this conversation again',
        });
      const recipients = eligibleRecipients.filter(
        (memberId) => (io.sockets.adapter.rooms.get(`user:${memberId}`)?.size ?? 0) > 0,
      );
      const onlineRecipients = new Set(recipients);
      const offlineRecipients = eligibleRecipients.length - recipients.length;
      const priorId = latestCallInvitation.get(replaceKey);
      const prior = priorId ? callInvitations.get(priorId) : undefined;
      const invitationId = randomUUID();
      const expiresAt = sentAt + callInviteTtlMs;
      if (eligibleRecipients.length) {
        try {
          callRecords.createAttempt({
            invitationId,
            callerId: userId,
            conversationId,
            video,
            sentAt,
            expiresAt,
            recipients: eligibleRecipients.map((id) => ({ id, online: onlineRecipients.has(id) })),
          });
        } catch (error) {
          app.log.error({ err: error }, 'Could not save call invitation');
          return ack?.({ error: 'Could not send call invitation' });
        }
      }
      if (prior) cancelCallInvitation(prior, 'replaced');
      const timer = setTimeout(() => {
        const pending = callInvitations.get(invitationId);
        if (pending) expireCallInvitation(pending);
      }, callInviteTtlMs);
      timer.unref();
      callInvitations.set(invitationId, {
        id: invitationId,
        conversationId,
        callerUserId: userId,
        callerSocketId: socket.id,
        pendingRecipients: new Set(recipients),
        claims: new Map(),
        expiresAt,
        timer,
        video,
        sentAt,
        rings: new Set(eligibleRecipients),
        replaceKey,
      });
      latestCallInvitation.set(replaceKey, invitationId);
      if (video) markCallVideo(conversationId);
      for (const recipientId of recipients)
        io.to(`user:${recipientId}`).emit('call:incoming', {
          invitationId,
          conversationId,
          fromUserId: userId,
          video,
          sentAt,
          expiresAt,
        });
      // 0.72: phones ring too — also for people with Orbit closed (who weren't rung at all before). Not in Do not
      // disturb, not for a muted chat or someone blocked, like the app's own ringtone.
      const caller = user(userId).displayName;
      const rung = new Set<string>();
      for (const recipientId of eligibleRecipients) {
        if (activeSomewhere(recipientId) || user(recipientId).status === 'dnd') continue;
        if (socialStore.blocked(recipientId, userId) || socialStore.blocked(userId, recipientId)) continue;
        if ((pushMemberMuted.get(conversationId, recipientId) as { muted: number } | undefined)?.muted) continue;
        if (lockedHidden(recipientId).has(conversationId)) continue;
        rung.add(recipientId);
        push.notify(
          recipientId,
          {
            title: `${caller} is calling you`.slice(0, 100),
            body: video ? 'Incoming video call — tap to open Orbit' : 'Incoming voice call — tap to open Orbit',
            tag: 'orbit-call',
            scope: `conversation:${conversationId}`,
            requireInteraction: true,
            renotify: true,
          },
          // The phone's own focus mode and quiet hours, as for a message that mentions them.
          {
            ttl: Math.ceil(callInviteTtlMs / 1000),
            urgency: 'high',
            about: { scope: `conversation:${conversationId}`, authorId: userId, mentioned: true },
          },
        );
      }
      if (rung.size) ringPushes.set(invitationId, { caller, video, recipients: rung });
      if (eligibleRecipients.length) {
        const ringKeys = eligibleRecipients.map(ringKey);
        for (const key of ringKeys) callInviteCooldown.set(key, sentAt + 20_000);
        setTimeout(() => {
          for (const key of ringKeys)
            if ((callInviteCooldown.get(key) ?? 0) <= Date.now()) callInviteCooldown.delete(key);
        }, 20_000).unref();
      }
      ack?.({
        ok: true,
        invitationId,
        recipients: recipients.length,
        offlineRecipients,
        recipientIds: recipients,
        expiresAt,
      });
    });

    socket.on('call:check', (raw: unknown, ack?: (value: unknown) => void) => {
      if (sessionUserIdFromHash(database, socket.data.sessionHash) !== userId)
        return ack?.({ error: 'Sign in required' });
      const parsed = z.object({ invitationId: idSchema }).strict().safeParse(raw);
      if (!parsed.success) return ack?.({ error: 'Invalid call invitation' });
      const invitation = pendingCallInvitationFor(parsed.data.invitationId, userId);
      if (!invitation) return ack?.({ error: 'Call invitation is no longer available' });
      const claim = currentCallClaim(invitation, userId);
      if (claim && claim.socketId !== socket.id)
        return ack?.({ error: 'Call invitation is being answered on another device' });
      if (claim) return ack?.({ ok: true, claimExpiresAt: claim.expiresAt });
      const claimExpiresAt = Date.now() + callInviteClaimTtlMs;
      invitation.claims.set(userId, {
        socketId: socket.id,
        expiresAt: claimExpiresAt,
      });
      ack?.({ ok: true, claimExpiresAt });
    });

    socket.on('call:release', (raw: unknown, ack?: (value: unknown) => void) => {
      if (sessionUserIdFromHash(database, socket.data.sessionHash) !== userId)
        return ack?.({ error: 'Sign in required' });
      const parsed = z.object({ invitationId: idSchema }).strict().safeParse(raw);
      if (!parsed.success) return ack?.({ error: 'Invalid call invitation' });
      const invitation = pendingCallInvitationFor(parsed.data.invitationId, userId);
      if (!invitation) return ack?.({ error: 'Call invitation is no longer available' });
      if (currentCallClaim(invitation, userId)?.socketId !== socket.id)
        return ack?.({ error: 'Call invitation is not claimed by this device' });
      invitation.claims.delete(userId);
      if (Date.now() >= invitation.expiresAt) expireCallInvitation(invitation);
      ack?.({ ok: true });
    });

    socket.on('call:resolve', (raw: unknown, ack?: (value: unknown) => void) => {
      if (sessionUserIdFromHash(database, socket.data.sessionHash) !== userId)
        return ack?.({ error: 'Sign in required' });
      const parsed = z
        .object({ invitationId: idSchema, decision: z.enum(['accept', 'decline']) })
        .strict()
        .safeParse(raw);
      if (!parsed.success) return ack?.({ error: 'Invalid call resolution' });
      const invitation = pendingCallInvitationFor(parsed.data.invitationId, userId);
      if (!invitation) return ack?.({ error: 'Call invitation is no longer available' });
      const claim = currentCallClaim(invitation, userId);
      if (claim && claim.socketId !== socket.id)
        return ack?.({ error: 'Call invitation is being answered on another device' });
      if (parsed.data.decision === 'accept' && claim?.socketId !== socket.id)
        return ack?.({ error: 'Check the call invitation before accepting' });
      if (
        !finishCallInvitationRecord(
          invitation.id,
          userId,
          parsed.data.decision === 'accept' ? 'accepted' : 'declined',
        )
      )
        return ack?.({ error: 'Could not save call response' });
      invitation.pendingRecipients.delete(userId);
      invitation.rings.delete(userId);
      invitation.claims.delete(userId);
      ringPushes.get(invitation.id)?.recipients.delete(userId);
      ringEnded(invitation, userId, parsed.data.decision === 'accept' ? 'accepted' : 'declined');
      io.to(`user:${userId}`).emit('call:resolved', {
        invitationId: invitation.id,
        conversationId: invitation.conversationId,
        decision: parsed.data.decision,
        resolvedBySocketId: socket.id,
      });
      if (!invitation.pendingRecipients.size) forgetCallInvitation(invitation);
      ack?.({ ok: true });
    });

    // 0.74.1 (feedback: "when i click answer it only opens the app"): Answer on a phone's ringing call opens Orbit
    // after the call went out to the devices that were online — this hands that device the call, so it can answer it.
    // Only when asked for one chat's call: a device coming online doesn't start ringing by itself.
    socket.on('call:pending', (raw: unknown, ack?: (value: unknown) => void) => {
      if (sessionUserIdFromHash(database, socket.data.sessionHash) !== userId)
        return ack?.({ error: 'Sign in required' });
      const parsed = z.object({ conversationId: idSchema }).strict().safeParse(raw);
      if (!parsed.success) return ack?.({ error: 'Invalid call' });
      const now = Date.now();
      for (const invitation of callInvitations.values()) {
        if (invitation.conversationId !== parsed.data.conversationId || now >= invitation.expiresAt) continue;
        if (!invitation.rings.has(userId)) continue;
        try {
          if (callRecords.reopen(invitation.id, userId)) io.to(`user:${userId}`).emit('call:history-changed');
        } catch (error) {
          app.log.error({ err: error, invitationId: invitation.id }, 'Could not reopen call invitation');
          return ack?.({ error: 'Could not open the call' });
        }
        invitation.pendingRecipients.add(userId);
        return ack?.({
          invite: {
            invitationId: invitation.id,
            conversationId: invitation.conversationId,
            fromUserId: invitation.callerUserId,
            video: invitation.video,
            sentAt: invitation.sentAt,
            expiresAt: invitation.expiresAt,
          },
        });
      }
      ack?.({ error: 'The call is no longer ringing' });
    });

    socket.on('call:cancel', (raw: unknown, ack?: (value: unknown) => void) => {
      if (sessionUserIdFromHash(database, socket.data.sessionHash) !== userId)
        return ack?.({ error: 'Sign in required' });
      const parsed = z.object({ invitationId: idSchema }).strict().safeParse(raw);
      if (!parsed.success) return ack?.({ error: 'Invalid call invitation' });
      const invitation = callInvitations.get(parsed.data.invitationId);
      if (!invitation || invitation.callerUserId !== userId || invitation.callerSocketId !== socket.id)
        return ack?.({ error: 'Call invitation is no longer available' });
      cancelCallInvitation(invitation, 'cancelled');
      ack?.({ ok: true });
    });

    socket.on('call:join', (raw: unknown, ack?: (value: unknown) => void) => {
      const parsed = z
        .object({ type: scopeSchema, id: idSchema, e2ee: z.boolean().optional() })
        .safeParse(raw);
      if (!parsed.success) return ack?.({ error: 'Invalid call' });
      const { type, id } = parsed.data;
      if (!access(userId, type, id)) return ack?.({ error: 'Access denied' });
      if (type === 'channel' && serverStore.channel(id)?.type !== 'voice')
        return ack?.({ error: 'Not a voice channel' });
      if (type === 'channel' && !channelPolicy(userId, id).join) return ack?.({ error: 'Access denied' });
      // 0.81.1 (security): LiveKit keeps a timed-out (or rules-gated) member to listening; a direct call can't, so they
      // stay out of it.
      const refusal = type === 'channel' ? moderation.postRefusal(userId, serverStore.channel(id)!.server_id) : null;
      if (refusal) return ack?.({ error: refusal });
      if (type === 'channel' && voiceFull(userId, id)) return ack?.({ error: VOICE_FULL });
      const name = `call:${type}:${id}`;
      const peers = [...(io.sockets.adapter.rooms.get(name) ?? [])];
      if (type === 'conversation') {
        const kind = conversationStore.kind(id);
        // Only the person who blocked hears why; the blocked person just sees the call fail.
        const refuse = (otherIds: string[], own: string) =>
          ack?.({
            error: otherIds.some((otherId) => socialStore.blocked(userId, otherId)) ? own : 'Call failed.',
          });
        const blockedMembers = conversationStore
          .memberIds(id)
          .filter((memberId) => memberId !== userId && blockedBetween(userId, memberId));
        if (kind === 'dm' && blockedMembers.length)
          return refuse(blockedMembers, 'You blocked this person. Unblock them to call.');
      }
      // participants maps each peer socket to its account, so clients can label mesh tiles.
      const participants = (peerIds: string[]) =>
        peerIds.flatMap((peerId) => {
          const peerUserId = io.sockets.sockets.get(peerId)?.data.userId;
          return typeof peerUserId === 'string' ? [{ peerId, userId: peerUserId }] : [];
        });
      // 0.68.3: the same key pin as LiveKit calls; direct calls prove their connection fingerprints with it.
      const pin = callKeyPin(type, id);
      if (pin.epoch && !parsed.data.e2ee) return ack?.({ error: E2EE_CALLS_NEEDED });
      if (pin.needsNewKey) return ack?.({ error: E2EE_NEW_KEY_NEEDED });
      if (socket.rooms.has(name)) {
        const others = peers.filter((peerId) => peerId !== socket.id);
        return ack?.({ peers: others, participants: participants(others), ...callKeyFields(pin) });
      }
      // 0.81.1 (security): one seat per account, so one member's sockets can't fill the room. The cap counts other
      // accounts' sockets, and a newer socket of the same account takes the seat over (as LiveKit does).
      const others = peers.filter((peerId) => io.sockets.sockets.get(peerId)?.data.userId !== userId);
      if (others.length >= 4)
        return ack?.({ error: 'This room supports up to four peers. An SFU is required for larger rooms.' });
      evictCallPeers(type, id, userId);
      socket.join(name);
      ack?.({ peers: others, participants: participants(others), ...callKeyFields(pin) });
      socket.to(name).emit('call:peer-joined', { peerId: socket.id, userId });
    });
    socket.on('call:leave', (raw: unknown) => {
      const parsed = z.object({ type: scopeSchema, id: idSchema }).safeParse(raw);
      if (!parsed.success) return;
      if (parsed.data.type === 'conversation')
        for (const invitation of callInvitations.values())
          if (invitation.callerSocketId === socket.id && invitation.conversationId === parsed.data.id)
            cancelCallInvitation(invitation, 'cancelled');
      const name = `call:${parsed.data.type}:${parsed.data.id}`;
      if (socket.rooms.has(name)) {
        socket.leave(name);
        socket.to(name).emit('call:peer-left', { peerId: socket.id });
      }
    });
    socket.on('call:signal', (raw: unknown) => {
      const parsed = z
        .object({ type: scopeSchema, id: idSchema, target: z.string().max(50), signal: z.unknown() })
        .safeParse(raw);
      if (!parsed.success) return;
      const serializedSignal = JSON.stringify(parsed.data.signal);
      if (!serializedSignal || serializedSignal.length > 32000) return;
      const name = `call:${parsed.data.type}:${parsed.data.id}`;
      const target = io.sockets.sockets.get(parsed.data.target);
      if (!socket.rooms.has(name) || !target?.rooms.has(name)) return;
      if (
        parsed.data.type === 'channel' &&
        (!channelPolicy(userId, parsed.data.id).join ||
          !channelPolicy(target.data.userId as string, parsed.data.id).join)
      )
        return;
      if (parsed.data.type === 'conversation' && blockedDirect(userId, parsed.data.id)) return;
      target.emit('call:signal', { from: socket.id, signal: parsed.data.signal });
    });
    socket.on('recording:request', (raw: unknown, ack?: (value: unknown) => void) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const parsed = z.object({ type: scopeSchema, id: idSchema }).strict().safeParse(raw);
      if (!parsed.success) return reply({ ok: false, error: 'Invalid request' });
      const { type, id } = parsed.data;
      const members = callMemberIds(type, id);
      if (!members.includes(userId)) return reply({ ok: false, error: 'Join the call first' });
      const live = type === 'channel' ? broadcasts.get(id) : undefined;
      if (live) {
        if (!broadcastStaff(userId, live))
          return reply({ ok: false, error: 'Only the host or an admin can record a broadcast' });
        io.to(room('channel', id)).emit('broadcast:recording', { channelId: id, userId });
        return reply({ ok: true, approved: true });
      }
      for (const existing of recordingRequests.values())
        if (existing.requesterId === userId && existing.type === type && existing.scopeId === id)
          finishRecordingRequest(existing, false);
      const others = members.filter((memberId) => memberId !== userId);
      if (!others.length) return reply({ ok: true, approved: true });
      const request: RecordingRequest = {
        id: randomUUID(),
        type,
        scopeId: id,
        requesterId: userId,
        allowed: new Set(),
        timer: setTimeout(() => finishRecordingRequest(request, false), 60_000),
      };
      request.timer.unref?.();
      recordingRequests.set(request.id, request);
      for (const memberId of others)
        io.to(`user:${memberId}`).emit('recording:asked', {
          requestId: request.id,
          type,
          id,
          requesterId: userId,
        });
      reply({ ok: true, requestId: request.id, waiting: others.length });
    });
    socket.on('recording:answer', (raw: unknown) => {
      const parsed = z.object({ requestId: idSchema, allow: z.boolean() }).strict().safeParse(raw);
      if (!parsed.success) return;
      const request = recordingRequests.get(parsed.data.requestId);
      if (!request || request.requesterId === userId) return;
      if (!callMemberIds(request.type, request.scopeId).includes(userId)) return;
      if (!parsed.data.allow) return finishRecordingRequest(request, false, userId);
      request.allowed.add(userId);
      checkRecordingRequest(request);
    });
    socket.on('recording:cancel', (raw: unknown) => {
      const parsed = z.object({ requestId: idSchema }).strict().safeParse(raw);
      const request = parsed.success ? recordingRequests.get(parsed.data.requestId) : undefined;
      if (request?.requesterId === userId) finishRecordingRequest(request, false);
    });
    // Session 5: "… is typing". Relayed to the others in the chat or channel; at most every 1.5 s.
    const typingAt = new Map<string, number>();
    socket.on('typing', (raw: unknown) => {
      // 0.81.1 (security): typing:false skipped the 1.5 s throttle, so a loop of them reached the whole room.
      if (!allowVoiceEvent(userId, 'typing')) return;
      const parsed = z
        .object({ type: scopeSchema, id: idSchema, typing: z.boolean() })
        .strict()
        .safeParse(raw);
      if (!parsed.success) return;
      const { type, id, typing } = parsed.data;
      const name = room(type, id);
      if (!socket.rooms.has(name)) return;
      if (type === 'channel' && !channelPolicy(userId, id).send) return;
      const key = `${type}:${id}`;
      const now = Date.now();
      if (typing && now - (typingAt.get(key) ?? 0) < 1500) return;
      if (typing) typingAt.set(key, now);
      else typingAt.delete(key);
      if (typingAt.size > 50) typingAt.clear();
      let recipients = socket.to(name).except(`user:${userId}`);
      if (type === 'conversation')
        for (const memberId of conversationStore.memberIds(id))
          if (memberId !== userId && blockedBetween(userId, memberId))
            recipients = recipients.except(`user:${memberId}`);
      recipients.emit('typing', { type, id, userId, typing });
    });
    // Voice presence events are not call: events: they have their own silent limits
    // and never disconnect, so push-to-talk or quick toggles cannot drop the socket.
    socket.on('voice:self', (raw: unknown) => {
      if (!allowVoiceEvent(userId, 'self')) return;
      const parsed = voiceSelfSchema.safeParse(raw);
      if (parsed.success) applyVoiceSelf(userId, parsed.data);
    });
    // 0.59 bugs (#2.3): who is talking, for everyone who sees the call (not only the people in it). Each app
    // reports only itself; a muted person never counts as talking.
    socket.on('voice:speaking', (raw: unknown) => {
      if (!allowVoiceEvent(userId, 'speak')) return;
      const parsed = z
        .object({ type: scopeSchema, id: idSchema, speaking: z.boolean() })
        .strict()
        .safeParse(raw);
      if (!parsed.success) return;
      const { type, id } = parsed.data;
      const entry = voiceRooms.get(voiceKey(type, id));
      const member = entry?.members.get(userId);
      if (!entry || !member) return;
      const speaking = parsed.data.speaking && !member.muted && !member.deafened;
      if (!!member.speaking === speaking) return;
      if (speaking) member.speaking = true;
      else delete member.speaking;
      emitScope(type, id, 'voice:speaking', { type, id, userId, speaking });
    });
    whiteboards.attach(socket, userId);
    callLive.attach(socket, userId);
    chatGames.attach(socket, userId);
    // 0.57 (#3): tells one person in the same call that you started or stopped whispering to them
    // (only they hear you; the call engines keep the sound from everyone else).
    socket.on('voice:whisper', (raw: unknown) => {
      if (!allowVoiceEvent(userId, 'self')) return;
      const parsed = z
        .object({ type: scopeSchema, id: idSchema, to: idSchema, active: z.boolean() })
        .strict()
        .safeParse(raw);
      if (!parsed.success || parsed.data.to === userId) return;
      const { type, id, to, active } = parsed.data;
      const members = voiceRooms.get(voiceKey(type, id))?.members;
      if (!members?.has(userId) || (active && !members.has(to))) return;
      io.to(`user:${to}`).emit('voice:whisper', { type, id, from: userId, active });
    });
    socket.on('voice:sync', (raw: unknown) => {
      if (!allowVoiceEvent(userId, 'sync')) return;
      const parsed = z.object({ type: scopeSchema, id: idSchema }).strict().safeParse(raw);
      if (!parsed.success || !livekitService) return;
      const { type, id } = parsed.data;
      if (!access(userId, type, id)) return;
      if (type === 'channel' && serverStore.channel(id)?.type !== 'voice') return;
      scheduleLivekitReconcile(type, id);
      // LiveKit can list a participant for a moment after they disconnect; look once more.
      setTimeout(() => scheduleLivekitReconcile(type, id), 1_500).unref();
    });
    socket.on('disconnecting', () => {
      for (const invitation of callInvitations.values()) {
        if (invitation.callerSocketId === socket.id) cancelCallInvitation(invitation, 'caller-disconnected');
        else
          for (const [recipientId, claim] of invitation.claims)
            if (claim.socketId === socket.id) {
              invitation.claims.delete(recipientId);
              if (Date.now() >= invitation.expiresAt) expireCallInvitation(invitation);
            }
      }
      for (const name of socket.rooms)
        if (name.startsWith('call:')) socket.to(name).emit('call:peer-left', { peerId: socket.id });
    });
    socket.on('disconnect', () => {
      hiddenSockets.delete(socket.id);
      const awayHere = awaySockets.get(userId);
      awayHere?.delete(socket.id);
      if (awayHere && !awayHere.size) awaySockets.delete(userId);
      if (!io.sockets.adapter.rooms.get(`user:${userId}`)?.size) {
        // Offline says it all; next time they start "here".
        awaySockets.delete(userId);
        announcedAway.delete(userId);
        // 0.81.1 (security): going invisible already said "offline"; saying it again showed they'd been here.
        if (user(userId).status !== 'invisible') emitPresence(userId, false);
        games.offline(userId);
      } else refreshAway(userId);
    });
  });

  if (options.staticDir && existsSync(join(options.staticDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: resolve(options.staticDir),
      prefix: '/',
      wildcard: false,
      // 0.70.2: the file list includes dot-folders — /.well-known/assetlinks.json (the Android app) is one.
      serveDotFiles: true,
      // 0.55: built files in /assets/ carry their content hash in the name, so they never change; everything
      // else (the page, the service worker, manifests) is checked again on each load so updates arrive.
      setHeaders: (response, filePath) =>
        response.header(
          'Cache-Control',
          /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache',
        ),
    });
    app.get('/*', async (_request, reply) => reply.sendFile('index.html'));
  }
  let discoveryHandle: ReturnType<typeof advertiseNexusServer> | null = null;
  const discoveryError = (error: Error) => {
    app.log.error({ err: error }, 'Orbit LAN discovery failed; messaging remains available');
    try {
      options.onDiscoveryError?.(error);
    } catch (callbackError) {
      app.log.error({ err: callbackError }, 'Orbit discovery error reporter failed');
    }
    queueMicrotask(() => {
      try {
        discoveryHandle?.stop();
      } catch (stopError) {
        app.log.error({ err: stopError }, 'Could not stop failed Orbit LAN discovery');
      }
      discoveryHandle = null;
    });
  };
  app.addHook('preClose', (done) => {
    // Record that open calls were active until now; on restart they end after the
    // grace period unless people return.
    touchActiveCalls(Date.now());
    stopping = true;
    for (const pending of callEndTimers.values()) clearTimeout(pending.timer);
    callEndTimers.clear();
    clearInterval(sessionSweep);
    if (activityExpiryTimer) clearTimeout(activityExpiryTimer);
    if (livekitSweep) clearInterval(livekitSweep);
    for (const invitation of callInvitations.values())
      cancelCallInvitation(invitation, 'caller-disconnected');
    try {
      discoveryHandle?.stop();
    } catch (error) {
      app.log.error({ err: error }, 'Could not stop Orbit LAN discovery');
    }
    discoveryHandle = null;
    io.local.disconnectSockets(true);
    done();
  });
  const start = async () => {
    const address = await app.listen({
      host: bindHost,
      port: options.port ?? Number(process.env.NEXUS_PORT ?? 3497),
    });
    if (discovery) {
      try {
        discoveryHandle = (options.advertiseDiscovery ?? advertiseNexusServer)(discovery, discoveryError);
      } catch (error) {
        discoveryError(error instanceof Error ? error : new Error(String(error)));
      }
    }
    return address;
  };
  const stop = async () => {
    // Stop Socket.IO transports before Fastify closes the shared HTTP listener.
    // io.close() also closes that listener, so it must run after Fastify.
    io.engine.close();
    // A lingering HTTP request can otherwise keep Electron from quitting forever.
    const forceTimer = setTimeout(() => app.server.closeAllConnections(), 5000);
    try {
      await app.close();
    } finally {
      clearTimeout(forceTimer);
      try {
        await io.close();
      } finally {
        await database.close();
      }
    }
  };
  // sendDueScheduled: 0.53, lets tests send due scheduled messages without waiting for the timer.
  return {
    app,
    io,
    database,
    start,
    stop,
    dataDir,
    sendDueScheduled,
    // 0.59: for tests — announce today's birthdays, put back statuses whose time ran out.
    announceBirthdays: people.announce,
    restoreStatuses: people.restoreDue,
    // 0.81: for tests — run the schedule bots as if it were `now`.
    runBotSchedules: bots.sweep,
    // 0.81 (release): for tests — check server events as if it were `now`.
    runEventSweep: serverEvents.sweep,
  };
}

if (process.argv[1] && /(?:server[\\/]index\.ts|dist-server[\\/]index\.cjs)$/.test(process.argv[1])) {
  const tls =
    process.env.NEXUS_TLS_KEY && process.env.NEXUS_TLS_CERT
      ? { key: readFileSync(process.env.NEXUS_TLS_KEY), cert: readFileSync(process.env.NEXUS_TLS_CERT) }
      : undefined;
  createNexusServer({
    staticDir: join(process.cwd(), 'dist'),
    patchDir: join(process.cwd(), 'dist-patch'),
    tls,
    livekit: livekitConfigFromEnv(process.env),
    discovery: discoverySettingsFromEnv(process.env),
    developmentProxyOrigin: process.env.NEXUS_DEV_PROXY === '1',
    publicOrigin: process.env.NEXUS_PUBLIC_ORIGIN,
    privacy: HOST_PRIVACY,
    spamCooldown: true,
    onDiscoveryError: (error) =>
      console.error('Orbit LAN discovery failed; messaging remains available:', error),
  })
    .then((server) => server.start())
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
