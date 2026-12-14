import type { AvatarShape } from './avatarShapes';
export type { AvatarShape };
import type { GifProvenance } from './gifCatalog';

export type User = {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  /** 0.81 hosts: how they'd like to be referred to (up to 40 characters, '' = not set). */
  pronouns?: string;
  avatarUrl: string | null;
  /** 0.66 hosts: the picture is temporary and changes back to the normal one at this time. */
  avatarUntil?: number;
  bannerUrl: string | null;
  status: 'online' | 'idle' | 'dnd' | 'invisible';
  activityText: string;
  activityExpiresAt: number | null;
  createdAt: number;
  /** 0.40 hosts: the shape the profile picture is cut to (missing = rounded). */
  avatarShape?: AvatarShape;
  /** 0.53 hosts: nobody has touched their PC for a while; "online" people who are away show as idle. */
  away?: boolean;
  /** 0.57 hosts: the game they are playing now (seen by their desktop app), or null. */
  playing?: { name: string; storeUrl: string | null; since: number; icon?: string | null } | null;
  /** 0.62 hosts: the song a music app on their PC is playing now, or null. */
  listening?: { title: string; artist: string; since: number } | null;
  /** 0.59 hosts: day and month (never the year), when they show it on their profile. */
  birthday?: { day: number; month: number } | null;
  /** 0.59 hosts, friends only: it's their birthday today (and they let people know). */
  birthdayToday?: boolean;
  /** 0.59 hosts, only about yourself: when your status (e.g. Do not disturb) goes back by itself. */
  statusUntil?: number | null;
  /** 0.59 bug list, set only by this app: the name they have before your friend nickname replaced it. */
  realName?: string;
  /** 0.65 hosts: the titles they picked for themselves (ids from shared/badges.ts), shown everywhere. */
  titles?: string[];
  /** 0.65 hosts: server badges they chose to show everywhere (not only in that server). */
  badges?: PublicBadge[];
};
/** 0.65: a badge a server made. Its members see who holds it; holders may show it everywhere. */
export type ServerBadge = { id: string; name: string; emoji: string; color: string; memberIds: string[] };
export type PublicBadge = { id: string; name: string; emoji: string; color: string; serverId: string; server: string };
/** 0.57 (#3, #17): a server's own look. Sections are category names; fonts are per channel. */
export type ChannelFont = 'default' | 'serif' | 'mono' | 'narrow' | 'hand';
export type ServerTheme = {
  base: 'midnight' | 'aurora' | 'light';
  colors: { accent: string; background: string; panel: string; surface: string; text: string };
  dim: number;
  imageUrl: string | null;
  sections: Record<string, string>;
  fonts: Record<string, ChannelFont>;
};
/** 0.66 (old plan #10): a server's layout to start a new server from. Theme fonts are by channel position. */
export type ServerTemplateChannel = { name: string; type: 'text' | 'voice'; category: string; topic: string };
export type ServerTemplateTheme = Omit<ServerTheme, 'imageUrl'>;
export type ServerTemplate = {
  id: string;
  name: string;
  description: string;
  /** Ready-made by Orbit (can't be removed). */
  builtIn: boolean;
  createdBy: string | null;
  createdAt: number;
  /** Only for its publisher: the server it was made from. */
  serverId?: string;
  channels: ServerTemplateChannel[];
  roles: { name: string; tempRooms: boolean }[];
  theme: ServerTemplateTheme | null;
};
export type Server = {
  id: string;
  name: string;
  /** 0.65 hosts: the server's picture (null = its initials). */
  iconUrl?: string | null;
  /** 0.65 hosts: the badges this server made, and who holds each. */
  badges?: ServerBadge[];
  ownerId: string;
  role: 'owner' | 'admin' | 'member';
  roles: ServerRole[];
  channels: Channel[];
  /** 0.53 hosts: you muted this server; `mutedUntil` null = until you unmute it. Pings still come through. */
  muted?: boolean;
  mutedUntil?: number | null;
  /** 0.57 hosts: the server's own theme (members can switch server themes off for themselves). */
  theme?: ServerTheme | null;
  /** 0.59 hosts: nicknames in this server (user id → nickname). */
  nicknames?: Record<string, string>;
  /** 0.59 bug list hosts: members may not change their own nickname here (owners and admins still can). */
  nicknamesLocked?: boolean;
  /** 0.59 hosts, owners and admins only: who may join and how many wait for approval. */
  joinRules?: JoinRules;
  joinRequests?: number;
  /** 0.59 hosts, owners and admins only: the channel birthdays are announced in (null = off). */
  birthdayChannelId?: string | null;
  /** 0.62 hosts: you're timed out here until then (no posting or talking). */
  timeoutUntil?: number;
  /** 0.62 hosts: the welcome screen and rules (members accept them before posting). */
  rules?: ServerRules;
  /** 0.62 hosts, owners and admins only: who is timed out (user id → until) and how many reports are open. */
  timeouts?: Record<string, number>;
  reports?: number;
  /** 0.76 hosts: the word and link filter (shared/messageFilter.ts); members' apps check it before sending. */
  filter?: ServerFilter;
  /** 0.81 hosts: the enabled keyword bots (shared/bots.ts); members' apps match before sealing and name them. */
  keywordBots?: { id: string; keywords: string[]; channelIds: string[] }[];
  /** 0.81 (release) hosts: the server's own stickers (shared/serverStickers.ts). */
  stickers?: import('./serverStickers').ServerSticker[];
};
/** 0.59: approval before joining, and a question new members answer (an answer here is checked by the host). */
export type JoinRules = { approval: boolean; question: string; answer: string };
export type JoinRequest = { user: User; answer: string; createdAt: number };
export type ServerRole = {
  id: string;
  serverId: string;
  name: string;
  position: number;
  memberIds: string[];
  /** 0.63.2 hosts: people with this role may make temporary rooms (owners and admins always can). */
  tempRooms?: boolean;
  /** 0.81 hosts: the members' name colour (null = none); the highest role with one wins. */
  color?: import('./roleColors').RoleColor | null;
  /** 0.81 hosts: "Show members separately in the member list". */
  hoist?: boolean;
  /** 0.81 hosts: "Anyone can mention this role" (owners and admins always can). */
  mentionable?: boolean;
  /** 0.81 (release) hosts: "Can make events" (owners and admins always can). */
  events?: boolean;
};
export type PermissionDecision = 'allow' | 'deny' | 'inherit';
export type ChannelPermissionOverride = {
  subjectType: 'everyone' | 'role' | 'member';
  subjectId: string;
  view: PermissionDecision;
  send: PermissionDecision;
  join: PermissionDecision;
};
export type Channel = {
  id: string;
  serverId: string;
  name: string;
  type: 'text' | 'voice';
  category: string;
  topic: string;
  position: number;
  unread: number;
  /** 0.40 hosts: unread messages meant for you (mention, @everyone, reply). Other unread shows as a dot. */
  mentions?: number;
  canView: boolean;
  canSend: boolean;
  canJoin: boolean;
  /** 0.59 hosts: a forum — every message there starts its own thread, with a title. */
  forum?: boolean;
  /** 0.59 hosts: only owners and admins post; everyone else can answer "Got it". */
  announcement?: boolean;
  /** 0.59 hosts: only owners and admins post. */
  readOnly?: boolean;
  /** 0.59 hosts: seconds members wait between messages (0 = off; owners and admins never wait). */
  slowMode?: number;
  /** 0.59 hosts: you may react and vote in polls (also where you can't post). */
  canReact?: boolean;
  /** 0.62 hosts: a temporary voice room — it goes away a minute after everyone leaves. */
  temporary?: boolean;
  /** 0.62.1 hosts: a temporary room only the people its maker picked see and join. */
  privateRoom?: boolean;
  /** 0.62.1 hosts: you made this temporary room (so you can invite people to it). */
  tempMine?: boolean;
  /** 0.81 hosts: age-restricted (18+) — members under 18 never get it; the app asks once before opening it. */
  ageRestricted?: boolean;
  /** 0.81 hosts, voice channels: at most this many people (owners and admins still join). */
  userLimit?: number;
  overrides: ChannelPermissionOverride[];
};
export type Conversation = {
  id: string;
  name: string | null;
  kind: 'dm' | 'group';
  members: User[];
  muted: boolean;
  hidden: boolean;
  unread: number;
  /** 0.40 hosts: unread mentions, @everyone, replies to you and calls (shown as a number in groups). */
  mentions?: number;
  /** 0.50 hosts: newest message time, for ordering chats by activity. */
  lastMessageAt?: number;
  /** 0.40 hosts: the group's owner (may rename it and change its picture). */
  ownerId?: string | null;
  iconUrl?: string | null;
  /** 0.53 hosts, groups: whether members (not only the owner) may add people / change the name and picture. */
  membersCanAdd?: boolean;
  membersCanEdit?: boolean;
  /** 0.59 hosts: nicknames in this chat (user id → nickname). */
  nicknames?: Record<string, string>;
  /** 0.81 hosts: a direct chat from someone who isn't your friend, waiting under Message requests. */
  request?: boolean;
};
export type Attachment = {
  provenance?: GifProvenance;
  id: string;
  name: string;
  mime: string;
  size: number;
  url: string;
  mediaKind?: 'gif' | 'sticker' | null;
  /** 0.68.1, set by the app: an end-to-end encrypted file and what opens it (from its message's envelope). */
  sealedFile?: import('./e2ee').SealedFile;
  /** 0.68.1, set by the app: an encrypted file this device can't open (its message is locked or waiting). */
  locked?: boolean;
};
export type SavedMedia = {
  provenance?: GifProvenance;
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: 'gif' | 'sticker';
  url: string;
  createdAt: number;
};
/** userIds: who reacted (session 5 hosts; old hosts omit it). */
export type Reaction = { emoji: string; count: number; mine: boolean; userIds?: string[] };
/** The message a reply points to, sent along with the reply (session 5 hosts; old hosts omit it). */
export type ReplyPreview = {
  id: string;
  author: User;
  body: string;
  createdAt: number;
  deleted: boolean;
  attachments: number;
  /** 0.68: the replied message is end-to-end encrypted; the app opens this and cuts the preview itself. */
  e2ee?: string;
  /** 0.81 hosts: the replied message is a bot's post (`author` is only the owner it's stored under). */
  bot?: { id: string; name: string };
};
export type MentionRef = {
  /** 0.81 hosts: 'role' — @Role pings the role's members. */
  kind: 'user' | 'channel' | 'role';
  id: string;
  start: number;
  end: number;
};
export type MessageMention = MentionRef & { label: string };
export type MessageDelivery = {
  state: 'sent' | 'delivered' | 'read';
  recipientCount: number;
  deliveredCount: number;
  readCount: number;
  /** 0.40 hosts: you turned read receipts off, so you can't see who read your messages either. */
  readHidden?: boolean;
};
/** 0.50 hosts: a group chat event line (someone left, was removed, renamed the group …). */
export type GroupEvent =
  | { type: 'left'; actorId: string; newOwnerId?: string }
  | { type: 'removed'; actorId: string; targetId: string }
  | { type: 'renamed'; actorId: string; name: string }
  | { type: 'icon'; actorId: string; removed: boolean }
  | { type: 'owner'; actorId: string; targetId: string }
  // 0.53 hosts:
  | { type: 'added'; actorId: string; targetIds: string[] }
  | { type: 'settings'; actorId: string; membersCanAdd: boolean; membersCanEdit: boolean };
/** 0.50 hosts: a preview card for a link (GET /api/link-preview?url=). Pictures come through the host.
 *  0.51 hosts add kind 'gif' (a GIF file, or a Tenor/Giphy/Imgur GIF page): `image` is the animated GIF. */
export type LinkPreview = {
  url: string;
  kind: 'page' | 'video' | 'image' | 'gif';
  title: string;
  description: string;
  siteName: string;
  image: string | null;
};
/** 0.40 hosts: who got and read one of your messages (GET /api/messages/:id/receipts). */
export type MessageReceipts = {
  readHidden: boolean;
  receipts: { userId: string; deliveredAt: number | null; readAt: number | null }[];
};
export type Message = {
  id: string;
  scopeType: 'channel' | 'conversation';
  scopeId: string;
  author: User;
  body: string;
  mentions: MessageMention[];
  replyTo: string | null;
  replyPreview?: ReplyPreview | null;
  /** The author mentioned @everyone and was allowed to (session 5 hosts). */
  mentionsEveryone?: boolean;
  /** 0.81 hosts: @here, accepted like @everyone (it pinged whoever was online). */
  mentionsHere?: boolean;
  /** 0.81 hosts: a reply sent with "@ Off" — the author it replies to isn't pinged. */
  quietReply?: boolean;
  threadRootId: string | null;
  threadReplyCount: number;
  forwardedFrom: string | null;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  pinned: boolean;
  attachments: Attachment[];
  reactions: Reaction[];
  /** 0.50 hosts: set when this is a group event line, not something someone wrote. */
  event?: GroupEvent;
  delivery: MessageDelivery | null;
  clientNonce: string | null;
  /** 'call' entries are created by the server when a direct-message call starts. Old servers omit this. */
  kind?: 'text' | 'call';
  call?: CallEventInfo;
  /** 0.59 hosts: a forum post's title. */
  title?: string | null;
  /** 0.59 hosts: who pressed "Got it" on an announcement. */
  acks?: { count: number; mine: boolean; userIds: string[] };
  /** 0.59 hosts: a game played in the chat (tic-tac-toe, chess, drawing guess). */
  game?: ChatGame;
  /** 0.59 hosts: the server's birthday announcement for this person. */
  birthday?: { userId: string };
  /** 0.81 hosts: a bot's post — written readable by the host; `author` is only the admin who made the bot. */
  bot?: { id: string; name: string };
  /** 0.68 hosts: end-to-end encrypted — `body` is only a placeholder; the app opens this envelope. */
  e2ee?: string;
  /** 0.68: an encrypted poll's outside (the host needs it to close voting and hide voters). */
  e2eePoll?: E2eePoll;
  /** Set by the app (never the host) once it has opened `e2ee`: 'ok', or why it couldn't. */
  sealed?: 'ok' | 'locked' | 'waiting' | 'broken';
  /** Set by the app: the link preview the sender's app sealed into the message. */
  sealedPreview?: import('./e2ee').SealedPreview;
};
/** 0.68: what the host knows about an encrypted poll (not its question or choices). */
export type E2eePoll = { anonymous: boolean; endsAt: number | null; choices: number };
/** 0.68: GET /api/e2ee/chats/:id — a chat's keys as the host keeps them (it can open none of them). */
export type E2eeChatState = {
  latest: number;
  /** Someone who held the newest key has left: the next message needs a new one. */
  stale: boolean;
  /** 0.81.1 (security): `commit` — chatKeyCommit of the epoch's key (null: an epoch made before 0.81.1). */
  epochs: {
    epoch: number;
    createdBy: string | null;
    members: string[];
    createdAt: number;
    commit?: string | null;
  }[];
  /** The chat keys locked for you, by epoch. */
  mine: Record<number, import('./e2ee').WrappedChatKey>;
  /** Every current member's public keys (null: no keys yet — an older app). */
  members: Record<string, import('./e2ee').PublicAccountKeys | null>;
  /** Members who lack a key you hold; your app locks a copy for them. */
  missing: { userId: string; epoch: number }[];
};
/** 0.59: a game card in a chat. The state is the host's; moves go through it. */
export type ChatGame =
  | {
      kind: 'tictactoe';
      players: [string, string | null];
      /** 9 cells: '', 'X' (first player) or 'O'. */
      board: string[];
      turn: 0 | 1;
      status: 'waiting' | 'playing' | 'won' | 'draw' | 'ended';
      winner: string | null;
      line: number[] | null;
      /** 0.60 bugs (#4): when the turn runs out (null when nobody's turn is timed: waiting, over, or older games). */
      turnEndsAt?: number | null;
      /** Turns missed in a row (the game ends after 4). */
      missed?: number;
      /** Who last ran out of time. */
      timedOut?: string | null;
    }
  | {
      kind: 'chess';
      /** White first, black second (null until someone joins). */
      players: [string, string | null];
      fen: string;
      moves: string[];
      status: 'waiting' | 'playing' | 'checkmate' | 'stalemate' | 'draw' | 'resigned' | 'ended';
      winner: string | null;
      check: boolean;
      lastMove: [number, number] | null;
      /** Who offered a draw (the other player may accept). */
      drawOffer?: string | null;
      /** 0.60 bugs (#4): when the turn runs out (null when nobody's turn is timed: waiting, over, or older games). */
      turnEndsAt?: number | null;
      /** Turns missed in a row (the game ends after 4). */
      missed?: number;
      /** Who last ran out of time. */
      timedOut?: string | null;
    }
  | {
      kind: 'draw';
      players: string[];
      host: string;
      status: 'waiting' | 'playing' | 'finished' | 'ended';
      round: number;
      rounds: number;
      drawer: string | null;
      /** The word's length and spaces while a round runs (only the drawer gets the word, through the socket). */
      hint: string;
      scores: Record<string, number>;
      /** People who guessed the current word. */
      guessed: string[];
      roundEndsAt: number | null;
      lastWord: string | null;
    }
  | {
      /** 0.62 (#6): seven columns, six rows; discs drop to the lowest free cell. */
      kind: 'connect4';
      players: [string, string | null];
      /** 42 cells, row by row from the top: '', 'R' (first player) or 'Y'. */
      board: string[];
      turn: 0 | 1;
      status: 'waiting' | 'playing' | 'won' | 'draw' | 'ended';
      winner: string | null;
      line: number[] | null;
      turnEndsAt?: number | null;
      missed?: number;
      timedOut?: string | null;
    }
  | {
      /** 0.62 (#6): each word starts with the last letter of the one before; too slow (or stuck) and you're out. */
      kind: 'wordchain';
      players: string[];
      host: string;
      status: 'waiting' | 'playing' | 'finished' | 'ended';
      /** Still in, in turn order; `turn` is an index into it. */
      alive: string[];
      turn: number;
      words: { userId: string; word: string }[];
      turnEndsAt: number | null;
      winner: string | null;
      timedOut?: string | null;
    }
  | {
      /** 0.62 (#6): questions with four answers; right and quick scores most. */
      kind: 'trivia';
      players: string[];
      host: string;
      status: 'waiting' | 'playing' | 'finished' | 'ended';
      round: number;
      rounds: number;
      question: { text: string; choices: string[] } | null;
      /** Who has answered this question (what they picked stays on the host until it ends). */
      answered: string[];
      scores: Record<string, number>;
      roundEndsAt: number | null;
      /** The question before: its right answer, and who got it. */
      last: { text: string; answer: string; right: string[] } | null;
    };
/** 0.59: a forum post in the post list (the first message plus its thread's size and newest reply). */
export type ForumPost = { message: Message; replyCount: number; lastActivityAt: number };
/** 0.59: a thread in a channel's list of threads. */
export type ThreadSummary = { root: Message; replyCount: number; lastReplyAt: number };
/** 0.59: something you bookmarked or put on your read-later list (only you see it). */
export type SavedItem = {
  list: 'bookmark' | 'later';
  savedAt: number;
  message: Message;
  /** Where it was said, for the list. */
  where: string;
};
/** 0.59: one of your own emoji, used as :name: (sent as <:name:id>). */
export type CustomEmoji = { id: string; name: string; url: string; ownerId: string };
/** 0.59: a soundboard sound (yours, or a server's). */
export type SoundItem = {
  id: string;
  name: string;
  emoji: string;
  url: string;
  owner: 'user' | 'server';
  ownerId: string;
  createdBy: string | null;
};
/** 0.59: /remind. */
export type Reminder = {
  id: string;
  scopeType: 'channel' | 'conversation';
  scopeId: string;
  text: string;
  dueAt: number;
  createdAt: number;
  deliveredAt: number | null;
};
/** 0.59: a countdown shown at the top of a chat. */
export type Countdown = {
  id: string;
  scopeType: 'channel' | 'conversation';
  scopeId: string;
  title: string;
  endsAt: number;
  createdBy: string | null;
  createdAt: number;
};
/** A call in a direct or group conversation, shown as a timeline entry. */
export type CallEventInfo = {
  id: string;
  video: boolean;
  startedAt: number;
  /** null while the call is still going. */
  endedAt: number | null;
  durationMs: number | null;
  /** Everyone who joined at any point, starter included. */
  participantIds: string[];
};
/** One person currently in a voice channel or conversation call, as the server sees it. */
export type VoiceMemberState = {
  userId: string;
  muted: boolean;
  deafened: boolean;
  cameraOn: boolean;
  screenSharing: boolean;
  /** 0.40 hosts: whose screen share this person has open (user id), so the sharer sees who's watching. */
  watching?: string | null;
  joinedAt: number;
  /** 0.59 bugs (#2.3): talking right now, as their own app hears it (only sent while true). */
  speaking?: boolean;
};
/** Who is in one call room right now. An empty member list means the room is empty. */
/** 0.62 (#11): a line of a call's own text chat (gone when the call empties). */
export type CallChatLine = {
  id: string;
  authorId: string;
  body: string;
  createdAt: number;
  /** 0.81.1 (security): in an end-to-end encrypted call the line is sealed like a message (`body` is a placeholder). */
  e2ee?: string;
  clientNonce?: string;
};
/** 0.62 (#1): the video a call watches together; `time` was the position at `at` (playing moves on from it). */
export type WatchState = { url: string; name: string; playing: boolean; time: number; at: number; by: string };
export type VoiceRoomState = {
  type: 'channel' | 'conversation';
  id: string;
  members: VoiceMemberState[];
};
export type LiveMessageWindow = {
  revision: number;
  observedRevision: number;
  reset: boolean;
  hasMoreChanges: boolean;
  changed: Message[];
  missingIds: string[];
  newer: Message[];
  hasMoreNewer: boolean;
  hasMoreBeforeNewer: boolean;
  root?: Message;
};
export type SharedFileItem = { message: Message; attachment: Attachment };
export type FeedPosition = { time: number; ids: string[] };
export type ScopePanelPage<T> = {
  items: T[];
  hasMore: boolean;
  nextCursor: string | null;
  rangeEnd?: FeedPosition;
};
export type NotificationItem = {
  message: Message;
  mentioned: boolean;
  scopeLabel: string;
  serverName: string | null;
  serverId: string | null;
  unread: boolean;
};
export type NotificationPage = ScopePanelPage<NotificationItem> & { unreadCount: number };
export type MissedCallItem = {
  invitationId: string;
  conversationId: string;
  conversationName: string;
  callerId: string;
  callerName: string;
  video: boolean;
  sentAt: number;
  reason: 'unanswered' | 'offline';
};
export type CallHistoryPage = ScopePanelPage<MissedCallItem>;
/** A live broadcast in a server: a temporary voice channel everyone can watch (session 5). */
/** Your friends and friend requests (Day 4 hosts). */
export type FriendList = {
  friends: { userId: string; since: number }[];
  incoming: { userId: string; at: number }[];
  outgoing: { userId: string; at: number }[];
};
export type BroadcastInfo = {
  channelId: string;
  serverId: string;
  name: string;
  hostId: string;
  startedAt: number;
  /** Besides the host and the server's owner and admins, who may talk. */
  speakerIds: string[];
  /** 0.59 hosts: listeners who raised a hand to speak. */
  hands?: string[];
};
export type Bootstrap = {
  me: User;
  users: User[];
  servers: Server[];
  conversations: Conversation[];
  /** Live broadcasts in your servers (session 5 hosts). */
  broadcasts?: BroadcastInfo[];
  calling: {
    sfuAvailable: boolean;
    /** Server creates call entries in conversations (new servers only). */
    callMessages?: boolean;
    /** Server sends voice:snapshot / voice:state events (new servers only). */
    voicePresence?: boolean;
    /** Recording asks everyone in the call first (session 5 servers). */
    recordingConsent?: boolean;
    /** Server channels can hold broadcasts (session 5 servers). */
    broadcasts?: boolean;
  };
  settings: {
    theme: string;
    accentColor: string | null;
    reduceMotion: boolean;
    notifications: boolean;
    /** Others may see when you read their messages (Day 4 hosts; absent = on). */
    readReceipts?: boolean;
    /** People you hide your read receipts from (Day 4 hosts). */
    receiptsHiddenFrom?: string[];
    /** 0.40 hosts: a PIN protects hidden chats; while locked they're left out and only their ids come. */
    hiddenChats?: { pinSet: boolean; ids: string[] };
    /** 0.53 hosts: when you last changed your username (one change per 7 days). */
    usernameChangedAt?: number | null;
    /** 0.59 hosts: a decoy PIN is set (it opens made-up chats instead of your hidden ones). */
    decoyPin?: boolean;
    /** 0.59 hosts: your birthday (day and month only) and who hears about it. */
    birthday?: { day: number; month: number; announce: boolean; show: boolean } | null;
    /** 0.59 hosts: your account was made before birth dates were asked; Orbit asks once. */
    needsBirthDate?: boolean;
    /** 0.59 bug list hosts: nicknames you gave friends (user id → nickname); only you see them. */
    friendNicknames?: Record<string, string>;
    /** 0.81 hosts: direct messages from people who aren't your friends — to Message requests, refused, or let in. */
    messageRequests?: 'requests' | 'deny' | 'allow';
  };
  /** Day 4 hosts: friends and notes to self exist. */
  social?: { friends: boolean; notesToSelf: boolean };
  /** 0.40 hosts list what they can do: inbox-for-you, receipts-list, hidden-pin, group-owner, avatar-shape, watching. */
  features?: string[];
  /** 0.57.6 hosts: you run this server (named in its settings), so you see the problem reports. */
  owner?: boolean;
  /** 0.67.2 hosts: you may read the problem reports (you run the server, or you're in a group chat). */
  problemReports?: boolean;
  /** 0.67.2 hosts: you may publish app updates (you run the server, or its owner made you a publisher). */
  publisher?: boolean;
  /** 0.62.1 hosts, for whoever runs the server: open reports from direct and group chats. */
  chatReports?: number;
};

/** 0.57.6: one problem report in the server owner's list. */
export type ProblemReportSummary = {
  id: string;
  from: { username: string; displayName: string };
  /** The start of what they wrote. */
  text: string;
  picture: boolean;
  createdAt: number;
};

/** 0.62 (#12) */
export type ServerRules = { welcome: string; rules: string; mustAccept: boolean };
/** 0.76: words (a trailing * matches longer words) and, with blockLinks, links except to allowedSites. */
export type ServerFilter = { words: string[]; blockLinks: boolean; allowedSites: string[] };
/** 0.62 (#21) */
export type MessageReport = {
  id: string;
  messageId: string;
  channelId: string;
  channelName: string;
  authorId: string;
  authorName: string;
  body: string;
  deleted: boolean;
  reporterName: string;
  reason: string;
  createdAt: number;
  /** 0.68 (chats), 0.68.4 (channels): the message is encrypted; `body` is what the reporter's app showed them (the host can't check it). */
  shownByReporter?: boolean;
};
/** 0.62.1 (report 6): a reported message from a direct or group chat, for whoever runs the server. */
export type ChatReport = Omit<MessageReport, 'channelId' | 'channelName'> & {
  chatId: string;
  chatName: string;
};
/** 0.62 (#22) */
export type InviteJoin = {
  userId: string;
  name: string;
  code: string;
  invitedBy: string | null;
  invitedByName: string | null;
  joinedAt: number;
};
/** 0.62 (#14): the last 30 days of messages in a server's channels. */
export type ServerStats = {
  days: number;
  messages: number;
  people: number;
  channels: { id: string; name: string; messages: number }[];
  /** Messages per hour of the day (0–23) and per weekday (0 = Sunday), in the viewer's time. */
  hours: number[];
  weekdays: number[];
};
export type AuditEvent = {
  id: string;
  serverId: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: number;
  requestId: string;
};

/** 0.53 hosts: a message waiting to be sent later (/schedule), up to 7 days ahead. */
export type ScheduledMessage = {
  id: string;
  scopeType: 'channel' | 'conversation';
  scopeId: string;
  body: string;
  sendAt: number;
  createdAt: number;
  /** 0.68: an encrypted scheduled message (body is a placeholder). */
  e2ee?: string;
};
