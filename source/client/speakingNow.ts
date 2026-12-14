// 0.59 bugs (#2.3): who is talking in each call, as the server relays it, so people outside a call see it too
// (the sidebar under voice channels, the "Call in progress" bar). Its own store, so only those parts redraw.
import { create } from 'zustand';

const NONE: readonly string[] = [];
export const useSpeakingNow = create<{ rooms: Record<string, readonly string[]> }>(() => ({ rooms: {} }));
/** The people talking in a room ('channel:id' / 'conversation:id'). */
export const useRoomSpeakers = (room: string) => useSpeakingNow((state) => state.rooms[room] ?? NONE);

export function setRoomSpeakers(room: string, userIds: string[]) {
  useSpeakingNow.setState((state) => {
    const current = state.rooms[room] ?? NONE;
    if (current.length === userIds.length && userIds.every((id) => current.includes(id))) return state;
    const rooms = { ...state.rooms };
    if (userIds.length) rooms[room] = userIds;
    else delete rooms[room];
    return { rooms };
  });
}
export function setSpeaking(room: string, userId: string, speaking: boolean) {
  const current = useSpeakingNow.getState().rooms[room] ?? NONE;
  if (current.includes(userId) === speaking) return;
  setRoomSpeakers(room, speaking ? [...current, userId] : current.filter((id) => id !== userId));
}
export const clearSpeaking = () => useSpeakingNow.setState({ rooms: {} });
