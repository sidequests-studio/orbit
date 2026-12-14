// 0.78 (Day 2 item 14): split out of Workspace.tsx — the search dialog.
import { scopePath, date, type ServerMember } from './shared';
import {
  type RefObject,
  useEffect,
  useState,
  useRef,
  useMemo,
  useLayoutEffect,
  type KeyboardEvent,
} from 'react';
import { type Selection, useUI } from '../store';
import { type Bootstrap, type Message, type User, type ScopePanelPage } from '../../shared/types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { knownPeople, useFriendIds } from '../knownPeople';
import { isDecoyId } from '../decoy';
import { useE2ee } from '../e2ee';
import { usePagedLiveQuery } from '../usePagedLiveQuery';
import { api, ApiError } from '../api';
import { readRecent, type SwitchTarget, rankTargets, rememberRecent } from '../quickSwitcher';
import { Modal } from '../ui/Modal';
import { commandKey } from '../keybinds';
import { Button } from '../ui/button';
import { JumpToDate } from './jumpToDate';
import {
  CalendarDays,
  ChevronRight,
  Paperclip,
  Search,
  LayoutGrid,
  Hash,
  Volume2,
  UserRound,
  MessageCircle,
} from 'lucide-react';
import { authorName, AuthorAvatar } from '../bots';
import { SafeMarkdown, spoilerSafePreview } from '../SafeMarkdown';
import { FileLink } from '../SealedFiles';
import { Input } from '../ui/input';
import { Select, DateInput } from '../pickers';

/**
 * Marks every case-insensitive occurrence of the terms inside a container with the CSS
 * Custom Highlight API (styled by ::highlight(search-hit)). The DOM itself is untouched.
 */
function useTextHighlight(container: RefObject<HTMLElement | null>, terms: string[], version: unknown) {
  useEffect(() => {
    const root = container.current;
    if (!root || typeof Highlight === 'undefined' || !('highlights' in CSS)) return;
    const words = [...new Set(terms.map((word) => word.toLowerCase()).filter((word) => word.length > 1))];
    if (!words.length) return;
    const ranges: Range[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const value = node.textContent?.toLowerCase() ?? '';
      for (const word of words)
        for (let index = value.indexOf(word); index >= 0; index = value.indexOf(word, index + word.length)) {
          const range = new Range();
          range.setStart(node, index);
          range.setEnd(node, index + word.length);
          ranges.push(range);
        }
    }
    const highlight = new Highlight(...ranges);
    CSS.highlights.set('search-hit', highlight);
    return () => {
      if (CSS.highlights.get('search-hit') === highlight) CSS.highlights.delete('search-hit');
    };
  }, [container, terms, version]);
}

export function SearchDialog({
  selection,
  data,
  onSelect,
  onOpenMessage,
  onOpenPerson,
  returnFocus,
}: {
  selection: Selection;
  data: Bootstrap;
  onSelect: (value: Selection) => void;
  onOpenMessage: (message: Message) => boolean;
  /** 0.59 (#19): a person with no chat yet — start one. */
  onOpenPerson: (user: User) => void;
  returnFocus: { current: HTMLElement | null };
}) {
  const queryClient = useQueryClient();
  const open = useUI((s) => s.searchOpen),
    setOpen = useUI((s) => s.setSearchOpen),
    mode = useUI((s) => s.searchMode),
    scope = useUI((s) => s.searchScope),
    setMode = useUI((s) => s.setSearchMode);
  const [query, setQuery] = useState('');
  const [authorId, setAuthorId] = useState('');
  const [afterDate, setAfterDate] = useState('');
  const [beforeDate, setBeforeDate] = useState('');
  const [focusedMessage, setFocusedMessage] = useState<Message | null>(null);
  const [jumpingToDate, setJumpingToDate] = useState(false);
  const [searchNotice, setSearchNotice] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const resultList = useRef<HTMLDivElement>(null);
  const loadMoreButton = useRef<HTMLButtonElement>(null);
  const pendingLoadFocus = useRef<{ signature: string; index: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setAuthorId('');
    setAfterDate('');
    setBeforeDate('');
    setFocusedMessage(null);
    setJumpingToDate(false);
    requestAnimationFrame(() => searchInput.current?.focus());
  }, [open, mode, selection?.type, selection?.id]);
  useEffect(() => {
    if (!open) return;
    const onShortcut = (event: globalThis.KeyboardEvent) => {
      if (!commandKey(event) || event.altKey || !['k', 'f'].includes(event.key.toLowerCase())) return;
      setQuery('');
      setAuthorId('');
      setAfterDate('');
      setBeforeDate('');
      setFocusedMessage(null);
      requestAnimationFrame(() => searchInput.current?.focus());
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [open]);
  const dateBoundary = (value: string, endOfDay: boolean) => {
    if (!value) return undefined;
    const [year, month, day] = value.split('-').map(Number);
    const start = new Date(year, month - 1, day);
    if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== day)
      return undefined;
    return endOfDay ? new Date(year, month - 1, day + 1).getTime() - 1 : start.getTime();
  };
  const after = dateBoundary(afterDate, false);
  const before = dateBoundary(beforeDate, true);
  const invalidDate = (!!afterDate && after === undefined) || (!!beforeDate && before === undefined);
  const invalidRange = after !== undefined && before !== undefined && after > before;
  const term = query.trim();
  const shortTerm = term.length === 1;
  const highlightTerms = useMemo(() => term.split(/\s+/), [term]);
  const highlightRoot = useRef<HTMLDivElement>(null);
  const canSearch =
    !isDecoyId(selection?.id) &&
    !shortTerm &&
    !invalidDate &&
    !invalidRange &&
    (term.length >= 2 || !!authorId || !!afterDate || !!beforeDate);
  // 0.68: direct and group chats are end-to-end encrypted, so words are searched on this device. 0.68.4: channels too.
  const searchesHere =
    !!term &&
    (selection?.type === 'conversation' ||
      (selection?.type === 'channel' && !!data.features?.includes('e2ee-channels'))) &&
    !!data.features?.includes('e2ee') &&
    useE2ee.getState().status !== 'off';
  const searchQueryKey = [
    'search',
    selection?.type,
    selection?.id,
    term,
    authorId,
    after,
    before,
    searchesHere,
  ];
  const searchSignature = JSON.stringify(searchQueryKey);
  const activeSearchSignature = useRef(searchSignature);
  activeSearchSignature.current = searchSignature;
  useEffect(() => setSearchNotice(''), [searchSignature]);
  const results = usePagedLiveQuery(
    searchQueryKey,
    data.me.id,
    open && mode === 'messages' && !!selection && canSearch,
    async (pageParam, signal) => {
      const params = new URLSearchParams();
      if (term && !searchesHere) params.set('q', term);
      if (authorId) params.set('authorId', authorId);
      if (after !== undefined || searchesHere) params.set('after', String(after ?? 0));
      if (before !== undefined) params.set('before', String(before));
      params.set('pageSize', searchesHere ? '50' : '20');
      const page = (cursor: string | null | undefined) => {
        const query = new URLSearchParams(params);
        if (cursor) query.set('cursor', cursor);
        return api<ScopePanelPage<Message>>(`${scopePath(selection!)}/search?${query}`, {
          signal,
          headers: { 'X-Nexus-Account': data.me.id },
        });
      };
      if (!searchesHere) return page(pageParam);
      // 0.68: the host can't read encrypted messages, so this app looks through the opened ones itself —
      // up to 1,000 at a time; "Load more" keeps going.
      const wanted = term.toLocaleLowerCase();
      const found: Message[] = [];
      let cursor: string | null | undefined = pageParam;
      let last: ScopePanelPage<Message> | null = null;
      for (let scanned = 0; scanned < 1000 && found.length < 20;) {
        last = await page(cursor);
        scanned += last.items.length;
        found.push(
          ...last.items.filter(
            (item) =>
              (!item.sealed || item.sealed === 'ok') && item.body.toLocaleLowerCase().includes(wanted),
          ),
        );
        cursor = last.nextCursor;
        if (!cursor) break;
      }
      // 0.80.1: twenty at a time, like the host's own search; the rest of what this scan found comes with "Load
      // more", which carries on after the twentieth.
      if (found.length > 20) {
        const shown = found.slice(0, 20);
        const end = shown[19];
        return {
          items: shown,
          hasMore: true,
          nextCursor: end.id,
          rangeEnd: { time: end.createdAt, ids: [end.id] },
        };
      }
      return { items: found, hasMore: !!cursor, nextCursor: cursor ?? null, rangeEnd: last?.rangeEnd };
    },
  );
  const foundMessages = results.data?.pages.flatMap((page) => page.items) ?? [];
  useTextHighlight(
    highlightRoot,
    mode === 'messages' ? highlightTerms : [],
    `${open}:${mode}:${foundMessages.length}:${focusedMessage?.id ?? ''}`,
  );
  useLayoutEffect(() => {
    const pending = pendingLoadFocus.current;
    if (!pending) return;
    if (pending.signature !== searchSignature) {
      pendingLoadFocus.current = null;
      return;
    }
    if (foundMessages.length <= pending.index) return;
    const target = resultButtons()[pending.index];
    if (target) {
      target.focus();
      pendingLoadFocus.current = null;
    }
  }, [foundMessages.length, searchSignature]);
  async function loadMoreMessages() {
    if (!results.hasNextPage || results.isFetchingNextPage) return;
    const previousCount = foundMessages.length;
    const signature = searchSignature;
    pendingLoadFocus.current = { signature, index: previousCount };
    const next = await results.fetchNextPage();
    if (activeSearchSignature.current !== signature) {
      pendingLoadFocus.current = null;
      return;
    }
    if (next.isFetchNextPageError) {
      pendingLoadFocus.current = null;
      if (
        next.error instanceof ApiError &&
        next.error.status === 400 &&
        next.error.message === 'Invalid search cursor'
      ) {
        setSearchNotice('Search results changed. Showing the first page again.');
        await queryClient.resetQueries({ queryKey: searchQueryKey, exact: true });
        searchInput.current?.focus();
      }
      return;
    }
  }
  const friendIds = useFriendIds();
  const searchServer =
    selection && selection.type !== 'conversation'
      ? data.servers.find((server) => server.channels.some((channel) => channel.id === selection.id))
      : undefined;
  const serverMembers = useQuery({
    queryKey: ['members', searchServer?.id],
    queryFn: () => api<ServerMember[]>(`/servers/${searchServer?.id}/members`),
    enabled: open && !!searchServer,
  });
  const searchAuthors =
    selection?.type === 'conversation'
      ? (data.conversations.find((conversation) => conversation.id === selection.id)?.members ?? [])
      : searchServer
        ? (serverMembers.data?.map((member) => member.user) ?? [data.me])
        : [data.me, ...knownPeople(data, friendIds)];
  // 0.59 (#19): chats, channels, voice channels, servers and people; loose matching, recent places first.
  const recent = useMemo(() => (open ? readRecent(data.me.id) : []), [open, data.me.id]);
  const switchTargets = useMemo(() => {
    const chats = scope === 'servers' ? [] : data.conversations.filter((c) => !c.request);
    const withChat = new Set(
      chats.filter((c) => c.kind === 'dm').flatMap((c) => c.members.map((member) => member.id)),
    );
    const list: SwitchTarget[] = [
      ...chats.map((c) => ({
        key: `chat:${c.id}`,
        kind: 'chat' as const,
        id: c.id,
        name:
          c.name ||
          c.members
            .filter((u) => u.id !== data.me.id)
            .map((u) => u.displayName)
            .join(', ') ||
          'Notes to self',
        unread: c.unread > 0,
      })),
      ...(scope === 'chats'
        ? []
        : data.servers.flatMap((s) => {
            // A server opens at its first text channel.
            const first = s.channels.find((c) => c.type === 'text' && c.canView);
            return [
              ...(first
                ? [{ key: `server:${s.id}`, kind: 'server' as const, id: first.id, name: s.name }]
                : []),
              ...s.channels
                .filter((c) => c.canView)
                .map((c) => ({
                  key: `channel:${c.id}`,
                  kind: c.type === 'voice' ? ('voice' as const) : ('channel' as const),
                  id: c.id,
                  name: c.type === 'voice' ? c.name : `# ${c.name}`,
                  detail: s.name,
                  unread: c.unread > 0,
                })),
            ];
          })),
      ...(scope === 'servers'
        ? []
        : knownPeople(data, friendIds, query)
            .filter(
              (u) =>
                !withChat.has(u.id) && (!data.features?.includes('dm-rules') || friendIds.has(u.id)),
            )
            .map((u) => ({
              key: `person:${u.id}`,
              kind: 'person' as const,
              id: u.id,
              name: u.displayName,
              detail: `@${u.username}`,
            }))),
    ];
    return list;
  }, [scope, data, friendIds, query]);
  const targets = rankTargets(switchTargets, query, recent);
  const openTarget = (target: SwitchTarget) => {
    rememberRecent(data.me.id, target.key);
    setOpen(false);
    if (target.kind === 'person') {
      const person = data.users.find((u) => u.id === target.id);
      if (person) onOpenPerson(person);
      return;
    }
    onSelect({ type: target.kind === 'chat' ? 'conversation' : 'channel', id: target.id });
  };
  const navigatePrompt =
    scope === 'chats'
      ? 'Search chats and people'
      : scope === 'servers'
        ? 'Search servers and channels'
        : 'Jump to a chat, channel, server or person';
  function resultButtons() {
    return Array.from(
      resultList.current?.querySelectorAll<HTMLButtonElement>('button[data-search-result]') ?? [],
    );
  }
  function searchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    const buttons = resultButtons();
    if (!buttons.length) return;
    event.preventDefault();
    if (event.key === 'Enter') buttons[0].click();
    else (event.key === 'ArrowDown' ? buttons[0] : buttons[buttons.length - 1]).focus();
  }
  function resultKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = resultButtons();
    if (document.activeElement === loadMoreButton.current) {
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        buttons.at(-1)?.focus();
      }
      return;
    }
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0) return;
    let next: number;
    if (event.key === 'ArrowDown') {
      if (current === buttons.length - 1 && mode === 'messages' && results.hasNextPage) {
        event.preventDefault();
        loadMoreButton.current?.focus();
        return;
      }
      next = (current + 1) % buttons.length;
    } else if (event.key === 'ArrowUp') {
      if (current === 0) {
        event.preventDefault();
        searchInput.current?.focus();
        return;
      }
      next = current - 1;
    } else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    else return;
    event.preventDefault();
    buttons[next].focus();
  }
  return (
    <Modal
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        if (!value) setFocusedMessage(null);
      }}
      onOpenAutoFocus={() => {
        if (!returnFocus.current && document.activeElement instanceof HTMLElement)
          returnFocus.current = document.activeElement;
      }}
      onCloseAutoFocus={(event) => {
        const previous = returnFocus.current;
        returnFocus.current = null;
        if (!previous?.isConnected) return;
        event.preventDefault();
        previous.focus();
      }}
      title="Find your way"
    >
      <div className="search-modal" ref={highlightRoot}>
        {focusedMessage ? (
          <div className="search-message-detail">
            <Button
              className="search-back"
              onClick={() => {
                setFocusedMessage(null);
                requestAnimationFrame(() => searchInput.current?.focus());
              }}
            >
              <ChevronRight size={16} /> Back to results
            </Button>
            <div className="search-message-author">
              <AuthorAvatar item={focusedMessage} size="small" />
              <strong>{authorName(focusedMessage)}</strong>
              <time>{new Date(focusedMessage.createdAt).toLocaleString()}</time>
            </div>
            {focusedMessage.body && (
              <div className="markdown-body">
                <SafeMarkdown>{focusedMessage.body}</SafeMarkdown>
              </div>
            )}
            {focusedMessage.attachments.map((file) => (
              <FileLink key={file.id} className="search-message-file" file={file}>
                <Paperclip size={15} /> {file.name}
              </FileLink>
            ))}
            <Button
              className="secondary-button"
              onClick={() => {
                if (onOpenMessage(focusedMessage)) setOpen(false);
              }}
            >
              {focusedMessage.threadRootId ? 'Open in thread' : 'Open in conversation'}
            </Button>
          </div>
        ) : jumpingToDate && selection ? (
          <JumpToDate
            scope={selection}
            onBack={() => setJumpingToDate(false)}
            onDone={() => setOpen(false)}
          />
        ) : (
          <>
            <div className="segmented">
              <Button
                className={mode === 'navigate' ? 'active' : ''}
                aria-pressed={mode === 'navigate'}
                onClick={() => setMode('navigate')}
              >
                Quick navigation
              </Button>
              <Button
                className={mode === 'messages' ? 'active' : ''}
                aria-pressed={mode === 'messages'}
                onClick={() => setMode('messages')}
                disabled={!selection || isDecoyId(selection.id)}
              >
                Search messages
              </Button>
            </div>
            <div className="search-field">
              <Search size={19} />
              <Input
                ref={searchInput}
                autoFocus
                aria-label={mode === 'navigate' ? navigatePrompt : 'Search this conversation'}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={searchKeyDown}
                placeholder={mode === 'navigate' ? navigatePrompt : 'Search this conversation'}
              />
            </div>
            {mode === 'messages' && (
              <fieldset className="search-filters">
                <legend className="visually-hidden">Message search filters</legend>
                <label>
                  <span>Author</span>
                  <Select value={authorId} onChange={(event) => setAuthorId(event.target.value)}>
                    <option value="">Anyone</option>
                    {searchAuthors.map((author) => (
                      <option key={author.id} value={author.id}>
                        {author.displayName} (@{author.username})
                      </option>
                    ))}
                  </Select>
                </label>
                <label>
                  <span>From date</span>
                  <DateInput
                    min="1970-01-01"
                    value={afterDate}
                    onChange={(event) => setAfterDate(event.target.value)}
                  />
                </label>
                <label>
                  <span>To date</span>
                  <DateInput
                    min="1970-01-01"
                    value={beforeDate}
                    onChange={(event) => setBeforeDate(event.target.value)}
                  />
                </label>
              </fieldset>
            )}
            {/* 0.81 (Day 1, gap day): open the chat at a day instead. */}
            {mode === 'messages' &&
              !!selection &&
              !isDecoyId(selection.id) &&
              !!data.features?.includes('jump-to-date') && (
                <Button className="search-jump-date" onClick={() => setJumpingToDate(true)}>
                  <CalendarDays size={16} /> Jump to date…
                </Button>
              )}
            <div
              className="search-results"
              ref={(element) => {
                resultList.current = element;
                results.rootRef.current = element;
              }}
              role="region"
              aria-label={mode === 'navigate' ? 'Navigation results' : 'Message search results'}
              onKeyDown={resultKeyDown}
            >
              {mode === 'navigate'
                ? targets.map((target) => (
                    <Button
                      key={target.key}
                      data-search-result
                      data-unread={target.unread || undefined}
                      onClick={() => openTarget(target)}
                    >
                      {target.kind === 'server' ? (
                        <LayoutGrid size={18} />
                      ) : target.kind === 'channel' ? (
                        <Hash size={18} />
                      ) : target.kind === 'voice' ? (
                        <Volume2 size={18} />
                      ) : target.kind === 'person' ? (
                        <UserRound size={18} />
                      ) : (
                        <MessageCircle size={18} />
                      )}
                      <span>{target.name}</span>
                      {target.detail && <small className="switcher-detail">{target.detail}</small>}
                    </Button>
                  ))
                : foundMessages.map((m) => (
                    <Button
                      key={m.id}
                      data-search-result
                      data-message-id={m.id}
                      data-feed-item={m.id}
                      onClick={() => {
                        setFocusedMessage(m);
                      }}
                    >
                      <AuthorAvatar item={m} size="small" />
                      <span>
                        <strong>{authorName(m)}</strong>
                        <small>
                          {spoilerSafePreview(m.body, 150)} · {date(m.createdAt)}
                        </small>
                      </span>
                    </Button>
                  ))}
              {mode === 'messages' && results.hasNextPage && (
                <Button
                  ref={loadMoreButton}
                  type="button"
                  disabled={results.isFetchingNextPage}
                  onClick={() => void loadMoreMessages()}
                >
                  {results.isFetchingNextPage ? 'Loading more messages…' : 'Load more messages'}
                </Button>
              )}
              {mode === 'messages' && searchNotice && (
                <p className="sidebar-hint" role="status">
                  {searchNotice}
                </p>
              )}
              {mode === 'messages' && shortTerm && (
                <p className="sidebar-hint">
                  Type at least two characters, or clear the text to use filters.
                </p>
              )}
              {mode === 'messages' && invalidRange && (
                <p className="sidebar-hint" role="alert">
                  From date must be on or before To date.
                </p>
              )}
              {mode === 'messages' && invalidDate && (
                <p className="sidebar-hint" role="alert">
                  Enter a valid date from 1970 onward.
                </p>
              )}
              {mode === 'messages' && !shortTerm && !invalidDate && !invalidRange && !canSearch && (
                <p className="sidebar-hint">Enter text or choose a filter.</p>
              )}
              {mode === 'navigate' && targets.length === 0 && (
                <p className="sidebar-hint">Nothing matches that.</p>
              )}
              {mode === 'messages' && results.isFetching && !results.isFetchingNextPage && (
                <p className="sidebar-hint" role="status">
                  Searching…
                </p>
              )}
              {mode === 'messages' && results.error && (
                <p className="sidebar-hint" role="alert">
                  {results.isFetchNextPageError
                    ? 'Could not load more messages. Try again.'
                    : 'Could not search messages. Check the host connection.'}
                </p>
              )}
              {mode === 'messages' && canSearch && results.isSuccess && foundMessages.length === 0 && (
                <p className="sidebar-hint">No matching messages.</p>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
