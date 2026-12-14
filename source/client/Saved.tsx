// 0.59 (#5, #20, #22): your private bookmarks, your read-later list and your reminders, in one window.
import { useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { AlarmClock, Bookmark, BookmarkCheck, Check, Clock3, Trash2, X } from 'lucide-react';
import type { Message, Reminder, SavedItem, User } from '../shared/types';
import { api, put, remove } from './api';
import { AuthorAvatar } from './bots';
import { spoilerSafePreview } from './SafeMarkdown';
import { arrowFocus } from './ui/arrowFocus';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';
import { Modal } from './ui/Modal';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const when = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

export const savedQueryKey = ['saved'] as const;
export function useSaved(enabled = true) {
  return useQuery({
    queryKey: savedQueryKey,
    queryFn: () => api<SavedItem[]>('/saved'),
    enabled,
    staleTime: 60_000,
  });
}
export function isSaved(queryClient: QueryClient, messageId: string, list: SavedItem['list']) {
  return !!queryClient
    .getQueryData<SavedItem[]>(savedQueryKey)
    ?.some((item) => item.message.id === messageId && item.list === list);
}
/** Bookmark / read later — shows at once, and goes back if the host says no. */
export async function toggleSaved(
  queryClient: QueryClient,
  message: Message,
  list: SavedItem['list'],
  where = '',
) {
  const saved = !isSaved(queryClient, message.id, list);
  const before = queryClient.getQueryData<SavedItem[]>(savedQueryKey);
  queryClient.setQueryData<SavedItem[]>(savedQueryKey, (items = []) =>
    saved
      ? [{ list, savedAt: Date.now(), message, where }, ...items]
      : items.filter((item) => !(item.message.id === message.id && item.list === list)),
  );
  notify(
    list === 'bookmark'
      ? saved
        ? 'Bookmarked — only you can see it'
        : 'Bookmark removed'
      : saved
        ? 'Added to Read later'
        : 'Removed from Read later',
  );
  try {
    await put(`/saved/${message.id}`, { list, saved });
  } catch (error) {
    queryClient.setQueryData(savedQueryKey, before);
    notify(error instanceof Error ? error.message : 'Could not save that');
  }
  void queryClient.invalidateQueries({ queryKey: savedQueryKey });
}

type Tab = 'bookmark' | 'later' | 'reminders';

export function SavedDialog({
  open,
  onOpenChange,
  users,
  onJump,
  reminders: remindersSupported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  users: User[];
  onJump: (message: Message) => void;
  reminders: boolean;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('bookmark');
  const saved = useSaved(open);
  const reminders = useQuery({
    queryKey: ['reminders'],
    queryFn: () => api<Reminder[]>('/reminders'),
    enabled: open && remindersSupported,
  });
  const items = (saved.data ?? []).filter((item) => item.list === tab);
  const count = (list: SavedItem['list']) => (saved.data ?? []).filter((item) => item.list === list).length;
  async function cancelReminder(id: string) {
    try {
      await remove(`/reminders/${id}`);
      void queryClient.invalidateQueries({ queryKey: ['reminders'] });
      notify('Reminder cancelled');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not cancel it');
    }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Saved" className="saved-dialog">
      <div className="modal-form">
        <div className="saved-tabs" role="tablist" aria-label="Saved lists" onKeyDown={arrowFocus}>
          {(
            [
              ['bookmark', Bookmark, 'Bookmarks', count('bookmark')],
              ['later', Clock3, 'Read later', count('later')],
              ...(remindersSupported
                ? ([['reminders', AlarmClock, 'Reminders', reminders.data?.length ?? 0]] as const)
                : []),
            ] as const
          ).map(([value, Icon, label, number]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={tab === value}
              className={tab === value ? 'active' : ''}
              onClick={() => setTab(value)}
            >
              <Icon size={15} aria-hidden="true" /> {label}
              {number > 0 && <span className="saved-count">{number}</span>}
            </button>
          ))}
        </div>
        <div className="saved-list">
          {tab === 'reminders' ? (
            <>
              {reminders.isPending && <p className="forum-empty">Loading…</p>}
              {reminders.data?.map((reminder) => (
                <article key={reminder.id} className="saved-item">
                  <span className="saved-icon" aria-hidden="true">
                    <AlarmClock size={18} />
                  </span>
                  <div className="saved-body">
                    <strong>{reminder.text}</strong>
                    <small>{when.format(reminder.dueAt)}</small>
                  </div>
                  <IconButton title="Cancel reminder" onClick={() => void cancelReminder(reminder.id)}>
                    <Trash2 size={15} />
                  </IconButton>
                </article>
              ))}
              {reminders.isSuccess && !reminders.data.length && (
                <div className="forum-empty">
                  <AlarmClock size={28} aria-hidden="true" />
                  <p>No reminders. Type /remind 10m stretch your legs in any chat.</p>
                </div>
              )}
            </>
          ) : (
            <>
              {saved.isPending && <p className="forum-empty">Loading…</p>}
              {saved.isError && (
                <p className="forum-empty" role="alert">
                  Could not load your list (this needs the 0.59 server update).
                </p>
              )}
              {items.map((item) => {
                const author =
                  users.find((user) => user.id === item.message.author.id) ?? item.message.author;
                return (
                  <article key={`${item.list}:${item.message.id}`} className="saved-item">
                    <AuthorAvatar item={{ author, bot: item.message.bot }} size="small" />
                    <div className="saved-body">
                      <span className="saved-meta">
                        <strong>{item.message.bot?.name ?? author.displayName}</strong> · {item.where}
                      </span>
                      <p>
                        {spoilerSafePreview(item.message.body, 240) ||
                          (item.message.attachments.length
                            ? `${item.message.attachments.length} shared ${item.message.attachments.length === 1 ? 'file' : 'files'}`
                            : 'Message')}
                      </p>
                      <small>Saved {when.format(item.savedAt)}</small>
                    </div>
                    <span className="saved-actions">
                      <Button
                        className="header-panel-jump"
                        onClick={() => {
                          onOpenChange(false);
                          onJump(item.message);
                        }}
                      >
                        Jump
                      </Button>
                      {item.list === 'later' ? (
                        <IconButton
                          title="Done — take it off the list"
                          onClick={() => void toggleSaved(queryClient, item.message, 'later')}
                        >
                          <Check size={16} />
                        </IconButton>
                      ) : (
                        <IconButton
                          title="Remove bookmark"
                          onClick={() => void toggleSaved(queryClient, item.message, 'bookmark')}
                        >
                          <X size={16} />
                        </IconButton>
                      )}
                    </span>
                  </article>
                );
              })}
              {saved.isSuccess && !items.length && (
                <div className="forum-empty">
                  {tab === 'bookmark' ? (
                    <BookmarkCheck size={28} aria-hidden="true" />
                  ) : (
                    <Clock3 size={28} aria-hidden="true" />
                  )}
                  <p>
                    {tab === 'bookmark'
                      ? 'Nothing bookmarked. Right-click a message → Bookmark. Only you can see your bookmarks.'
                      : 'Nothing to read later. Right-click a message → Read later, then tick it off here.'}
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
