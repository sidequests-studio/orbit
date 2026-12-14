// 0.80.6 (the Workspace split, part 3): the open chat's header — Back on a phone, its name and topic, the call
// buttons, search, More and the side panel. Moved out of Workspace.tsx as it was; Workspace passes what it uses.
import { IconButton } from '../ui/IconButton';
import {
  ArrowLeft,
  Menu,
  Bell,
  MessagesSquare,
  Megaphone,
  Hash,
  NotebookPen,
  Users,
  Phone,
  Video,
  Search,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';
import { EncryptionChip } from '../E2eeScreens';
import { openMenuAt, type MenuItem } from '../overlays';
import { Button } from '../ui/button';
import { type BroadcastInfo, type Bootstrap, type Conversation } from '../../shared/types';
import { type Selection } from '../store';

/** What ConversationHeader uses from the Workspace component. */
export type ConversationHeaderProps = {
  broadcastOf: (channelId?: string | null) => BroadcastInfo | undefined;
  compactDetailsOpen: boolean;
  compactViewport: boolean;
  data: Bootstrap;
  decoySelected: boolean;
  detailsLeaving: boolean;
  detailsToggleRef: import('react').RefObject<HTMLButtonElement | null>;
  friendsOpen: boolean;
  headerPanel: 'pins' | 'files' | 'threads' | null;
  hostEncrypts: boolean;
  isSelfConversation: (conversation?: Conversation) => boolean;
  moreItems: (false | MenuItem | null | undefined)[];
  moreRef: import('react').RefObject<HTMLButtonElement | null>;
  notificationsOpen: boolean;
  openSearch: (mode: 'navigate' | 'messages', scope?: import('../store').SearchScope) => void;
  phoneBack: () => void;
  phoneViewport: boolean;
  reduceMotion: boolean;
  rightPanel: boolean;
  searchReturnFocus: import('react').RefObject<HTMLElement | null>;
  selectedChannel: import('../../shared/types').Channel | undefined;
  selectedConversation: Conversation | undefined;
  selection: Selection;
  setCompactDetailsOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setDetailsLeaving: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  startCall: (type: 'channel' | 'conversation', id: string, video?: boolean) => Promise<void>;
  title: string;
  toggleRight: () => void;
  toggleSidebar: () => void;
};

export function ConversationHeader({
  broadcastOf,
  compactDetailsOpen,
  compactViewport,
  data,
  decoySelected,
  detailsLeaving,
  detailsToggleRef,
  friendsOpen,
  headerPanel,
  hostEncrypts,
  isSelfConversation,
  moreItems,
  moreRef,
  notificationsOpen,
  openSearch,
  phoneBack,
  phoneViewport,
  reduceMotion,
  rightPanel,
  searchReturnFocus,
  selectedChannel,
  selectedConversation,
  selection,
  setCompactDetailsOpen,
  setDetailsLeaving,
  startCall,
  title,
  toggleRight,
  toggleSidebar,
}: ConversationHeaderProps) {
  return (
    <header className="conversation-header">
      {phoneViewport ? (
        <IconButton title="Back" className="phone-back" onClick={phoneBack}>
          <ArrowLeft size={21} />
        </IconButton>
      ) : (
        <IconButton title="Toggle sidebar" onClick={toggleSidebar}>
          <Menu size={19} />
        </IconButton>
      )}
      {notificationsOpen ? (
        <Bell size={21} className="muted-icon" />
      ) : selection?.type === 'channel' ? (
        selectedChannel?.forum ? (
          <MessagesSquare size={21} className="muted-icon" />
        ) : selectedChannel?.announcement ? (
          <Megaphone size={21} className="muted-icon" />
        ) : (
          <Hash size={21} className="muted-icon" />
        )
      ) : isSelfConversation(selectedConversation) ? (
        <NotebookPen size={20} className="muted-icon" />
      ) : (
        <Users size={21} className="muted-icon" />
      )}
      <h1>
        {notificationsOpen
          ? 'Notifications'
          : friendsOpen && !selection
            ? 'Friends'
            : (broadcastOf(selectedChannel?.id)?.name ?? title)}
      </h1>
      {!notificationsOpen && selectedChannel?.topic && (
        <span className="header-topic">{selectedChannel.topic}</span>
      )}
      {/* 0.68: the lock on direct messages and groups — what's encrypted, safety numbers, key changes. */}
      {!notificationsOpen && hostEncrypts && selectedConversation && !decoySelected && (
        <EncryptionChip chat={selectedConversation} meId={data.me.id} />
      )}
      <div className="header-spacer" />
      {!notificationsOpen &&
        selection &&
        !decoySelected &&
        !isSelfConversation(selectedConversation) &&
        (selection.type === 'conversation' ||
          (selectedChannel?.type === 'voice' && selectedChannel.canJoin)) && (
          // Compact header: calls in their own tinted capsule, the essentials in a second one, the rest in More.
          <div className="header-pill header-call" role="group" aria-label="Call">
            <IconButton title="Start voice call" onClick={() => void startCall(selection.type, selection.id)}>
              <Phone size={18} />
            </IconButton>
            <IconButton
              title="Start video call"
              onClick={() => void startCall(selection.type, selection.id, true)}
            >
              <Video size={19} />
            </IconButton>
          </div>
        )}
      <div className="header-pill" role="group" aria-label="Chat tools">
        <IconButton
          title="Search messages"
          onClick={() => {
            if (document.activeElement instanceof HTMLElement)
              searchReturnFocus.current = document.activeElement;
            openSearch(!notificationsOpen && selection && !decoySelected ? 'messages' : 'navigate');
          }}
        >
          <Search size={19} />
        </IconButton>
        {moreItems.some((item) => item && item.type !== 'separator' && item.type !== 'label') && (
          <IconButton
            ref={moreRef}
            title="More"
            className={headerPanel ? 'active' : ''}
            aria-haspopup="menu"
            data-header-panel-toggle=""
            onClick={() => moreRef.current && openMenuAt(moreRef.current, moreItems)}
          >
            <MoreHorizontal size={19} />
          </IconButton>
        )}
        {/* Session-1 fix (#11): the Friends page has no details to show. */}
        {!notificationsOpen && !(friendsOpen && !selection) && (
          <Button
            ref={detailsToggleRef}
            type="button"
            className="icon-button"
            title="Toggle details"
            aria-label="Toggle details"
            aria-expanded={compactViewport ? compactDetailsOpen : rightPanel}
            onClick={() => {
              if (compactViewport) setCompactDetailsOpen((open) => !open);
              else if (!rightPanel || reduceMotion) toggleRight();
              else if (!detailsLeaving) {
                setDetailsLeaving(true);
                window.setTimeout(() => {
                  setDetailsLeaving(false);
                  toggleRight();
                }, 200);
              }
            }}
          >
            {(compactViewport ? compactDetailsOpen : rightPanel) ? (
              <PanelRightClose size={19} />
            ) : (
              <PanelRightOpen size={19} />
            )}
          </Button>
        )}
      </div>
    </header>
  );
}
