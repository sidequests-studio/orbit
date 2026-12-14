// The 0.59.0 bug list. Item numbers are the reports' numbers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setFriendNames, shownName, withFriendNicknames, withNicknames } from './people';

vi.mock('@sapphi-red/web-noise-suppressor', () => {
  class FakeNode {
    connect(next: unknown) {
      return next;
    }
    disconnect() {}
    destroy() {}
  }
  return {
    GtcrnWorkletNode: FakeNode,
    RnnoiseWorkletNode: FakeNode,
    loadGtcrn: async () => new ArrayBuffer(8),
    loadRnnoise: async () => new ArrayBuffer(8),
  };
});

describe('#2.1 voice isolation survives a microphone restart', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('restarts the noise removal without an audio context (as LiveKit does) and keeps sending sound', async () => {
    const made: { stop: ReturnType<typeof vi.fn> }[] = [];
    class FakeContext {
      state = 'running';
      audioWorklet = { addModule: async () => undefined };
      createMediaStreamSource() {
        return { connect: (next: unknown) => next, disconnect() {} };
      }
      createMediaStreamDestination() {
        const track = { stop: vi.fn(), enabled: true };
        made.push(track);
        return { stream: { getAudioTracks: () => [track] } };
      }
      resume = async () => undefined;
    }
    vi.stubGlobal('AudioContext', FakeContext);
    vi.stubGlobal(
      'GainNode',
      class {
        connect(next: unknown) {
          return next;
        }
        disconnect() {}
      },
    );
    vi.stubGlobal(
      'MediaStream',
      class {
        constructor(public tracks: unknown[]) {}
      },
    );
    const { noiseProcessor } = await import('./noiseRemoval');
    const processor = noiseProcessor('light');
    const raw = {} as MediaStreamTrack;
    await processor.init({
      kind: 'audio',
      track: raw,
      audioContext: new FakeContext() as unknown as AudioContext,
    } as never);
    expect(processor.processedTrack).toBe(made[0]);
    // LiveKit's restart after a new microphone passes no audioContext.
    await processor.restart({ kind: 'audio', track: {} as MediaStreamTrack } as never);
    expect(made[0].stop).toHaveBeenCalled();
    expect(processor.processedTrack).toBe(made[1]);
  });
});

describe('#7 call errors say what happened', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('names the reason a call ended, and says so when the internet dropped', async () => {
    const { callEndedError, directCallLostError, mediaError } = await import('./mediaPreferences');
    vi.stubGlobal('navigator', { onLine: true });
    expect(callEndedError(2)).toMatch(/another window or device/);
    expect(callEndedError(4)).toBe('You were removed from the call.');
    expect(callEndedError(14)).toMatch(/timed out/);
    expect(callEndedError(undefined)).toMatch(/unknown reason/);
    expect(directCallLostError()).toMatch(/Orbit server/);
    expect(
      mediaError(
        Object.assign(new Error('could not establish signal connection'), {
          name: 'ConnectionError',
          reason: 1,
        }),
      ),
    ).toMatch(/Couldn’t reach the call server/);
    expect(mediaError(Object.assign(new Error('x'), { name: 'NotReadableError' }))).toMatch(
      /busy in another app/,
    );
    vi.stubGlobal('navigator', { onLine: false });
    expect(callEndedError(9)).toMatch(/internet connection dropped/);
    expect(directCallLostError()).toMatch(/internet connection dropped/);
  });
});

describe('#8 muting someone’s voice and their soundboard are separate', () => {
  it('keeps both lists, and old saved settings get an empty soundboard list', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    });
    vi.stubGlobal('window', { dispatchEvent: () => true });
    const { readMediaPreferences, saveMediaPreferences } = await import('./mediaPreferences');
    storage.set('nexus-media-preferences:v1:me', JSON.stringify({ mutedUsers: ['a'] }));
    expect(readMediaPreferences('me')).toMatchObject({ mutedUsers: ['a'], soundboardMutedUsers: [] });
    saveMediaPreferences('me', { ...readMediaPreferences('me'), soundboardMutedUsers: ['b', 7 as never] });
    expect(readMediaPreferences('me')).toMatchObject({ mutedUsers: ['a'], soundboardMutedUsers: ['b'] });
    vi.unstubAllGlobals();
  });
});

describe('#2.3 who is talking, from the server', () => {
  it('keeps one list per call and only changes when something changed', async () => {
    const { clearSpeaking, setRoomSpeakers, setSpeaking, useSpeakingNow } = await import('./speakingNow');
    setSpeaking('channel:a', 'u1', true);
    setSpeaking('channel:a', 'u2', true);
    const before = useSpeakingNow.getState();
    setSpeaking('channel:a', 'u1', true);
    expect(useSpeakingNow.getState()).toBe(before);
    setSpeaking('channel:a', 'u1', false);
    expect(useSpeakingNow.getState().rooms).toEqual({ 'channel:a': ['u2'] });
    setRoomSpeakers('channel:a', []);
    expect(useSpeakingNow.getState().rooms).toEqual({});
    setSpeaking('conversation:b', 'u3', true);
    clearSpeaking();
    expect(useSpeakingNow.getState().rooms).toEqual({});
  });
});

describe('#11 a nickname you give a friend shows everywhere, only for you', () => {
  it('replaces their name in the people list and chats, and beats a server nickname', async () => {
    const person = (id: string, displayName: string) => ({ id, displayName, username: id }) as never;
    const data = {
      me: person('me', 'Me'),
      users: [person('bo', 'Bo'), person('cy', 'Cy')],
      conversations: [{ id: 'dm', members: [person('me', 'Me'), person('bo', 'Bo')] }],
      settings: { friendNicknames: { bo: 'Bobby', me: 'Not me' } },
    } as never;
    const named = withFriendNicknames(data) as unknown as {
      users: { id: string; displayName: string; realName?: string }[];
      conversations: { members: { displayName: string }[] }[];
    };
    expect(named.users[0]).toMatchObject({ displayName: 'Bobby', realName: 'Bo' });
    expect(named.users[1]).toMatchObject({ displayName: 'Cy' });
    expect(named.conversations[0].members.map((member) => member.displayName)).toEqual(['Me', 'Bobby']);
    const inServer = withNicknames(named.users as never, { bo: 'Server Bo', cy: 'Server Cy' });
    expect(inServer.map((user) => user.displayName)).toEqual(['Bobby', 'Server Cy']);
    setFriendNames({ bo: 'Bobby' });
    expect(shownName({ id: 'bo', displayName: 'Bo' })).toBe('Bobby');
    expect(shownName({ id: 'cy', displayName: 'Cy' })).toBe('Cy');
    setFriendNames(undefined);
  });
});
