// 0.78 (Day 2 item 14): split out of Workspace.tsx — one message (MessageCard) and its row in the list.
import {
  type MessageActionOptions,
  UserMenuContext,
  FeaturesContext,
  BlockedContext,
  useReadWhenVisible,
  date,
  GROUP_WINDOW_MS,
  time,
} from './shared';
import {
  useState,
  useEffect,
  useRef,
  useContext,
  useMemo,
  useLayoutEffect,
  memo,
  Component,
  type ReactNode,
} from 'react';
import { type Message, type User, type ReplyPreview } from '../../shared/types';
import { useQueryClient } from '@tanstack/react-query';
import { useSwipe } from '../swipe';
import { ReceiptDot, receiptState } from '../ReceiptDot';
import { useSoleGif, LinkPreviews } from '../LinkPreview';
import { parsePoll, isPollReaction } from '../../shared/pollFormat';
import {
  copyText,
  type MenuItem,
  openMenuAt,
  openContextMenu,
  imageMenu,
  openProfile,
  openLightbox,
} from '../overlays';
import {
  Reply,
  Smile,
  MessageSquare,
  Copy,
  Pencil,
  PinOff,
  Pin,
  Bookmark,
  Clock3,
  AlarmClock,
  Share2,
  Send,
  Quote,
  Link2,
  Flag,
  Trash2,
  Film,
  FileText,
  Download,
  MoreHorizontal,
  Ban,
} from 'lucide-react';
import { toggleReaction, reactionPopped } from '../optimistic';
import { isSaved, toggleSaved } from '../Saved';
import { remindMenu, quoteMessage, copyMessageLink, reportMessage } from '../messageTools';
import { inviteCodesIn, InviteCard } from '../InviteCard';
import { copyEmoji, ReactionEmoji } from '../customEmoji';
import { watchRoom, watchTogether } from '../CallTogether';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/button';
import { NameBadges } from '../badges';
import { spoilerSafePreview, onlyCustomEmoji, SafeMarkdown } from '../SafeMarkdown';
import { nameColor, roleColorStyle, ServerRolesContext } from '../roleLook';
import { ServerStickerView } from '../serverStickers';
import { stickerIdOf } from '../../shared/serverStickers';
import { GameCard } from '../ChatGames';
import { PollCard } from '../Polls';
import { ImageMarkup } from '../ImageMarkup';
import { SealedGate } from '../SealedFiles';
import { imageBox, rememberImage } from '../imageSizes';
import { IconButton } from '../ui/IconButton';
import { GifAttribution } from '../GifCatalog';
import { isVoiceMessage, VoicePlayer } from '../VoiceMessages';
import { VideoPlayer } from '../VideoPlayer';
import { isTextAttachment, TextFilePreview } from '../TextFilePreview';
import { AckBar } from '../Forum';
import { authorName, AuthorAvatar, BotAuthor } from '../bots';
import { AnimatePresence, motion } from 'motion/react';
import { PHONE_QUERY } from '../phone';
import { EditedButton } from '../editHistory';
import { logProblem } from '../problemLog';

function useShiftKey() {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const update = (event: globalThis.KeyboardEvent) => setHeld(event.shiftKey);
    const reset = () => setHeld(false);
    window.addEventListener('keydown', update);
    window.addEventListener('keyup', update);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', update);
      window.removeEventListener('keyup', update);
      window.removeEventListener('blur', reset);
    };
  }, []);
  return held;
}

// The message menu's quick reactions (React swaps its top row for these).
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];

/**
 * Touch screens show every message's toolbar (there's no hover), so it's made straight away there. 0.80.4: not in the
 * phone layout, which never shows it (a long press opens the menu) — every row made it for nothing.
 */
const NO_HOVER =
  typeof matchMedia === 'function' && matchMedia('(hover: none)').matches && !matchMedia(PHONE_QUERY).matches;

/** 0.71: how far a phone swipe goes before it counts. */
const SWIPE_REPLY_PX = 64;

function MessageCard({
  message,
  previous,
  me,
  users,
  onSelectChannel,
  onReply,
  onEdit,
  onForward,
  onThread,
  onAction,
  onVisible,
  showDate = true,
  isNotificationTarget = false,
  canModerate = false,
  canReact = true,
  replied,
  onJumpToReply,
}: {
  message: Message;
  previous?: Message;
  me: User;
  users: User[];
  onSelectChannel: (channelId: string) => void;
  onReply: () => void;
  onEdit: () => void;
  onForward: () => void;
  onThread?: () => void;
  onAction: (type: 'delete' | 'pin' | 'react', options?: MessageActionOptions) => void;
  onVisible?: () => void;
  showDate?: boolean;
  isNotificationTarget?: boolean;
  canModerate?: boolean;
  /** False where you may not react (and so not vote in polls). */
  canReact?: boolean;
  /** The message this one replies to, when known. */
  replied?: ReplyPreview | null;
  /** Scrolls to (or opens) the message this one replies to. */
  onJumpToReply?: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const userMenu = useContext(UserMenuContext);
  const roles = useContext(ServerRolesContext);
  const queryClient = useQueryClient();
  const hostFeatures = useContext(FeaturesContext);
  const savedSupported = hostFeatures.includes('saved-messages');
  const shiftHeld = useShiftKey();
  const author = users.find((user) => user.id === message.author.id) ?? message.author;
  // 0.81 (release): a bot's post is stored under the owner but is the bot's: not theirs to edit, never shown as them.
  const bot = message.bot;
  const name = bot?.name ?? author.displayName;
  const mine = message.author.id === me.id && !bot;
  const canDelete = mine || canModerate;
  const blockedAuthor = useContext(BlockedContext).has(message.author.id) && !mine && !bot;
  // 0.71: on a phone, swiping a message left replies to it.
  useSwipe(rowRef, 'left', SWIPE_REPLY_PX, onReply, !message.deletedAt && !blockedAuthor);
  const [revealBlocked, setRevealBlocked] = useState(false);
  // 0.65.2: the hover toolbar is made when the pointer or the keyboard first reaches the message ('focus': reached
  // with Tab on its stand-in, so its first button takes the focus). It was half of every message's page elements,
  // built for each message that scrolled by though only one is ever shown.
  const [actions, setActions] = useState<'off' | 'on' | 'focus'>(NO_HOVER ? 'on' : 'off');
  const actionsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (actions === 'focus') actionsRef.current?.querySelector('button')?.focus();
  }, [actions]);
  // 0.62.1 (report 11): a picture in the chat opened in the picture editor (the pencil on it).
  const [editPicture, setEditPicture] = useState<Message['attachments'][number] | null>(null);
  // Feedback 3: the coloured receipt dot on your own messages in DMs and group chats.
  const receipt =
    // 0.50: with your own read receipts off, the dot is gone too (privacy both ways).
    mine && !message.deletedAt && message.delivery?.recipientCount && !message.delivery.readHidden ? (
      <ReceiptDot
        state={receiptState(message.delivery)}
        delivery={message.delivery}
        messageId={message.id}
        users={users}
      />
    ) : null;
  // 0.51: a message that is only a GIF link shows just the GIF.
  const gifOnly = useSoleGif(
    message.deletedAt ? '' : message.body,
    message.e2ee ? (message.sealedPreview ?? null) : undefined,
  );
  const poll = useMemo(
    () => (message.deletedAt ? null : parsePoll(message.body)),
    [message.body, message.deletedAt],
  );
  // 0.81 (release): a message that is one server sticker.
  const stickerId = message.deletedAt ? null : stickerIdOf(message.body);
  // A poll's number reactions are its votes; they show inside the poll card instead.
  const reactions = poll
    ? message.reactions.filter((reaction) => !isPollReaction(reaction.emoji))
    : message.reactions;
  const copyBody = () =>
    void copyText(message.body).then((ok) => {
      window.dispatchEvent(
        new CustomEvent('nexus:notify', { detail: ok ? 'Text copied' : 'Could not copy the text' }),
      );
    });
  // Message menu (idea C): the four everyday actions as big buttons on top, then a short list where the
  // rarer ones sit in two named groups. View profile left it: the name and picture already open the profile.
  const messageMenu = (): (MenuItem | false)[] => [
    {
      type: 'tiles',
      tiles: [
        { label: 'Reply', icon: <Reply size={19} />, onSelect: onReply },
        {
          label: 'React',
          icon: <Smile size={19} />,
          onSelect: () => onAction('react'),
          emoji: {
            choices: QUICK_REACTIONS,
            onPick: (emoji) =>
              void toggleReaction(queryClient, message, emoji, me.id, (text) =>
                window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text })),
              ),
          },
        },
        ...(onThread ? [{ label: 'Thread', icon: <MessageSquare size={19} />, onSelect: onThread }] : []),
        ...(message.body ? [{ label: 'Copy', icon: <Copy size={19} />, onSelect: copyBody }] : []),
      ],
    },
    mine &&
      !!message.body &&
      !stickerId && { label: 'Edit message', icon: <Pencil size={16} />, onSelect: onEdit },
    {
      label: message.pinned ? 'Unpin message' : 'Pin message',
      icon: message.pinned ? <PinOff size={16} /> : <Pin size={16} />,
      onSelect: () => onAction('pin'),
    },
    {
      type: 'group',
      label: 'Save for later',
      icon: <Bookmark size={16} />,
      items: [
        // 0.59 (#5, #20): private bookmarks and the read-later list.
        savedSupported && {
          label: isSaved(queryClient, message.id, 'bookmark') ? 'Remove bookmark' : 'Bookmark',
          icon: <Bookmark size={16} />,
          hint: 'Only you see it',
          onSelect: () => void toggleSaved(queryClient, message, 'bookmark'),
        },
        savedSupported && {
          label: isSaved(queryClient, message.id, 'later') ? 'Remove from Read later' : 'Read later',
          icon: <Clock3 size={16} />,
          onSelect: () => void toggleSaved(queryClient, message, 'later'),
        },
        // 0.62 (#8): a reminder about it.
        hostFeatures.includes('reminders') && {
          label: 'Remind me about this…',
          icon: <AlarmClock size={16} />,
          onSelect: () => rowRef.current && openMenuAt(rowRef.current, remindMenu(message, name)),
        },
      ],
    },
    {
      type: 'group',
      label: 'Share',
      icon: <Share2 size={16} />,
      items: [
        { label: 'Forward', icon: <Send size={16} />, onSelect: onForward },
        // 0.62 (#7): quote it in your reply.
        !!message.body && {
          label: 'Quote',
          icon: <Quote size={16} />,
          onSelect: () => quoteMessage(message, name),
        },
        { label: 'Copy message link', icon: <Link2 size={16} />, onSelect: () => copyMessageLink(message) },
      ],
    },
    // 0.62 (#21): tell this server's admins about a message.
    // 0.62.1 (report 6): direct and group chats too (those reports go to whoever runs the Orbit server).
    !mine &&
      hostFeatures.includes(message.scopeType === 'channel' ? 'message-reports' : 'chat-reports') && {
        label: 'Report message',
        icon: <Flag size={16} />,
        danger: true,
        onSelect: () => void reportMessage(message),
      },
    canDelete && { type: 'separator' },
    canDelete && {
      label: 'Delete message',
      icon: <Trash2 size={16} />,
      danger: true,
      onSelect: () => onAction('delete'),
    },
  ];
  useEffect(() => {
    if (isNotificationTarget) rowRef.current?.focus({ preventScroll: true });
  }, [isNotificationTarget]);
  useReadWhenVisible(rowRef, onVisible);
  const inviteCodes = useMemo(
    () => (message.deletedAt || poll ? [] : inviteCodesIn(message.body)),
    [message.body, message.deletedAt, poll],
  );
  // @everyone (and 0.81 @here) show as mention pills when the host accepted them; 0.81: in a server, people and
  // roles in their role colour.
  const shownMentions = useMemo(() => {
    const extra: Message['mentions'] = [];
    const accepted = [
      [message.mentionsEveryone, 'everyone'],
      [message.mentionsHere, 'here'],
    ] as const;
    for (const [on, word] of accepted)
      for (const match of on ? message.body.matchAll(new RegExp(`(^|[^\\w@])@${word}\\b`, 'g')) : []) {
        const start = (match.index ?? 0) + match[1].length;
        extra.push({ kind: 'user', id: word, start, end: start + word.length + 1, label: `@${word}` });
      }
    if (!extra.length && !roles.length) return message.mentions;
    return [...message.mentions, ...extra]
      .sort((a, b) => a.start - b.start)
      .map((mention) => ({
        ...mention,
        color:
          mention.kind === 'role'
            ? roles.find((role) => role.id === mention.id)?.color
            : mention.kind === 'user'
              ? nameColor(roles, mention.id)
              : null,
      }));
  }, [message.mentions, message.mentionsEveryone, message.mentionsHere, message.body, roles]);
  // Someone talking to you: a mention of you, your role (0.81), everyone or @here, or a reply to your message
  // (0.81: unless it was sent with "@ Off").
  const forMe =
    !message.deletedAt &&
    !mine &&
    (!!message.mentionsEveryone ||
      !!message.mentionsHere ||
      message.mentions.some(
        (mention) =>
          (mention.kind === 'user' && mention.id === me.id) ||
          (mention.kind === 'role' &&
            !!roles.find((role) => role.id === mention.id)?.memberIds.includes(me.id)),
      ) ||
      (replied?.author.id === me.id && !replied.bot && !message.quietReply));
  const authorColor = bot ? undefined : roleColorStyle(nameColor(roles, message.author.id));
  const sameDay = previous && date(previous.createdAt) === date(message.createdAt);
  const grouped =
    sameDay &&
    previous?.kind !== 'call' &&
    !previous?.event &&
    // A bot's post and the owner's own messages never share a header.
    !bot &&
    !previous?.bot &&
    previous?.author.id === message.author.id &&
    message.createdAt - previous.createdAt < GROUP_WINDOW_MS &&
    // A reply always shows who wrote it, like Discord.
    !message.replyTo &&
    // 0.50: a pinned message stands alone, and so does the one after it.
    !message.pinned &&
    !previous.pinned;
  const row = (
    <div
      ref={blockedAuthor ? undefined : rowRef}
      className={`message-row ${grouped ? 'grouped' : ''} ${mine ? 'mine' : ''} ${isNotificationTarget ? 'notification-target' : ''} ${forMe ? 'for-me' : ''}`}
      data-message-id={message.id}
      onContextMenu={(event) => {
        if (message.deletedAt) return;
        const target = event.target as HTMLElement;
        // 0.59 (#4): someone's own emoji — keep a copy as yours.
        const emojiPicture = target.closest<HTMLImageElement>('img.custom-emoji[data-emoji-id]');
        if (emojiPicture?.dataset.emojiId) {
          const id = emojiPicture.dataset.emojiId;
          const name = emojiPicture.alt.replace(/:/g, '');
          openContextMenu(event, [
            {
              label: `Add :${name}: to your emoji`,
              icon: <Smile size={16} />,
              onSelect: () =>
                void copyEmoji(
                  id,
                  name,
                  (text) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text })),
                  () => void queryClient.invalidateQueries({ queryKey: ['emoji'] }),
                ),
            },
            { type: 'separator' },
            ...messageMenu(),
          ]);
          return;
        }
        // 0.62 (#1): a video, while you're in a call — play it for everyone there.
        const clip = target.closest<HTMLElement>('[data-video-url]');
        const callRoom = watchRoom();
        if (clip?.dataset.videoUrl && callRoom) {
          const { videoUrl, videoName } = clip.dataset;
          openContextMenu(event, [
            {
              label: 'Watch together in the call',
              icon: <Film size={16} />,
              onSelect: () => void watchTogether(callRoom, videoUrl, videoName || 'Video'),
            },
            { type: 'separator' },
            ...messageMenu(),
          ]);
          return;
        }
        // A picture: copy or save it, then the usual message actions.
        const picture = target.closest<HTMLAnchorElement>('a.image-attachment');
        if (picture) {
          openContextMenu(event, [
            ...imageMenu(picture.href, picture.getAttribute('download') || 'image.png'),
            { type: 'separator' },
            ...messageMenu(),
          ]);
          return;
        }
        // Keep the browser menu for selected text and links inside the message body.
        if (window.getSelection()?.toString() || target.closest('a')) return;
        openContextMenu(event, messageMenu());
      }}
      aria-current={isNotificationTarget ? 'location' : undefined}
      tabIndex={isNotificationTarget ? -1 : undefined}
      onPointerEnter={() => setActions((shown) => (shown === 'off' ? 'on' : shown))}
      onFocus={(event) =>
        setActions((shown) =>
          shown !== 'off' ? shown : event.target.classList.contains('message-actions-stub') ? 'focus' : 'on',
        )
      }
    >
      <div className="message-avatar">
        {grouped ? (
          <span className="hover-time">{time(message.createdAt)}</span>
        ) : bot ? (
          <AuthorAvatar item={message} />
        ) : (
          <button
            type="button"
            className="message-avatar-button"
            aria-label={`View profile for ${author.displayName}`}
            onClick={() => openProfile(author)}
            onContextMenu={(event) => openContextMenu(event, userMenu(author))}
          >
            <Avatar user={author} />
          </button>
        )}
      </div>
      <div className="message-content">
        {!grouped && (
          <div className="message-meta">
            {bot ? (
              <BotAuthor name={bot.name} />
            ) : (
              <>
                <Button
                  type="button"
                  className="message-author-button"
                  aria-label={`View profile for ${author.displayName}`}
                  onClick={() => openProfile(author)}
                  onContextMenu={(event) => openContextMenu(event, userMenu(author))}
                >
                  <span style={authorColor}>{author.displayName}</span>
                </Button>
                <NameBadges user={author} />
              </>
            )}
            <time title={new Date(message.createdAt).toLocaleString()}>{time(message.createdAt)}</time>
            {!grouped && receipt}
            {message.pinned && <Pin size={13} />}
          </div>
        )}
        {message.replyTo && (
          <button
            type="button"
            className="reply-reference reply-preview"
            disabled={!onJumpToReply}
            title="Go to the original message"
            onClick={onJumpToReply}
          >
            <span className="reply-preview-line" aria-hidden="true" />
            {replied ? (
              <>
                <AuthorAvatar item={replied} size="small" />
                <strong style={replied.bot ? undefined : roleColorStyle(nameColor(roles, replied.author.id))}>
                  {authorName(replied)}
                </strong>
                <span className="reply-preview-text">
                  {replied.deleted
                    ? 'Original message was deleted'
                    : spoilerSafePreview(replied.body, 140) ||
                      (replied.attachments ? 'Click to see the attachment' : 'Message')}
                </span>
              </>
            ) : (
              <span className="reply-preview-text">
                <Reply size={13} /> Reply to a message
              </span>
            )}
          </button>
        )}
        {message.forwardedFrom && <div className="reply-reference">Forwarded message</div>}
        {message.deletedAt ? (
          <p className="deleted-message">Message deleted</p>
        ) : (
          <>
            {message.title && <h3 className="message-title">{message.title}</h3>}
            {/* 0.59 (#8): a game in the chat (its text is only for older apps). */}
            {message.game ? (
              <GameCard message={message} me={me} users={users} />
            ) : poll ? (
              <PollCard poll={poll} message={message} canVote={canReact} meId={me.id} users={users} />
            ) : stickerId ? (
              <ServerStickerView id={stickerId} />
            ) : (
              message.body &&
              !gifOnly && (
                <div
                  className="markdown-body"
                  data-emoji-only={onlyCustomEmoji(message.body) || undefined}
                  data-sealed={message.sealed && message.sealed !== 'ok' ? message.sealed : undefined}
                >
                  <SafeMarkdown
                    mentions={shownMentions}
                    onMention={(mention) => {
                      if (mention.kind === 'channel') onSelectChannel(mention.id);
                      else {
                        const mentioned = users.find((user) => user.id === mention.id);
                        if (mentioned) openProfile(mentioned);
                      }
                    }}
                  >
                    {message.body}
                  </SafeMarkdown>
                  {/* 0.58 (session 2 #9): drawn by CSS, so copying the message never picks it up. */}
                  {/* 0.81 (release): on hosts that keep them, it opens the earlier versions. */}
                  {message.editedAt &&
                    (hostFeatures.includes('edit-history') ? (
                      <EditedButton message={message} />
                    ) : (
                      <span className="edited-label" data-label="(edited)" />
                    ))}
                </div>
              )
            )}
            {/* 0.68.2: a message can't be sent empty, so an empty one had its files cleared by the server owner. */}
            {!message.body.trim() &&
              !message.attachments.length &&
              !message.title &&
              !message.game &&
              !poll && <p className="deleted-message">File removed to free space</p>}
            {!!message.attachments.length && (
              <div className="attachments">
                {editPicture && (
                  <ImageMarkup
                    src={editPicture.url}
                    name={editPicture.name}
                    mime={editPicture.mime}
                    onClose={() => setEditPicture(null)}
                    onSave={(file) => {
                      setEditPicture(null);
                      // Into this chat's message box, ready to send (or to change your mind).
                      window.dispatchEvent(
                        new CustomEvent('orbit:compose-file', {
                          detail: { scope: { type: message.scopeType, id: message.scopeId }, file },
                        }),
                      );
                    }}
                  />
                )}
                {/* 0.68.1: a file from an encrypted chat is opened here first (SealedGate), then shown as before. */}
                {message.attachments.map((attachment) => (
                  <SealedGate
                    key={attachment.id}
                    file={attachment}
                    render={(file) =>
                      file.mime.startsWith('image/') ? (
                        <div key={file.id} className="image-attachment-wrap">
                          <a
                            href={file.url}
                            download={file.name}
                            className={
                              file.mediaKind === 'sticker'
                                ? 'image-attachment sticker-attachment'
                                : 'image-attachment'
                            }
                            onClick={(event) => {
                              event.preventDefault();
                              openLightbox(file.url, file.name, file.name);
                            }}
                          >
                            <img
                              src={file.url}
                              alt={file.name}
                              decoding="async"
                              style={imageBox(file.url)}
                              onLoad={(event) => rememberImage(file.url, event.currentTarget)}
                            />
                          </a>
                          {/^image\/(png|jpeg|webp)$/.test(file.mime) && file.mediaKind !== 'sticker' && (
                            <IconButton
                              className="image-edit-button"
                              title="Edit picture (crop, draw, blur, effects)"
                              onClick={() => setEditPicture(file)}
                            >
                              <Pencil size={15} />
                            </IconButton>
                          )}
                          <GifAttribution provenance={file.provenance} />
                        </div>
                      ) : isVoiceMessage(file) ? (
                        <VoicePlayer key={file.id} file={file} />
                      ) : file.mime.startsWith('audio/') ? (
                        <div key={file.id} className="media-attachment">
                          <span>{file.name}</span>
                          <audio controls src={file.url} />
                        </div>
                      ) : file.mime.startsWith('video/') ? (
                        <div
                          key={file.id}
                          className="media-attachment video-attachment"
                          // An encrypted video is opened on this PC only, so it can't be watched together.
                          {...(file.sealedFile
                            ? {}
                            : { 'data-video-url': file.url, 'data-video-name': file.name })}
                        >
                          <VideoPlayer src={file.url} name={file.name} />
                        </div>
                      ) : isTextAttachment(file) ? (
                        <TextFilePreview key={file.id} file={file} />
                      ) : (
                        <a key={file.id} href={file.url} download={file.name} className="file-attachment">
                          <FileText size={22} />
                          <span>
                            {file.name}
                            <small>{Math.ceil(file.size / 1024)} KB</small>
                          </span>
                          <Download size={17} />
                        </a>
                      )
                    }
                  />
                ))}
              </div>
            )}
            {inviteCodes.map((code) => (
              <InviteCard key={code} code={code} />
            ))}
            {!poll && !message.deletedAt && (
              <LinkPreviews
                body={message.body}
                carried={message.e2ee ? (message.sealedPreview ?? null) : undefined}
              />
            )}
            {!!reactions.length && (
              <div className="reactions">
                {reactions.map((reaction) => (
                  <Button
                    key={reaction.emoji}
                    className={`${reaction.mine ? 'mine' : ''} ${reactionPopped(message.id, reaction.emoji) ? 'pop' : ''}`}
                    onClick={() =>
                      void toggleReaction(queryClient, message, reaction.emoji, me.id, (text) =>
                        window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text })),
                      )
                    }
                  >
                    <ReactionEmoji value={reaction.emoji} /> {reaction.count}
                  </Button>
                ))}
              </div>
            )}
            {/* 0.59 (#21): "Got it" under announcements. */}
            {message.acks && <AckBar message={message} me={me} users={users} />}
          </>
        )}
        {onThread && (
          <Button
            className={message.threadReplyCount > 0 ? 'thread-link' : 'thread-link thread-link-empty'}
            tabIndex={message.threadReplyCount > 0 ? undefined : -1}
            onClick={onThread}
            aria-label={`Open thread for message by ${name}`}
          >
            <MessageSquare size={14} />
            {message.threadReplyCount > 0
              ? `${message.threadReplyCount} ${message.threadReplyCount === 1 ? 'reply' : 'replies'}`
              : 'Reply in thread'}
          </Button>
        )}
        {receipt && grouped && <span className="receipt-side">{receipt}</span>}
      </div>
      {!message.deletedAt && (
        <span className="swipe-reply" aria-hidden="true">
          <Reply size={18} />
        </span>
      )}
      {!message.deletedAt && actions === 'off' && (
        <button type="button" className="message-actions-stub" aria-label="Message actions" />
      )}
      {!message.deletedAt && actions !== 'off' && (
        <div ref={actionsRef} className={`message-actions${shiftHeld ? ' quick' : ''}`}>
          {shiftHeld && mine && !!message.body && (
            <IconButton title="Edit" onClick={onEdit}>
              <Pencil size={16} />
            </IconButton>
          )}
          {shiftHeld && !!message.body && (
            <IconButton title="Copy text" onClick={copyBody}>
              <Copy size={16} />
            </IconButton>
          )}
          {shiftHeld && (
            <IconButton title={message.pinned ? 'Unpin' : 'Pin'} onClick={() => onAction('pin')}>
              {message.pinned ? <PinOff size={16} /> : <Pin size={16} />}
            </IconButton>
          )}
          {shiftHeld && canDelete && (
            <IconButton
              title="Delete now"
              className="danger"
              onClick={() => onAction('delete', { skipConfirm: true })}
            >
              <Trash2 size={16} />
            </IconButton>
          )}
          <IconButton title="React" onClick={() => onAction('react')}>
            <Smile size={16} />
          </IconButton>
          <IconButton title="Reply" onClick={onReply}>
            <Reply size={16} />
          </IconButton>
          {onThread && (
            <IconButton title="Open thread" onClick={onThread}>
              <MessageSquare size={16} />
            </IconButton>
          )}
          <Button
            type="button"
            className="icon-button"
            title="More"
            aria-label="More message actions"
            aria-haspopup="menu"
            onClick={(event) => openMenuAt(event.currentTarget, messageMenu())}
          >
            <MoreHorizontal size={16} />
          </Button>
        </div>
      )}
    </div>
  );
  return (
    <div className="message-block">
      {showDate && !sameDay && (
        <div className="date-divider">
          <span>{date(message.createdAt)}</span>
        </div>
      )}
      {blockedAuthor ? (
        // 0.53 (#13): one box — "Blocked message" with View/Hide, and the message opening inside it.
        <div ref={rowRef} className="blocked-box" data-open={revealBlocked} data-message-id={message.id}>
          <div className="blocked-message-row">
            <Ban size={14} aria-hidden="true" />
            <span>Blocked message</span>
            <Button
              className="blocked-message-toggle"
              aria-expanded={revealBlocked}
              onClick={() => setRevealBlocked((open) => !open)}
            >
              {revealBlocked ? 'Hide' : 'View'}
            </Button>
          </div>
          <AnimatePresence initial={false}>
            {revealBlocked && (
              <motion.div
                className="blocked-box-content"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.24, ease: [0.2, 0.8, 0.2, 1] }}
              >
                {row}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      ) : (
        row
      )}
    </div>
  );
}

/**
 * 0.52: hands a memoised component stand-in callbacks that never change but always call the
 * latest version, so new arrow functions from the parent don't count as a change.
 */
function useLatestHandlers<P extends object>(props: P): P {
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const standIns = useRef(new Map<string, (...args: unknown[]) => unknown>());
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (typeof value !== 'function') {
      result[key] = value;
      continue;
    }
    let standIn = standIns.current.get(key);
    if (!standIn) {
      standIn = (...args) =>
        (latest.current as Record<string, ((...args: unknown[]) => unknown) | undefined>)[key]?.(...args);
      standIns.current.set(key, standIn);
    }
    result[key] = standIn;
  }
  return result as P;
}

const sameReply = (a?: ReplyPreview | null, b?: ReplyPreview | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.id === b.id &&
    a.author === b.author &&
    a.body === b.body &&
    a.createdAt === b.createdAt &&
    a.deleted === b.deleted &&
    a.attachments === b.attachments);

type MessageCardProps = Parameters<typeof MessageCard>[0];

const MemoMessageCard = memo(MessageCard, (before: MessageCardProps, after: MessageCardProps) => {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof MessageCardProps>) {
    if (key === 'replied' ? !sameReply(before.replied, after.replied) : before[key] !== after[key])
      return false;
  }
  return true;
});

type GuardProps = { message: Message; children: ReactNode };
/**
 * 0.81.1 (security): a message that can't be drawn (odd data from someone's changed app, or a bug) shows a note in its
 * place. Before, it took the whole workspace down — again on every reload, while its chat stayed the open one.
 */
class MessageGuard extends Component<GuardProps, { failed: boolean; message: Message }> {
  state = { failed: false, message: this.props.message };
  static getDerivedStateFromProps(props: GuardProps, state: { message: Message }) {
    // A new version of the message (edited, or opened again) gets another try.
    return props.message === state.message ? null : { failed: false, message: props.message };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    logProblem('message', error);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="message-row" data-message-id={this.props.message.id}>
        <div className="message-avatar" />
        <div className="message-content">
          <p className="deleted-message">This message can’t be shown.</p>
        </div>
      </div>
    );
  }
}

/**
 * 0.52: a message row only redraws when something it shows changes. Before, every redraw of
 * the window (someone starting to speak in a call, a typing note, a timer) redrew every visible
 * message too.
 */
export function MessageRow(props: MessageCardProps) {
  return (
    <MessageGuard message={props.message}>
      <MemoMessageCard {...useLatestHandlers(props)} />
    </MessageGuard>
  );
}
