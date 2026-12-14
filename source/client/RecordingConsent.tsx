// "Nova wants to record this call": the question everyone else in a call must answer before a
// recording can start (session 5 hosts). Any "No" or no answer within a minute cancels it.
import { useEffect, useState } from 'react';
import { CircleDot, ShieldAlert } from 'lucide-react';
import type { Socket } from 'socket.io-client';
import type { User } from '../shared/types';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';

type Ask = {
  requestId: string;
  type: 'channel' | 'conversation';
  id: string;
  requesterId: string;
  at: number;
};

export function RecordingConsentHost({ socket, users }: { socket: Socket | null; users: User[] }) {
  const [asks, setAsks] = useState<Ask[]>([]);
  useEffect(() => {
    if (!socket) return;
    const asked = (ask: Omit<Ask, 'at'>) =>
      setAsks((current) => [
        ...current.filter((entry) => entry.requestId !== ask.requestId),
        { ...ask, at: Date.now() },
      ]);
    const closed = ({ requestId }: { requestId: string }) =>
      setAsks((current) => current.filter((entry) => entry.requestId !== requestId));
    socket.on('recording:asked', asked);
    socket.on('recording:closed', closed);
    return () => {
      socket.off('recording:asked', asked);
      socket.off('recording:closed', closed);
    };
  }, [socket]);
  const ask = asks[0];
  const requester = ask ? users.find((user) => user.id === ask.requesterId) : undefined;
  const answer = (allow: boolean) => {
    if (!ask) return;
    socket?.emit('recording:answer', { requestId: ask.requestId, allow });
    setAsks((current) => current.filter((entry) => entry.requestId !== ask.requestId));
  };
  return (
    <Modal
      open={!!ask}
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
      title="Recording request"
      className="recording-consent"
    >
      {ask && (
        <div className="recording-consent-body">
          <div className="recording-consent-who">
            {requester && <Avatar user={requester} size="large" />}
            <p>
              <strong>{requester?.displayName ?? 'Someone'}</strong> wants to record this call.
            </p>
          </div>
          <div className="recording-consent-risks">
            <ShieldAlert size={18} aria-hidden="true" />
            <ul>
              <li>Everyone's voice, camera and shared screens would be saved on their computer.</li>
              <li>They could keep it or share it with anyone, and it can't be taken back.</li>
              <li>Only say yes if you trust them. Recording only starts if everyone agrees.</li>
            </ul>
          </div>
          <div className="dialog-actions">
            <Button type="button" className="secondary-button" onClick={() => answer(false)}>
              No, don't record
            </Button>
            <Button type="button" className="primary-button" onClick={() => answer(true)}>
              <CircleDot size={15} /> Allow recording
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
