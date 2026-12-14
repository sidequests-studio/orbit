type InboundCounter = {
  timestamp: number;
  bytes: number | null;
  received: number | null;
  lost: number | null;
};

type InboundReport = RTCStats & {
  bytesReceived?: number;
  packetsReceived?: number;
  packetsLost?: number;
};

export type SfuStatsSample = {
  counters: Map<string, InboundCounter>;
  hasInbound: boolean;
  hasRate: boolean;
  incomingKbps: number | null;
  incomingLossPercent: number | null;
};

const finite = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** The receiver report describes media from one participant through the SFU. */
export function sampleSfuInbound(
  reports: Array<{ trackSid: string; report: RTCStatsReport }>,
  previous: Map<string, InboundCounter>,
): SfuStatsSample {
  const counters = new Map<string, InboundCounter>();
  let hasInbound = false;
  let rateCount = 0;
  let incomingBitsPerSecond = 0;
  let receivedDelta = 0;
  let lostDelta = 0;
  let lossCount = 0;

  for (const { trackSid, report } of reports) {
    report.forEach((entry) => {
      if (entry.type !== 'inbound-rtp') return;
      hasInbound = true;
      const stat = entry as InboundReport;
      const key = `${trackSid}:${entry.id}`;
      const current: InboundCounter = {
        timestamp: entry.timestamp,
        bytes: finite(stat.bytesReceived),
        received: finite(stat.packetsReceived),
        lost: finite(stat.packetsLost),
      };
      counters.set(key, current);
      const before = previous.get(key);
      if (!before) return;
      const seconds = (current.timestamp - before.timestamp) / 1000;
      if (!Number.isFinite(seconds) || seconds <= 0) return;
      if (current.bytes !== null && before.bytes !== null && current.bytes >= before.bytes) {
        incomingBitsPerSecond += ((current.bytes - before.bytes) * 8) / seconds;
        rateCount++;
      }
      if (
        current.received !== null &&
        before.received !== null &&
        current.lost !== null &&
        before.lost !== null
      ) {
        const received = current.received - before.received;
        const lost = current.lost - before.lost;
        if (received >= 0 && lost >= 0 && received + lost > 0) {
          receivedDelta += received;
          lostDelta += lost;
          lossCount++;
        }
      }
    });
  }

  return {
    counters,
    hasInbound,
    hasRate: rateCount > 0,
    incomingKbps: rateCount ? Math.round(incomingBitsPerSecond / 100) / 10 : null,
    incomingLossPercent:
      lossCount && receivedDelta + lostDelta > 0
        ? Math.round((lostDelta / (receivedDelta + lostDelta)) * 1000) / 10
        : null,
  };
}

export type ShareStats = {
  width: number;
  height: number;
  fps: number | null;
  limit: string;
  /** 0.61.2: e.g. 'AV1', 'VP8'; `hardware` when the graphics card encodes it. */
  codec?: string;
  hardware?: boolean;
};

/** 0.68.2: what the share captures and how much the connection could send (null when the report doesn't say). */
export type ShareRoom = { capturedWidth: number | null; availableBps: number | null };

export function readShareRoom(report: RTCStatsReport): ShareRoom {
  let capturedWidth: number | null = null;
  let availableBps: number | null = null;
  for (const entry of report.values() as IterableIterator<
    RTCStats & { kind?: string; width?: number; nominated?: boolean; availableOutgoingBitrate?: number }
  >) {
    if (entry.type === 'media-source' && entry.kind === 'video')
      capturedWidth = Math.max(capturedWidth ?? 0, finite(entry.width) ?? 0) || capturedWidth;
    if (entry.type === 'candidate-pair' && entry.nominated)
      availableBps = finite(entry.availableOutgoingBitrate) ?? availableBps;
  }
  return { capturedWidth, availableBps };
}

/** Checks in a row (watchShare looks every 4 s) before a stuck share is reset, and before any small one is. */
export const SHARE_STUCK_CHECKS = 3;
export const SHARE_SMALL_CHECKS = 30;

/**
 * 0.68.2 (bug list: "the quality drops a lot and stays like that until we restart the share"). Measured in Orbit's
 * Electron: with maintain-framerate, Chromium shrank a share to 320×180 when the bandwidth dropped and kept it there
 * once 5.4 Mbps was free again — still saying "held back by bandwidth". 'stuck' = much smaller than captured while
 * nothing holds it back or there's room to send it; 'small' = smaller but really short of bandwidth or processor.
 */
export function shareStuck(
  sent: ShareStats | null,
  room: ShareRoom,
  maxBitrate: number,
): 'stuck' | 'small' | 'fine' {
  // No frames = nobody watching (nothing is encoded), so there's nothing to judge.
  if (!sent?.fps || !room.capturedWidth || sent.width >= room.capturedWidth * 0.75) return 'fine';
  return sent.limit === 'none' || (room.availableBps ?? 0) >= maxBitrate / 2 ? 'stuck' : 'small';
}

/**
 * 0.61 (Day 3): your own screen share as it leaves this PC — size, frames per second and what holds it back
 * (WebRTC's qualityLimitationReason: 'cpu', 'bandwidth', 'other' or 'none'), shown in Connection details.
 */
export function readShareStats(report: RTCStatsReport): ShareStats | null {
  let best: ShareStats | null = null;
  for (const entry of report.values() as IterableIterator<
    RTCStats & {
      kind?: string;
      frameWidth?: number;
      frameHeight?: number;
      framesPerSecond?: number;
      qualityLimitationReason?: string;
      codecId?: string;
      powerEfficientEncoder?: boolean;
    }
  >) {
    const width = finite(entry.frameWidth),
      height = finite(entry.frameHeight);
    if (entry.type !== 'outbound-rtp' || entry.kind !== 'video' || !width || !height) continue;
    if (best && best.width * best.height >= width * height) continue;
    best = {
      width,
      height,
      fps: finite(entry.framesPerSecond),
      limit: entry.qualityLimitationReason ?? 'none',
      codec: (entry.codecId
        ? (report.get(entry.codecId) as { mimeType?: string } | undefined)
        : undefined
      )?.mimeType
        ?.replace(/^video\//i, '')
        .toUpperCase()
        .replace('H264', 'H.264'),
      hardware: entry.powerEfficientEncoder === true,
    };
  }
  return best;
}
