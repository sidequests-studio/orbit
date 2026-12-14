// 0.40: whose screen share you have open right now. The call screen sets it; your voice status
// carries it to the server, so the person sharing sees who's watching.
import { create } from 'zustand';

export const useWatching = create<{ userId: string | null; set: (userId: string | null) => void }>((set) => ({
  userId: null,
  set: (userId) => set((state) => (state.userId === userId ? state : { userId })),
}));
