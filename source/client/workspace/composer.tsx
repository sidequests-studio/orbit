// 0.78 (Day 2 item 14): split out of Workspace.tsx — the message box, its pending files and the saved media picker.
import {
  memoryDrafts,
  memoryDraftsOf,
  date,
  GROUP_WINDOW_MS,
  time,
  FeaturesContext,
  NO_EMOJI,
} from './shared';
import {
  type CustomEmoji,
  type User,
  type SavedMedia,
  type Bootstrap,
  type ServerFilter,
  type Channel,
  type Message,
  type MentionRef,
} from '../../shared/types';
import {
  type StagedDraftAttachment,
  type DraftScope,
  readDraft,
  readDraftMentions,
  writeDraft,
  saveStagedAttachment,
  deleteStagedAttachment,
  readStagedAttachments,
  MAX_STAGED_ATTACHMENTS,
  MAX_STAGED_ATTACHMENT_BYTES,
  clearStagedAttachments,
} from '../drafts';
import { type PendingMessage, type PendingAttachment, type PendingSavedMedia } from '../offline';
import {
  useState,
  useEffect,
  useRef,
  useMemo,
  useId,
  useContext,
  useLayoutEffect,
  type KeyboardEvent,
} from 'react';
import { ReceiptDot } from '../ReceiptDot';
import { Avatar } from '../ui/Avatar';
import { SafeMarkdown } from '../SafeMarkdown';
import {
  Paperclip,
  Image,
  Clock3,
  AlertCircle,
  Plus,
  Trash2,
  Snowflake,
  Pencil,
  Reply,
  X,
  PenTool,
  Users,
  Hash,
  AtSign,
  ImagePlus,
  Brush,
  BarChart3,
  Gamepad2,
  Hourglass,
  Smile,
  Send,
} from 'lucide-react';
import { Button } from '../ui/button';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { api, post, remove, ApiError } from '../api';
import { confirmAction, openLightbox, openMenuAt } from '../overlays';
import { Modal } from '../ui/Modal';
import { LoadingSpot } from '../OrbitBrand';
import { GifAttribution, GiphySearch, GifCatalog } from '../GifCatalog';
import { type Selection } from '../store';
import { rebaseMentionRefs } from '../mentionRefs';
import { byRank, roleColorStyle, ServerRolesContext } from '../roleLook';
import { ServerStickerPicker, StickerServerContext, type StickerServer } from '../serverStickers';
import { useEmojiCatalog, type EmojiOption, searchEmoji } from '../emoji';
import { createTypingSignal } from '../typing';
import { useMyEmoji, collapseCustomEmoji, expandCustomEmoji } from '../customEmoji';
import { slowModeUntil, waitLabel, SlowModeNote } from '../Forum';
import {
  COMPOSER_COMMANDS,
  runComposerCommand,
  type ComposerFormat,
  formatComposerSelection,
  continueList as continueListText,
} from '../composerFormatting';
import { MAX_ATTACHMENT_SIZE_LABEL } from '../../shared/fileLimits';
import { uploadAttachment } from '../e2eeFiles';
import { filterRefusal } from '../../shared/messageFilter';
import { flyReminder } from '../Countdowns';
import { AnimatePresence, motion } from 'motion/react';
import { authorName } from '../bots';
import { ImageMarkup } from '../ImageMarkup';
import { IconButton } from '../ui/IconButton';
import { Textarea } from '../ui/textarea';
import { VoiceRecorder } from '../VoiceMessages';
import { EmojiPicker } from '../EmojiPicker';
import { PollDialog } from '../Polls';

/** 0.59 bugs (#12): your own emoji whose name starts with (then contains) what you typed after ":". */
function customEmojiMatches(emoji: CustomEmoji[], typed: string) {
  const query = typed.toLowerCase();
  return [
    ...emoji.filter((item) => item.name.startsWith(query)),
    ...emoji.filter((item) => !item.name.startsWith(query) && item.name.includes(query)),
  ]
    .slice(0, 8)
    .map((item) => ({ name: item.name, symbol: `:${item.name}:`, custom: item }));
}

function rememberMemoryDraft(key: string, item: StagedDraftAttachment) {
  memoryDrafts.set(key, [...memoryDraftsOf(key).filter((entry) => entry.key !== item.key), item]);
}

function forgetMemoryDraft(key: string, itemKey: string) {
  const left = memoryDraftsOf(key).filter((entry) => entry.key !== itemKey);
  if (left.length) memoryDrafts.set(key, left);
  else memoryDrafts.delete(key);
}

/** Same limit the host enforces for message bodies. */
const MAX_MESSAGE_LENGTH = 4000;

/**
 * Your message while it is on its way. It looks exactly like the message it becomes (grouped under
 * your previous one, same text), so the swap to the delivered message is invisible. The
 * "queued" note only appears when delivery takes a while.
 */
export function PendingCard({
  pending,
  previous,
  me,
  onRetry,
  onDiscard,
}: {
  pending: PendingMessage;
  previous?: { authorId: string; at: number; call: boolean };
  me: User;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (pending.state !== 'queued') return;
    const timer = setTimeout(() => setSlow(true), 1500);
    return () => clearTimeout(timer);
  }, [pending.state]);
  const grouped =
    !!previous &&
    !previous.call &&
    previous.authorId === me.id &&
    date(previous.at) === date(pending.createdLocal) &&
    pending.createdLocal - previous.at < GROUP_WINDOW_MS;
  const receipt =
    pending.scopeType === 'conversation' ? (
      <ReceiptDot state={pending.state === 'failed' ? 'failed' : 'sending'} />
    ) : null;
  return (
    <div className="message-block">
      <div
        className={`message-row mine pending-row ${grouped ? 'grouped' : ''}`}
        data-state={pending.state}
        data-slow={slow || pending.state === 'failed'}
      >
        <div className="message-avatar">
          {grouped ? <span className="hover-time">{time(pending.createdLocal)}</span> : <Avatar user={me} />}
        </div>
        <div className="message-content">
          {!grouped && (
            <div className="message-meta">
              <span className="message-author-button">
                <span>{me.displayName}</span>
              </span>
              <time>{time(pending.createdLocal)}</time>
              {receipt}
            </div>
          )}
          {!!pending.body && (
            <div className="markdown-body">
              <SafeMarkdown>{pending.body}</SafeMarkdown>
            </div>
          )}
          {!!pending.uploadedNames?.length && (
            <div className="pending-files">
              {pending.uploadedNames.map((name, index) => (
                <span key={`${name}:${index}`}>
                  <Paperclip size={13} /> {name}
                </span>
              ))}
            </div>
          )}
          {!!pending.attachmentFiles?.length && (
            <div className="pending-files">
              {pending.attachmentFiles.map((file, index) => (
                <span key={`${file.name}:${index}`}>
                  <Paperclip size={13} /> {file.name}
                </span>
              ))}
            </div>
          )}
          {!!pending.savedMedia?.length && (
            <div className="pending-files">
              {pending.savedMedia.map((item) => (
                <span key={item.id}>
                  <Image size={13} /> {item.name} ({item.kind})
                </span>
              ))}
            </div>
          )}
          {(pending.state === 'failed' || slow) && (
            <div className={`delivery-state ${pending.state}`}>
              {pending.state === 'queued' ? <Clock3 size={13} /> : <AlertCircle size={13} />}{' '}
              {pending.state === 'queued'
                ? 'Queued for delivery'
                : `Failed: ${pending.error ?? 'Unknown error'}`}
              {pending.state === 'failed' && <Button onClick={onRetry}>Retry</Button>}
              <Button onClick={onDiscard}>Discard</Button>
            </div>
          )}
          {receipt && grouped && <span className="receipt-side">{receipt}</span>}
        </div>
      </div>
    </div>
  );
}

function SavedMediaPicker({
  open,
  onOpenChange,
  userId,
  onSelect,
  onSendGif,
  stickerServer,
  onSendSticker,
  onCloseAutoFocus,
  notify,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
  onSelect: (item: SavedMedia) => void;
  /** 0.58: sends a Giphy GIF's link straight away. */
  onSendGif?: (url: string) => void;
  /** 0.81 (release): the open server, whose stickers show first under its name; one is sent straight away. */
  stickerServer?: StickerServer | null;
  onSendSticker?: (token: string) => void;
  onCloseAutoFocus?: (event: Event) => void;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  // 0.58 (session 2 #5): servers with a Giphy key search Giphy; the others keep Wikimedia.
  const giphy =
    !!onSendGif && !!queryClient.getQueryData<Bootstrap>(['bootstrap'])?.features?.includes('giphy');
  const [kind, setKind] = useState<'gif' | 'sticker'>('gif');
  const [gifView, setGifView] = useState<'saved' | 'search'>('saved');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const library = useQuery({
    queryKey: ['media-library', userId],
    queryFn: () => api<SavedMedia[]>('/media-library'),
    enabled: open,
  });
  const items = (library.data ?? []).filter((item) => item.kind === kind);
  async function save(file: File) {
    if (saving || file.size > 10 * 1024 * 1024 || !file.size) {
      notify('Choose a nonempty image up to 10 MiB.');
      return;
    }
    const extension = file.name.split('.').at(-1)?.toLowerCase();
    const fallback: Record<string, string> = {
      gif: 'image/gif',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
    };
    const mime = file.type || fallback[extension ?? ''];
    if (
      (kind === 'gif' && mime !== 'image/gif') ||
      (kind === 'sticker' && !['image/png', 'image/jpeg', 'image/webp'].includes(mime))
    ) {
      notify(kind === 'gif' ? 'Choose a GIF image.' : 'Choose a PNG, JPEG, or WebP sticker.');
      return;
    }
    setSaving(true);
    let uploadedId: string | null = null;
    try {
      const form = new FormData();
      form.append('file', file.type ? file : new File([file], file.name, { type: mime }));
      uploadedId = (await api<{ id: string }>('/uploads', { method: 'POST', body: form })).id;
      await post('/media-library', { uploadId: uploadedId, kind });
      uploadedId = null;
      await queryClient.invalidateQueries({ queryKey: ['media-library', userId] });
    } catch (error) {
      if (uploadedId) {
        try {
          await remove(`/uploads/${uploadedId}`);
        } catch {
          // An interrupted cleanup can be reclaimed by the host's orphan-upload command.
        }
      }
      notify(error instanceof Error ? error.message : 'Could not save this image');
    } finally {
      setSaving(false);
    }
  }
  async function deleteItem(item: SavedMedia) {
    const confirmed = await confirmAction({
      title: `Remove ${item.name}?`,
      body: `It leaves your saved ${item.kind}s. Messages you already sent keep their copy.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    setDeleting(item.id);
    try {
      await remove(`/media-library/${item.id}`);
      await queryClient.invalidateQueries({ queryKey: ['media-library', userId] });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not remove saved media');
    } finally {
      setDeleting(null);
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Saved GIFs and stickers"
    >
      <div className="saved-media-dialog">
        <p className="modal-copy">
          Save your own images once, then use them in any conversation on this account.
        </p>
        <div className="segmented saved-media-tabs" role="tablist" aria-label="Saved media type">
          {(['gif', 'sticker'] as const).map((choice) => (
            <Button
              key={choice}
              role="tab"
              aria-selected={kind === choice}
              className={kind === choice ? 'active' : ''}
              onClick={() => setKind(choice)}
            >
              {choice === 'gif' ? 'GIFs' : 'Stickers'}
            </Button>
          ))}
        </div>
        {kind === 'gif' && (
          <div className="segmented saved-media-tabs" role="group" aria-label="GIF source">
            <Button
              className={gifView === 'saved' ? 'active' : ''}
              aria-pressed={gifView === 'saved'}
              onClick={() => setGifView('saved')}
            >
              My GIFs
            </Button>
            <Button
              className={gifView === 'search' ? 'active' : ''}
              aria-pressed={gifView === 'search'}
              onClick={() => setGifView('search')}
            >
              {giphy ? 'Search Giphy' : 'Search online'}
            </Button>
          </div>
        )}
        {kind === 'sticker' && stickerServer && onSendSticker && (
          <ServerStickerPicker
            server={stickerServer}
            onPick={(token) => {
              onSendSticker(token);
              onOpenChange(false);
            }}
          />
        )}
        {(kind !== 'gif' || gifView === 'saved') && (
          <>
            <input
              ref={input}
              type="file"
              hidden
              accept={kind === 'gif' ? 'image/gif' : 'image/png,image/jpeg,image/webp'}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void save(file);
                event.target.value = '';
              }}
            />
            <Button
              className="primary-button saved-media-add"
              disabled={saving || deleting !== null}
              onClick={() => input.current?.click()}
            >
              <Plus size={15} /> {saving ? 'Saving…' : `Add ${kind === 'gif' ? 'GIF' : 'sticker'}`}
            </Button>
            {library.isPending && <LoadingSpot label="Loading saved media" compact />}
            {library.isError && (
              <p className="modal-copy" role="alert">
                Saved media is unavailable. Reconnect and try again.
              </p>
            )}
            {!library.isPending && !library.isError && !items.length && (
              <p className="modal-copy">No saved {kind === 'gif' ? 'GIFs' : 'stickers'} yet.</p>
            )}
            {!!items.length && (
              <div className="saved-media-grid">
                {items.map((item) => (
                  <div className="saved-media-card" key={item.id}>
                    <Button
                      className="saved-media-select"
                      title={`Insert ${item.name}`}
                      aria-label={`Insert ${item.name}`}
                      onClick={() => onSelect(item)}
                    >
                      <img src={item.url} alt="" loading="lazy" />
                      <span>{item.name}</span>
                    </Button>
                    <GifAttribution provenance={item.provenance} />
                    <Button
                      className="saved-media-delete"
                      title={`Remove ${item.name}`}
                      aria-label={`Remove ${item.name}`}
                      disabled={deleting !== null || saving}
                      onClick={() => void deleteItem(item)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <p className="saved-media-limit">
              Up to 100 saved images, 10 MiB each. They count toward your account's upload storage.
            </p>
          </>
        )}
        {kind === 'gif' && gifView === 'search' && giphy && (
          <GiphySearch
            onPick={(url) => {
              onSendGif!(url);
              onOpenChange(false);
            }}
          />
        )}
        {kind === 'gif' && gifView === 'search' && !giphy && (
          <GifCatalog key={userId} userId={userId} notify={notify} onSaved={() => setGifView('saved')} />
        )}
      </div>
    </Modal>
  );
}

export function Composer({
  selection,
  draftScope = selection,
  userId,
  users,
  channels,
  replyTo,
  editing,
  placeholder,
  onCancel,
  onSend,
  onEditLast,
  onDeleteEdited,
  onJumpToPresent,
  notify,
  canMentionEveryone = false,
  onSchedule,
  slowMode = 0,
  filter,
  onRemind,
  onCountdown,
  onPlayGame,
}: {
  selection: NonNullable<Selection>;
  draftScope?: DraftScope;
  /** 0.59 (#6): seconds you wait between messages here (0 = none). */
  slowMode?: number;
  /** 0.76 (Day 2 item 10): the server's word and link filter (left out for owners and admins). */
  filter?: ServerFilter;
  /** 0.59 (#22): /remind — resolves false when the host refused (the text comes back). */
  onRemind?: (text: string, dueAt: number) => Promise<boolean>;
  /** 0.59 (#24): /countdown and + → Add a countdown (where you may add one). */
  onCountdown?: (title: string) => void;
  /** 0.59 (#8): + → Play a game. */
  onPlayGame?: () => void;
  userId: string;
  users: User[];
  channels: Channel[];
  replyTo: Message | null;
  editing: Message | null;
  placeholder?: string;
  onCancel: () => void;
  onSend: (
    body: string,
    mentionRefs: MentionRef[],
    attachmentIds: string[],
    attachmentFiles: PendingAttachment[],
    savedMedia: PendingSavedMedia[],
    /** 0.81: false — a reply sent with "@ Off". */
    replyPing?: boolean,
  ) => Promise<void>;
  onEditLast: () => void;
  /** 0.50: an edit emptied to nothing offers to delete the message. */
  onDeleteEdited?: (message: Message) => void;
  onJumpToPresent?: () => void;
  notify: (text: string) => void;
  /** Offer @everyone (group chats; owners and admins in servers). */
  canMentionEveryone?: boolean;
  /** 0.53 (#37): /schedule opens the schedule window with this text; `clear` empties the box once scheduled,
   *  `restore` puts it back if the host refused (only while the box is still empty). */
  onSchedule?: (body: string, clear: () => void, restore: () => void) => void;
}) {
  const [draft, setDraft] = useState(() => readDraft(userId, draftScope));
  const [draftRefs, setDraftRefs] = useState<MentionRef[]>(() =>
    readDraftMentions(userId, draftScope, readDraft(userId, draftScope)),
  );
  const [editBody, setEditBody] = useState(editing?.body ?? '');
  const [editRefs, setEditRefs] = useState<MentionRef[]>(
    () => editing?.mentions?.map(({ kind, id, start, end }) => ({ kind, id, start, end })) ?? [],
  );
  const body = editing ? editBody : draft;
  const refs = editing ? editRefs : draftRefs;
  const latestBody = useRef(body);
  const latestRefs = useRef(refs);
  const draftSaveWarning = useRef(false);
  const stickerServer = useContext(StickerServerContext);
  function setBody(next: string, nextRefs = rebaseMentionRefs(latestBody.current, next, latestRefs.current)) {
    latestBody.current = next;
    latestRefs.current = nextRefs;
    if (editing) {
      setEditBody(next);
      setEditRefs(nextRefs);
      return;
    }
    setDraft(next);
    setDraftRefs(nextRefs);
    if (writeDraft(userId, draftScope, next, nextRefs)) draftSaveWarning.current = false;
    else if (!draftSaveWarning.current) {
      draftSaveWarning.current = true;
      notify('This device could not save your draft. Copy it before leaving this conversation.');
    }
  }
  const [files, setFiles] = useState<StagedDraftAttachment[]>([]);
  const [markup, setMarkup] = useState<StagedDraftAttachment | null>(null);
  // 0.62.1 (report 11): a picture edited from the chat (the pencil on it) comes into this box, ready to send
  // (uploadRef is set below, with the dropped-files listener).
  useEffect(() => {
    const add = (event: Event) => {
      const { scope, file } = (event as CustomEvent<{ scope: DraftScope; file: File }>).detail;
      if (scope.type === draftScope.type && scope.id === draftScope.id) void uploadRef.current([file]);
    };
    window.addEventListener('orbit:compose-file', add);
    return () => window.removeEventListener('orbit:compose-file', add);
  }, [draftScope.type, draftScope.id]);
  const attachmentScopeKey = `${userId}:${draftScope.type}:${draftScope.id}`;
  const [loadedAttachmentScope, setLoadedAttachmentScope] = useState<string | null>(null);
  const [attachmentLoadError, setAttachmentLoadError] = useState(false);
  const [attachmentRetry, setAttachmentRetry] = useState(0);
  const [attachmentCleanupError, setAttachmentCleanupError] = useState(false);
  const attachmentsReady = loadedAttachmentScope === attachmentScopeKey && !attachmentLoadError;
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiCatalog = useEmojiCatalog();
  const emojiAnchor = useRef<HTMLSpanElement>(null);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  // 0.65 (Day 1): draw something on a blank page; it's added to the message as a picture.
  const [drawingOpen, setDrawingOpen] = useState(false);
  // If this device's file storage is broken (it can happen after a crash), files still attach;
  // they just aren't kept for later if the app closes before sending.
  const memoryOnly = useRef(new Set<string>());
  const storageBroken = (error: unknown) =>
    (error instanceof DOMException &&
      ['InvalidAccessError', 'UnknownError', 'QuotaExceededError', 'InvalidStateError'].includes(
        error.name,
      )) ||
    (error instanceof Error && error.message === 'Local attachment storage is unavailable.');
  // 0.53 (#40): files kept only in memory still belong to this chat's draft while Orbit runs, so
  // switching chats and coming back keeps them (they used to vanish with the message box).
  const memoryKey = `${userId}:${draftScope.type}:${draftScope.id}`;
  async function persistStaged(item: StagedDraftAttachment) {
    if (memoryOnly.current.has(item.key)) {
      rememberMemoryDraft(memoryKey, item);
      return;
    }
    try {
      await saveStagedAttachment(userId, draftScope, item);
    } catch (error) {
      if (!storageBroken(error)) throw error;
      memoryOnly.current.add(item.key);
      const local = item.blob ?? localFiles.current.get(item.key);
      rememberMemoryDraft(memoryKey, {
        ...item,
        blob: local instanceof File || !local ? local : new File([local], item.name, { type: item.mime }),
      });
    }
  }
  async function unpersistStaged(key: string) {
    forgetMemoryDraft(memoryKey, key);
    if (memoryOnly.current.delete(key)) return;
    await deleteStagedAttachment(userId, draftScope, key);
  }
  const typingSignal = useMemo(
    () => createTypingSignal({ type: selection.type, id: selection.id }),
    [selection.type, selection.id],
  );
  useEffect(() => () => typingSignal.stop(), [typingSignal]);
  // Pictures and videos you're about to send show a small preview. Local copies use object URLs.
  const previewUrls = useRef(new Map<string, string>());
  const localFiles = useRef(new Map<string, Blob>());
  useEffect(() => {
    const urls = previewUrls.current;
    return () => {
      for (const url of urls.values()) if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);
  function previewOf(file: StagedDraftAttachment) {
    if (!file.mime.startsWith('image/') && !file.mime.startsWith('video/')) return null;
    const known = previewUrls.current.get(file.key);
    if (known) return known;
    const blob = file.blob ?? localFiles.current.get(file.key);
    // 0.68.1: what's on the host for an encrypted chat is sealed (no preview from it).
    const sealedHere = selection.type === 'conversation' && hostFeatures.includes('e2ee-files');
    const url = blob
      ? URL.createObjectURL(blob)
      : file.id && !sealedHere
        ? `/api/attachments/${file.id}`
        : null;
    if (url) previewUrls.current.set(file.key, url);
    return url;
  }
  const plusButton = useRef<HTMLButtonElement>(null);
  const focusAfterMediaClose = useRef(false);
  const [caret, setCaret] = useState(0);
  const [activeSuggestion, setActiveSuggestion] = useState(0);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const suggestionId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadInFlight = useRef(false);
  // 0.40: how far each staged file has uploaded (0–1), and a way to cancel it.
  const [uploadProgress, setUploadProgress] = useState<Record<string, number>>({});
  const uploadControllers = useRef(new Map<string, AbortController>());
  const notifyRef = useRef(notify);
  const composing = useRef(false);
  const submitInFlight = useRef(false);
  const sendChain = useRef<Promise<void>>(Promise.resolve());
  // 0.50: spam cooldown — more than 6 messages in 5 s pauses sending for 5 s.
  const sentTimes = useRef<number[]>([]);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  // 0.59 (#4, #22): your own emoji (typed as :name:) and what this host can do.
  const hostFeatures = useContext(FeaturesContext);
  const myEmoji = useMyEmoji(hostFeatures.includes('custom-emoji')).data ?? NO_EMOJI;
  // 0.81 (Day 1, gap day): @Role and @here (the host checks them too), and replying without a ping.
  const roleMentions = hostFeatures.includes('role-mentions');
  const roles = useContext(ServerRolesContext);
  const mentionableRoles = roleMentions
    ? [...roles].sort(byRank).filter((role) => canMentionEveryone || role.mentionable)
    : [];
  const [replyPing, setReplyPing] = useState(true);
  useEffect(() => setReplyPing(true), [replyTo?.id]);
  // 0.59 (#6): slow mode — kept per chat while you look elsewhere.
  const slowKey = `${selection.type}:${selection.id}`;
  const [slowUntil, setSlowUntil] = useState(() => slowModeUntil.get(slowKey) ?? 0);
  const [, setCooldownTick] = useState(0);
  useEffect(() => {
    if (cooldownUntil <= Date.now()) return;
    const timer = window.setInterval(() => {
      setCooldownTick((tick) => tick + 1);
      if (Date.now() >= cooldownUntil) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);
  const coolingDown = cooldownUntil > Date.now();
  const pendingSelection = useRef<number | null>(null);
  const previousEditingId = useRef(editing?.id ?? null);
  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);
  // 0.62 (#7): "Quote" on a message adds it to the box of the chat it came from.
  useEffect(() => {
    const quote = (event: Event) => {
      const { scope, text } = (event as CustomEvent<{ scope: DraftScope; text: string }>).detail;
      if (editing || scope.type !== draftScope.type || scope.id !== draftScope.id) return;
      const current = latestBody.current;
      const next = `${current}${current && !current.endsWith('\n') ? '\n' : ''}${text}`;
      pendingSelection.current = next.length;
      setBody(next);
      setCaret(next.length);
    };
    window.addEventListener('orbit:quote', quote);
    return () => window.removeEventListener('orbit:quote', quote);
  });
  useEffect(() => {
    let active = true;
    setFiles([]);
    setLoadedAttachmentScope(null);
    setAttachmentLoadError(false);
    setAttachmentCleanupError(false);
    const remembered = memoryDraftsOf(`${userId}:${draftScope.type}:${draftScope.id}`);
    for (const item of remembered) {
      memoryOnly.current.add(item.key);
      if (item.blob) localFiles.current.set(item.key, item.blob);
    }
    void readStagedAttachments(userId, { type: draftScope.type, id: draftScope.id })
      .then((restored) => {
        if (!active) return;
        const stored = new Set(restored.map((item) => item.key));
        setFiles([...restored, ...remembered.filter((item) => !stored.has(item.key))]);
        setLoadedAttachmentScope(attachmentScopeKey);
      })
      .catch(() => {
        if (!active) return;
        if (remembered.length) {
          setFiles(remembered);
          setLoadedAttachmentScope(attachmentScopeKey);
          return;
        }
        setAttachmentLoadError(true);
        notifyRef.current('Could not restore staged attachments on this device. Retry before sending.');
      });
    return () => {
      active = false;
    };
  }, [userId, draftScope.type, draftScope.id, attachmentScopeKey, attachmentRetry]);
  useLayoutEffect(() => {
    const position = pendingSelection.current;
    if (position === null) return;
    pendingSelection.current = null;
    textarea.current?.focus();
    textarea.current?.setSelectionRange(position, position);
  }, [body]);
  useEffect(() => {
    const editingId = editing?.id ?? null;
    if (previousEditingId.current === editingId) return;
    previousEditingId.current = editingId;
    if (editing) {
      const editingRefs =
        editing.mentions?.map(({ kind, id, start, end }) => ({ kind, id, start, end })) ?? [];
      // 0.59 (#4): your emoji show as :name: while you edit.
      const shown = collapseCustomEmoji(editing.body, editingRefs);
      latestBody.current = shown.body;
      latestRefs.current = shown.refs;
      setEditBody(shown.body);
      setEditRefs(shown.refs);
      setCaret(shown.body.length);
    } else {
      latestBody.current = draft;
      latestRefs.current = draftRefs;
      setCaret(draft.length);
    }
    if (editing) textarea.current?.focus();
  }, [editing, draft, draftRefs]);
  useEffect(() => {
    if (replyTo) textarea.current?.focus();
  }, [replyTo]);
  const tokenMatch = body.slice(0, caret).match(/(?:^|\s)([@#])([\w-]{0,32})$/);
  const tokenStart = tokenMatch ? caret - tokenMatch[2].length - 1 : -1;
  const emojiMatch = body.slice(0, caret).match(/(?:^|[\s([{]):([a-z0-9_+-]{0,80})$/i);
  const emojiStart = emojiMatch ? caret - emojiMatch[1].length - 1 : -1;
  // 0.59 bugs (#12): your own emoji come first (they didn't show at all while typing :name).
  const emojiOptions: (EmojiOption & { custom?: CustomEmoji })[] = emojiMatch
    ? [
        ...customEmojiMatches(myEmoji, emojiMatch[1]),
        ...searchEmoji(emojiMatch[1], 8, emojiCatalog.catalog),
      ].slice(0, 8)
    : [];
  const mentionOptions = tokenMatch
    ? tokenMatch[1] === '@'
      ? [
          ...(canMentionEveryone && 'everyone'.startsWith(tokenMatch[2].toLowerCase())
            ? [{ kind: 'everyone' as const, id: 'everyone', text: '@everyone', label: 'Everyone here' }]
            : []),
          // 0.81: @here is plain text the host recognises, like @everyone.
          ...(canMentionEveryone && roleMentions && 'here'.startsWith(tokenMatch[2].toLowerCase())
            ? [{ kind: 'everyone' as const, id: 'here', text: '@here', label: 'Everyone online' }]
            : []),
          ...mentionableRoles
            .filter((role) => role.name.toLowerCase().includes(tokenMatch[2].toLowerCase()))
            .slice(0, 4)
            .map((role) => ({
              kind: 'role' as const,
              id: role.id,
              text: `@${role.name}`,
              label: role.name,
              role,
            })),
          ...users
            .filter((user) =>
              `${user.username} ${user.displayName}`.toLowerCase().includes(tokenMatch[2].toLowerCase()),
            )
            .slice(0, 6)
            .map((user) => ({
              kind: 'user' as const,
              id: user.id,
              text: `@${user.username}`,
              label: user.displayName,
              user,
            })),
        ]
      : selection.type === 'channel'
        ? channels
            .filter((channel) => channel.name.toLowerCase().includes(tokenMatch[2].toLowerCase()))
            .slice(0, 6)
            .map((channel) => ({
              kind: 'channel' as const,
              id: channel.id,
              text: `#${channel.name}`,
              label: channel.name,
              channel,
            }))
        : []
    : [];
  const slashMatch = caret === body.length ? body.match(/^\/([a-z]*)$/i) : null;
  const typedCommand = !editing ? /^\/([a-z]+)(?:\s|$)/i.exec(body)?.[1]?.toLowerCase() : undefined;
  const activeCommand =
    typedCommand && !slashMatch
      ? COMPOSER_COMMANDS.find((command) => command.name === typedCommand)
      : undefined;
  const commandOptions = COMPOSER_COMMANDS.filter((command) =>
    slashMatch && !helpOpen ? command.name.startsWith(slashMatch[1].toLowerCase()) : true,
  );
  const showMentions = !!tokenMatch && !suggestionsDismissed && mentionOptions.length > 0;
  const showEmoji = !!emojiMatch && !suggestionsDismissed && emojiOptions.length > 0;
  const showCommands = !showMentions && !showEmoji && !suggestionsDismissed && (commandsOpen || !!slashMatch);
  const optionCount = showMentions
    ? mentionOptions.length
    : showEmoji
      ? emojiOptions.length
      : showCommands
        ? commandOptions.length
        : 0;
  const menuOpen = showMentions || showEmoji || showCommands;

  function chooseMention(option: {
    kind: 'user' | 'channel' | 'role' | 'everyone';
    id: string;
    text: string;
  }) {
    if (submitInFlight.current) return;
    const nextCaret = tokenStart + option.text.length + 1;
    pendingSelection.current = nextCaret;
    const nextBody = body.slice(0, tokenStart) + option.text + ' ' + body.slice(caret);
    const retained = rebaseMentionRefs(body, nextBody, refs);
    // @everyone is plain text the host recognises; people and channels are references.
    setBody(
      nextBody,
      option.kind === 'everyone'
        ? retained
        : [
            ...retained,
            { kind: option.kind, id: option.id, start: tokenStart, end: tokenStart + option.text.length },
          ],
    );
    setCaret(nextCaret);
    setSuggestionsDismissed(true);
  }

  function chooseEmoji(option: EmojiOption & { custom?: CustomEmoji }) {
    if (submitInFlight.current) return;
    const suffix = body.slice(caret);
    // Your own emoji go in as :name: (they become the picture when sent).
    const insertion = `${option.custom ? `:${option.custom.name}:` : option.symbol}${suffix.startsWith(' ') || /^[.,!?;:)\]}]/.test(suffix) ? '' : ' '}`;
    const nextCaret = emojiStart + insertion.length;
    pendingSelection.current = nextCaret;
    setBody(body.slice(0, emojiStart) + insertion + suffix);
    setCaret(nextCaret);
    setSuggestionsDismissed(true);
  }

  // 0.50: files dropped anywhere on the chat arrive here.
  const uploadRef = useRef(upload);
  uploadRef.current = upload;
  useEffect(() => {
    const dropped = (event: Event) => {
      const files = (event as CustomEvent<File[]>).detail;
      if (files?.length) void uploadRef.current(files);
    };
    window.addEventListener('nexus:drop-files', dropped);
    return () => window.removeEventListener('nexus:drop-files', dropped);
  }, []);
  // 0.67.4: files pasted or dropped while another upload or a send is still running wait here (they used to be
  // dropped without a word, so a second screenshot "sometimes" didn't paste). They only go to the chat they came from.
  const waitingFiles = useRef<{ scope: string; files: File[] }>({ scope: '', files: [] });
  useEffect(() => {
    const waiting = waitingFiles.current;
    if (uploading || sending || !waiting.files.length) return;
    waitingFiles.current = { scope: '', files: [] };
    if (waiting.scope === attachmentScopeKey) void uploadRef.current(waiting.files);
  }, [uploading, sending, attachmentScopeKey]);
  // 0.50: /help opens a window with every command and the formatting you can use.
  function showHelp() {
    setBody('', []);
    setCaret(0);
    setCommandsOpen(false);
    setHelpOpen(false);
    void confirmAction({
      title: 'Commands and formatting',
      body: (
        <div className="help-dialog">
          <ul>
            {COMPOSER_COMMANDS.filter((command) => command.name !== 'help').map((command) => (
              <li key={command.name}>
                <code>{command.usage}</code>
                <span>{command.description}</span>
              </li>
            ))}
          </ul>
          <p>
            <code>**bold**</code> <code>*italic*</code> <code>++underline++</code> <code>~~strike~~</code>{' '}
            <code>`code`</code> <code>||spoiler||</code> <code>&gt; quote</code>
          </p>
          <p>Shift+Enter starts a new line; after “1. …” or “- …” it continues the list for you.</p>
        </div>
      ),
      confirmLabel: 'Got it',
      notice: true,
    }).then(() => textarea.current?.focus());
  }
  function chooseCommand(name: (typeof COMPOSER_COMMANDS)[number]['name']) {
    if (submitInFlight.current) return;
    if (name === 'help') {
      showHelp();
      return;
    }
    const current = slashMatch ? '' : body.trim();
    const next = `/${name} ${current}`;
    pendingSelection.current = next.length;
    setBody(next);
    setCaret(next.length);
    setHelpOpen(false);
    setCommandsOpen(false);
    setSuggestionsDismissed(true);
  }
  async function upload(list: FileList | File[]) {
    if (!list.length) return;
    if (uploadInFlight.current || submitInFlight.current) {
      if (waitingFiles.current.scope !== attachmentScopeKey)
        waitingFiles.current = { scope: attachmentScopeKey, files: [] };
      waitingFiles.current.files.push(...Array.from(list));
      return;
    }
    if (editing) {
      notify('Attachments cannot be added while editing a message.');
      return;
    }
    if (!attachmentsReady || attachmentCleanupError) {
      notify('Staged attachments are not ready. Retry loading them before adding files.');
      return;
    }
    uploadInFlight.current = true;
    setUploading(true);
    try {
      let count = files.length;
      let order = Math.max(Date.now(), ...files.map((item) => item.order + 1));
      let hostUnavailable = false;
      for (const file of Array.from(list)) {
        if (count >= MAX_STAGED_ATTACHMENTS) {
          notify('A message can have at most 10 attachments.');
          break;
        }
        if (file.size > MAX_STAGED_ATTACHMENT_BYTES) {
          notify(`${file.name} is larger than the ${MAX_ATTACHMENT_SIZE_LABEL} upload limit.`);
          continue;
        }
        const key = crypto.randomUUID();
        const staged: StagedDraftAttachment = {
          key,
          name: file.name,
          mime: file.type || 'application/octet-stream',
          order: order++,
          blob: file,
        };
        try {
          await persistStaged(staged);
        } catch (error) {
          notify(error instanceof Error ? error.message : 'Could not save this attachment on this device.');
          continue;
        }
        count++;
        localFiles.current.set(key, file);
        setFiles((previous) => [...previous, staged]);
        if (hostUnavailable) continue;
        const controller = new AbortController();
        uploadControllers.current.set(key, controller);
        setUploadProgress((current) => ({ ...current, [key]: 0 }));
        try {
          // 0.68.1: sealed here first in an encrypted chat.
          const result = await uploadAttachment(selection.type, file, file.name, {
            signal: controller.signal,
            onProgress: (fraction) => setUploadProgress((current) => ({ ...current, [key]: fraction })),
          });
          const uploaded = { ...staged, id: result.id, blob: undefined };
          try {
            await persistStaged(uploaded);
            setFiles((previous) => previous.map((item) => (item.key === key ? uploaded : item)));
          } catch {
            notify(
              `${file.name} uploaded, but its staged state could not be updated. The local copy is still saved.`,
            );
          }
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            await unpersistStaged(key).catch(() => {});
            setFiles((previous) => previous.filter((item) => item.key !== key));
            count--;
            notify(`${file.name} cancelled`);
          } else if (error instanceof ApiError && error.status === 0) {
            hostUnavailable = true;
            notify('File saved locally. It will upload when the host reconnects.');
          } else {
            try {
              await unpersistStaged(key);
              setFiles((previous) => previous.filter((item) => item.key !== key));
              count--;
              notify(error instanceof Error ? error.message : 'Upload failed');
            } catch {
              notify(
                `${file.name} could not upload or be removed from the staged files. Remove it to retry.`,
              );
            }
          }
        } finally {
          uploadControllers.current.delete(key);
          setUploadProgress((current) => {
            const next = { ...current };
            delete next[key];
            return next;
          });
        }
      }
    } finally {
      uploadInFlight.current = false;
      setUploading(false);
    }
  }
  async function removeStagedAttachment(key: string) {
    if (!attachmentsReady || uploadInFlight.current || submitInFlight.current) return;
    uploadInFlight.current = true;
    setUploading(true);
    try {
      await unpersistStaged(key);
      setFiles((previous) => previous.filter((item) => item.key !== key));
      if (attachmentCleanupError && files.length === 1) setAttachmentCleanupError(false);
    } catch {
      notify('Could not remove this staged attachment from this device. Try again.');
    } finally {
      uploadInFlight.current = false;
      setUploading(false);
    }
  }
  async function stageSavedMedia(item: SavedMedia) {
    if (!attachmentsReady || attachmentCleanupError || uploadInFlight.current || submitInFlight.current)
      return;
    if (files.length >= MAX_STAGED_ATTACHMENTS) {
      notify('A message can have at most 10 attachments.');
      return;
    }
    uploadInFlight.current = true;
    setUploading(true);
    focusAfterMediaClose.current = true;
    setMediaOpen(false);
    const staged: StagedDraftAttachment = {
      key: crypto.randomUUID(),
      mediaId: item.id,
      kind: item.kind,
      name: item.name,
      mime: item.mime,
      order: Math.max(Date.now(), ...files.map((file) => file.order + 1)),
    };
    try {
      await persistStaged(staged);
      setFiles((previous) => [...previous, staged]);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save this attachment on this device.');
    } finally {
      uploadInFlight.current = false;
      setUploading(false);
    }
  }
  async function retryStagedCleanup() {
    if (!attachmentsReady || uploadInFlight.current || submitInFlight.current) return;
    uploadInFlight.current = true;
    setUploading(true);
    try {
      for (const file of files) await unpersistStaged(file.key);
      setFiles([]);
      setAttachmentCleanupError(false);
    } catch {
      notify('Staged attachments still could not be cleared. Try again.');
    } finally {
      uploadInFlight.current = false;
      setUploading(false);
    }
  }
  async function discardUnreadableAttachments() {
    if (!attachmentLoadError || uploadInFlight.current || submitInFlight.current) return;
    uploadInFlight.current = true;
    setUploading(true);
    try {
      await clearStagedAttachments(userId, draftScope);
      setFiles([]);
      setAttachmentLoadError(false);
      setLoadedAttachmentScope(attachmentScopeKey);
    } catch {
      notify('Could not discard staged attachments from this device. Try again.');
    } finally {
      uploadInFlight.current = false;
      setUploading(false);
    }
  }
  async function submit() {
    // A staged attachment enables Send before a newly typed body has committed to React state.
    // Use the visible field value so a fast click cannot turn that text into a file-only message.
    const enteredBody = textarea.current?.value ?? latestBody.current;
    if (editing && !enteredBody.trim() && !submitInFlight.current) {
      onDeleteEdited?.(editing);
      return;
    }
    if (
      submitInFlight.current ||
      uploadInFlight.current ||
      !attachmentsReady ||
      attachmentCleanupError ||
      (!enteredBody.trim() && !files.length)
    )
      return;
    if (enteredBody.length > MAX_MESSAGE_LENGTH) {
      notify(
        `Your message is too long (${enteredBody.length.toLocaleString()}/${MAX_MESSAGE_LENGTH.toLocaleString()} characters). Shorten it to send.`,
      );
      return;
    }
    const command = runComposerCommand(enteredBody, latestRefs.current, !!editing);
    if (command.help) {
      showHelp();
      return;
    }
    // 0.76 (Day 2 item 10): checked here, before the message is encrypted; the text stays in the box.
    const filtered = filterRefusal(command.body, filter, window.location.origin);
    if (filtered) return notify(filtered);
    // 0.53 (#37): /schedule — the text goes to the schedule window; the box is cleared once it's scheduled.
    if ('schedule' in command && command.schedule) {
      if (!onSchedule) return notify('Messages can be scheduled in chats and channels, not in threads.');
      if (files.length) return notify("A scheduled message can't have files yet. Remove them first.");
      const before = { body: enteredBody, refs: latestRefs.current };
      onSchedule(
        command.body,
        () => {
          setBody('', []);
          setCaret(0);
        },
        () => {
          if (latestBody.current) return;
          setBody(before.body, before.refs);
          setCaret(before.body.length);
        },
      );
      return;
    }
    // 0.59 (#22): reminders and countdowns open their own things; dice need a 0.59 host.
    if ('remind' in command && command.remind) {
      if (!onRemind)
        return notify('Reminders can be set in chats and channels (not in threads) on 0.59 servers.');
      const typed = { body: enteredBody, refs: latestRefs.current };
      const from = (textarea.current?.closest('.composer-box') ?? textarea.current)?.getBoundingClientRect();
      const reminderText = command.remind.text;
      setBody('', []);
      setCaret(0);
      void onRemind(command.remind.text, command.remind.dueAt).then((ok) => {
        // 0.60 bugs (#2): the new reminder flies up to Saved, where reminders are listed.
        if (ok && from) flyReminder(from, reminderText);
        if (ok || latestBody.current) return;
        setBody(typed.body, typed.refs);
        setCaret(typed.body.length);
      });
      return;
    }
    if ('countdown' in command && command.countdown) {
      if (!onCountdown)
        return notify(
          'You can’t add a countdown here (in server channels only owners and admins can; 0.59 servers).',
        );
      setBody('', []);
      setCaret(0);
      onCountdown(command.body);
      return;
    }
    if ('dice' in command && command.dice && !hostFeatures.includes('dice'))
      return notify('Dice and coins need the 0.59 server update.');
    if (command.error) {
      notify(command.error);
      return;
    }
    // 0.59 (#4): :name: becomes your emoji's picture for everyone.
    const expanded = expandCustomEmoji(command.body, command.mentions, myEmoji);
    if (expanded.body.length > MAX_MESSAGE_LENGTH)
      return notify('With your emoji this message is too long. Shorten it to send.');
    const sendArgs = [
      expanded.body,
      expanded.refs,
      files.flatMap((file) => (file.id ? [file.id] : [])),
      files.flatMap((file) => (file.blob ? [{ name: file.name, mime: file.mime, blob: file.blob }] : [])),
      files.flatMap((file) =>
        file.mediaId && file.kind ? [{ id: file.mediaId, name: file.name, kind: file.kind }] : [],
      ),
      !replyTo || replyPing,
    ] as const;
    typingSignal.stop();
    if (!editing) {
      const at = Date.now();
      if (cooldownUntil > at) return;
      if (slowMode && slowUntil > at) {
        notify(`Slow mode — you can send again in ${waitLabel(slowUntil - at)}.`);
        return;
      }
      sentTimes.current = sentTimes.current.filter((time) => at - time < 5000);
      if (sentTimes.current.length >= 6) {
        sentTimes.current = [];
        setCooldownUntil(at + 5000);
        return;
      }
      sentTimes.current.push(at);
      if (slowMode) {
        slowModeUntil.set(slowKey, at + slowMode * 1000);
        setSlowUntil(at + slowMode * 1000);
      }
      // The box clears at once so fast typing never stalls or loses letters. Messages are saved
      // one after another, in order, and show greyed out until the server has them.
      const sentFiles = files;
      const sentRefs = latestRefs.current;
      setBody('', []);
      // 0.80.1: the field empties now, not at the next render, so a second Enter in the same moment (it reads the
      // field) finds nothing to send instead of sending the message twice.
      if (textarea.current) textarea.current.value = '';
      setCaret(0);
      setFiles([]);
      setHelpOpen(false);
      setCommandsOpen(false);
      const send = onSend;
      sendChain.current = sendChain.current.then(async () => {
        try {
          await send(...sendArgs);
        } catch (error) {
          // Not sent (a forum post without a title, say): it doesn't count for slow mode or the spam limit.
          sentTimes.current = sentTimes.current.filter((time) => time !== at);
          if (slowMode && slowModeUntil.get(slowKey) === at + slowMode * 1000) {
            slowModeUntil.delete(slowKey);
            setSlowUntil(0);
          }
          // Put it back unless something new was typed in the meantime.
          if (!(textarea.current?.value ?? latestBody.current).trim()) {
            setBody(enteredBody, sentRefs);
            setCaret(enteredBody.length);
          }
          setFiles((current) => (current.length ? current : sentFiles));
          notify(error instanceof Error ? error.message : 'Could not save this message');
          return;
        }
        try {
          for (const file of sentFiles) await unpersistStaged(file.key);
        } catch {
          setAttachmentCleanupError(true);
          notify(
            'Message queued, but staged attachments could not be cleared. Retry clearing them before sending again.',
          );
        }
      });
      requestAnimationFrame(() => textarea.current?.focus());
      return;
    }
    submitInFlight.current = true;
    setSending(true);
    try {
      await onSend(...sendArgs);
      setEditBody('');
      setEditRefs([]);
      setCaret(draft.length);
      setHelpOpen(false);
      setCommandsOpen(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save this message');
    } finally {
      submitInFlight.current = false;
      setSending(false);
      requestAnimationFrame(() => textarea.current?.focus());
    }
  }
  function format(style: ComposerFormat) {
    if (submitInFlight.current) return;
    const field = textarea.current;
    if (!field) return;
    const result = formatComposerSelection(
      field.value,
      latestRefs.current,
      field.selectionStart,
      field.selectionEnd,
      style,
    );
    setBody(result.body, result.mentions);
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(result.start, result.end);
      setCaret(result.end);
    });
  }
  // 0.50: a new line after "1. something" starts "2. " (and "- " after a bullet). Pressing it on an
  // empty item ends the list. The number is ordinary text, so you can delete it.
  function continueList(field: HTMLTextAreaElement) {
    if (field.selectionStart !== field.selectionEnd) return false;
    const result = continueListText(field.value, field.selectionStart);
    if (!result) return false;
    setBody(result.body);
    pendingSelection.current = result.caret;
    setCaret(result.caret);
    return true;
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (submitInFlight.current) {
      event.preventDefault();
      return;
    }
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === 'Escape' && editing) {
      event.preventDefault();
      onCancel();
      setEmojiOpen(false);
      setSuggestionsDismissed(true);
      setCommandsOpen(false);
      setHelpOpen(false);
      return;
    }
    if (menuOpen && optionCount && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setActiveSuggestion((index) =>
        event.key === 'ArrowDown' ? (index + 1) % optionCount : (index - 1 + optionCount) % optionCount,
      );
      return;
    }
    if (menuOpen && optionCount && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault();
      if (showMentions) chooseMention(mentionOptions[activeSuggestion % optionCount]);
      else if (showEmoji) chooseEmoji(emojiOptions[activeSuggestion % optionCount]);
      else chooseCommand(commandOptions[activeSuggestion % optionCount].name);
      return;
    }
    if (event.key === 'Escape' && menuOpen) {
      event.preventDefault();
      setSuggestionsDismissed(true);
      setCommandsOpen(false);
      setHelpOpen(false);
      return;
    }
    if (event.key === 'Enter' && event.shiftKey && continueList(event.currentTarget)) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (replyTo || editing) onCancel();
      else if (emojiOpen) setEmojiOpen(false);
      else onJumpToPresent?.();
      return;
    }
    if (
      event.key === 'ArrowUp' &&
      !body &&
      !editing &&
      !replyTo &&
      !files.length &&
      !uploading &&
      !menuOpen &&
      !emojiOpen &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      onEditLast();
    }
  }
  const pickFiles = (accept: string) => {
    const input = fileInput.current;
    if (!input) return;
    input.accept = accept;
    input.click();
  };
  return (
    <div className="composer-shell" aria-busy={sending}>
      {slowMode > 0 && <SlowModeNote seconds={slowMode} until={slowUntil} />}
      <AnimatePresence>
        {coolingDown && (
          <motion.div
            className="cooldown-chip"
            role="status"
            initial={{ opacity: 0, y: 8, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
          >
            <Snowflake size={14} aria-hidden="true" /> Whoa, slow down! Cooling off for{' '}
            {Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 1000))} s
          </motion.div>
        )}
      </AnimatePresence>
      {(replyTo || editing) && (
        <div className="composer-context">
          {editing ? (
            <>
              <Pencil size={14} /> Editing your message
            </>
          ) : (
            <>
              <Reply size={14} /> Replying to <strong>{replyTo ? authorName(replyTo) : null}</strong>
              {/* 0.81: like Discord — Off, and the author isn't pinged by the reply (a bot's post never pings). */}
              {hostFeatures.includes('quiet-replies') && replyTo?.author.id !== userId && !replyTo?.bot && (
                <Button
                  type="button"
                  className="reply-ping-toggle"
                  aria-pressed={replyPing}
                  title={replyPing ? 'They are pinged by your reply' : 'They are not pinged by your reply'}
                  onClick={() => setReplyPing((on) => !on)}
                >
                  @ {replyPing ? 'On' : 'Off'}
                </Button>
              )}
            </>
          )}
          <Button
            onClick={onCancel}
            disabled={sending}
            aria-label={editing ? 'Cancel editing' : 'Cancel reply'}
            title={editing ? 'Cancel editing' : 'Cancel reply'}
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </div>
      )}
      {editing && !!files.length && (
        <p className="composer-staged-notice">Attachments stay staged for your next message.</p>
      )}
      {attachmentLoadError && (
        <p className="composer-staged-notice" role="alert">
          Could not restore staged attachments. Retry, or discard those files to send in this conversation.{' '}
          <Button disabled={uploading} onClick={() => setAttachmentRetry((attempt) => attempt + 1)}>
            Retry loading
          </Button>{' '}
          <Button disabled={uploading} onClick={() => void discardUnreadableAttachments()}>
            Discard staged files
          </Button>
        </p>
      )}
      {attachmentCleanupError && (
        <p className="composer-staged-notice" role="alert">
          Message queued, but staged attachments are still on this device.{' '}
          <Button disabled={uploading} onClick={() => void retryStagedCleanup()}>
            Retry clearing
          </Button>
        </p>
      )}
      {markup && previewOf(markup) && (
        <ImageMarkup
          src={previewOf(markup)!}
          name={markup.name}
          mime={markup.mime}
          onClose={() => setMarkup(null)}
          onSave={(edited) => {
            const old = markup;
            setMarkup(null);
            void removeStagedAttachment(old.key).then(() => upload([edited]));
          }}
        />
      )}
      {drawingOpen && (
        <ImageMarkup
          drawing
          name="drawing.png"
          mime="image/png"
          onClose={() => setDrawingOpen(false)}
          onSave={(drawn) => {
            setDrawingOpen(false);
            void upload([drawn]);
          }}
        />
      )}
      {!!files.length && (
        <div className="staged-files">
          {files.map((file) => (
            <span key={file.key} className={previewOf(file) ? 'staged-media' : undefined}>
              {previewOf(file) ? (
                <span className="staged-thumb">
                  {file.mime.startsWith('video/') ? (
                    <video src={previewOf(file) ?? undefined} muted playsInline preload="metadata" />
                  ) : (
                    <img
                      src={previewOf(file) ?? undefined}
                      alt=""
                      role="button"
                      tabIndex={0}
                      aria-label={`Preview ${file.name}`}
                      onClick={() => openLightbox(previewOf(file) ?? '', file.name, file.name)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        openLightbox(previewOf(file) ?? '', file.name, file.name);
                      }}
                    />
                  )}
                  {uploadProgress[file.key] !== undefined && (
                    <span className="staged-thumb-progress" aria-hidden="true">
                      <i
                        data-waiting={uploadProgress[file.key] === 0 || undefined}
                        style={{ width: `${Math.round(uploadProgress[file.key] * 100)}%` }}
                      />
                    </span>
                  )}
                </span>
              ) : file.mediaId ? (
                <Image size={14} />
              ) : (
                <Paperclip size={14} />
              )}
              <span className="staged-name">{file.name}</span>
              {file.kind && <small>{file.kind}</small>}
              {uploadProgress[file.key] !== undefined ? (
                <>
                  <span
                    className="upload-progress"
                    role="progressbar"
                    aria-label={`Uploading ${file.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(uploadProgress[file.key] * 100)}
                  >
                    <i
                      data-waiting={uploadProgress[file.key] === 0 || undefined}
                      style={{ width: `${Math.round(uploadProgress[file.key] * 100)}%` }}
                    />
                  </span>
                  <small>
                    {uploadProgress[file.key] === 0
                      ? 'Uploading…'
                      : `${Math.round(uploadProgress[file.key] * 100)}%`}
                  </small>
                  <Button
                    aria-label={`Cancel uploading ${file.name}`}
                    title="Cancel upload"
                    onClick={() => uploadControllers.current.get(file.key)?.abort()}
                  >
                    <X size={13} />
                  </Button>
                </>
              ) : (
                <>
                  {file.blob && <small>Waiting to upload</small>}
                  {/* 0.62 (#9): crop, draw on or blur a picture before it goes. */}
                  {previewOf(file) && ['image/png', 'image/jpeg', 'image/webp'].includes(file.mime) && (
                    <Button
                      disabled={sending || uploading || !attachmentsReady}
                      aria-label={`Edit ${file.name}`}
                      title="Crop, draw or blur"
                      onClick={() => setMarkup(file)}
                    >
                      <PenTool size={13} />
                    </Button>
                  )}
                  <Button
                    disabled={sending || uploading || !attachmentsReady}
                    aria-label={`Remove ${file.name}`}
                    onClick={() => void removeStagedAttachment(file.key)}
                  >
                    <X size={13} />
                  </Button>
                </>
              )}
            </span>
          ))}
        </div>
      )}
      {showMentions && (
        <div className="mention-menu" id={suggestionId} role="listbox" aria-label="Mention suggestions">
          {mentionOptions.map((option, index) => (
            <Button
              key={option.id}
              id={`${suggestionId}-${index}`}
              role="option"
              aria-selected={index === activeSuggestion}
              className={index === activeSuggestion ? 'active' : undefined}
              disabled={sending}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => chooseMention(option)}
            >
              {'user' in option && option.user ? (
                <Avatar user={option.user} size="small" />
              ) : option.kind === 'everyone' ? (
                <Users size={16} />
              ) : 'role' in option ? (
                <AtSign size={16} style={roleColorStyle(option.role.color)} />
              ) : (
                <Hash size={16} />
              )}
              {option.label}
              <small>{option.text}</small>
            </Button>
          ))}
        </div>
      )}
      {showEmoji && (
        <div
          className="emoji-suggestion-menu"
          id={suggestionId}
          role="listbox"
          aria-label="Emoji suggestions"
        >
          {emojiOptions.map((option, index) => (
            <Button
              key={option.custom ? `custom:${option.custom.id}` : option.name}
              id={`${suggestionId}-${index}`}
              role="option"
              aria-label={`:${option.name}:`}
              aria-selected={index === activeSuggestion}
              className={index === activeSuggestion ? 'active' : undefined}
              disabled={sending}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => chooseEmoji(option)}
            >
              <span className="emoji-glyph" aria-hidden="true">
                {option.custom ? (
                  <img className="custom-emoji" src={option.custom.url} alt="" draggable={false} />
                ) : (
                  option.symbol
                )}
              </span>
              <small>:{option.name}:</small>
            </Button>
          ))}
        </div>
      )}
      {/* 0.53 (#38): while you're writing a command, a card says what it does and how to use it. */}
      {activeCommand && !showCommands && !showMentions && !showEmoji && (
        <div className="command-card" role="note" aria-label={`/${activeCommand.name} command`}>
          <div className="command-card-head">
            <code className="command-card-name">/{activeCommand.name}</code>
            {activeCommand.argument && <span className="command-card-arg">{activeCommand.argument}</span>}
            <span className="command-card-what">{activeCommand.description}</span>
          </div>
          <p>{activeCommand.detail}</p>
          <p className="command-card-example">
            Example: <code>{activeCommand.example}</code>
          </p>
        </div>
      )}
      {showCommands && (
        <div className="command-menu" id={suggestionId} role="listbox" aria-label="Commands">
          <strong>{helpOpen ? 'Available commands' : 'Commands'}</strong>
          {commandOptions.length ? (
            commandOptions.map((command, index) => (
              <Button
                key={command.name}
                id={`${suggestionId}-${index}`}
                role="option"
                aria-selected={index === activeSuggestion}
                className={index === activeSuggestion ? 'active' : undefined}
                disabled={sending}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => chooseCommand(command.name)}
              >
                <code>{command.usage}</code>
                <small>{command.description}</small>
                {index === activeSuggestion && (
                  <small className="command-menu-detail">{command.detail}</small>
                )}
              </Button>
            ))
          ) : (
            <p>No matching commands</p>
          )}
        </div>
      )}
      <div className="composer-box">
        <input
          // pickFiles sets `accept` to what's being picked.
          ref={fileInput}
          type="file"
          multiple
          hidden
          disabled={sending || uploading || !attachmentsReady || attachmentCleanupError}
          onChange={(event) => {
            if (event.target.files) void upload(event.target.files);
            event.target.value = '';
          }}
        />
        <IconButton
          ref={plusButton}
          title="Add media or a poll"
          aria-haspopup="menu"
          className="composer-plus"
          disabled={sending || uploading || !attachmentsReady || attachmentCleanupError}
          onClick={() => {
            if (!plusButton.current) return;
            openMenuAt(plusButton.current, [
              // 0.70.3: photos and videos only, so a phone opens its gallery (Android's photo picker) to pick
              // several; Files is any file.
              {
                label: 'Media',
                icon: <ImagePlus size={16} />,
                hint: 'Photos and videos',
                onSelect: () => pickFiles('image/*,video/*'),
              },
              {
                label: 'Files',
                icon: <Paperclip size={16} />,
                hint: 'Any file',
                onSelect: () => pickFiles(''),
              },
              !editing && {
                label: 'Draw something',
                icon: <Brush size={16} />,
                hint: 'Sent as a picture',
                onSelect: () => setDrawingOpen(true),
              },
              !editing && {
                label: 'Create a poll',
                icon: <BarChart3 size={16} />,
                onSelect: () => setPollOpen(true),
              },
              !editing &&
                !!onPlayGame && {
                  label: 'Play a game',
                  icon: <Gamepad2 size={16} />,
                  hint: '3 games',
                  onSelect: onPlayGame,
                },
              !editing &&
                !!onCountdown && {
                  label: 'Add a countdown',
                  icon: <Hourglass size={16} />,
                  hint: 'Exams, events…',
                  onSelect: () => onCountdown(''),
                },
            ]);
          }}
        >
          <Plus size={21} />
        </IconButton>
        <Textarea
          ref={textarea}
          rows={1}
          // 0.70: a phone keyboard's Enter key says what it does here.
          enterKeyHint="send"
          value={body}
          readOnly={sending}
          aria-label={placeholder ?? `Message ${selection.type === 'channel' ? '#channel' : 'conversation'}`}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-controls={menuOpen ? suggestionId : undefined}
          aria-activedescendant={
            menuOpen && optionCount ? `${suggestionId}-${activeSuggestion % optionCount}` : undefined
          }
          placeholder={placeholder ?? `Message ${selection.type === 'channel' ? '#channel' : 'conversation'}`}
          onChange={(event) => {
            if (submitInFlight.current) return;
            if (!editing) typingSignal.input(!!event.target.value.trim());
            setBody(event.target.value);
            setCaret(event.target.selectionStart);
            setActiveSuggestion(0);
            setSuggestionsDismissed(false);
            setCommandsOpen(false);
            setHelpOpen(false);
          }}
          onClick={(event) => setCaret(event.currentTarget.selectionStart)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            setCaret(event.currentTarget.selectionStart);
          }}
          onKeyUp={(event) => {
            if (event.key !== 'Enter' && event.key !== 'Tab') setCaret(event.currentTarget.selectionStart);
          }}
          onKeyDown={keyDown}
          onPaste={(event) => {
            const images = [...event.clipboardData.files];
            if (images.length) void upload(images);
          }}
        />
        <span ref={emojiAnchor}>
          <IconButton title="Emoji" disabled={sending} onClick={() => setEmojiOpen(!emojiOpen)}>
            <Smile size={20} />
          </IconButton>
        </span>
        <IconButton
          title="Saved GIFs and stickers"
          disabled={sending || uploading || !!editing || !attachmentsReady || attachmentCleanupError}
          onClick={() => setMediaOpen(true)}
        >
          <Image size={20} />
        </IconButton>
        {/* 0.59 (#3): a voice message instead, while the box is empty. */}
        {!editing && !body.trim() && !files.length && (
          <VoiceRecorder
            userId={userId}
            disabled={sending || uploading || !attachmentsReady || attachmentCleanupError}
            notify={notify}
            onSend={(file) =>
              void onSend('', [], [], [file], []).catch((error) =>
                notify(error instanceof Error ? error.message : 'Could not send the voice message'),
              )
            }
          />
        )}
        <Button
          className="send-button"
          title="Send message"
          disabled={
            sending ||
            uploading ||
            !attachmentsReady ||
            attachmentCleanupError ||
            (!body.trim() && !files.length)
          }
          onClick={() => void submit()}
        >
          <Send size={17} />
        </Button>
      </div>
      <span className="visually-hidden" role="status">
        {menuOpen && optionCount
          ? `${optionCount} suggestions. Use the arrow keys to choose and Enter or Tab to insert.`
          : ''}
      </span>
      <div className="composer-toolbar">
        <Button
          className="command-trigger"
          type="button"
          aria-label="Commands"
          title="Browse commands"
          disabled={sending}
          onClick={() => {
            setCommandsOpen(!commandsOpen);
            setHelpOpen(false);
            setSuggestionsDismissed(false);
            setActiveSuggestion(0);
            textarea.current?.focus();
          }}
        >
          /
        </Button>
        {(
          [
            ['bold', 'Bold', 'B'],
            ['italic', 'Italic', 'I'],
            ['underline', 'Underline', 'U'],
            ['strike', 'Strikethrough', 'S'],
            ['inlineCode', 'Inline code', '<>'],
            ['code', 'Code block', '{ }'],
            ['quote', 'Block quote', '❯'],
            ['list', 'Bullet list', '•'],
            ['numbered', 'Numbered list', '1.'],
            ['spoiler', 'Spoiler', '||'],
          ] as const
        ).map(([style, label, glyph]) => (
          <Button
            key={style}
            disabled={sending}
            aria-label={label}
            title={label}
            onClick={() => format(style)}
          >
            {glyph}
          </Button>
        ))}
        <span>Enter to send · Shift+Enter for a new line</span>
        {MAX_MESSAGE_LENGTH - body.length <= 100 && (
          <span
            className={`char-counter${body.length > MAX_MESSAGE_LENGTH ? ' over' : ''}`}
            role="status"
            aria-label={`${MAX_MESSAGE_LENGTH - body.length} characters left`}
          >
            {MAX_MESSAGE_LENGTH - body.length}
          </span>
        )}
        {uploading && <span>Uploading…</span>}
        {sending && <span role="status">Saving…</span>}
      </div>
      {emojiOpen && (
        <div className="emoji-popover">
          <EmojiPicker
            disabled={sending}
            anchor={emojiAnchor}
            custom={{ emoji: myEmoji, value: (emoji) => `:${emoji.name}:` }}
            onClose={() => setEmojiOpen(false)}
            onPick={(symbol) => {
              if (submitInFlight.current) return;
              const text = latestBody.current;
              const start = textarea.current?.selectionStart ?? text.length;
              const end = textarea.current?.selectionEnd ?? start;
              pendingSelection.current = start + symbol.length;
              setBody(text.slice(0, start) + symbol + text.slice(end));
              setCaret(start + symbol.length);
              textarea.current?.focus();
            }}
          />
        </div>
      )}
      <PollDialog
        open={pollOpen}
        onOpenChange={(open) => {
          setPollOpen(open);
          if (!open) requestAnimationFrame(() => textarea.current?.focus());
        }}
        onCreate={async (pollBody) => {
          if (pollBody.length > MAX_MESSAGE_LENGTH)
            throw new Error('This poll is too long. Shorten the choices.');
          const filtered = filterRefusal(pollBody, filter, window.location.origin);
          if (filtered) throw new Error(filtered);
          await onSend(pollBody, [], [], [], []);
        }}
      />
      <SavedMediaPicker
        open={mediaOpen}
        onOpenChange={setMediaOpen}
        userId={userId}
        notify={notify}
        onCloseAutoFocus={(event) => {
          if (!focusAfterMediaClose.current) return;
          focusAfterMediaClose.current = false;
          event.preventDefault();
          textarea.current?.focus();
        }}
        onSelect={(item) => void stageSavedMedia(item)}
        onSendGif={(url) =>
          void onSend(url, [], [], [], []).catch((error) =>
            notify(error instanceof Error ? error.message : 'Could not send the GIF'),
          )
        }
        stickerServer={stickerServer}
        onSendSticker={(token) =>
          void onSend(token, [], [], [], []).catch((error) =>
            notify(error instanceof Error ? error.message : 'Could not send the sticker'),
          )
        }
      />
    </div>
  );
}
