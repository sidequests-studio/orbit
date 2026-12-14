import type { CallPeerStats } from './useCall';
import type { ShareStats } from './sfuStats';

type Props = {
  peerStats: Record<string, CallPeerStats>;
  peerLabels?: Record<string, string>;
  /** Start expanded, e.g. inside the Connection details dialog. */
  defaultOpen?: boolean;
  /** 0.61: your own screen share as it leaves this PC, while you share (LiveKit calls). */
  shareStats?: ShareStats | null;
};

const HELD_BACK: Record<string, string> = {
  none: 'nothing',
  cpu: 'your processor',
  bandwidth: 'bandwidth (your upload or the chosen quality)',
  other: 'something else',
};

function connectionLabel(state: RTCPeerConnectionState) {
  switch (state) {
    case 'connected':
      return 'Connected';
    case 'connecting':
    case 'new':
      return 'Connecting';
    case 'disconnected':
      return 'Disconnected';
    case 'failed':
      return 'Connection failed';
    case 'closed':
      return 'Closed';
  }
}

function metric(value: number | null, unit: string) {
  return value === null ? 'Unavailable' : `${value.toLocaleString()} ${unit}`;
}

export function CallStatsPanel({
  peerStats,
  peerLabels = {},
  defaultOpen = false,
  shareStats = null,
}: Props) {
  const peers = Object.values(peerStats).sort((a, b) => a.peerId.localeCompare(b.peerId));
  return (
    <details
      open={defaultOpen || undefined}
      className="call-stats"
      style={{
        margin: '8px 0',
        padding: '8px 10px',
        border: '1px solid var(--line)',
        borderRadius: 8,
        background: 'var(--surface)',
        color: 'var(--text)',
        fontSize: 11,
      }}
    >
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
        Connection details {peers.length ? `· ${peers.length} peer${peers.length === 1 ? '' : 's'}` : ''}
      </summary>
      {shareStats && (
        <p aria-label="Your screen share" style={{ margin: '9px 0 0' }}>
          <strong>Your screen share:</strong> {shareStats.width}×{shareStats.height} · {shareStats.fps ?? '–'}{' '}
          fps · held back by: {HELD_BACK[shareStats.limit] ?? shareStats.limit}
          {shareStats.codec && ` · ${shareStats.codec}${shareStats.hardware ? ' on the graphics card' : ''}`}
        </p>
      )}
      {peers.length === 0 ? (
        <p style={{ color: 'var(--muted)', marginBottom: 0 }}>
          No peer connection yet. Statistics appear when another participant joins.
        </p>
      ) : (
        <div style={{ display: 'grid', gap: 8, marginTop: 9 }}>
          {peers.map((peer, index) => {
            const live = peer.connectionState === 'connected';
            return (
              <section
                key={peer.peerId}
                aria-label={`${peer.transport === 'sfu' ? 'Media from' : 'Connection to'} ${peerLabels[peer.peerId] ?? `participant ${index + 2}`}`}
                style={{ padding: 9, border: '1px solid var(--line)', borderRadius: 6 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <strong>{peerLabels[peer.peerId] ?? `Participant ${index + 2}`}</strong>
                  <span style={{ color: 'var(--muted)' }}>{connectionLabel(peer.connectionState)}</span>
                </div>
                {peer.transport === 'sfu' && (
                  <p style={{ color: 'var(--muted)', marginBottom: 0 }}>
                    Media arrives through the call server. Send rate and round trip cannot be assigned to one
                    participant.
                  </p>
                )}
                {!live ? (
                  <p style={{ color: 'var(--muted)', marginBottom: 0 }}>Waiting for the media connection.</p>
                ) : peer.unavailable ? (
                  <p style={{ color: 'var(--muted)', marginBottom: 0 }}>
                    {peer.quality && peer.quality !== 'unknown' ? `Media quality: ${peer.quality}. ` : ''}
                    {peer.transport === 'sfu'
                      ? 'Received-media measurements are unavailable right now.'
                      : 'Connection statistics are unavailable in this session.'}
                  </p>
                ) : peer.sampledAt === null ? (
                  <p style={{ color: 'var(--muted)', marginBottom: 0 }}>
                    {peer.transport === 'sfu' ? 'Waiting for media statistics…' : 'Collecting statistics…'}
                  </p>
                ) : (
                  <dl
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))',
                      columnGap: 12,
                      rowGap: 7,
                      margin: '9px 0 0',
                    }}
                  >
                    <div>
                      <dt style={{ color: 'var(--muted)' }}>Round trip</dt>
                      <dd style={{ margin: 0 }}>{metric(peer.rttMs, 'ms')}</dd>
                    </div>
                    <div>
                      <dt style={{ color: 'var(--muted)' }}>Incoming media</dt>
                      <dd style={{ margin: 0 }}>{metric(peer.incomingKbps, 'kbps')}</dd>
                    </div>
                    <div>
                      <dt style={{ color: 'var(--muted)' }}>Outgoing media</dt>
                      <dd style={{ margin: 0 }}>{metric(peer.outgoingKbps, 'kbps')}</dd>
                    </div>
                    <div>
                      <dt style={{ color: 'var(--muted)' }}>Incoming packet loss</dt>
                      <dd style={{ margin: 0 }}>{metric(peer.incomingLossPercent, '%')}</dd>
                    </div>
                  </dl>
                )}
              </section>
            );
          })}
        </div>
      )}
    </details>
  );
}
