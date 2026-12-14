// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MediaSettings } from './MediaSettings';
import { readMediaPreferences, saveMediaPreferences } from './mediaPreferences';
import { isCapturingShortcut, setGlobalShortcutStatus } from './keybinds';

const getUserMedia = vi.fn();
const enumerateDevices = vi.fn(async () => [
  { kind: 'audioinput', deviceId: 'usb-mic', label: 'USB Microphone' },
  { kind: 'videoinput', deviceId: 'webcam', label: 'Webcam' },
  { kind: 'audiooutput', deviceId: 'headphones', label: 'Headphones' },
]);
let originalMediaDevices: PropertyDescriptor | undefined;
beforeEach(() => {
  originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

test('opening settings does not capture devices and saving keeps preferences with one account', async () => {
  const notify = vi.fn();
  render(<MediaSettings userId="anna" notify={notify} />);
  await screen.findByRole('option', { name: 'USB Microphone' });
  expect(getUserMedia).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Microphone'), { target: { value: 'usb-mic' } });
  fireEvent.change(screen.getByLabelText('Speakers'), { target: { value: 'headphones' } });
  fireEvent.change(screen.getByLabelText('Call output volume'), { target: { value: '25' } });
  fireEvent.change(screen.getByLabelText('Screen-sharing quality'), { target: { value: 'low' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply call settings' }));
  expect(readMediaPreferences('anna')).toMatchObject({
    microphoneId: 'usb-mic',
    speakerId: 'headphones',
    outputVolume: 25,
    screenPreset: 'low',
  });
  expect(readMediaPreferences('ben').microphoneId).toBe('');
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('saved'));
});

test.each(['microphone', 'camera'] as const)(
  'closing settings stops a late %s permission result',
  async (kind) => {
    let finish!: (value: MediaStream) => void;
    getUserMedia.mockImplementationOnce(
      () =>
        new Promise<MediaStream>((resolve) => {
          finish = resolve;
        }),
    );
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const view = render(<MediaSettings userId="anna" notify={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: `Test ${kind}` }));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => finish(stream));
    expect(track.stop).toHaveBeenCalledTimes(1);
  },
);

test('applying new capture settings lets a call in progress switch devices; other changes do not', async () => {
  const onDevicesChanged = vi.fn();
  render(<MediaSettings userId="anna" notify={vi.fn()} onDevicesChanged={onDevicesChanged} />);
  await screen.findByRole('option', { name: 'USB Microphone' });
  fireEvent.change(screen.getByLabelText('Call output volume'), { target: { value: '40' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply call settings' }));
  expect(onDevicesChanged).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Microphone'), { target: { value: 'usb-mic' } });
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Apply call settings' }));
  expect(onDevicesChanged).toHaveBeenCalledTimes(1);
  expect(readMediaPreferences('anna')).toMatchObject({ microphoneId: 'usb-mic', outputVolume: 40 });
  expect(screen.queryByText('Unsaved changes')).toBeNull();
});

test('applying the form keeps settings changed elsewhere, such as per-person volumes', async () => {
  render(<MediaSettings userId="anna" notify={vi.fn()} />);
  await screen.findByRole('option', { name: 'USB Microphone' });
  act(() => {
    saveMediaPreferences('anna', {
      ...readMediaPreferences('anna'),
      userVolumes: { ben: 150 },
      speakerId: 'headphones',
    });
  });
  expect((screen.getByLabelText('Speakers') as HTMLSelectElement).value).toBe('headphones');
  fireEvent.change(screen.getByLabelText('Call output volume'), { target: { value: '30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply call settings' }));
  expect(readMediaPreferences('anna')).toMatchObject({
    userVolumes: { ben: 150 },
    speakerId: 'headphones',
    outputVolume: 30,
  });
});

test('push-to-talk and its key save right away; Esc cancels recording', async () => {
  render(<MediaSettings userId="anna" notify={vi.fn()} />);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Use push-to-talk' }));
  expect(readMediaPreferences('anna').pushToTalk).toBe(true);
  const recorder = screen.getByRole('button', { name: /^Push-to-talk key/ });
  expect(recorder.textContent).toBe('`');
  fireEvent.click(recorder);
  expect(recorder.textContent).toBe('Press a key…');
  expect(isCapturingShortcut()).toBe(true);
  fireEvent.keyDown(window, { code: 'Escape', key: 'Escape' });
  expect(isCapturingShortcut()).toBe(false);
  expect(readMediaPreferences('anna').pushToTalkKey).toBe('Backquote');
  fireEvent.click(recorder);
  fireEvent.keyDown(window, { code: 'F13', key: 'F13' });
  expect(readMediaPreferences('anna').pushToTalkKey).toBe('F13');
  expect(recorder.textContent).toBe('F13');
  expect(isCapturingShortcut()).toBe(false);
});

test('mute and deafen shortcuts record combinations, refuse clashes and can be cleared', async () => {
  render(<MediaSettings userId="anna" notify={vi.fn()} />);
  const mute = screen.getByRole('button', { name: /^Mute shortcut/ });
  expect(mute.textContent).toBe('Ctrl + Shift + M');
  fireEvent.click(mute);
  fireEvent.keyDown(window, { code: 'ControlLeft', key: 'Control', ctrlKey: true });
  expect(mute.textContent).toBe('Ctrl + …');
  fireEvent.keyDown(window, { code: 'KeyJ', key: 'j', ctrlKey: true, altKey: true });
  expect(readMediaPreferences('anna').muteShortcut).toBe('Ctrl+Alt+KeyJ');
  fireEvent.click(mute);
  fireEvent.keyDown(window, { code: 'KeyD', key: 'D', ctrlKey: true, shiftKey: true });
  expect(screen.getByRole('alert').textContent).toMatch(/already your deafen shortcut/);
  expect(readMediaPreferences('anna').muteShortcut).toBe('Ctrl+Alt+KeyJ');
  fireEvent.click(mute);
  fireEvent.keyDown(window, { code: 'KeyK', key: 'k', ctrlKey: true });
  expect(screen.getByRole('alert').textContent).toMatch(/search/);
  fireEvent.click(screen.getByRole('button', { name: 'Clear deafen shortcut' }));
  expect(readMediaPreferences('anna').deafenShortcut).toBe('');
  expect(screen.getByRole('button', { name: /^Deafen shortcut/ }).textContent).toBe('Not set');
});

test('the background shortcut switch only shows in the desktop app and recording suspends it', async () => {
  const { unmount } = render(<MediaSettings userId="anna" notify={vi.fn()} />);
  expect(
    screen.queryByRole('checkbox', { name: 'Shortcuts work while Orbit is in the background' }),
  ).toBeNull();
  unmount();
  const suspend = vi.fn(async () => undefined);
  Object.defineProperty(window, 'nexusDesktop', {
    configurable: true,
    value: { voiceShortcuts: { suspend, set: vi.fn(), onAction: vi.fn() } },
  });
  try {
    render(<MediaSettings userId="anna" notify={vi.fn()} />);
    const background = screen.getByRole('checkbox', {
      name: 'Shortcuts work while Orbit is in the background',
    });
    expect((background as HTMLInputElement).checked).toBe(true);
    fireEvent.click(background);
    expect(readMediaPreferences('anna').globalShortcuts).toBe(false);
    fireEvent.click(background);
    act(() => setGlobalShortcutStatus({ toggleMute: false, toggleDeafen: true }));
    expect(screen.getByText(/Another app already uses this shortcut/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Deafen shortcut/ }));
    expect(suspend).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(window, { code: 'KeyM', key: 'M', shiftKey: true });
    expect(suspend).toHaveBeenLastCalledWith(false);
    expect(readMediaPreferences('anna').deafenShortcut).toBe('Shift+KeyM');
    expect(screen.getByText(/Add Ctrl, Alt or the Windows key/)).toBeTruthy();
  } finally {
    act(() => setGlobalShortcutStatus({}));
    Reflect.deleteProperty(window, 'nexusDesktop');
  }
});

test('call sounds are part of the applied settings', async () => {
  render(<MediaSettings userId="anna" notify={vi.fn()} />);
  fireEvent.click(screen.getByRole('checkbox', { name: /^Call sounds/ }));
  expect(readMediaPreferences('anna').callSounds).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Apply call settings' }));
  expect(readMediaPreferences('anna').callSounds).toBe(false);
});

test('a camera preview stays local and releases its track when settings closes', async () => {
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  getUserMedia.mockResolvedValueOnce(stream);
  const view = render(<MediaSettings userId="anna" notify={vi.fn()} />);
  await screen.findByRole('option', { name: 'Webcam' });
  fireEvent.change(screen.getByLabelText('Camera'), { target: { value: 'webcam' } });
  fireEvent.click(screen.getByRole('button', { name: 'Test camera' }));
  await waitFor(() => expect(screen.getByLabelText('Local camera preview')).toBeTruthy());
  expect(getUserMedia).toHaveBeenCalledWith(
    expect.objectContaining({
      audio: false,
      video: expect.objectContaining({ deviceId: { exact: 'webcam' } }),
    }),
  );
  expect((screen.getByLabelText('Local camera preview') as HTMLVideoElement).srcObject).toBe(stream);
  view.unmount();
  expect(track.stop).toHaveBeenCalledTimes(1);
});
