// 0.81 (release): "(edited)" opens the message's earlier versions. A sealed version is opened on this device by the
// same code as the message (client/api.ts hands every answer to it), checked against the message's author, chat and
// nonce; one that doesn't open says so.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Message } from '../shared/types';
import { api } from './api';
import { Modal } from './ui/Modal';
import './messages081.css';

export type MessageVersion = {
  body: string;
  e2ee?: string;
  /** Set by the opener: 'ok' when this device opened it. */
  sealed?: 'ok' | 'locked' | 'waiting' | 'broken';
  writtenAt: number;
};

export function EditHistoryDialog({ message, onClose }: { message: Message; onClose: () => void }) {
  const versions = useQuery({
    queryKey: ['edit-history', message.id, message.editedAt],
    queryFn: () => api<MessageVersion[]>(`/messages/${message.id}/edits`),
  });
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title="Edit history"
      className="edit-history-dialog"
    >
      {versions.isPending ? (
        <p className="settings-help">Loading…</p>
      ) : versions.isError ? (
        <p className="settings-help">{versions.error.message}</p>
      ) : !versions.data.length ? (
        <p className="settings-help">No earlier versions of this message are kept.</p>
      ) : (
        <ol className="edit-history-list">
          {versions.data.map((version, index) => (
            <li key={`${version.writtenAt}-${index}`}>
              <time dateTime={new Date(version.writtenAt).toISOString()}>
                {new Date(version.writtenAt).toLocaleString()}
              </time>
              {version.e2ee && version.sealed !== 'ok' ? (
                <p className="edit-history-locked">Can&apos;t open this version</p>
              ) : (
                <p className="edit-history-body">{version.body}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

/** The "(edited)" label as a button (hosts that keep edit history). */
export function EditedButton({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="edited-label edited-history-button"
        data-label="(edited)"
        aria-label="Edited. Show edit history"
        title="Show edit history"
        onClick={() => setOpen(true)}
      />
      {open && <EditHistoryDialog message={message} onClose={() => setOpen(false)} />}
    </>
  );
}
