import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Selection = { type: 'channel' | 'conversation'; id: string } | null;
type Navigation = { serverOrder: string[]; shortcuts: Exclude<Selection, null>[] };
export const MAX_SHORTCUTS = 12;
export type SearchScope = 'all' | 'chats' | 'servers';
const shortcutKey = (target: Exclude<Selection, null>) => `${target.type}:${target.id}`;
type UIState = {
  selection: Selection;
  activeServerId: string | null;
  rightPanel: boolean;
  sidebar: boolean;
  settingsOpen: boolean;
  /** Heading of the settings section to scroll to when settings open (e.g. from a call menu). */
  settingsFocus: string | null;
  searchOpen: boolean;
  searchMode: 'navigate' | 'messages';
  /** Which places the jump search lists: everything, only chats, or only servers and their channels. */
  searchScope: SearchScope;
  navigationByUser: Record<string, Navigation>;
  /** 0.70 (phones, one column): what's open shows instead of the list — set by opening something, not by Orbit
   * picking a first channel or chat by itself. */
  phoneOpen: boolean;
  select: (value: Selection) => void;
  /** Selects without opening it on a phone (a server's first channel, the first chat). */
  autoSelect: (value: Selection) => void;
  /** Phones: back to the list. */
  closePhoneView: () => void;
  setActiveServer: (id: string | null) => void;
  toggleRight: () => void;
  toggleSidebar: () => void;
  setSettingsOpen: (value: boolean) => void;
  /** Opens settings scrolled to the section with this heading. */
  openSettingsAt: (heading: string) => void;
  setSearchOpen: (value: boolean) => void;
  openSearch: (mode: 'navigate' | 'messages', scope?: SearchScope) => void;
  setSearchMode: (mode: 'navigate' | 'messages') => void;
  setServerOrder: (userId: string, serverIds: string[]) => void;
  toggleShortcut: (userId: string, target: Exclude<Selection, null>) => boolean;
  /** 0.50: a new order for the pinned items (drag and drop in the top bar). */
  setShortcuts: (userId: string, shortcuts: Exclude<Selection, null>[]) => void;
  pruneShortcuts: (userId: string, availableKeys: string[]) => void;
  resetSession: () => void;
};
export const useUI = create<UIState>()(
  persist(
    (set) => ({
      selection: null,
      activeServerId: null,
      rightPanel: true,
      sidebar: true,
      settingsOpen: false,
      settingsFocus: null,
      searchOpen: false,
      searchMode: 'navigate',
      searchScope: 'all',
      navigationByUser: {},
      phoneOpen: false,
      select: (selection) => set({ selection, phoneOpen: !!selection }),
      autoSelect: (selection) => set({ selection }),
      closePhoneView: () => set({ phoneOpen: false }),
      setActiveServer: (activeServerId) => set({ activeServerId, selection: null, phoneOpen: false }),
      toggleRight: () => set((s) => ({ rightPanel: !s.rightPanel })),
      toggleSidebar: () => set((s) => ({ sidebar: !s.sidebar })),
      setSettingsOpen: (settingsOpen) =>
        set(settingsOpen ? { settingsOpen } : { settingsOpen, settingsFocus: null }),
      openSettingsAt: (settingsFocus) => set({ settingsOpen: true, settingsFocus }),
      setSearchOpen: (searchOpen) => set({ searchOpen }),
      openSearch: (searchMode, searchScope = 'all') => set({ searchMode, searchScope, searchOpen: true }),
      setSearchMode: (searchMode) => set({ searchMode }),
      resetSession: () =>
        set({
          selection: null,
          activeServerId: null,
          settingsOpen: false,
          settingsFocus: null,
          searchOpen: false,
          phoneOpen: false,
        }),
      setServerOrder: (userId, serverIds) =>
        set((state) => ({
          navigationByUser: {
            ...state.navigationByUser,
            [userId]: {
              serverOrder: [...new Set(serverIds)],
              shortcuts: state.navigationByUser[userId]?.shortcuts ?? [],
            },
          },
        })),
      toggleShortcut: (userId, target) => {
        let changed = true;
        set((state) => {
          const previous = state.navigationByUser[userId] ?? { serverOrder: [], shortcuts: [] };
          const exists = previous.shortcuts.some(
            (item) => item.type === target.type && item.id === target.id,
          );
          if (!exists && previous.shortcuts.length >= MAX_SHORTCUTS) {
            changed = false;
            return state;
          }
          return {
            navigationByUser: {
              ...state.navigationByUser,
              [userId]: {
                serverOrder: previous.serverOrder,
                shortcuts: exists
                  ? previous.shortcuts.filter((item) => item.type !== target.type || item.id !== target.id)
                  : [...previous.shortcuts, target],
              },
            },
          };
        });
        return changed;
      },
      setShortcuts: (userId, shortcuts) =>
        set((state) => ({
          navigationByUser: {
            ...state.navigationByUser,
            [userId]: {
              serverOrder: state.navigationByUser[userId]?.serverOrder ?? [],
              shortcuts: shortcuts.slice(0, MAX_SHORTCUTS),
            },
          },
        })),
      pruneShortcuts: (userId, availableKeys) =>
        set((state) => {
          const previous = state.navigationByUser[userId];
          if (!previous) return state;
          const available = new Set(availableKeys);
          const seen = new Set<string>();
          const shortcuts = (Array.isArray(previous.shortcuts) ? previous.shortcuts : [])
            .filter(
              (target): target is Exclude<Selection, null> =>
                !!target &&
                (target.type === 'channel' || target.type === 'conversation') &&
                typeof target.id === 'string',
            )
            .filter((target) => {
              const key = shortcutKey(target);
              if (!available.has(key) || seen.has(key)) return false;
              seen.add(key);
              return true;
            })
            .slice(0, MAX_SHORTCUTS);
          if (
            Array.isArray(previous.shortcuts) &&
            shortcuts.length === previous.shortcuts.length &&
            shortcuts.every((target, index) => target === previous.shortcuts[index])
          )
            return state;
          return {
            navigationByUser: {
              ...state.navigationByUser,
              [userId]: { ...previous, shortcuts },
            },
          };
        }),
    }),
    {
      name: 'nexus-ui-v1',
      partialize: (state) => ({
        selection: state.selection,
        activeServerId: state.activeServerId,
        rightPanel: state.rightPanel,
        sidebar: state.sidebar,
        navigationByUser: state.navigationByUser,
      }),
    },
  ),
);
