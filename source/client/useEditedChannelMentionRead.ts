import { canMarkRead } from './desktop';
import { useEffect, useRef } from 'react';
import { post } from './api';

type EditedChannelMention = { id: string; sequence: number } | null;

export function useEditedChannelMentionRead(
  channelId: string | null,
  mention: EditedChannelMention,
  deferRead: boolean,
  onRead: () => void,
) {
  const onReadRef = useRef(onRead);
  useEffect(() => {
    onReadRef.current = onRead;
  }, [onRead]);

  useEffect(() => {
    if (!channelId || mention?.id !== channelId || deferRead) return;
    let done = false;
    let inFlight = false;
    const acknowledge = () => {
      if (done || inFlight || !canMarkRead()) return;
      inFlight = true;
      void post(`/reads/channel/${channelId}`, {})
        .then(() => {
          done = true;
          onReadRef.current();
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };
    acknowledge();
    document.addEventListener('visibilitychange', acknowledge);
    window.addEventListener('online', acknowledge);
    return () => {
      document.removeEventListener('visibilitychange', acknowledge);
      window.removeEventListener('online', acknowledge);
    };
  }, [channelId, mention, deferRead]);
}
