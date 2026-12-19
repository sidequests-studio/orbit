// 1.1 (Linux app): electron/linux-desktop.cjs — the running programs, the song, the helper's timing, the login entry.
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';

const require = createRequire(import.meta.url);
const {
  autostartEntry,
  createLinuxHelper,
  desktopArgument,
  linuxPrograms,
  playingSong,
  setAutostart,
  winePath,
} = require('../electron/linux-desktop.cjs');
const { matchGame } = require('../electron/game-detector.cjs');

test('Windows programs in Wine or Proton are found by their command; Z:\\ is the Linux root', async () => {
  expect(winePath('Z:\\home\\me\\Games\\game.exe')).toBe('/home/me/Games/game.exe');
  expect(winePath('C:\\Riot Games\\VALORANT\\live\\VALORANT.exe')).toBe(
    'C:\\Riot Games\\VALORANT\\live\\VALORANT.exe',
  );
  const proc = mkdtempSync(join(tmpdir(), 'nexus-proc-'));
  try {
    const fakeProcess = (id: string, command: string[]) => {
      mkdirSync(join(proc, id));
      writeFileSync(join(proc, id, 'cmdline'), command.join('\0') + '\0');
    };
    fakeProcess('101', ['Z:\\home\\me\\.local\\share\\Steam\\steamapps\\common\\Hades\\x64\\Hades.exe']);
    fakeProcess('102', ['/usr/bin/bash', '-c', 'echo hi']);
    fakeProcess('103', ['C:\\windows\\system32\\services.exe']);
    mkdirSync(join(proc, 'self'));
    const found = await linuxPrograms(proc);
    expect(found.sort()).toEqual([
      '/home/me/.local/share/Steam/steamapps/common/Hades/x64/Hades.exe',
      'C:\\windows\\system32\\services.exe',
    ]);
    // A native program is found by its own file.
    if (process.platform !== 'win32') {
      mkdirSync(join(proc, '104'));
      symlinkSync('/opt/game/game.x86_64', join(proc, '104', 'exe'));
      expect(await linuxPrograms(proc)).toContain('/opt/game/game.x86_64');
    }
  } finally {
    removeTestTempDirectory(proc);
  }
  expect(await linuxPrograms(join(proc, 'gone'))).toEqual([]);
});

test('Linux games: native Steam games, Proton games, Heroic and Minecraft; never Proton, Wine or its runtimes', () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-linux-games-'));
  try {
    const steamapps = join(root, 'Steam', 'steamapps');
    const manifest = (id: string, name: string, folder: string) => {
      mkdirSync(join(steamapps, 'common', folder), { recursive: true });
      writeFileSync(
        join(steamapps, `appmanifest_${id}.acf`),
        `"AppState"\n{\n\t"appid"\t\t"${id}"\n\t"name"\t\t"${name}"\n\t"installdir"\t\t"${folder}"\n}\n`,
      );
    };
    manifest('1145360', 'Hades', 'Hades');
    manifest('1493710', 'Proton Experimental', 'Proton - Experimental');
    manifest('1628350', 'Steam Linux Runtime 3.0 (sniper)', 'SteamLinuxRuntime_sniper');
    const steam = new Map();
    const at = (...parts: string[]) => [steamapps, 'common', ...parts].join('/');
    expect(matchGame(at('Hades', 'x64', 'Hades.exe'), steam, [])).toMatchObject({
      key: 'steam:1145360',
      name: 'Hades',
    });
    expect(matchGame(at('Hades', 'Hades.x86_64'), steam, [])).toMatchObject({ key: 'steam:1145360' });
    expect(matchGame(at('Proton - Experimental', 'proton'), steam, [])).toBeNull();
    expect(matchGame(at('Proton - Experimental', 'files', 'bin', 'wine64-preloader'), steam, [])).toBeNull();
    expect(
      matchGame(
        at('SteamLinuxRuntime_sniper', 'pressure-vessel', 'bin', 'steam-runtime-launcher'),
        steam,
        [],
      ),
    ).toBeNull();
  } finally {
    removeTestTempDirectory(root);
  }
  const none = new Map();
  // A Wine program keeps Windows' backslashes: its name still finds the known games.
  expect(
    matchGame(
      'C:\\Riot Games\\VALORANT\\live\\ShooterGame\\Binaries\\Win64\\VALORANT-Win64-Shipping.exe',
      none,
      [],
    ),
  ).toMatchObject({ name: 'VALORANT' });
  expect(matchGame('/home/me/Games/Heroic/Hollow Knight/hollow_knight.exe', none, [])).toMatchObject({
    name: 'Hollow Knight',
  });
  expect(
    matchGame('/home/me/Games/Heroic/Prefixes/Hollow Knight/drive_c/windows/system32/explorer.exe', none, []),
  ).toBeNull();
  expect(matchGame('/home/me/.minecraft/runtime/java-runtime-gamma/linux/bin/java', none, [])).toMatchObject({
    name: 'Minecraft',
  });
  expect(matchGame('/usr/bin/java', none, [])).toBeNull();
  expect(matchGame('/usr/bin/wineserver', none, [])).toBeNull();
  expect(matchGame('/usr/lib/firefox/firefox', none, [])).toBeNull();
});

test("the song comes from the first music app that's playing (MPRIS)", async () => {
  const replies: Record<string, unknown> = {
    ListNames: {
      type: 'as',
      data: [['org.freedesktop.DBus', 'org.mpris.MediaPlayer2.vlc', 'org.mpris.MediaPlayer2.spotify']],
    },
    'vlc PlaybackStatus': { type: 's', data: 'Paused' },
    'spotify PlaybackStatus': { type: 's', data: 'Playing' },
    'spotify Metadata': {
      type: 'a{sv}',
      data: {
        'xesam:title': { type: 's', data: 'Song' },
        'xesam:artist': { type: 'as', data: ['One', 'Two'] },
      },
    },
  };
  const run = async (args: string[]) => {
    const key = args[0] === 'call' ? 'ListNames' : `${args[1].split('.').pop()} ${args[4]}`;
    return key in replies ? JSON.stringify(replies[key]) : '';
  };
  expect(await playingSong(run)).toEqual({ title: 'Song', artist: 'One, Two' });
  replies['spotify PlaybackStatus'] = { type: 's', data: 'Stopped' };
  expect(await playingSong(run)).toBeNull();
  // No D-Bus (busctl missing, or no session bus): nothing playing.
  expect(await playingSong(async () => '')).toBeNull();
});

test('the helper sends the programs every second round and the song every round, only for the detectors that ask', async () => {
  vi.useFakeTimers();
  try {
    const programs = vi.fn(async () => ['/opt/game/game']);
    const song = vi.fn(async () => ({ title: 'Song', artist: 'Band' }));
    const helper = createLinuxHelper({ programs, song, every: 1000 });
    const games: string[] = [];
    const music: string[] = [];
    helper.use('games', (line: string) => games.push(line));
    await vi.advanceTimersByTimeAsync(0);
    expect(games).toEqual(['["/opt/game/game"]']);
    expect(song).not.toHaveBeenCalled();
    helper.use('music', (line: string) => music.push(line));
    await vi.advanceTimersByTimeAsync(3000);
    expect(music.length).toBe(4);
    expect(music[0]).toBe('{"title":"Song","artist":"Band"}');
    expect(games.length).toBe(3);
    helper.drop('games');
    helper.drop('music');
    expect(helper.running()).toBe(false);
    const sent = music.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(music.length).toBe(sent);
  } finally {
    vi.useRealTimers();
  }
});

test('the login entry opens Orbit in the background, its path quoted the way desktop entries need', async () => {
  expect(desktopArgument('/home/me/Apps/Orbit-1.1.0.AppImage')).toBe('"/home/me/Apps/Orbit-1.1.0.AppImage"');
  expect(desktopArgument('/home/me/My $Apps/100%/Orbit')).toBe('"/home/me/My \\\\$Apps/100%%/Orbit"');
  expect(() => desktopArgument('/home/me/x\nExec=evil')).toThrow();
  expect(autostartEntry('/opt/Orbit/orbit')).toContain('Exec="/opt/Orbit/orbit" --nexus-background\n');
  const config = mkdtempSync(join(tmpdir(), 'nexus-autostart-'));
  try {
    const file = join(config, 'autostart', 'orbit.desktop');
    await setAutostart(true, '/opt/Orbit/orbit', file);
    expect(readFileSync(file, 'utf8')).toMatch(/^\[Desktop Entry\]\nType=Application\nName=Orbit\n/);
    await setAutostart(false, '/opt/Orbit/orbit', file);
    expect(existsSync(file)).toBe(false);
    await setAutostart(false, '/opt/Orbit/orbit', file);
  } finally {
    removeTestTempDirectory(config);
  }
});
