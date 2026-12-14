// 0.63 (Day 3): one PowerShell for the game and the music detectors. Each used to run its own all day (~85 MB each,
// measured; PowerShell itself is most of it), so now one helper does both — the same script parts, every 10 s: the
// song each time, the running programs every second time (every 20 s, as before). Its output lines start with 'g'
// (programs) or 'm' (song) and go to that detector. It ends by itself when Orbit (`pid`) is gone.
const { spawn } = require('node:child_process');
const { gameSetup, GAME_SCAN } = require('./game-detector.cjs');
const { MUSIC_SETUP, MUSIC_CHECK } = require('./music-detector.cjs');

/** The helper's PowerShell for these detectors ('games', 'music'). */
function helperScript(pid, kinds) {
  const games = kinds.includes('games');
  const music = kinds.includes('music');
  return (
    `$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ` +
    (games ? gameSetup() : '') +
    (music ? MUSIC_SETUP : '') +
    `$n = 0; while ($true) { if (-not (Get-Process -Id ${Number(pid)})) { exit }; ` +
    (games ? `if ($n % 2 -eq 0) { ${GAME_SCAN}[Console]::Out.WriteLine('g' + (ConvertTo-Json -Compress -InputObject $p)) }; ` : '') +
    (music ? `${MUSIC_CHECK}[Console]::Out.WriteLine('m' + $out); ` : '') +
    `[Console]::Out.Flush(); [GC]::Collect(); $n++; Start-Sleep -Seconds 10 }`
  );
}

/** Runs the helper for whichever detectors want it; `use(kind, onLine)` / `drop(kind)` start and stop them. */
function createDesktopHelper(spawnHelper = process.platform === 'win32' ? spawn : null) {
  const listeners = new Map();
  let child = null;
  let buffer = '';
  const restart = () => {
    child?.kill();
    child = null;
    buffer = '';
    const kinds = [...listeners.keys()].sort();
    if (!kinds.length || !spawnHelper) return;
    const started = spawnHelper(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', helperScript(process.pid, kinds)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    child = started;
    started.stdout.setEncoding('utf8');
    started.stdout.on('data', (chunk) => {
      if (child !== started) return;
      buffer += chunk;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        const listener = line && listeners.get(line[0] === 'g' ? 'games' : line[0] === 'm' ? 'music' : '');
        if (listener) listener(line.slice(1));
      }
    });
    const ended = () => {
      if (child === started) child = null;
    };
    started.on('exit', ended);
    started.on('error', ended);
  };
  return {
    use(kind, onLine) {
      const changed = !listeners.has(kind);
      listeners.set(kind, onLine);
      if (changed || !child) restart();
    },
    drop(kind) {
      if (listeners.delete(kind)) restart();
    },
    running: () => !!child,
  };
}

module.exports = { createDesktopHelper, helperScript };
