// 0.57 (#1): which game is running on this PC. Every 20 s Windows' own PowerShell lists the paths of running
// programs (nothing extra to install); a path inside a Steam or Epic install folder, or one of a few known
// games, is the game. Only the match leaves this module — never the list of programs.
// Session-1 fixes (#21, #22): also the GOG, Ubisoft, EA, Xbox, Rockstar and Riot game folders and the
// Battle.net games, and never apps that aren't games (Wallpaper Engine, OBS, launchers, crash reporters).
const fs = require('node:fs');
const path = require('node:path');

/** Games outside Steam/Epic, by program name: [name, store page]. */
const KNOWN = {
  'robloxplayerbeta.exe': ['Roblox', 'https://www.roblox.com'],
  'league of legends.exe': ['League of Legends', 'https://www.leagueoflegends.com'],
  'valorant-win64-shipping.exe': ['VALORANT', 'https://playvalorant.com'],
  'minecraft.windows.exe': ['Minecraft', 'https://www.minecraft.net'],
  'overwatch.exe': ['Overwatch 2', 'https://overwatch.blizzard.com'],
  'wow.exe': ['World of Warcraft', 'https://worldofwarcraft.blizzard.com'],
  'gta5.exe': ['Grand Theft Auto V', 'https://www.rockstargames.com/gta-v'],
  'genshinimpact.exe': ['Genshin Impact', 'https://genshin.hoyoverse.com'],
  'osu!.exe': ['osu!', 'https://osu.ppy.sh'],
  'r5apex.exe': ['Apex Legends', 'https://www.ea.com/games/apex-legends'],
  'diablo iv.exe': ['Diablo IV', 'https://diablo4.blizzard.com'],
  'hearthstone.exe': ['Hearthstone', 'https://hearthstone.blizzard.com'],
  'sc2_x64.exe': ['StarCraft II', 'https://starcraft2.blizzard.com'],
  'cod.exe': ['Call of Duty', 'https://www.callofduty.com'],
};
/** Steam "apps" that aren't games: runtimes, redistributables, SteamVR, and tools sold on Steam
 *  (Wallpaper Engine, Soundpad, Lossless Scaling, OBS Studio, Blender, Aseprite, Krita, Crosshair X). */
const STEAM_TOOLS = new Set([
  '228980',
  '250820',
  '1070560',
  '1391110',
  '1628350',
  '431960',
  '629520',
  '993090',
  '1905180',
  '365670',
  '431730',
  '280680',
  '1366800',
]);
/** Programs that are never the game itself, wherever they're installed (1.1: with or without .exe, for Linux). */
const NOT_GAMES =
  /^(wallpaper(32|64)|webwallpaper(32|64)|ui32|obs(32|64)|soundpad|steamwebhelper|unitycrashhandler(32|64)|crashreportclient|crashpad_handler|easyanticheat.*|beservice.*|battleye.*|start_protected_game|.*_eac|eac.*launcher|eosbootstrapper|unrealcefsubprocess|.*uninstall.*|unins\d+|vc_redist.*|dxsetup|riotclient.*|rockstarservice|launcher|socialclubhelper|ealink|eadesktop|eabackgroundservice|ubisoftconnect|upc|uplaywebcore|galaxyclient.*|gamebar.*|wine(64)?(-preloader)?|wineserver|pressure-vessel.*)(\.exe)?$/i;
/** 1.1 (Linux app): Steam's own Linux tools — Proton and its runtimes — run every Windows game but aren't games. */
const STEAM_LINUX_TOOLS = /^(proton\b|steam linux runtime|steamlinuxruntime)/i;
/** Game folders of the other launchers: the folder under it is the game (its name is the folder's). */
const search = (base) => (name) => `${base}${encodeURIComponent(name)}`;
const LIBRARIES = [
  {
    pattern: /[\\/]gog galaxy[\\/]games[\\/]([^\\/]+)[\\/]/i,
    store: search('https://www.gog.com/en/games?query='),
  },
  { pattern: /[\\/]gog games[\\/]([^\\/]+)[\\/]/i, store: search('https://www.gog.com/en/games?query=') },
  {
    pattern: /[\\/]ubisoft game launcher[\\/]games[\\/]([^\\/]+)[\\/]/i,
    store: search('https://store.ubisoft.com/search?q='),
  },
  { pattern: /[\\/](?:ea games|origin games)[\\/]([^\\/]+)[\\/]/i, store: () => 'https://www.ea.com/games' },
  { pattern: /[\\/]xboxgames[\\/]([^\\/]+)[\\/]/i, store: search('https://www.xbox.com/en-US/search?q=') },
  // 1.1 (Linux app): Heroic, the Linux launcher for Epic and GOG games (~/Games/Heroic/<game>/).
  {
    pattern: /[\\/]games[\\/]heroic[\\/]([^\\/]+)[\\/]/i,
    skip: /^prefixes$/i,
    store: search('https://store.epicgames.com/browse?q='),
  },
  {
    pattern: /[\\/]rockstar games[\\/]([^\\/]+)[\\/]/i,
    skip: /^(launcher|social club)$/i,
    store: () => 'https://www.rockstargames.com/games',
  },
  {
    pattern: /[\\/]riot games[\\/]([^\\/]+)[\\/]/i,
    skip: /^riot client$/i,
    store: () => 'https://www.riotgames.com/en',
  },
];

function readSteamManifests(steamapps) {
  const games = new Map();
  let files;
  try {
    files = fs.readdirSync(steamapps);
  } catch {
    return games;
  }
  for (const file of files) {
    if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
    try {
      const text = fs.readFileSync(path.join(steamapps, file), 'utf8');
      const field = (name) => new RegExp(`"${name}"\\s+"([^"]*)"`, 'i').exec(text)?.[1];
      const appid = field('appid');
      const name = field('name');
      const folder = field('installdir');
      if (appid && name && folder && !STEAM_TOOLS.has(appid) && !STEAM_LINUX_TOOLS.test(name))
        games.set(folder.toLowerCase(), { appid, name });
    } catch {
      // A manifest being rewritten by Steam is read again on the next refresh.
    }
  }
  return games;
}

function readEpicManifests(directory) {
  const games = [];
  let files;
  try {
    files = fs.readdirSync(directory);
  } catch {
    return games;
  }
  for (const file of files) {
    if (!file.toLowerCase().endsWith('.item')) continue;
    try {
      const item = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
      if (typeof item.DisplayName === 'string' && typeof item.InstallLocation === 'string' && item.AppName)
        games.push({
          key: `epic:${item.AppName}`,
          name: item.DisplayName,
          folder: path.normalize(item.InstallLocation).toLowerCase() + path.sep,
        });
    } catch {
      // Skip a broken or half-written manifest.
    }
  }
  return games;
}

/** The game a program path belongs to, or null. `steam` caches manifests per Steam library. */
function matchGame(exePath, steam, epic) {
  const normal = path.normalize(exePath);
  const lower = normal.toLowerCase();
  // Either separator: on Linux a Wine program's path (C:\…) still has Windows' backslashes.
  const program = lower.split(/[\\/]/).pop();
  if (NOT_GAMES.test(program)) return null;
  // 0.60 bugs (#1): anti-cheat programs that live inside a game's folder aren't the game (their icon was shown).
  if (/[\\/](easyanticheat(_eos)?|battleye)[\\/]/i.test(lower)) return null;
  const library = /^(.*[\\/]steamapps)[\\/]common[\\/]([^\\/]+)[\\/]/i.exec(normal);
  if (library) {
    const [, steamapps, folder] = library;
    let manifests = steam.get(steamapps.toLowerCase());
    if (!manifests) steam.set(steamapps.toLowerCase(), (manifests = readSteamManifests(steamapps)));
    const game = manifests.get(folder.toLowerCase());
    if (game)
      return {
        key: `steam:${game.appid}`,
        name: game.name,
        storeUrl: `https://store.steampowered.com/app/${game.appid}`,
      };
  }
  const epicGame = epic.find((game) => lower.startsWith(game.folder));
  if (epicGame)
    return {
      key: epicGame.key,
      name: epicGame.name,
      storeUrl: `https://store.epicgames.com/browse?q=${encodeURIComponent(epicGame.name)}`,
    };
  const known = KNOWN[program];
  if (known) return { key: `exe:${program}`, name: known[0], storeUrl: known[1] };
  // Minecraft Java runs as java from its own runtime folder (javaw.exe on Windows, java on Linux).
  if ((program === 'javaw.exe' || program === 'java') && lower.includes('minecraft'))
    return { key: 'exe:minecraft-java', name: 'Minecraft', storeUrl: 'https://www.minecraft.net' };
  for (const library of LIBRARIES) {
    const folder = library.pattern.exec(normal)?.[1];
    if (!folder || library.skip?.test(folder)) continue;
    return { key: `folder:${folder.toLowerCase()}`, name: folder, storeUrl: library.store(folder) };
  }
  return null;
}

/**
 * The PowerShell loop: every 20 s, one line of JSON with the running programs' paths. It ends itself when Orbit
 * (`pid`) is gone, so it can never be left running.
 * 0.58 (session 2 #4): Windows doesn't tell Get-CimInstance where a program that runs as administrator (or
 * under anti-cheat) lives, so those games were never seen. Their path is asked for the way Task Manager does
 * (QueryFullProcessImageName with the "limited" right); if even that is refused, the bare program name is
 * sent, which still matches the known games.
 * 0.61 (Day 3): the list comes from Windows' own process list instead of WMI (Get-CimInstance): the same programs and
 * paths, 12 MB less memory for this window-less PowerShell (76 → 64 MB) and no WMI service woken every 20 s.
 */
/** PowerShell that loads the path helper (`$q`: whether it loaded). */
function gameSetup() {
  const paths =
    '[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint id); ' +
    '[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr process, uint flags, System.Text.StringBuilder name, ref uint size); ' +
    '[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle); ' +
    'public static string Of(uint id) { IntPtr h = OpenProcess(0x1000, false, id); if (h == IntPtr.Zero) return null; ' +
    'try { var name = new System.Text.StringBuilder(1024); uint size = 1024; return QueryFullProcessImageName(h, 0, name, ref size) ? name.ToString() : null; } finally { CloseHandle(h); } }';
  return `Add-Type -Namespace Orbit -Name Paths -MemberDefinition '${paths}'; $q = [bool]('Orbit.Paths' -as [type]); `;
}
/** PowerShell that lists the running programs' paths into `$p`. */
const GAME_SCAN =
  `$p = @([Diagnostics.Process]::GetProcesses() | ForEach-Object { ` +
  `if ($q) { $x = [Orbit.Paths]::Of([uint32]$_.Id) } else { $x = $_.Path }; ` +
  `if ($x) { $x } else { $_.ProcessName + '.exe' }; $_.Dispose() }); `;
/** The detector on its own (one line of JSON every 20 s). Orbit runs it inside desktop-helper.cjs since 0.63. */
function detectorScript(pid) {
  return (
    `$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ` +
    gameSetup() +
    `while ($true) { if (-not (Get-Process -Id ${pid})) { exit }; ` +
    GAME_SCAN +
    `ConvertTo-Json -Compress -InputObject $p; Start-Sleep -Seconds 20 }`
  );
}

/**
 * The game to show: the one already shown while it runs (so two open games don't flip back and forth), from the
 * program it was seen in while that still runs. 0.60 bugs (#1): once that program is gone (a launcher that started
 * the real game and quit), the game's program that runs now, so the icon is the game's and not the launcher's.
 */
function pickGame(found, current) {
  const same = found.filter((game) => game.key === current?.key);
  return same.find((game) => game.exe === current.exe) ?? same[0] ?? found[0] ?? null;
}

/** Calls `onChange(game | null)` whenever the running game (or the program it runs as) changes; start()/stop() follow the switch. */
function createGameDetector(onChange, helper) {
  let current = null;
  let steam = new Map();
  let epic = [];
  let readAt = 0;
  const epicDirectory = path.join(
    process.env.ProgramData || 'C:\\ProgramData',
    'Epic',
    'EpicGamesLauncher',
    'Data',
    'Manifests',
  );
  const handle = (line) => {
    let paths;
    try {
      paths = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof paths === 'string') paths = [paths];
    if (!Array.isArray(paths)) return;
    // Newly installed games show up within ten minutes.
    if (Date.now() - readAt > 10 * 60_000) {
      steam = new Map();
      epic = readEpicManifests(epicDirectory);
      readAt = Date.now();
    }
    const found = [];
    for (const exe of paths) {
      if (typeof exe !== 'string' || !exe) continue;
      const game = matchGame(exe, steam, epic);
      // The program's path stays in this process (main.cjs reads its icon from it); it is never sent on.
      if (game) found.push({ ...game, exe });
    }
    const next = pickGame(found, current);
    if ((next?.key ?? null) !== (current?.key ?? null) || next?.exe !== current?.exe) {
      current = next;
      onChange(current);
    }
  };
  // 0.63 (Day 3): the programs list comes from the one desktop helper (desktop-helper.cjs), shared with music.
  const start = () => helper.use('games', handle);
  const stop = () => {
    helper.drop('games');
    if (current) {
      current = null;
      onChange(null);
    }
  };
  return { start, stop, current: () => current };
}

module.exports = { createGameDetector, matchGame, pickGame, detectorScript, gameSetup, GAME_SCAN };
