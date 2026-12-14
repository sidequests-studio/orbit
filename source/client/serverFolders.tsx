// 0.53 (#32): server folders. Drag a server onto another server and they share a folder (you name it);
// drag one onto a folder to add it; drag it out to take it out. Folders open and close with a click.
// Folders and their order are kept on this PC (like the order of your servers).
// The servers' own drag lives here too: press and hold a server, then drop it on the middle of another
// (folder) or near its edge (move it there).
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Server } from '../shared/types';

export type ServerFolder = { id: string; name: string; serverIds: string[]; open: boolean };

export const useServerFolders = create<{
  byUser: Record<string, ServerFolder[]>;
  setFolders: (userId: string, folders: ServerFolder[]) => void;
}>()(
  persist(
    (set) => ({
      byUser: {},
      setFolders: (userId, folders) => set((state) => ({ byUser: { ...state.byUser, [userId]: folders } })),
    }),
    { name: 'orbit-server-folders-v1' },
  ),
);

/** Drops servers that are gone and folders with fewer than two servers left. */
export function cleanFolders(folders: ServerFolder[], serverIds: ReadonlySet<string>) {
  const seen = new Set<string>();
  return folders
    .map((folder) => ({
      ...folder,
      serverIds: folder.serverIds.filter((id) => {
        if (!serverIds.has(id) || seen.has(id)) return false;
        seen.add(id);
        return true;
      }),
    }))
    .filter((folder) => folder.serverIds.length >= 2);
}

/** Takes one server out of whatever folder it's in. */
export function withoutServer(folders: ServerFolder[], serverId: string) {
  return folders
    .map((folder) => ({ ...folder, serverIds: folder.serverIds.filter((id) => id !== serverId) }))
    .filter((folder) => folder.serverIds.length >= 2);
}

/**
 * Puts `draggedId` together with `targetId` (a server or a folder id). Returns the new folders and the
 * id of a folder that was just created (so it can be named), if any.
 */
export function mergeIntoFolder(folders: ServerFolder[], draggedId: string, targetId: string, newId: string) {
  const without = withoutServer(folders, draggedId);
  const targetFolder =
    without.find((folder) => folder.id === targetId) ??
    without.find((folder) => folder.serverIds.includes(targetId));
  if (targetFolder)
    return {
      folders: without.map((folder) =>
        folder.id === targetFolder.id
          ? { ...folder, serverIds: [...folder.serverIds, draggedId], open: true }
          : folder,
      ),
      created: null,
    };
  const folder: ServerFolder = { id: newId, name: '', serverIds: [targetId, draggedId], open: true };
  return { folders: [...without, folder], created: folder.id };
}

export type RailEntry =
  | { kind: 'server'; server: Server; index: number; folderId: string | null }
  | { kind: 'folder'; folder: ServerFolder; servers: Server[] };

/** The top bar's order: servers, with each folder where its first server would be. */
export function railEntries(ordered: Server[], folders: ServerFolder[]): RailEntry[] {
  const folderOf = new Map<string, ServerFolder>();
  for (const folder of folders) for (const id of folder.serverIds) folderOf.set(id, folder);
  const placed = new Set<string>();
  const entries: RailEntry[] = [];
  ordered.forEach((server, index) => {
    const folder = folderOf.get(server.id);
    if (!folder) return void entries.push({ kind: 'server', server, index, folderId: null });
    if (placed.has(folder.id)) return;
    placed.add(folder.id);
    entries.push({
      kind: 'folder',
      folder,
      servers: ordered.filter((entry) => folder.serverIds.includes(entry.id)),
    });
  });
  return entries;
}

export type DropTarget = { id: string; kind: 'server' | 'folder'; zone: 'before' | 'after' | 'merge' };

const HOLD_MS = 220;
const SLOP_PX = 6;

/**
 * Press-and-hold dragging of server tabs. Items carry data-rail-entry={id} and data-rail-kind; the
 * strip is the scroll container. A floating copy follows the pointer along the bar.
 */
export function useServerDrag(
  strip: React.RefObject<HTMLElement | null>,
  onDrop: (draggedId: string, target: DropTarget) => void,
) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const state = useRef<{
    timer: number;
    id: string;
    element: HTMLElement | null;
    startX: number;
    startY: number;
    ghost: HTMLElement | null;
    offsetX: number;
    top: number;
    target: DropTarget | null;
    suppressClick: boolean;
  }>({
    timer: 0,
    id: '',
    element: null,
    startX: 0,
    startY: 0,
    ghost: null,
    offsetX: 0,
    top: 0,
    target: null,
    suppressClick: false,
  });
  const onDropRef = useRef(onDrop);
  useEffect(() => {
    onDropRef.current = onDrop;
  });

  useEffect(() => {
    if (!dragging) return;
    const current = state.current;
    const hitTest = (x: number) => {
      const bar = strip.current;
      if (!bar) return null;
      const candidates = [...bar.querySelectorAll<HTMLElement>('[data-rail-entry]')].filter(
        (element) => element.dataset.railEntry !== current.id && !element.closest('[data-rail-dragging]'),
      );
      for (const element of candidates) {
        const box = element.getBoundingClientRect();
        if (x < box.left || x > box.right) continue;
        const kind = element.dataset.railKind === 'folder' ? 'folder' : 'server';
        const at = (x - box.left) / box.width;
        const zone: DropTarget['zone'] = at < 0.28 ? 'before' : at > 0.72 ? 'after' : 'merge';
        return { id: element.dataset.railEntry!, kind, zone } as DropTarget;
      }
      return null;
    };
    const move = (event: PointerEvent) => {
      const ghost = current.ghost;
      if (ghost) ghost.style.translate = `${event.clientX - current.offsetX}px ${current.top}px`;
      // Near the ends of the bar it scrolls along.
      const bar = strip.current;
      if (bar) {
        const box = bar.getBoundingClientRect();
        if (event.clientX < box.left + 28) bar.scrollLeft -= 10;
        else if (event.clientX > box.right - 28) bar.scrollLeft += 10;
      }
      const next = hitTest(event.clientX);
      const same =
        next?.id === current.target?.id &&
        next?.zone === current.target?.zone &&
        next?.kind === current.target?.kind;
      if (!same) {
        current.target = next;
        setTarget(next);
      }
    };
    const finish = (drop: boolean) => {
      current.ghost?.remove();
      current.ghost = null;
      const dropped = current.target;
      current.target = null;
      setTarget(null);
      setDragging(null);
      current.suppressClick = true;
      window.setTimeout(() => (current.suppressClick = false), 0);
      if (drop && dropped) onDropRef.current(current.id, dropped);
    };
    const up = () => finish(true);
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finish(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', key, true);
    };
  }, [dragging, strip]);

  useEffect(() => () => state.current.ghost?.remove(), []);

  /** Props for one draggable server tab. */
  const bind = (id: string) => ({
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      if (event.button !== 0) return;
      const current = state.current;
      const element = event.currentTarget;
      window.clearTimeout(current.timer);
      current.id = id;
      current.element = element;
      current.startX = event.clientX;
      current.startY = event.clientY;
      current.timer = window.setTimeout(() => {
        const box = element.getBoundingClientRect();
        const ghost = element.cloneNode(true) as HTMLElement;
        Object.assign(ghost.style, {
          position: 'fixed',
          left: '0',
          top: '0',
          width: `${box.width}px`,
          height: `${box.height}px`,
          margin: '0',
          zIndex: '95',
          pointerEvents: 'none',
          translate: `${box.left}px ${box.top}px`,
        });
        ghost.classList.add('rail-drag-ghost');
        ghost.removeAttribute('data-rail-entry');
        document.querySelector('.app-shell')?.appendChild(ghost);
        current.ghost = ghost;
        current.offsetX = current.startX - box.left;
        current.top = box.top;
        setDragging(id);
      }, HOLD_MS);
    },
    onPointerMove(event: ReactPointerEvent<HTMLElement>) {
      const current = state.current;
      if (current.ghost || !current.timer || current.id !== id) return;
      if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) > SLOP_PX) {
        window.clearTimeout(current.timer);
        current.timer = 0;
      }
    },
    onPointerUp() {
      window.clearTimeout(state.current.timer);
      state.current.timer = 0;
    },
    onPointerLeave() {
      if (state.current.ghost) return;
      window.clearTimeout(state.current.timer);
      state.current.timer = 0;
    },
    onClickCapture(event: React.MouseEvent) {
      if (!state.current.suppressClick) return;
      event.preventDefault();
      event.stopPropagation();
    },
  });
  return { dragging, target, bind };
}
