import { canMarkRead } from './desktop';
import { useCallback, useEffect, useRef } from 'react';
import type { Message } from '../shared/types';
import { post } from './api';

function readVersion(message: Message) {
  return `${message.editedAt ?? 0}:${(message.mentions ?? [])
    .map((mention) => `${mention.kind}:${mention.id}:${mention.start}:${mention.end}`)
    .join('|')}`;
}

export function useConversationReceipts(conversationId: string | null, userId: string) {
  const delivered = useRef(new Set<string>());
  const delivering = useRef(new Set<string>());
  const read = useRef(new Map<string, string>());
  const reading = useRef(new Map<string, string>());
  const pendingRead = useRef(new Map<string, string>());
  const readTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushRead = useCallback(async () => {
    if (!conversationId || !pendingRead.current.size || !canMarkRead()) return;
    const entries = [...pendingRead.current.entries()].slice(0, 100);
    const ids = entries.map(([id]) => id);
    entries.forEach(([id, version]) => {
      pendingRead.current.delete(id);
      reading.current.set(id, version);
    });
    try {
      await post(`/reads/conversation/${conversationId}`, { messageIds: ids });
      entries.forEach(([id, version]) => read.current.set(id, version));
      if (pendingRead.current.size) readTimer.current = setTimeout(() => void flushRead(), 100);
    } catch {
      entries.forEach(([id, version]) => {
        if (!pendingRead.current.has(id)) pendingRead.current.set(id, version);
      });
    } finally {
      entries.forEach(([id, version]) => {
        if (reading.current.get(id) === version) reading.current.delete(id);
      });
    }
  }, [conversationId]);

  const markRead = useCallback(
    (message: Message) => {
      const version = readVersion(message);
      if (
        !conversationId ||
        message.scopeType !== 'conversation' ||
        message.scopeId !== conversationId ||
        message.author.id === userId ||
        !canMarkRead() ||
        read.current.get(message.id) === version ||
        reading.current.get(message.id) === version ||
        pendingRead.current.get(message.id) === version
      )
        return;
      pendingRead.current.set(message.id, version);
      if (readTimer.current) clearTimeout(readTimer.current);
      readTimer.current = setTimeout(() => void flushRead(), 100);
    },
    [conversationId, userId, flushRead],
  );

  const acknowledgeDelivered = useCallback(
    (messages: Message[]) => {
      if (!conversationId) return;
      const ids = messages
        .filter(
          (message) =>
            message.scopeType === 'conversation' &&
            message.scopeId === conversationId &&
            message.author.id !== userId &&
            !delivered.current.has(message.id) &&
            !delivering.current.has(message.id),
        )
        .map((message) => message.id);
      for (let index = 0; index < ids.length; index += 100) {
        const batch = ids.slice(index, index + 100);
        batch.forEach((id) => delivering.current.add(id));
        void post(`/receipts/conversation/${conversationId}/delivered`, { messageIds: batch })
          .then(() => batch.forEach((id) => delivered.current.add(id)))
          .catch(() => {})
          .finally(() => batch.forEach((id) => delivering.current.delete(id)));
      }
    },
    [conversationId, userId],
  );

  useEffect(() => {
    const onOnline = () => {
      if (pendingRead.current.size) void flushRead();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onOnline);
      if (readTimer.current) clearTimeout(readTimer.current);
    };
  }, [flushRead]);

  return { acknowledgeDelivered, markRead };
}
