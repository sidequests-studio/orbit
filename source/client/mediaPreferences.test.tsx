// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  DEFAULT_MEDIA_PREFERENCES,
  displayConstraints,
  limitScreenSenders,
  readMediaPreferences,
  saveMediaPreferences,
  useMediaOutput,
  useMediaPreferences,
} from './mediaPreferences';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

test('call preferences remain account scoped, update live, and recover from malformed storage', () => {
  const { result } = renderHook(() => useMediaPreferences('anna'));
  act(() =>
    saveMediaPreferences('anna', {
      ...DEFAULT_MEDIA_PREFERENCES,
      microphoneId: 'anna-mic',
      outputVolume: 35,
      screenPreset: 'sharp',
    }),
  );
  expect(result.current).toMatchObject({ microphoneId: 'anna-mic', outputVolume: 35, screenPreset: 'sharp' });
  expect(readMediaPreferences('anna')).toEqual(result.current);
  expect(readMediaPreferences('ben')).toEqual(DEFAULT_MEDIA_PREFERENCES);
  localStorage.setItem(
    'nexus-media-preferences:v1:ben',
    JSON.stringify({
      outputVolume: 500,
      screenPreset: '__proto__',
      microphoneId: 42,
      noiseSuppression: 'no',
    }),
  );
  expect(readMediaPreferences('ben')).toEqual({ ...DEFAULT_MEDIA_PREFERENCES, outputVolume: 100 });
  localStorage.setItem('nexus-media-preferences:v1:ben', '{bad');
  expect(readMediaPreferences('ben')).toEqual(DEFAULT_MEDIA_PREFERENCES);
});

test('a storage failure does not report an unsaved preference as applied', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('denied');
  });
  expect(() => saveMediaPreferences('anna', { ...DEFAULT_MEDIA_PREFERENCES, outputVolume: 10 })).toThrow(
    'could not save',
  );
  expect(readMediaPreferences('anna').outputVolume).toBe(100);
});

test('the latest output choice wins when speaker changes overlap', async () => {
  let finishFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  const element = document.createElement('audio');
  const setSinkId = vi
    .fn()
    .mockImplementationOnce(() => first)
    .mockResolvedValue(undefined);
  Object.defineProperty(element, 'setSinkId', { value: setSinkId });
  const ref = { current: element };
  const { rerender } = renderHook(({ sink, volume }) => useMediaOutput(ref, sink, volume), {
    initialProps: { sink: 'headphones', volume: 40 },
  });
  rerender({ sink: 'speakers', volume: 20 });
  expect(setSinkId).toHaveBeenCalledTimes(1);
  await act(async () => finishFirst());
  await waitFor(() => expect(setSinkId).toHaveBeenLastCalledWith('speakers'));
  expect(element.volume).toBe(0.2);
});

test('an unavailable speaker reports the fallback and retains output volume', async () => {
  const element = document.createElement('audio');
  const setSinkId = vi.fn().mockRejectedValueOnce(new Error('missing')).mockResolvedValue(undefined);
  Object.defineProperty(element, 'setSinkId', { value: setSinkId });
  const ref = { current: element };
  const { result } = renderHook(() => useMediaOutput(ref, 'missing', 25));
  await waitFor(() => expect(result.current).toContain('Using the system default'));
  expect(setSinkId.mock.calls.map(([id]) => id)).toEqual(['missing', '']);
  expect(element.volume).toBe(0.25);
});

test('screen limits preserve negotiated encodings and do not affect microphone senders', async () => {
  const video = { kind: 'video' } as MediaStreamTrack;
  const audio = { kind: 'audio' } as MediaStreamTrack;
  const setParameters = vi.fn(async () => undefined);
  const audioParameters = vi.fn();
  const emptyParameters = vi.fn();
  const pc = {
    getSenders: () => [
      {
        track: video,
        getParameters: () => ({
          transactionId: 'transaction',
          encodings: [{ rid: 'screen', scaleResolutionDownBy: 1 }],
        }),
        setParameters,
      },
      { track: audio, getParameters: () => ({ encodings: [{}] }), setParameters: audioParameters },
      { track: video, getParameters: () => ({ encodings: [] }), setParameters: emptyParameters },
    ],
  } as unknown as RTCPeerConnection;
  const stream = { getTracks: () => [video, audio] } as unknown as MediaStream;
  await limitScreenSenders(pc, stream, 'low');
  expect(setParameters).toHaveBeenCalledWith({
    transactionId: 'transaction',
    encodings: [{ rid: 'screen', scaleResolutionDownBy: 1, maxBitrate: 1_200_000, maxFramerate: 15, active: true }],
    degradationPreference: 'maintain-resolution',
  });
  expect(audioParameters).not.toHaveBeenCalled();
  expect(emptyParameters).not.toHaveBeenCalled();
  // 0.58.2: someone who hasn't pressed Watch gets no screen video (the encoding is switched off, not renegotiated).
  await limitScreenSenders(pc, stream, 'low', false);
  expect(setParameters).toHaveBeenLastCalledWith(
    expect.objectContaining({ encodings: [expect.objectContaining({ rid: 'screen', active: false })] }),
  );
  expect(audioParameters).not.toHaveBeenCalled();
});

test('concurrent screen limit changes serialize and leave the newest profile applied', async () => {
  const video = { kind: 'video', readyState: 'live' } as MediaStreamTrack;
  const writes: number[] = [];
  let transaction = 0;
  const pc = {
    getSenders: () => [
      {
        track: video,
        getParameters: () => ({ transactionId: String(transaction), encodings: [{}] }),
        setParameters: async (parameters: RTCRtpSendParameters) => {
          await Promise.resolve();
          expect(parameters.transactionId).toBe(String(transaction));
          transaction++;
          writes.push(parameters.encodings[0].maxBitrate!);
        },
      },
    ],
  } as unknown as RTCPeerConnection;
  const stream = { getTracks: () => [video] } as unknown as MediaStream;
  await Promise.all([limitScreenSenders(pc, stream, 'low'), limitScreenSenders(pc, stream, 'motion')]);
  expect(writes).toEqual([1_200_000, 6_000_000]);
});

test('call shortcut, push-to-talk, sound and per-person volume preferences are validated', () => {
  localStorage.setItem(
    'nexus-media-preferences:v1:anna',
    JSON.stringify({
      pushToTalk: true,
      pushToTalkKey: 'F13',
      muteShortcut: 'Ctrl+Alt+KeyM',
      deafenShortcut: 'bad shortcut!',
      globalShortcuts: false,
      callSounds: false,
      userVolumes: { ben: 150, cleo: 900, dan: -5, eve: 'loud' },
    }),
  );
  const preferences = readMediaPreferences('anna');
  expect(preferences).toMatchObject({
    pushToTalk: true,
    pushToTalkKey: 'F13',
    muteShortcut: 'Ctrl+Alt+KeyM',
    deafenShortcut: DEFAULT_MEDIA_PREFERENCES.deafenShortcut,
    globalShortcuts: false,
    callSounds: false,
    userVolumes: { ben: 150, cleo: 200, dan: 0 },
  });
  localStorage.removeItem('nexus-media-preferences:v1:anna');
});

test('shared PC sound skips voice processing', () => {
  expect(displayConstraints({ ...DEFAULT_MEDIA_PREFERENCES, systemAudio: true }).audio).toMatchObject({
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  });
  expect(displayConstraints({ ...DEFAULT_MEDIA_PREFERENCES, systemAudio: false }).audio).toBe(false);
});

test('0.71: on a touch device noise removal starts off (a phone choked on the neural filter); a choice stays', () => {
  const coarse = vi.fn((query: string) => ({ matches: query === '(pointer: coarse)' }) as MediaQueryList);
  vi.stubGlobal('matchMedia', coarse);
  localStorage.removeItem('nexus:media-preferences:phone-user');
  expect(readMediaPreferences('phone-user').noiseRemoval).toBe('off');
  saveMediaPreferences('phone-user', { ...readMediaPreferences('phone-user'), noiseRemoval: 'light' });
  expect(readMediaPreferences('phone-user').noiseRemoval).toBe('light');
  vi.stubGlobal('matchMedia', () => ({ matches: false }) as MediaQueryList);
  expect(readMediaPreferences('desk-user').noiseRemoval).toBe('strong');
  vi.unstubAllGlobals();
});
