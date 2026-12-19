// 1.1 (Linux app): the Linux side of what Windows does with PowerShell and the registry.
// - The desktop helper (desktop-helper.cjs on Windows): the running programs come from /proc and the song from the
//   music apps' MPRIS controls (D-Bus, asked with systemd's busctl). Same lines, same timing: the song every 10 s,
//   the programs every 20 s. Only a match leaves the detectors, never the list of programs.
// - Start at login: an XDG autostart entry (~/.config/autostart/orbit.desktop).
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

/** A Windows program's path as Wine/Proton gives it: Z:\ is the Linux root; other drives stay as they are. */
const winePath = (value) => (/^z:\\/i.test(value) ? value.slice(2).replace(/\\/g, '/') : value);

/** The paths of this user's running programs, and the Windows programs that run in Wine or Proton. */
async function linuxPrograms(proc = '/proc') {
  const found = new Set();
  const ids = (await fsp.readdir(proc).catch(() => [])).filter((name) => /^\d+$/.test(name));
  await Promise.all(
    ids.map(async (id) => {
      const exe = await fsp.readlink(path.join(proc, id, 'exe')).catch(() => '');
      if (exe) found.add(exe.replace(/ \(deleted\)$/, ''));
      // A game in Wine/Proton runs as wine64-preloader; its own program (C:\…\game.exe, Z:\home\…) is in its command.
      const command = await fsp.readFile(path.join(proc, id, 'cmdline'), 'utf8').catch(() => '');
      for (const part of command.split('\0')) if (/\.exe$/i.test(part)) found.add(winePath(part));
    }),
  );
  return [...found];
}

const busctl = (args) =>
  new Promise((resolve) =>
    execFile('busctl', ['--user', '--json=short', ...args], { timeout: 5000 }, (error, stdout) =>
      resolve(error ? '' : String(stdout)),
    ),
  );
const jsonOf = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
/** The song a music app (Spotify, a browser tab, VLC…) is playing, as { title, artist }, or null. */
async function playingSong(run = busctl) {
  const names = jsonOf(
    await run(['call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames']),
  )?.data?.[0];
  for (const name of Array.isArray(names) ? names : []) {
    if (typeof name !== 'string' || !name.startsWith('org.mpris.MediaPlayer2.')) continue;
    const property = async (key) =>
      jsonOf(
        await run(['get-property', name, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', key]),
      )?.data;
    if ((await property('PlaybackStatus')) !== 'Playing') continue;
    const metadata = await property('Metadata');
    const title = metadata?.['xesam:title']?.data;
    if (typeof title !== 'string' || !title.trim()) continue;
    const artist = metadata['xesam:artist']?.data;
    return {
      title,
      artist: Array.isArray(artist) ? artist.filter((value) => typeof value === 'string').join(', ') : '',
    };
  }
  return null;
}

/** The desktop helper on Linux: the same `use(kind, onLine)` / `drop(kind)` as desktop-helper.cjs, in this process. */
function createLinuxHelper({ programs = linuxPrograms, song = playingSong, every = 10_000 } = {}) {
  const listeners = new Map();
  let timer = null;
  let round = 0;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      // Each answer goes to whoever listens once it's ready: a detector switched off meanwhile gets nothing.
      if (listeners.has('games') && round % 2 === 0) {
        const line = JSON.stringify(await programs());
        listeners.get('games')?.(line);
      }
      if (listeners.has('music')) {
        const line = JSON.stringify(await song());
        listeners.get('music')?.(line);
      }
    } catch {
      // A program that ended mid-read, or no D-Bus right now: the next round tries again.
    } finally {
      busy = false;
      round++;
    }
  };
  const restart = () => {
    clearInterval(timer);
    timer = null;
    round = 0;
    if (!listeners.size) return;
    void tick();
    timer = setInterval(() => void tick(), every);
    timer.unref?.();
  };
  return {
    use(kind, onLine) {
      const changed = !listeners.has(kind);
      listeners.set(kind, onLine);
      if (changed || !timer) restart();
    },
    drop(kind) {
      if (listeners.delete(kind)) restart();
    },
    running: () => !!timer,
  };
}

/** One argument of a desktop entry's Exec line (quoted, then the file's own escapes). */
function desktopArgument(value) {
  if (typeof value !== 'string' || !value || /[\r\n]/.test(value)) throw new Error('Invalid program path');
  const quoted = `"${value.replace(/[\\"`$]/g, (character) => `\\${character}`)}"`;
  return quoted.replace(/\\/g, '\\\\').replace(/%/g, '%%');
}
const autostartFile = (env = process.env) =>
  path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'orbit.desktop');
/** The autostart entry that opens Orbit (`program`: the AppImage, or the installed program) in the background. */
const autostartEntry = (program) =>
  [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Orbit',
    'Comment=Orbit in the background, for notifications and calls',
    `Exec=${desktopArgument(program)} --nexus-background`,
    'Icon=orbit',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
/** Starts Orbit at login (writes the entry) or stops that (removes it). */
async function setAutostart(enabled, program, file = autostartFile()) {
  if (!enabled) return fsp.rm(file, { force: true });
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, autostartEntry(program), { mode: 0o644 });
}

module.exports = {
  autostartEntry,
  autostartFile,
  createLinuxHelper,
  desktopArgument,
  linuxPrograms,
  playingSong,
  setAutostart,
  winePath,
};
