import { describe, expect, it } from 'vitest';
import { readShareRoom, sampleSfuInbound, shareStuck, type ShareStats } from './sfuStats';

function report(
  timestamp: number,
  bytesReceived: number,
  packetsReceived: number,
  packetsLost: number,
): RTCStatsReport {
  return new Map([
    [
      'inbound',
      {
        id: 'inbound',
        type: 'inbound-rtp',
        timestamp,
        bytesReceived,
        packetsReceived,
        packetsLost,
      },
    ],
  ]) as unknown as RTCStatsReport;
}

describe('LiveKit received-media statistics', () => {
  it('combines subscribed tracks while keeping same-named RTC stats separate', () => {
    const first = sampleSfuInbound(
      [
        { trackSid: 'audio', report: report(1_000, 1_000, 100, 0) },
        { trackSid: 'video', report: report(1_000, 2_000, 100, 0) },
      ],
      new Map(),
    );
    expect(first.hasInbound).toBe(true);
    expect(first.incomingKbps).toBeNull();
    expect(first.counters.size).toBe(2);

    const second = sampleSfuInbound(
      [
        { trackSid: 'audio', report: report(3_000, 3_000, 190, 10) },
        { trackSid: 'video', report: report(3_000, 6_000, 200, 0) },
      ],
      first.counters,
    );
    expect(second.hasRate).toBe(true);
    expect(second.incomingKbps).toBe(24);
    expect(second.incomingLossPercent).toBe(5);
  });

  it('does not report negative rates when an RTC counter resets', () => {
    const first = sampleSfuInbound([{ trackSid: 'audio', report: report(1_000, 8_000, 200, 20) }], new Map());
    const reset = sampleSfuInbound([{ trackSid: 'audio', report: report(2_000, 200, 4, 0) }], first.counters);
    expect(reset.hasRate).toBe(false);
    expect(reset.incomingKbps).toBeNull();
    expect(reset.incomingLossPercent).toBeNull();
  });
});

describe('0.68.2: a screen share that stays small', () => {
  const sent = (width: number, limit: string, fps: number | null = 30): ShareStats => ({
    width,
    height: (width * 9) / 16,
    fps,
    limit,
  });
  it('reads what is captured and how much the connection could send', () => {
    const stats = new Map<string, object>([
      ['source', { id: 'source', type: 'media-source', kind: 'video', width: 1280, height: 720 }],
      ['pair', { id: 'pair', type: 'candidate-pair', nominated: true, availableOutgoingBitrate: 5_476_000 }],
      ['other', { id: 'other', type: 'candidate-pair', nominated: false, availableOutgoingBitrate: 1 }],
    ]) as unknown as RTCStatsReport;
    expect(readShareRoom(stats)).toEqual({ capturedWidth: 1280, availableBps: 5_476_000 });
  });
  it('calls the measured case stuck: 320×180 sent from 1280×720 with 5.4 Mbps free, still "bandwidth"', () => {
    const room = { capturedWidth: 1280, availableBps: 5_476_000 };
    expect(shareStuck(sent(320, 'bandwidth'), room, 2_500_000)).toBe('stuck');
    expect(shareStuck(sent(320, 'none'), { ...room, availableBps: null }, 2_500_000)).toBe('stuck');
  });
  it('leaves a share alone when it is near full size, really short of bandwidth, or nobody watches', () => {
    const room = { capturedWidth: 1280, availableBps: 600_000 };
    expect(shareStuck(sent(1280, 'bandwidth'), room, 2_500_000)).toBe('fine');
    expect(shareStuck(sent(960, 'bandwidth'), room, 2_500_000)).toBe('fine');
    expect(shareStuck(sent(320, 'bandwidth'), room, 2_500_000)).toBe('small');
    expect(shareStuck(sent(320, 'cpu'), room, 2_500_000)).toBe('small');
    expect(shareStuck(sent(320, 'bandwidth', null), room, 2_500_000)).toBe('fine');
    expect(shareStuck(null, room, 2_500_000)).toBe('fine');
  });
});
