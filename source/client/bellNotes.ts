// 0.59: small notes that drop from the bell (a reminder came due, a friend's birthday …).
import { create } from 'zustand';

export type BellNote = {
  id: string;
  kind: 'reminder' | 'birthday' | 'update' | 'security' | 'event';
  title: string;
  text: string;
  /** What "Open" does (go to the chat the reminder was set in …). */
  open?: () => void;
};
export const useBellNotes = create<{ notes: BellNote[] }>(() => ({ notes: [] }));
export function addBellNote(note: BellNote) {
  useBellNotes.setState((state) => ({
    notes: [...state.notes.filter((entry) => entry.id !== note.id), note].slice(-5),
  }));
}
export function dismissBellNote(id: string) {
  useBellNotes.setState((state) => ({ notes: state.notes.filter((entry) => entry.id !== id) }));
}
