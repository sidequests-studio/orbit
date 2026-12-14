// 0.80.6 (the Workspace split, part 3): the list beside the rail — direct messages and groups, or a server's
// channels — with its resize grip. Moved out of Workspace.tsx as it was; Workspace passes what it uses.
import { IconButton } from '../ui/IconButton';
import { Settings, Search } from 'lucide-react';
import { ServerSidebar, DirectSidebar } from './sidebars';
import {
  type Conversation,
  type BroadcastInfo,
  type Server,
  type Bootstrap,
  type FriendList,
  type User,
  type VoiceMemberState,
} from '../../shared/types';
import { isDecoyId } from '../decoy';
import { patch } from '../api';
import { VoiceConnectedPanel } from '../CallView';
import { type MenuItem } from '../overlays';
import { type Selection } from '../store';

import type { HybridCall } from '../useHybridCall';
/** What SecondarySidebar uses from the Workspace component. */
export type SecondarySidebarProps = {
  blockedIds: Set<string>;
  broadcasts: BroadcastInfo[];
  call: HybridCall;
  callRoomId: string | undefined;
  callRoomType: 'channel' | 'conversation' | undefined;
  callTitle: string;
  clampSidebarWidth: (width: number) => number;
  conversationMenu: (conversation: Conversation) => (false | MenuItem)[];
  currentServer: Server | undefined;
  data: Bootstrap;
  friendsOpen: boolean;
  friendsQuery: import('@tanstack/react-query').UseQueryResult<FriendList, Error>;
  hasShortcut: (target: NonNullable<Selection>) => boolean;
  invitesOpen: boolean;
  leaveCall: () => void;
  notify: (message: string) => void;
  openCallScope: () => Promise<void>;
  openFriends: () => void;
  openNotes: () => Promise<void>;
  openSearch: (mode: 'navigate' | 'messages', scope?: import('../store').SearchScope) => void;
  presence: Set<string>;
  queryClient: import('@tanstack/react-query').QueryClient;
  renderedSidebarWidth: number;
  searchReturnFocus: import('react').RefObject<HTMLElement | null>;
  select: (value: Selection) => void;
  selection: Selection;
  selectScope: (target: Selection) => void;
  selfConversationId: string | undefined;
  serverTheme: import('../../shared/types').ServerTheme | null;
  setInvitesOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setNewDmOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setPinOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setServerSettingsOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setSidebarWidth: import('react').Dispatch<import('react').SetStateAction<number>>;
  setUnlockedHidden: import('react').Dispatch<import('react').SetStateAction<Conversation[] | null>>;
  sidebarDrag: import('react').RefObject<{ pointerId: number; x: number; width: number } | null>;
  sidebarRef: import('react').RefObject<HTMLElement | null>;
  sidebarWidth: number;
  speakingUserIds: Set<string>;
  startCall: (type: 'channel' | 'conversation', id: string, video?: boolean) => Promise<void>;
  togglePinnedShortcut: (target: NonNullable<Selection>) => void;
  unlockedHidden: Conversation[] | null;
  usersById: Map<string, User>;
  voiceState: Record<string, VoiceMemberState[]>;
};

export function SecondarySidebar({
  blockedIds,
  broadcasts,
  call,
  callRoomId,
  callRoomType,
  callTitle,
  clampSidebarWidth,
  conversationMenu,
  currentServer,
  data,
  friendsOpen,
  friendsQuery,
  hasShortcut,
  invitesOpen,
  leaveCall,
  notify,
  openCallScope,
  openFriends,
  openNotes,
  openSearch,
  presence,
  queryClient,
  renderedSidebarWidth,
  searchReturnFocus,
  select,
  selection,
  selectScope,
  selfConversationId,
  serverTheme,
  setInvitesOpen,
  setNewDmOpen,
  setPinOpen,
  setServerSettingsOpen,
  setSidebarWidth,
  setUnlockedHidden,
  sidebarDrag,
  sidebarRef,
  sidebarWidth,
  speakingUserIds,
  startCall,
  togglePinnedShortcut,
  unlockedHidden,
  usersById,
  voiceState,
}: SecondarySidebarProps) {
  return (
    <aside
      ref={sidebarRef}
      className="secondary-sidebar"
      aria-label={currentServer ? `${currentServer.name} channels` : 'Direct messages'}
      style={{ width: sidebarWidth, flexBasis: sidebarWidth }}
    >
      <div
        className="resize-grip sidebar-resize-grip"
        role="separator"
        aria-label="Resize channel sidebar"
        aria-orientation="vertical"
        aria-valuemin={190}
        aria-valuemax={390}
        aria-valuenow={renderedSidebarWidth}
        tabIndex={0}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 30 : 10;
          const current = sidebarRef.current?.getBoundingClientRect().width ?? sidebarWidth;
          if (event.key === 'ArrowLeft') setSidebarWidth(clampSidebarWidth(current - step));
          else if (event.key === 'ArrowRight') setSidebarWidth(clampSidebarWidth(current + step));
          else if (event.key === 'Home') setSidebarWidth(190);
          else if (event.key === 'End') setSidebarWidth(390);
          else return;
          event.preventDefault();
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          sidebarDrag.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            width: sidebarRef.current?.getBoundingClientRect().width ?? sidebarWidth,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          if (!sidebarDrag.current || sidebarDrag.current.pointerId !== event.pointerId) return;
          setSidebarWidth(
            clampSidebarWidth(sidebarDrag.current.width + event.clientX - sidebarDrag.current.x),
          );
        }}
        onPointerUp={(event) => {
          if (sidebarDrag.current?.pointerId !== event.pointerId) return;
          sidebarDrag.current = null;
          event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={(event) => {
          if (sidebarDrag.current?.pointerId === event.pointerId) sidebarDrag.current = null;
        }}
        onLostPointerCapture={(event) => {
          if (sidebarDrag.current?.pointerId === event.pointerId) sidebarDrag.current = null;
        }}
      />
      <div className="sidebar-title">
        {currentServer?.iconUrl && (
          <img className="sidebar-server-picture" src={currentServer.iconUrl} alt="" draggable={false} />
        )}
        <strong>{currentServer?.name ?? 'Direct messages'}</strong>
        <div className="sidebar-title-actions">
          {currentServer && currentServer.role !== 'member' && (
            <IconButton
              title={`Server options for ${currentServer.name}`}
              onClick={() => setServerSettingsOpen(true)}
            >
              <Settings size={18} />
            </IconButton>
          )}
          <IconButton
            title="Search"
            onClick={() => {
              if (document.activeElement instanceof HTMLElement)
                searchReturnFocus.current = document.activeElement;
              openSearch('navigate');
            }}
          >
            <Search size={18} />
          </IconButton>
        </div>
      </div>
      {currentServer ? (
        <ServerSidebar
          server={currentServer}
          sections={serverTheme?.sections}
          selection={selection}
          onSelect={selectScope}
          onChange={() => void queryClient.invalidateQueries({ queryKey: ['bootstrap'] })}
          notify={notify}
          hasShortcut={hasShortcut}
          onToggleShortcut={togglePinnedShortcut}
          onJoinVoice={(id) => void startCall('channel', id)}
          invitesOpen={invitesOpen}
          setInvitesOpen={setInvitesOpen}
          voice={{
            state: voiceState,
            users: usersById,
            speaking: speakingUserIds,
            callChannelId: callRoomType === 'channel' ? (callRoomId ?? null) : null,
          }}
          broadcasts={broadcasts.filter((info) => info.serverId === currentServer.id)}
        />
      ) : (
        <DirectSidebar
          data={data}
          presence={presence}
          blockedIds={blockedIds}
          conversationMenu={conversationMenu}
          social={
            data.social
              ? {
                  friendsOpen: friendsOpen && !selection,
                  pendingFriends: friendsQuery.data?.incoming.length ?? 0,
                  notesId: selfConversationId ?? null,
                  onOpenFriends: openFriends,
                  onOpenNotes: () => void openNotes(),
                  hiddenPinSet: !!data.settings.hiddenChats?.pinSet,
                  hiddenUnlocked: unlockedHidden,
                  onOpenHidden: () => setPinOpen(true),
                  onLockHidden: () => {
                    if (unlockedHidden?.some((chat) => chat.id === selection?.id)) select(null);
                    setUnlockedHidden(null);
                  },
                  onUnhide: (conversation: Conversation) =>
                    isDecoyId(conversation.id)
                      ? (setUnlockedHidden((current) =>
                          current ? current.filter((chat) => chat.id !== conversation.id) : current,
                        ),
                        notify('Chat is visible again'))
                      : void patch(`/conversations/${conversation.id}`, { hidden: false })
                          // 0.59 bugs (#10): the chats list has it again before it leaves the unlocked ones,
                          // so an open chat stays open.
                          .then(() => queryClient.invalidateQueries({ queryKey: ['bootstrap'] }))
                          .then(() => {
                            setUnlockedHidden((current) =>
                              current ? current.filter((chat) => chat.id !== conversation.id) : current,
                            );
                            notify('Chat is visible again');
                          })
                          .catch((error: unknown) =>
                            notify(error instanceof Error ? error.message : 'Could not unhide the chat'),
                          ),
                }
              : undefined
          }
          selection={selection}
          onSelect={selectScope}
          onNew={() => setNewDmOpen(true)}
          onChange={() => queryClient.invalidateQueries({ queryKey: ['bootstrap'] })}
          notify={notify}
          voiceState={voiceState}
          callConversationId={callRoomType === 'conversation' ? (callRoomId ?? null) : null}
        />
      )}
      <div className="sidebar-bottom">
        {/* 0.61.3: right away after Join, until the call is up (it waited silently on the connection). */}
        {!call.room && call.joining && (
          <div className="voice-status voice-panel reconnecting" role="status">
            <div className="voice-panel-main">
              <span className="live-dot" aria-hidden="true" />
              <div className="voice-panel-text">
                <strong>Connecting…</strong>
              </div>
            </div>
          </div>
        )}
        {call.room && (
          <VoiceConnectedPanel
            call={call}
            me={data.me}
            title={callTitle}
            onOpen={() => void openCallScope()}
            onLeave={leaveCall}
          />
        )}
      </div>
    </aside>
  );
}
