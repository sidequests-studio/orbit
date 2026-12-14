// 0.62 (Day 1 #1, #11): a text chat inside each call, and watching a video together — both kept in memory only,
// and both gone when the last person leaves the call.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { E2EE_PLACEHOLDER } from '../shared/e2ee.js';
import type { CallChatLine, WatchState } from '../shared/types.js';
import { youtubeId } from '../shared/youtube.js';

type ScopeType = 'channel' | 'conversation';
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const params = z.object({ type: z.enum(['channel', 'conversation']), id: z.string().uuid() });
/** Videos sent in Orbit, a direct https link to a video file, or (0.62.1) an https YouTube link. */
export const watchableUrl = (url: string) =>
  /^\/api\/attachments\/[0-9a-f-]{36}$/.test(url) ||
  /^https:\/\/[^\s]+\.(mp4|webm)(\?[^\s]*)?$/i.test(url) ||
  youtubeId(url) !== null;

export function registerVoiceExtras(
  app: FastifyInstance,
  options: {
    user: (request: FastifyRequest) => string;
    /** Who is in this call right now. */
    members: (type: ScopeType, id: string) => string[];
    emitUsers: (userIds: string[], event: string, payload: unknown) => void;
    /** 0.81.1 (security): whether the call's chat or channel is end-to-end encrypted (has a chat key). */
    encrypted: (id: string) => boolean;
    /** 0.81.1 (security): checks a sealed line's outside like a message's (e2ee.check; throws when it's wrong). */
    checkSealed: (envelope: string, at: { chatId: string; authorId: string; nonce: string }) => void;
    /** 0.81.1 (security): why this person can't post in this call right now (a server timeout, the rules gate). */
    postRefusal: (userId: string, type: ScopeType, id: string) => string | null | undefined;
  },
) {
  const chats = new Map<string, CallChatLine[]>();
  const watching = new Map<string, WatchState>();
  const inCall = (request: FastifyRequest) => {
    const userId = options.user(request);
    const { type, id } = params.parse(request.params);
    if (!options.members(type, id).includes(userId)) fail(403, 'Join the call first');
    return { userId, type, id, key: `${type}:${id}` };
  };
  /** inCall, for posting: a timed-out member can listen but not write or start a video, like in the channels. */
  const mayPost = (request: FastifyRequest) => {
    const call = inCall(request);
    const refusal = options.postRefusal(call.userId, call.type, call.id);
    if (refusal) fail(403, refusal);
    return call;
  };

  app.get('/api/call-chat/:type/:id', async (request): Promise<CallChatLine[]> => chats.get(inCall(request).key) ?? []);
  app.post('/api/call-chat/:type/:id', async (request) => {
    const { userId, type, id, key } = mayPost(request);
    const input = z
      .object({
        body: z.string().trim().min(1).max(1000).optional(),
        e2ee: z.string().max(8000).optional(),
        clientNonce: z.string().uuid().optional(),
      })
      .parse(request.body);
    // 0.81.1 (security): in an encrypted chat or channel the line is sealed with its chat key, like a message — the
    // host checks its outside and passes it on, and never sees (or keeps) the words.
    const encrypted = options.encrypted(id);
    if (encrypted) {
      if (!input.e2ee || !input.clientNonce)
        fail(400, 'This call is end-to-end encrypted. Update Orbit to write in it.');
      options.checkSealed(input.e2ee!, { chatId: id, authorId: userId, nonce: input.clientNonce! });
    } else if (!input.body || input.e2ee) fail(400, 'Write a message first');
    const line: CallChatLine = {
      id: randomUUID(),
      authorId: userId,
      createdAt: Date.now(),
      ...(encrypted
        ? { body: E2EE_PLACEHOLDER, e2ee: input.e2ee, clientNonce: input.clientNonce }
        : { body: input.body! }),
    };
    const lines = [...(chats.get(key) ?? []), line].slice(-200);
    chats.set(key, lines);
    options.emitUsers(options.members(type, id), 'call-chat:line', { type, id, line });
    return line;
  });

  app.get('/api/watch/:type/:id', async (request) => watching.get(inCall(request).key) ?? null);
  app.post('/api/watch/:type/:id', async (request) => {
    const { userId, type, id, key } = mayPost(request);
    const body = z
      .object({
        url: z.string().max(2000).refine(watchableUrl, 'Use a YouTube link, a video sent in Orbit or a link to an .mp4 or .webm file'),
        name: z.string().trim().max(200).default('Video'),
        playing: z.boolean(),
        time: z.number().min(0).max(24 * 3600),
      })
      .parse(request.body);
    const state: WatchState = { ...body, by: userId, at: Date.now() };
    watching.set(key, state);
    options.emitUsers(options.members(type, id), 'watch:state', { type, id, state });
    return state;
  });
  app.delete('/api/watch/:type/:id', async (request) => {
    const { type, id, key } = inCall(request);
    watching.delete(key);
    options.emitUsers(options.members(type, id), 'watch:state', { type, id, state: null });
    return { ok: true };
  });

  return {
    /** The call emptied: its chat and video go. */
    roomChanged(type: ScopeType, id: string, memberIds: string[]) {
      if (memberIds.length) return;
      chats.delete(`${type}:${id}`);
      watching.delete(`${type}:${id}`);
    },
  };
}
