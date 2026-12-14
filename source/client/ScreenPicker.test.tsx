// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { DesktopCaptureSource } from './desktop';
import { ScreenPickerHost, toggleScreenShare } from './ScreenPicker';
import type { HybridCall } from './useHybridCall';

const sources: DesktopCaptureSource[] = [
  { id: 'screen:1:0', name: 'Entire screen', kind: 'screen', displayId: '1', thumbnail: null, icon: null },
  { id: 'window:42:0', name: 'Game window', kind: 'window', displayId: '', thumbnail: null, icon: null },
];
const order: string[] = [];
const desktop = {
  listSources: vi.fn(async () => sources),
  choose: vi.fn(async (value: { id: string; audio: boolean } | null) => {
    order.push(value ? `choose:${value.id}` : 'choose:null');
    return value !== null;
  }),
};
const fakeCall = () =>
  ({
    room: { type: 'conversation', id: 'dm-1', video: false },
    screenSharing: false,
    screenUpdating: false,
    toggleScreen: vi.fn(async () => {
      order.push('toggleScreen');
    }),
  }) as unknown as HybridCall;

beforeEach(() => {
  order.length = 0;
  desktop.listSources.mockClear();
  desktop.choose.mockClear();
  window.nexusDesktop = { screenShare: desktop } as unknown as Window['nexusDesktop'];
});
afterEach(() => {
  cleanup();
  delete window.nexusDesktop;
  sessionStorage.clear();
  localStorage.clear();
});

test('picking a screen stores the one-time choice before asking for the capture', async () => {
  const call = fakeCall();
  render(<ScreenPickerHost call={call} meId="me" />);
  act(() => toggleScreenShare(call));
  const option = await screen.findByRole('radio', { name: 'Entire screen' });
  expect(call.toggleScreen).not.toHaveBeenCalled();
  const goLive = screen.getByRole('button', { name: 'Go live' }) as HTMLButtonElement;
  expect(goLive.disabled).toBe(true);
  fireEvent.click(option);
  fireEvent.click(goLive);
  await waitFor(() => expect(call.toggleScreen).toHaveBeenCalledOnce());
  expect(order).toEqual(['choose:screen:1:0', 'toggleScreen']);
  expect(desktop.choose).toHaveBeenCalledWith({ id: 'screen:1:0', audio: expect.any(Boolean) });
});

test('windows are on their own tab', async () => {
  const call = fakeCall();
  render(<ScreenPickerHost call={call} meId="me" />);
  act(() => toggleScreenShare(call));
  await screen.findByRole('radio', { name: 'Entire screen' });
  expect(screen.queryByRole('radio', { name: 'Game window' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: /Windows/ }));
  expect(await screen.findByRole('radio', { name: 'Game window' })).toBeTruthy();
});

test('cancelling clears any pending choice and never captures', async () => {
  const call = fakeCall();
  render(<ScreenPickerHost call={call} meId="me" />);
  act(() => toggleScreenShare(call));
  await screen.findByRole('radio', { name: 'Entire screen' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(desktop.choose).toHaveBeenCalledWith(null));
  expect(call.toggleScreen).not.toHaveBeenCalled();
});

test('without the desktop app the browser picker is used directly', () => {
  delete window.nexusDesktop;
  const call = fakeCall();
  render(<ScreenPickerHost call={call} meId="me" />);
  act(() => toggleScreenShare(call));
  expect(call.toggleScreen).toHaveBeenCalledOnce();
  expect(screen.queryByRole('radio')).toBeNull();
});
