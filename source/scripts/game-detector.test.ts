import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
const require = createRequire(import.meta.url);
const { matchGame, detectorScript } = require('../electron/game-detector.cjs');
// The detectors read Windows paths (they run only in the Windows app); GitHub's checks run on Linux.
const WINDOWS = process.platform === 'win32';

test.skipIf(!WINDOWS)('0.57: running programs are matched to Steam and Epic games, a few known games, and nothing else', () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-games-'));
  try {
    const steamapps = join(root, 'Steam', 'steamapps');
    mkdirSync(join(steamapps, 'common', 'Counter-Strike Global Offensive', 'game', 'bin'), {
      recursive: true,
    });
    writeFileSync(
      join(steamapps, 'appmanifest_730.acf'),
      '"AppState"\n{\n\t"appid"\t\t"730"\n\t"name"\t\t"Counter-Strike 2"\n\t"installdir"\t\t"Counter-Strike Global Offensive"\n}\n',
    );
    writeFileSync(
      join(steamapps, 'appmanifest_228980.acf'),
      '"AppState"\n{\n\t"appid"\t\t"228980"\n\t"name"\t\t"Steamworks Common Redistributables"\n\t"installdir"\t\t"Steamworks Shared"\n}\n',
    );
    const steam = new Map();
    const epic = [
      {
        key: 'epic:Fortnite',
        name: 'Fortnite',
        folder: join(root, 'Epic Games', 'Fortnite').toLowerCase() + '\\',
      },
    ];
    const cs2 = join(
      steamapps,
      'common',
      'Counter-Strike Global Offensive',
      'game',
      'bin',
      'win64',
      'cs2.exe',
    );
    expect(matchGame(cs2, steam, epic)).toEqual({
      key: 'steam:730',
      name: 'Counter-Strike 2',
      storeUrl: 'https://store.steampowered.com/app/730',
    });
    expect(matchGame(join(steamapps, 'common', 'Steamworks Shared', 'redist.exe'), steam, epic)).toBeNull();
    expect(
      matchGame(
        join(root, 'Epic Games', 'Fortnite', 'FortniteGame', 'Binaries', 'FortniteClient.exe'),
        steam,
        epic,
      ),
    ).toEqual({
      key: 'epic:Fortnite',
      name: 'Fortnite',
      storeUrl: 'https://store.epicgames.com/browse?q=Fortnite',
    });
    expect(
      matchGame(
        'C:\\Riot Games\\VALORANT\\live\\ShooterGame\\Binaries\\Win64\\VALORANT-Win64-Shipping.exe',
        steam,
        epic,
      ),
    ).toMatchObject({
      key: 'exe:valorant-win64-shipping.exe',
      name: 'VALORANT',
    });
    expect(
      matchGame('C:\\Users\\me\\AppData\\Roaming\\.minecraft\\runtime\\java\\bin\\javaw.exe', steam, epic),
    ).toMatchObject({
      name: 'Minecraft',
    });
    expect(matchGame('C:\\Program Files\\Java\\bin\\javaw.exe', steam, epic)).toBeNull();
    expect(matchGame('C:\\Windows\\System32\\notepad.exe', steam, epic)).toBeNull();
    expect(matchGame('C:\\Program Files (x86)\\Steam\\steam.exe', steam, epic)).toBeNull();
  } finally {
    removeTestTempDirectory(root);
  }
});

test.skipIf(!WINDOWS)('session 1 (#21, #22): games from the other launchers are found; Wallpaper Engine, OBS, launchers and anti-cheat are not', () => {
  const steam = new Map();
  const at = (...parts: string[]) => ['C:', ...parts].join(String.fromCharCode(92));
  expect(
    matchGame(
      at('Program Files (x86)', 'GOG Galaxy', 'Games', 'Stardew Valley', 'Stardew Valley.exe'),
      steam,
      [],
    ),
  ).toEqual({
    key: 'folder:stardew valley',
    name: 'Stardew Valley',
    storeUrl: 'https://www.gog.com/en/games?query=Stardew%20Valley',
  });
  expect(matchGame(at('XboxGames', 'Halo Infinite', 'Content', 'HaloInfinite.exe'), steam, [])).toMatchObject(
    { name: 'Halo Infinite' },
  );
  expect(
    matchGame(
      at(
        'Program Files (x86)',
        'Ubisoft',
        'Ubisoft Game Launcher',
        'games',
        'Rainbow Six Siege',
        'RainbowSix.exe',
      ),
      steam,
      [],
    ),
  ).toMatchObject({ name: 'Rainbow Six Siege' });
  expect(
    matchGame(at('Program Files', 'EA Games', 'Battlefield 2042', 'BF2042.exe'), steam, []),
  ).toMatchObject({ name: 'Battlefield 2042' });
  expect(
    matchGame(at('Program Files', 'Rockstar Games', 'Red Dead Redemption 2', 'RDR2.exe'), steam, []),
  ).toMatchObject({
    name: 'Red Dead Redemption 2',
  });
  expect(matchGame(at('Riot Games', 'League of Legends', 'LeagueClient.exe'), steam, [])).toMatchObject({
    name: 'League of Legends',
  });
  expect(
    matchGame(at('Program Files (x86)', 'Overwatch', '_retail_', 'Overwatch.exe'), steam, []),
  ).toMatchObject({ name: 'Overwatch 2' });
  // Not games.
  expect(matchGame(at('Riot Games', 'Riot Client', 'RiotClientServices.exe'), steam, [])).toBeNull();
  expect(matchGame(at('Program Files', 'Rockstar Games', 'Launcher', 'Launcher.exe'), steam, [])).toBeNull();
  expect(matchGame(at('Program Files', 'OBS Studio', 'bin', '64bit', 'obs64.exe'), steam, [])).toBeNull();
  expect(
    matchGame(
      at('Program Files', 'Rockstar Games', 'GTA V', 'EasyAntiCheat', 'EasyAntiCheat_EOS_Setup.exe'),
      steam,
      [],
    ),
  ).toBeNull();
  expect(
    matchGame(at('Games', 'steamapps', 'common', 'wallpaper_engine', 'wallpaper64.exe'), steam, []),
  ).toBeNull();
});

test('session 1 (#22): Steam tools like Wallpaper Engine are not games, even with an unusual program name', () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-games-tools-'));
  try {
    const steamapps = join(root, 'steamapps');
    mkdirSync(join(steamapps, 'common', 'wallpaper_engine'), { recursive: true });
    writeFileSync(
      join(steamapps, 'appmanifest_431960.acf'),
      '"AppState"\n{\n\t"appid"\t\t"431960"\n\t"name"\t\t"Wallpaper Engine"\n\t"installdir"\t\t"wallpaper_engine"\n}\n',
    );
    expect(
      matchGame(join(steamapps, 'common', 'wallpaper_engine', 'launcher2.exe'), new Map(), []),
    ).toBeNull();
  } finally {
    removeTestTempDirectory(root);
  }
});

test('0.58 (session 2 #4): games run as administrator are asked for their path; a bare name still finds known games', () => {
  const script = detectorScript(4321);
  expect(script).toContain('Get-Process -Id 4321');
  expect(script).toContain('QueryFullProcessImageName');
  // 0.61: Windows' process list (not WMI); the "limited" path question, then the program's name; each entry released.
  expect(script).toContain('[Diagnostics.Process]::GetProcesses()');
  expect(script).not.toContain('Get-CimInstance');
  expect(script).toMatch(/if \(\$q\) \{ \$x = \[Orbit\.Paths\]::Of\(\[uint32\]\$_\.Id\) \}.*if \(\$x\) \{ \$x \} else \{ \$_\.ProcessName \+ '\.exe' \}; \$_\.Dispose\(\)/);
  const none = new Map();
  expect(matchGame('RobloxPlayerBeta.exe', none, [])).toMatchObject({ name: 'Roblox' });
  expect(matchGame('svchost.exe', none, [])).toBeNull();
});

test.skipIf(!WINDOWS)('0.60 bugs (#1): anti-cheat launchers are not the game, and the game program takes over once the launcher quits', () => {
  const epic = [{ key: 'epic:Sugar', name: 'Rocket League', folder: 'c:\\games\\rocketleague\\' }];
  const steam = new Map();
  for (const helper of [
    'C:\\Games\\rocketleague\\start_protected_game.exe',
    'C:\\Games\\rocketleague\\RocketLeague_EAC.exe',
    'C:\\Games\\rocketleague\\EasyAntiCheat\\EasyAntiCheat_EOS_Setup.exe',
    'C:\\Games\\rocketleague\\EasyAntiCheat\\Launcher\\Start.exe',
  ])
    expect(matchGame(helper, steam, epic)).toBeNull();
  const game = 'C:\\Games\\rocketleague\\Binaries\\Win64\\RocketLeague.exe';
  expect(matchGame(game, steam, epic)).toMatchObject({ key: 'epic:Sugar' });
  const { pickGame } = require('../electron/game-detector.cjs');
  const launcher = { key: 'epic:Sugar', name: 'Rocket League', exe: 'C:\\Games\\rocketleague\\Launch.exe' };
  const real = { ...launcher, exe: game };
  // The program it was first seen in keeps it while it runs; once it's gone, the game's own program.
  expect(pickGame([launcher, real], launcher)).toBe(launcher);
  expect(pickGame([real], launcher)).toBe(real);
  // Two games: the one already shown stays.
  const other = { key: 'steam:1', name: 'Other', exe: 'C:\\Other\\other.exe' };
  expect(pickGame([other, real], real)).toBe(real);
  expect(pickGame([other], real)).toBe(other);
  expect(pickGame([], real)).toBeNull();
});
