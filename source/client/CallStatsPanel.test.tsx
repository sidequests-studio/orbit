// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CallStatsPanel } from './CallStatsPanel';
import type { CallPeerStats } from './useCall';
import { readShareStats } from './sfuStats';

afterEach(cleanup);

function peer(peerId: string, changes: Partial<CallPeerStats> = {}): CallPeerStats {
  return {
    peerId,
    connectionState: 'connected',
    sampledAt: 1,
    rttMs: 23,
    incomingKbps: 480,
    outgoingKbps: 120,
    incomingLossPercent: 0,
    unavailable: false,
    ...changes,
  };
}

describe('0.61 your screen share', () => {
  it('reads the biggest outgoing video and says what holds it back', () => {
    const report = new Map<string, unknown>([
      ['a', { type: 'outbound-rtp', kind: 'audio', id: 'a' }],
      [
        'b',
        {
          type: 'outbound-rtp',
          kind: 'video',
          id: 'b',
          frameWidth: 320,
          frameHeight: 180,
          framesPerSecond: 30,
        },
      ],
      [
        'c',
        {
          type: 'outbound-rtp',
          kind: 'video',
          id: 'c',
          frameWidth: 1280,
          frameHeight: 720,
          framesPerSecond: 12,
          qualityLimitationReason: 'cpu',
          codecId: 'k',
          powerEfficientEncoder: false,
        },
      ],
      ['k', { type: 'codec', id: 'k', mimeType: 'video/VP8' }],
    ]) as unknown as RTCStatsReport;
    const stats = readShareStats(report);
    expect(stats).toEqual({ width: 1280, height: 720, fps: 12, limit: 'cpu', codec: 'VP8', hardware: false });
    expect(readShareStats(new Map() as unknown as RTCStatsReport)).toBeNull();
    render(<CallStatsPanel peerStats={{}} shareStats={stats} defaultOpen />);
    expect(screen.getByLabelText('Your screen share').textContent).toBe(
      'Your screen share: 1280×720 · 12 fps · held back by: your processor · VP8',
    );
  });

  it('0.61.2: says when the graphics card encodes the share', () => {
    render(
      <CallStatsPanel
        peerStats={{}}
        shareStats={{ width: 1920, height: 1080, fps: 60, limit: 'none', codec: 'AV1', hardware: true }}
        defaultOpen
      />,
    );
    expect(screen.getByLabelText('Your screen share').textContent).toBe(
      'Your screen share: 1920×1080 · 60 fps · held back by: nothing · AV1 on the graphics card',
    );
  });
});

describe('CallStatsPanel', () => {
  it('explains the empty state and opens from its summary', async () => {
    render(<CallStatsPanel peerStats={{}} />);

    const details = screen.getByText('Connection details').closest('details');
    expect(details?.open).toBe(false);
    await userEvent.click(screen.getByText('Connection details'));
    expect(details?.open).toBe(true);
    expect(screen.getByText(/Statistics appear when another participant joins/)).toBeTruthy();
  });

  it('labels peers accessibly and distinguishes live, waiting, and unavailable statistics', async () => {
    const { rerender } = render(
      <CallStatsPanel
        peerStats={{
          zed: peer('zed'),
          anna: peer('anna', { connectionState: 'connecting', sampledAt: null }),
        }}
        peerLabels={{ anna: 'Anna', zed: 'Zed' }}
      />,
    );
    await userEvent.click(screen.getByText('Connection details · 2 peers'));

    const sections = screen.getAllByRole('region');
    expect(sections.map((section) => section.getAttribute('aria-label'))).toEqual([
      'Connection to Anna',
      'Connection to Zed',
    ]);
    expect(within(sections[0]).getByText('Connecting')).toBeTruthy();
    expect(within(sections[0]).getByText('Waiting for the media connection.')).toBeTruthy();
    expect(within(sections[1]).getByText('23 ms')).toBeTruthy();
    expect(within(sections[1]).getByText('480 kbps')).toBeTruthy();
    expect(within(sections[1]).getByText('0 %')).toBeTruthy();

    rerender(
      <CallStatsPanel
        peerStats={{ zed: peer('zed', { unavailable: true }), anna: peer('anna', { sampledAt: null }) }}
        peerLabels={{ anna: 'Anna', zed: 'Zed' }}
      />,
    );
    expect(
      within(screen.getByRole('region', { name: 'Connection to Anna' })).getByText('Collecting statistics…'),
    ).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: 'Connection to Zed' })).getByText(
        'Connection statistics are unavailable in this session.',
      ),
    ).toBeTruthy();
  });

  it('identifies SFU measurements as received media rather than direct peer statistics', async () => {
    const { rerender } = render(
      <CallStatsPanel
        peerStats={{
          anna: peer('anna', {
            transport: 'sfu',
            incomingKbps: 8,
            incomingLossPercent: 10,
            outgoingKbps: null,
            rttMs: null,
          }),
        }}
        peerLabels={{ anna: 'Anna' }}
      />,
    );
    await userEvent.click(screen.getByText('Connection details · 1 peer'));
    const section = screen.getByRole('region', { name: 'Media from Anna' });
    expect(within(section).getByText('8 kbps')).toBeTruthy();
    expect(within(section).getByText('10 %')).toBeTruthy();
    expect(within(section).getByText(/Media arrives through the call server/)).toBeTruthy();

    rerender(
      <CallStatsPanel
        peerStats={{ anna: peer('anna', { transport: 'sfu', sampledAt: null, unavailable: false }) }}
        peerLabels={{ anna: 'Anna' }}
      />,
    );
    expect(within(section).getByText('Waiting for media statistics…')).toBeTruthy();

    rerender(
      <CallStatsPanel
        peerStats={{ anna: peer('anna', { transport: 'sfu', sampledAt: null, unavailable: true }) }}
        peerLabels={{ anna: 'Anna' }}
      />,
    );
    expect(within(section).getByText('Received-media measurements are unavailable right now.')).toBeTruthy();
  });
});
