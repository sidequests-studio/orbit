// 0.63 (Day 3): the game and music detectors share one PowerShell helper (electron/desktop-helper.cjs).
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
const require = createRequire(import.meta.url);
const { createDesktopHelper, helperScript } = require('../electron/desktop-helper.cjs');
const { createGameDetector, GAME_SCAN } = require('../electron/game-detector.cjs');
const { createMusicDetector, MUSIC_CHECK } = require('../electron/music-detector.cjs');
// The detectors read Windows paths (they run only in the Windows app); GitHub's checks run on Linux.
const WINDOWS = process.platform === 'win32';

type Fake = EventEmitter & { stdout: EventEmitter & { setEncoding: () => void }; kill: () => void; killed: boolean; script: string };
function fakeSpawn() {
  const started: Fake[] = [];
  const spawn = (_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: Object.assign(new EventEmitter(), { setEncoding: () => undefined }),
      killed: false,
      script: args.at(-1)!,
      kill() {
        child.killed = true;
      },
    }) as Fake;
    started.push(child);
    return child;
  };
  return { spawn, started };
}

test.skipIf(!WINDOWS)('one helper serves both detectors; each gets only its own lines', () => {
  const { spawn, started } = fakeSpawn();
  const helper = createDesktopHelper(spawn);
  const games: unknown[] = [];
  const songs: unknown[] = [];
  const gameDetector = createGameDetector((game: unknown) => games.push(game), helper);
  const musicDetector = createMusicDetector((song: unknown) => songs.push(song), helper);
  gameDetector.start();
  musicDetector.start();
  // Starting the second detector restarts the one helper with both parts; never two at once.
  expect(started).toHaveLength(2);
  expect(started[0].killed).toBe(true);
  const live = started[1];
  expect(live.script).toContain(GAME_SCAN);
  expect(live.script).toContain(MUSIC_CHECK);
  gameDetector.start(); // already running: nothing new
  expect(started).toHaveLength(2);

  live.stdout.emit('data', 'g["C:\\\\Games\\\\osu!\\\\osu!.exe","explorer.exe"]\nm{"title":"Song","art');
  live.stdout.emit('data', 'ist":"Band"}\n');
  expect(games).toMatchObject([{ name: 'osu!' }]);
  expect(songs).toEqual([{ title: 'Song', artist: 'Band' }]);

  // Music off: the helper goes on with programs only; everything off: no helper.
  musicDetector.stop();
  expect(started).toHaveLength(3);
  expect(started[2].script).not.toContain(MUSIC_CHECK);
  expect(songs.at(-1)).toBeNull();
  gameDetector.stop();
  expect(started[2].killed).toBe(true);
  expect(started).toHaveLength(3);
});

test('the helper scans programs every second round (20 s) and checks the song every round (10 s)', () => {
  const script = helperScript(4321, ['games', 'music']);
  expect(script).toContain('Get-Process -Id 4321');
  expect(script).toContain('if ($n % 2 -eq 0) {');
  expect(script).toContain('Start-Sleep -Seconds 10');
  expect(helperScript(4321, ['music'])).not.toContain('Orbit.Paths');
});
