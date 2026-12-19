const { RecordingFiles } = require('./recording-files.cjs');
const { installTrustedRemoteClient } = require('./trusted-remote-client.cjs');
const { randomUUID } = require('node:crypto');
const {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  session,
  shell,
  Tray,
  nativeImage,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  webContents: webContentsModule,
} = require('electron');
const { mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startLocalLiveKit } = require('./livekit-sidecar.cjs');
const { createGameDetector } = require('./game-detector.cjs');
const { protectSecret, systemProtection, unprotectSecret } = require('./vault.cjs');
const { createMusicDetector } = require('./music-detector.cjs');
const { createDesktopHelper } = require('./desktop-helper.cjs');
const { createLinuxHelper, setAutostart } = require('./linux-desktop.cjs');
const { createPushToTalk } = require('./push-to-talk.cjs');
const { desktopBindHost } = require('./desktop-host.cjs');
const { createRemoteMediaPermissionPrompt } = require('./remote-media-permission.cjs');
const { createScreenPicker } = require('./screen-picker.cjs');
const { scanNearbyServers } = require('./nearby-servers.cjs');
const { OVERLAY_SIZE, overlayPlace, overlayPosition } = require('./overlay-place.cjs');
const { brandingFromEnv } = require('./branding.cjs');
const { readDesktopPreferences, saveDesktopPreferences } = require('./desktop-preferences.cjs');
const {
  compareVersions,
  downloadUpdate,
  installAppImage,
  linuxNames,
  findUpdate,
  installerName,
  patchName,
  removeOldInstallers,
  sha256Of,
  shellOf,
  unpackPatch,
  verifyFile,
} = require('./updates.cjs');
const fsp = require('node:fs/promises');
const { execFile, spawn } = require('node:child_process');
const updateConfig = require('./update-config.json');
const branding = brandingFromEnv(process.env);
const {
  ConnectionInputError,
  normalizeRemoteUrl,
  remotePartition,
  validSlot,
  readConnectionChoice,
  saveConnectionChoice,
} = require('./connection.cjs');

const chooserFile = path.join(__dirname, 'connection.html');
const chooserUrl = pathToFileURL(chooserFile).href;
let backend;
let livekit;
let mainWindow;
let chooserWindow;
let nearbyScan;
let nearbyScanGeneration = 0;
let activeConnection;
let mediaFailure;
let mediaNoticeShown = false;
let stoppingLocal = false;
let connecting = false;
let transitionTask;
let quitting = false;
let shutdownPromise;
let shutdownFinished = false;
let tray;
let desktopPreferences = { version: 1, background: true, startup: false, games: true, music: true };
// 0.57 (#1): tells the Orbit window which game is running (only while the switch is on).
// Session-1 fix (#24): with the game's own icon (from its program, 32 px PNG); the program's path stays here.
const gameIcons = new Map();
const withIcon = async (game) => {
  if (!game) return null;
  if (!gameIcons.has(game.exe))
    gameIcons.set(
      game.exe,
      // shortcut: Linux has no icon inside a program (only the theme's generic one), so its games show none for now;
      // Steam's own library pictures would do, once their place in Steam's folders settles.
      process.platform === 'linux'
        ? null
        : await app
            .getFileIcon(game.exe, { size: 'normal' })
            .then((image) => (image.isEmpty() ? null : image.toDataURL()))
            .catch(() => null),
    );
  return { key: game.key, name: game.name, storeUrl: game.storeUrl, icon: gameIcons.get(game.exe) };
};
// 0.63 (Day 3): one PowerShell for both detectors (each had its own, ~85 MB apiece). 1.1: on Linux, /proc and MPRIS.
const desktopHelper = process.platform === 'linux' ? createLinuxHelper() : createDesktopHelper();
const gameDetector = createGameDetector((game) => {
  void withIcon(game).then((value) => {
    // Another change may have come in while the icon was read; only the newest one is sent (0.60 bugs #1: the
    // same game can change program — a launcher hands over to the game — so it's the detector's own entry).
    if (gameDetector.current() !== game) return;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('orbit:game', value);
  });
}, desktopHelper);
// 0.62 (#5): the song a music app is playing (Windows' media controls), while "Show what I'm listening to" is on.
const musicDetector = createMusicDetector((song) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('orbit:music', song);
}, desktopHelper);
const applyGameDetection = () => {
  if (desktopPreferences.games) gameDetector.start();
  else gameDetector.stop();
  if (desktopPreferences.music) musicDetector.start();
  else musicDetector.stop();
};
// 0.57 (#6): the push-to-talk key also works while another window is in front.
const pushToTalk = createPushToTalk(
  (down) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('nexus-ptt:state', down);
  },
  () => BrowserWindow.getFocusedWindow() !== null,
  undefined,
  () => sendVoiceShortcut('clip'),
);
let preferencesBusy = false;
let updateState = { status: 'idle' };
/** The verified installer waiting to go in: { file, release }. */
let downloadedUpdate = null;
let updateBusy = false;
const lastNotification = { message: 0, call: 0 };
let startHidden = process.argv.includes('--nexus-background');
const forceClose = new WeakSet();
const trustedRemoteWindows = new WeakSet();
const trustedShellPrepared = new WeakSet();
/** 0.63.2: the pop-out call and the overlay (blank windows the app's page draws into) — full screen only. */
const appChildWindows = new WeakSet();
/** 0.67.3: where the in-game overlay sits (Settings decides; the page sends it) and its window while there is one. */
let overlayAt = overlayPlace();
let overlayWindow = null;
const recordingFiles = new RecordingFiles();
const recordingDialogs = new Set();
const recordingStops = new Map();
const screenPicker = createScreenPicker({ desktopCapturer });

async function finishWindowRecordings(win) {
  if (!win || win.isDestroyed() || !recordingFiles.hasOpen(win.id)) return;
  if (recordingStops.has(win.id)) return recordingStops.get(win.id).promise;
  const nonce = randomUUID();
  let resolve;
  const acknowledged = new Promise((done) => {
    resolve = done;
  });
  let timer;
  const promise = (async () => {
    try {
      win.webContents.send('nexus-recording:stop-request', nonce);
      await Promise.race([
        acknowledged,
        new Promise((done) => {
          timer = setTimeout(done, 8000);
        }),
      ]);
      const partials = await recordingFiles.closeOwner(win.id);
      if (partials.length)
        await dialog.showMessageBox(win, {
          type: 'warning',
          title: 'Recording saved partially',
          message: 'The recording could not finish before closing. A partial file was preserved.',
          detail: partials.join('\n'),
          buttons: ['OK'],
        });
    } finally {
      clearTimeout(timer);
      recordingStops.delete(win.id);
    }
  })();
  recordingStops.set(win.id, { nonce, resolve, promise });
  return promise;
}
const startupSupported = () => app.isPackaged && ['win32', 'linux'].includes(process.platform);
/** 1.1 (Linux app): what the login entry opens — the AppImage itself (the program inside it moves at each start). */
const linuxProgram = () => process.env.APPIMAGE || process.execPath;
/** 1.1 (Linux app): the package this Orbit came in — the AppImage, the .deb (installed in /opt/Orbit), or neither. */
const linuxPackage = () =>
  process.platform !== 'linux'
    ? null
    : process.env.APPIMAGE
      ? 'appimage'
      : path.dirname(process.execPath) === '/opt/Orbit'
        ? 'deb'
        : null;

function showMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } else if (!quitting) void showChooser();
}

function desktopState() {
  return {
    ...desktopPreferences,
    startupSupported: startupSupported(),
    visible: Boolean(
      mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized(),
    ),
  };
}

// 0.60 (Day 2 #2): automatic updates from the connected Orbit server. Checked at start and every 4 hours, downloaded
// quietly and verified (updates.cjs); then the app offers "Install now" (a note under the bell) or, when an update
// is waiting as Orbit starts, installs it straight away in Orbit's own update window (updater-window.ps1).
// ORBIT_TEST_UPDATES=1 lets an unpackaged test copy use it (tests only).
function updateSupported() {
  // Only the installed copy (its uninstaller sits next to it): the installer updates that folder, so a copy elsewhere
  // (like the OrbitRedesign test copy) would update the installed Orbit instead and open unchanged.
  // (By pattern: the packaged app's name is "nexus-local", the uninstaller is named after the product, "Orbit".)
  // 1.1 (Linux app): the AppImage replaces itself; the .deb is installed by the system (it asks for the password).
  if (process.platform === 'linux')
    return linuxPackage() !== null && (app.isPackaged || process.env.ORBIT_TEST_UPDATES === '1');
  const installed =
    app.isPackaged && readdirSync(path.dirname(process.execPath)).some((name) => /^Uninstall .+\.exe$/i.test(name));
  return (installed || process.env.ORBIT_TEST_UPDATES === '1') && process.platform === 'win32';
}
const updatesFolder = () => path.join(app.getPath('userData'), 'updates');
// 0.71.2: an app patch fits only this exact shell (worked out once per run); a patch that didn't go in isn't tried again.
let ownShell = null;
const updateLocal = {
  linuxPackage: linuxPackage(),
  shell: () => (ownShell ??= shellOf(process.resourcesPath, process.versions.electron)),
  patchFailed: async (version) =>
    (await fsp.readFile(path.join(updatesFolder(), 'patch-failed.txt'), 'utf8').catch(() => '')).trim() === version,
};
const remoteOrigin = () => (activeConnection?.mode === 'remote' ? activeConnection.url : null);
/** Requests with the app's sign-in for that server (the update routes need it), straight to the server (the
 *  interface relay in that session only passes the interface's own kinds of answers). */
const signedInFetch = (origin) => (url, init) =>
  session
    .fromPartition(remotePartition(origin, activeConnection?.slot ?? 0))
    .fetch(url, { ...init, credentials: 'include', bypassCustomProtocolHandlers: true });
function publishUpdate(next) {
  updateState = next;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('nexus-app:update-state', next);
}
/** Checks the server and, when there's a newer signed version, downloads it (quietly). */
async function checkUpdates(origin = remoteOrigin()) {
  if (!updateSupported()) return { status: 'unsupported' };
  if (!origin) return { status: 'no-server' };
  if (updateBusy) return updateState;
  updateBusy = true;
  try {
    if (downloadedUpdate) return updateState;
    publishUpdate({ status: 'checking' });
    const result = await findUpdate(updateConfig, app.getVersion(), origin, signedInFetch(origin), updateLocal);
    if (result.status !== 'available') {
      publishUpdate({ status: result.status });
      return updateState;
    }
    const release = result.release;
    publishUpdate({ status: 'downloading', version: release.version, progress: 0 });
    let shown = 0;
    const file = await downloadUpdate(result, updatesFolder(), origin, signedInFetch(origin), (progress) => {
      if (progress - shown < 0.02 && progress < 1) return;
      shown = progress;
      publishUpdate({ status: 'downloading', version: release.version, progress });
    });
    downloadedUpdate = { file, release, kind: result.kind };
    await fsp.writeFile(path.join(updatesFolder(), 'pending.json'), JSON.stringify({ kind: result.kind, release }));
    publishUpdate({ status: 'downloaded', version: release.version, notes: release.notes });
    return updateState;
  } catch (cause) {
    publishUpdate({ status: 'error', error: cause instanceof Error ? cause.message : 'Update check failed' });
    return updateState;
  } finally {
    updateBusy = false;
  }
}
/** A verified installer from an earlier run that is newer than this version, or null. */
async function waitingUpdate() {
  try {
    const saved = JSON.parse(await fsp.readFile(path.join(updatesFolder(), 'pending.json'), 'utf8'));
    // Before 0.71.2 the file held the installer's release itself.
    const kind = ['patch', 'appimage', 'deb'].includes(saved.kind) ? saved.kind : 'installer';
    const release = saved.release ?? saved;
    if (compareVersions(release.version, app.getVersion()) <= 0) return null;
    const name = { patch: patchName, ...linuxNames, installer: installerName }[kind](release.version);
    const file = path.join(updatesFolder(), name);
    return (await verifyFile(file, release)) ? { file, release, kind } : null;
  } catch {
    return null;
  }
}
/** Hands over to the update window and quits; the window installs the update and opens Orbit again. */
async function installUpdate(update) {
  if (update.kind === 'appimage' || update.kind === 'deb') return installLinuxUpdate(update);
  const folder = updatesFolder();
  const script = path.join(folder, 'orbit-updater.ps1');
  const logo = path.join(folder, 'orbit.png');
  // Copied out of the app: Windows can't run the script from inside app.asar, and the app is about to be replaced.
  await fsp.writeFile(script, await fsp.readFile(path.join(__dirname, 'updater-window.ps1')));
  await fsp.copyFile(path.join(__dirname, '..', 'assets', 'orbit.png'), logo);
  // 0.71.2: an app patch is unpacked here (verified already); the window swaps it in for app.asar once Orbit closes.
  const patch = update.kind === 'patch' ? await unpackPatch(update.file, path.join(folder, 'app-next.asar')) : '';
  await fsp.writeFile(path.join(folder, 'installed.json'), JSON.stringify(update.release));
  const relaunch = app.isPackaged ? [] : process.argv.slice(1).filter((value) => !value.startsWith('--inspect'));
  const settings = path.join(folder, 'update-run.json');
  await fsp.writeFile(settings, JSON.stringify({
    installer: update.file,
    patch,
    // The window checks the file is still this one before it swaps it in, and puts the old app back if the patched one
    // closes before it says it started (startedFile).
    patchSha256: patch ? await sha256Of(patch) : '',
    target: patch ? path.join(process.resourcesPath, 'app.asar') : '',
    failedFile: path.join(folder, 'patch-failed.txt'),
    startedFile: path.join(folder, 'started.txt'),
    version: update.release.version,
    app: process.execPath,
    appArgs: relaunch.map((value) => (/\s/.test(value) ? `"${value}"` : value)).join(' '),
    waitPid: process.pid,
    logo,
    log: path.join(folder, 'updater-log.txt'),
    testSeconds: Number(process.env.ORBIT_TEST_UPDATE_SECONDS) || 0,
    // Windows starts the window with a fresh environment, so the reopened Orbit needs its profile folder passed on.
    profile: process.env.NEXUS_PROFILE_DIR || '',
  }));
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, '-Settings', settings];
  const command = ['powershell.exe', ...args].map((value) => (/\s/.test(value) ? `"${value}"` : value)).join(' ');
  // Started by Windows (WMI) rather than as Orbit's child: Windows can close Orbit's children together with Orbit.
  await new Promise((resolve) =>
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${command.replace(/'/g, "''")}'; ProcessStartupInformation = (New-CimInstance -ClassName Win32_ProcessStartup -Namespace root/cimv2 -ClientOnly -Property @{ ShowWindow = [uint16]0 }) }; exit $r.ReturnValue`],
      { windowsHide: true, timeout: 20_000 },
      (error) => {
        // No WMI on this PC: start it as Orbit's own child instead.
        if (error) spawn('powershell.exe', args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
        resolve();
      },
    ),
  );
  quitting = true;
  app.quit();
}
/**
 * 1.1 (Linux app): the new AppImage takes the running one's place; a new .deb goes in through the system's installer,
 * which asks for the password the way Windows asks before an installer runs. Then Orbit starts again.
 */
async function installLinuxUpdate(update) {
  const target = update.kind === 'appimage' ? process.env.APPIMAGE : process.execPath;
  if (!target || update.kind !== linuxPackage()) throw new Error('This update is for another Linux package');
  if (update.kind === 'appimage') await installAppImage(update.file, target, update.release);
  else await installDeb(update.file, update.release);
  await fsp.writeFile(path.join(updatesFolder(), 'installed.json'), JSON.stringify(update.release));
  quitting = true;
  app.relaunch({ execPath: target, args: app.isPackaged ? [] : process.argv.slice(1) });
  app.quit();
}
/**
 * Installs a verified .deb as the system: pkexec asks for the password, then Orbit's own installer (root's, in
 * /opt/Orbit) copies the update where only root can write and checks its signature again before installing it.
 */
async function installDeb(file, release) {
  if (!(await verifyFile(file, release))) throw new Error('The update failed its check');
  // Inside app.asar, root's in /opt/Orbit (Electron reads it as a folder, in node mode too). Not an extra copy in
  // resources/: electron-builder leaves out of the app any file it also copies there.
  const installer = path.join(__dirname, 'linux-update.cjs');
  const args = ['/usr/bin/env', 'ELECTRON_RUN_AS_NODE=1', process.execPath, installer, file, `${file}.json`];
  await new Promise((resolve, reject) =>
    execFile('pkexec', args, { timeout: 15 * 60_000 }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      console.error('The .deb update failed:', stderr || error.message);
      // pkexec: 126 = the password box was closed, 127 = it wasn't accepted.
      reject(
        new Error(
          [126, 127].includes(error.code)
            ? 'The update wasn’t installed: the password wasn’t given.'
            : 'The system’s installer couldn’t install the update. Try again, or install the new .deb by hand.',
        ),
      );
    }),
  );
}
/**
 * At start (with a window to show): an update that's waiting, or one the server has, goes in before Orbit opens.
 * Returns true when it's installing (the main window then stays hidden and Orbit quits).
 */
async function updateBeforeStart(origin, check) {
  const found = (await waitingUpdate()) ?? (await check);
  if (!found) return false;
  // This version was already handed to the update window and Orbit is still older, so it didn't go in: don't retry at
  // every start (the note under the bell still offers it).
  const tried = await fsp.readFile(path.join(updatesFolder(), 'installed.json'), 'utf8').then(JSON.parse, () => null);
  if (tried?.version === found.release.version) return false;
  if (found.file) {
    await installUpdate(found);
    return true;
  }
  const window = new BrowserWindow({
    width: 380, height: 232, frame: false, transparent: true, resizable: false, show: false, center: true,
    title: 'Updating Orbit', icon: path.join(__dirname, '..', 'assets', 'orbit.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await window.loadFile(path.join(__dirname, 'updater.html'), { query: { version: found.release.version } });
  window.show();
  try {
    const file = await downloadUpdate(found, updatesFolder(), origin, signedInFetch(origin), (progress) => {
      if (!window.isDestroyed()) void window.webContents.executeJavaScript(`setProgress(${Number(progress) || 0})`);
    });
    await installUpdate({ file, release: found.release, kind: found.kind });
    return true;
  } catch (cause) {
    console.error('Could not update Orbit before starting:', cause);
    publishUpdate({ status: 'error', error: cause instanceof Error ? cause.message : 'Update failed' });
    return false;
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}
/** "What's new", once, the first time a version runs after it was installed by an update. */
async function takeWhatsNew() {
  const file = path.join(updatesFolder(), 'installed.json');
  try {
    const release = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (release.version !== app.getVersion()) return null;
    await fsp.rm(file, { force: true });
    return { version: release.version, notes: release.notes };
  } catch {
    return null;
  }
}

function sendVisibility(win) {
  if (!win.isDestroyed()) win.webContents.send('nexus-app:visibility', win.isVisible() && !win.isMinimized());
}

// System-wide mute/deafen toggles (press only). The interface sends its bindings after sign-in and on
// every change; they are kept in memory only and belong to the window that set them.
const voiceShortcutActions = ['toggleMute', 'toggleDeafen', 'clip'];
const acceleratorModifiers = new Set([
  'command',
  'cmd',
  'control',
  'ctrl',
  'commandorcontrol',
  'cmdorctrl',
  'alt',
  'option',
  'altgr',
  'shift',
  'super',
  'meta',
]);
let voiceShortcuts = {}; // action -> accelerator registered by this app
let voiceShortcutOwner = null; // webContents id of the window that set them

function readVoiceShortcuts(value) {
  if (!value || Object.prototype.toString.call(value) !== '[object Object]')
    throw new Error('Invalid voice shortcuts');
  const next = {};
  for (const [action, accelerator] of Object.entries(value)) {
    if (!voiceShortcutActions.includes(action)) throw new Error('Invalid voice shortcuts');
    if (accelerator === null || accelerator === '') {
      next[action] = null;
      continue;
    }
    if (typeof accelerator !== 'string' || accelerator.length > 64) throw new Error('Invalid voice shortcuts');
    const parts = accelerator.split('+').map((part) => part.trim().toLowerCase());
    if (!parts.slice(0, -1).some((part) => acceleratorModifiers.has(part)))
      throw new Error('Shortcuts that work in the background need a modifier key such as Ctrl or Alt');
    next[action] = accelerator;
  }
  return next;
}

// Shift on its own would take typing, selection or Tab away from every other app; only F-keys are safe.
function usableSystemWide(accelerator) {
  const parts = accelerator.split('+').map((part) => part.trim().toLowerCase());
  const modifiers = parts.slice(0, -1).filter((part) => acceleratorModifiers.has(part));
  return modifiers.some((part) => part !== 'shift') || /^f([1-9]|1\d|2[0-4])$/.test(parts[parts.length - 1]);
}

function sendVoiceShortcut(action) {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.id === voiceShortcutOwner)
    mainWindow.webContents.send('nexus-shortcuts:action', action);
}

function unregisterVoiceShortcuts() {
  for (const accelerator of Object.values(voiceShortcuts)) {
    try {
      globalShortcut.unregister(accelerator);
    } catch (error) {
      console.warn('Could not release a voice shortcut:', error);
    }
  }
  voiceShortcuts = {};
}

// Replaces every voice shortcut. Returns, per action, true (registered), false (taken by another app,
// a duplicate, or not safe system-wide) or null (unbound).
function setVoiceShortcuts(ownerId, value) {
  const next = readVoiceShortcuts(value); // throws before anything changes
  // Registering fails (and releasing may be ignored) while suspended for a rebinding screen, so resume
  // just for the swap and suspend again afterwards.
  const suspended = globalShortcut.isSuspended();
  if (suspended) globalShortcut.setSuspended(false);
  try {
    unregisterVoiceShortcuts();
    voiceShortcutOwner = ownerId;
    const result = {};
    const used = new Set();
    for (const action of voiceShortcutActions) {
      const accelerator = next[action] ?? null;
      if (!accelerator) {
        result[action] = null;
        continue;
      }
      let registered = false;
      if (!used.has(accelerator.toLowerCase()) && usableSystemWide(accelerator)) {
        try {
          registered = globalShortcut.register(accelerator, () => sendVoiceShortcut(action));
        } catch (error) {
          console.warn(`Could not register the voice shortcut ${accelerator}:`, error);
          registered = false;
        }
      }
      if (registered) {
        voiceShortcuts[action] = accelerator;
        used.add(accelerator.toLowerCase());
      }
      result[action] = registered;
    }
    return result;
  } finally {
    if (suspended) globalShortcut.setSuspended(true);
  }
}

// The window that set the shortcuts closed, crashed or reloaded: release them (it sends them again).
function releaseVoiceShortcuts(ownerId) {
  if (voiceShortcutOwner !== ownerId) return;
  voiceShortcutOwner = null;
  try {
    // A rebinding screen that suspended them is gone too.
    if (globalShortcut.isSuspended()) globalShortcut.setSuspended(false);
    unregisterVoiceShortcuts();
  } catch (error) {
    console.warn('Could not release voice shortcuts:', error);
  }
}

// Per-window state for screen sharing and shortcuts, released when its page goes away.
function releaseWindowState(contentsId) {
  screenPicker.forget(contentsId);
  releaseVoiceShortcuts(contentsId);
}

// 0.61.1: Windows hands screen-share frames over on the graphics card instead of copying them through memory. Measured
// on the user's PC with VALORANT running, at 1080p / 60: window capture 32–34 → 57 fps, whole screen 42–43 → 57 fps.
// 0.61.2: WebRtcAV1HWEncode lets screen shares use the graphics card's AV1 encoder (client/useSfuCall.ts decides).
// One enable-features switch replaces another: add any later feature to this same comma-separated list.
// 1.1 (Linux app): on Wayland the screen is shared through the desktop's portal (WebRTCPipeWireCapturer: the system
// asks which screen) and the mute/deafen shortcuts are the desktop's own (GlobalShortcutsPortal).
app.commandLine.appendSwitch(
  'enable-features',
  `WebRtcAllowWgcUsingTexture,WebRtcAV1HWEncode${process.platform === 'linux' ? ',WebRTCPipeWireCapturer,GlobalShortcutsPortal' : ''}`,
);
if (process.env.NEXUS_PROFILE_DIR) {
  const profileDir = path.resolve(process.env.NEXUS_PROFILE_DIR);
  mkdirSync(profileDir, { recursive: true });
  app.setPath('userData', profileDir);
}
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', showMainWindow);

function sameOrigin(value, origin) {
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
}

function showMediaNotice() {
  if (!mainWindow || mainWindow.isDestroyed() || activeConnection?.mode !== 'local' || mediaNoticeShown)
    return;
  mediaNoticeShown = true;
  void dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Voice-channel calls unavailable',
    message: 'Voice-channel calls could not start on this computer. Messaging is available.',
    detail: mediaFailure.message,
    buttons: ['OK'],
  });
}

function reportMediaFailure(error) {
  mediaFailure = error instanceof Error ? error : new Error(String(error));
  console.warn('Orbit voice-channel calls are unavailable:', mediaFailure);
  showMediaNotice();
}

function optionalPort(name) {
  return process.env[name] === undefined ? undefined : Number(process.env[name]);
}

async function startLocal() {
  const desktopHost = desktopBindHost(process.env.NEXUS_HOST);
  const dataDir = path.resolve(process.env.NEXUS_DATA_DIR || path.join(app.getPath('userData'), 'data'));
  const binaryDir = process.env.NEXUS_LIVEKIT_BINARY_DIR
    ? path.resolve(process.env.NEXUS_LIVEKIT_BINARY_DIR)
    : app.isPackaged
      ? path.join(process.resourcesPath, 'livekit')
      : path.join(__dirname, '..', 'ops', 'livekit', 'vendor', `${process.platform}-${process.arch}`);
  let publicWsUrl;
  mediaFailure = undefined;
  mediaNoticeShown = false;
  try {
    const lanMedia = process.env.NEXUS_LIVEKIT_LAN === '1';
    if (lanMedia) {
      try {
        publicWsUrl = new URL(process.env.NEXUS_LIVEKIT_PUBLIC_WS_URL || '');
      } catch {
        throw new Error('LAN calls require NEXUS_LIVEKIT_PUBLIC_WS_URL with trusted wss:// transport');
      }
      if (
        publicWsUrl.protocol !== 'wss:' ||
        publicWsUrl.username ||
        publicWsUrl.password ||
        publicWsUrl.hash
      ) {
        throw new Error('LAN calls require NEXUS_LIVEKIT_PUBLIC_WS_URL with trusted wss:// transport');
      }
    }
    const started = await startLocalLiveKit({
      dataDir,
      binaryDir,
      port: optionalPort('NEXUS_LIVEKIT_PORT'),
      tcpPort: optionalPort('NEXUS_LIVEKIT_TCP_PORT'),
      udpPort: optionalPort('NEXUS_LIVEKIT_UDP_PORT'),
      ...(lanMedia
        ? { bindHost: '0.0.0.0', allowLan: true, advertisedIp: process.env.NEXUS_LIVEKIT_ADVERTISED_IP }
        : {}),
    });
    livekit = started;
    void started.stopped
      .then(() => {
        if (stoppingLocal || livekit !== started) return;
        reportMediaFailure(
          new Error(
            'The local media server stopped unexpectedly. Voice-channel calls are unavailable until Orbit restarts.',
          ),
        );
      })
      .catch(reportMediaFailure);
  } catch (error) {
    reportMediaFailure(error);
  }
  try {
    // 0.56: loaded only when this PC runs the server — loading it took ~1.5 s, and it used to happen on every
    // start, also when connecting to an online server (where it is never used).
    const { createNexusServer } = require('../dist-server/index.cjs');
    backend = await createNexusServer({
      branding,
      dataDir,
      privacy: { friendsOnlyPresence: true, directMessagesNeedFriendship: true },
      // NEXUS_SPAM_COOLDOWN=off (tests only, like NEXUS_PORT): tests that fill a chat with 120 messages at once.
      spamCooldown: process.env.NEXUS_SPAM_COOLDOWN !== 'off',
      staticDir: path.join(__dirname, '..', 'dist'),
      host: desktopHost,
      port: optionalPort('NEXUS_PORT') ?? 3497,
      ...(livekit
        ? {
            livekit: {
              httpUrl: livekit.httpUrl,
              wsUrl: publicWsUrl?.toString() || livekit.wsUrl,
              apiKey: livekit.apiKey,
              apiSecret: livekit.apiSecret,
            },
          }
        : {}),
    });
    const address = await backend.start();
    const localUrl = new URL(address);
    localUrl.hostname = '127.0.0.1';
    return localUrl.origin;
  } catch (error) {
    await stopLocal();
    throw error;
  }
}

async function stopLocal() {
  stoppingLocal = true;
  try {
    if (backend) {
      const oldBackend = backend;
      await oldBackend.stop();
      if (backend === oldBackend) backend = undefined;
    }
  } finally {
    try {
      if (livekit) {
        const oldLiveKit = livekit;
        await oldLiveKit.stop();
        if (livekit === oldLiveKit) livekit = undefined;
      }
    } finally {
      stoppingLocal = false;
    }
  }
}

async function verifyRemoteServer(origin) {
  const remoteSession = session.fromPartition(remotePartition(origin));
  const response = await remoteSession.fetch(`${origin}/api/health`, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    throw new Error('The HTTPS address did not answer as an Orbit server.');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The HTTPS server did not return a health response.');
  const decoder = new TextDecoder();
  let healthText = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 2048) {
      await reader.cancel();
      throw new Error('The HTTPS server returned an oversized health response.');
    }
    healthText += decoder.decode(value, { stream: true });
  }
  healthText += decoder.decode();
  const health = JSON.parse(healthText);
  if (health?.ok !== true || typeof health.time !== 'number') {
    throw new Error('The HTTPS address did not answer as an Orbit server.');
  }
}

function openExternalLink(win, value, confirmFirst) {
  let external;
  try {
    external = new URL(value);
  } catch {
    return;
  }
  if (!['http:', 'https:'].includes(external.protocol) || external.username || external.password) return;
  if (!confirmFirst) {
    void shell.openExternal(external.href).catch((error) => console.error('Could not open link:', error));
    return;
  }
  void dialog
    .showMessageBox(win, {
      type: 'question',
      title: 'Open external link?',
      message: 'Open this link in your browser?',
      detail: external.href,
      buttons: ['Open link', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    })
    .then(({ response }) => {
      if (response === 0) return shell.openExternal(external.href);
    })
    .catch((error) => console.error('Could not open link:', error));
}

// Remembered media approvals, per remote origin, so calls and device tests ask only once.
let mediaConsent = null;
const mediaConsentFile = () => path.join(app.getPath('userData'), 'media-consent.json');
function readMediaConsent() {
  if (mediaConsent) return mediaConsent;
  try {
    const parsed = JSON.parse(readFileSync(mediaConsentFile(), 'utf8'));
    mediaConsent = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    mediaConsent = {};
  }
  return mediaConsent;
}
const mediaRemembered = (origin) => readMediaConsent()[origin] === true;
function rememberMedia(origin) {
  mediaConsent = { ...readMediaConsent(), [origin]: true };
  try {
    writeFileSync(mediaConsentFile(), JSON.stringify(mediaConsent));
  } catch (error) {
    console.error('Could not save the media permission choice:', error);
  }
}

function installPermissions(win, origin, isLocal) {
  const webContents = win.webContents;
  const contentsId = webContents.id;
  const webSession = webContents.session;
  const requestRemoteMedia = createRemoteMediaPermissionPrompt({
    win,
    webContents,
    origin,
    dialog,
    sameOrigin,
    isRemembered: () => mediaRemembered(origin),
    remember: () => rememberMedia(origin),
  });
  const permissionAllowed = (permission) =>
    [
      'media',
      'notifications',
      'display-capture',
      'speaker-selection',
      'fullscreen',
      'clipboard-sanitized-write',
    ].includes(permission) ||
    (isLocal && livekit?.isRunning() && ['local-network-access', 'loopback-network'].includes(permission)) ||
    (isLocal &&
      livekit?.isRunning() &&
      process.env.NEXUS_LIVEKIT_LAN === '1' &&
      permission === 'local-network');
  const trustedRequest = (contents, permission, requestingOrigin, details) =>
    // 0.63.2: full screen in the popped-out call (watch together, screen shares); its page is "about:blank".
    (permission === 'fullscreen' &&
      appChildWindows.has(contents) &&
      !!contents.opener &&
      contents.opener === webContents.mainFrame) ||
    (contents === webContents &&
    sameOrigin(contents.getURL(), origin) &&
    sameOrigin(requestingOrigin, origin) &&
    (!details?.requestingUrl || sameOrigin(details.requestingUrl, origin)) &&
    (!details?.embeddingOrigin || sameOrigin(details.embeddingOrigin, origin)) &&
    (!details?.securityOrigin || sameOrigin(details.securityOrigin, origin)) &&
    permissionAllowed(permission));
  webSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    // Device names are only listed once media access was approved for this server.
    if (!isLocal && permission === 'media')
      return mediaRemembered(origin) && Boolean(trustedRequest(contents, permission, requestingOrigin, details));
    return Boolean(trustedRequest(contents, permission, requestingOrigin, details));
  });
  webSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (!trustedRequest(contents, permission, details.requestingUrl || contents?.getURL(), details)) {
      callback(false);
      return;
    }
    if (!isLocal && permission === 'media') {
      // getDisplayMedia first arrives here as 'media' with no device types. The screen the user just
      // picked in the app is their consent, so sharing never chains the microphone/camera box. Without
      // a pick the display handler refuses anyway, so there is nothing to ask about.
      if (Array.isArray(details.mediaTypes) && details.mediaTypes.length === 0) {
        callback(details.isMainFrame === true && screenPicker.hasPending(contentsId));
        return;
      }
      void requestRemoteMedia(contents, callback, details);
      return;
    }
    callback(true);
  });
  // The in-app picker stores a single-use choice right before getDisplayMedia. Without a fresh pick
  // from this window nothing is shared, and no native picker is shown.
  webSession.setDisplayMediaRequestHandler((request, callback) => {
    const choice = screenPicker.take(contentsId);
    let streams = null;
    try {
      const frame = request.frame;
      if (!choice) console.warn('Screen sharing refused: nothing was picked in the app.');
      else if (
        !win.isDestroyed() &&
        !webContents.isDestroyed() &&
        frame &&
        !frame.isDestroyed() &&
        !frame.parent &&
        webContentsModule.fromFrame(frame) === webContents &&
        sameOrigin(webContents.getURL(), origin) &&
        sameOrigin(request.securityOrigin, origin) &&
        request.userGesture === true &&
        request.videoRequested === true
      )
        streams = screenPicker.streamsFor(choice, request);
      else console.warn('Screen sharing refused: the request did not come from the Orbit window.');
    } catch (error) {
      console.warn('Screen sharing refused:', error);
      streams = null;
    }
    try {
      callback(streams);
    } catch (error) {
      // The callback only runs once, so there is no second answer to give.
      console.error('Could not answer the screen sharing request:', error);
    }
  });
}

async function createAppWindow(origin, isLocal, slot = 0) {
  if (!isLocal)
    await installTrustedRemoteClient(
      session.fromPartition(remotePartition(origin, slot)),
      origin,
      path.join(__dirname, '..', 'dist'),
    );
  const win = new BrowserWindow({
    title: branding.name,
    // The taskbar shows the window's own icon, so copies started from an older Nexus.exe still show Orbit.
    icon: path.join(__dirname, '..', 'assets', 'orbit.png'),
    width: 1360,
    height: 840,
    minWidth: 800,
    minHeight: 600,
    show: false,
    backgroundColor: '#07080a',
    // The app draws its own title bar and window controls (0.80: a Mac keeps its own; see app-preload.cjs).
    titleBarStyle: process.platform === 'darwin' ? 'default' : 'hidden',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'app-preload.cjs'),
      backgroundThrottling: false,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      additionalArguments: isLocal ? [] : ['--nexus-trusted-remote-interface'],
      ...(isLocal ? {} : { partition: remotePartition(origin, slot) }),
    },
  });
  mainWindow = win;
  // Captured now: the webContents is already destroyed by the time 'closed' fires.
  const contentsId = win.webContents.id;
  win.on('closed', () => releaseWindowState(contentsId));
  // A reloaded page starts without a screen pick and sends its shortcuts again.
  win.webContents.on('did-navigate', () => releaseWindowState(contentsId));
  if (!isLocal) trustedRemoteWindows.add(win.webContents);
  for (const name of ['show', 'hide', 'minimize', 'restore']) win.on(name, () => sendVisibility(win));
  for (const name of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'])
    win.on(name, () => {
      if (!win.isDestroyed()) win.webContents.send('nexus-window:state', { maximized: win.isMaximized() });
    });
  // The old Connection menu shortcut keeps working without a menu bar.
  win.webContents.on('before-input-event', (event, input) => {
    // 0.80: Cmd on a Mac (as Mac apps do), Ctrl elsewhere.
    const command = process.platform === 'darwin' ? input.meta : input.control;
    if (input.type === 'keyDown' && command && input.shift && !input.alt && input.key.toLowerCase() === 'l') {
      event.preventDefault();
      void showChooser();
      return;
    }
    // 0.40: Ctrl+R (or F5) reloads Orbit, which shows the loading screen again; Ctrl+Shift+R also skips the cache.
    if (
      input.type === 'keyDown' &&
      !input.alt &&
      ((command && input.key.toLowerCase() === 'r') || (!command && input.key === 'F5'))
    ) {
      event.preventDefault();
      if (input.shift) win.webContents.reloadIgnoringCache();
      else win.webContents.reload();
    }
  });
  win.on('close', (event) => {
    if (!quitting && !forceClose.has(win) && desktopPreferences.background && tray) {
      event.preventDefault();
      win.hide();
    } else if (!forceClose.has(win) && recordingFiles.hasOpen(win.id)) {
      event.preventDefault();
      void finishWindowRecordings(win)
        .catch((error) => console.error('Could not finalize recording:', error))
        .finally(() => {
          forceClose.add(win);
          if (!win.isDestroyed()) win.close();
        });
    }
  });
  win.webContents.on('render-process-gone', () => {
    releaseWindowState(contentsId);
    void recordingFiles
      .closeOwner(win.id)
      .catch((error) => console.error('Could not close interrupted recording:', error));
  });
  win.webContents.on('will-prevent-unload', (event) => {
    if (quitting || forceClose.has(win)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // 0.62 (#19, #10): the pop-out call and the talk overlay are blank windows this page draws into.
    if ((url === '' || url === 'about:blank') && Object.hasOwn(CHILD_WINDOWS, frameName))
      return { action: 'allow', overrideBrowserWindowOptions: CHILD_WINDOWS[frameName]() };
    openExternalLink(win, url, !isLocal);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child, { frameName }) => {
    appChildWindows.add(child.webContents);
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    if (frameName !== 'orbit-overlay') return;
    overlayWindow = child;
    child.once('closed', () => {
      if (overlayWindow === child) overlayWindow = null;
    });
    // Clicks go through to the game underneath; it stays above other windows.
    child.setIgnoreMouseEvents(true);
    child.setAlwaysOnTop(true, 'screen-saver');
  });
  const denyOtherOrigin = (event, details, offerExternal) => {
    const url = typeof details === 'string' ? details : details?.url || event.url;
    if (!sameOrigin(url, origin)) {
      event.preventDefault();
      if (!isLocal && offerExternal) openExternalLink(win, url, true);
    }
  };
  win.webContents.on('will-navigate', (event, details) => denyOtherOrigin(event, details, true));
  win.webContents.on('will-redirect', (event, details) => denyOtherOrigin(event, details, false));
  installPermissions(win, origin, isLocal);
  // 0.60: asked while the page loads, so starting isn't slower; only when a window is going to be shown.
  const updateCheck =
    !isLocal && updateSupported() && !(desktopPreferences.background && startHidden)
      ? findUpdate(updateConfig, app.getVersion(), origin, signedInFetch(origin), updateLocal)
          .then((result) => (result.status === 'available' ? { release: result.release, kind: result.kind } : null))
          .catch(() => null)
      : null;
  try {
    let timer;
    try {
      await Promise.race([
        win.loadURL(`${origin}/`),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Server did not load within 20 seconds.')), 20_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    // A slow answer doesn't hold Orbit up: after 2.5 s it opens, and the update comes as a note instead.
    const waitBriefly = new Promise((resolve) => setTimeout(() => resolve(null), 2500));
    if (updateCheck && (await updateBeforeStart(origin, Promise.race([updateCheck, waitBriefly])))) return win;
    if (desktopPreferences.background && startHidden) sendVisibility(win);
    else {
      // 0.61.3: Orbit opens maximized; un-maximizing returns to 1360 × 840.
      win.maximize();
      win.show();
    }
    startHidden = false;
    return win;
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    if (mainWindow === win) mainWindow = undefined;
    throw error;
  }
}

async function switchConnection(choice, persist) {
  if (choice?.mode !== 'local' && choice?.mode !== 'remote') {
    throw new Error('Choose this computer or enter a remote HTTPS server.');
  }
  const slot = choice.mode === 'remote' ? validSlot(choice.slot) : 0;
  const target =
    choice.mode === 'remote'
      ? { mode: 'remote', url: normalizeRemoteUrl(choice.url), ...(slot ? { slot } : {}) }
      : { mode: 'local' };
  if (target.mode === 'remote') await verifyRemoteServer(target.url);
  if (quitting) throw new Error('Orbit is closing.');
  if (mainWindow && !mainWindow.isDestroyed()) {
    await finishWindowRecordings(mainWindow);
    forceClose.add(mainWindow);
    mainWindow.close();
  }
  mainWindow = undefined;
  activeConnection = undefined;
  await stopLocal();
  let origin;
  try {
    origin = target.mode === 'local' ? await startLocal() : target.url;
    if (quitting) throw new Error('Orbit is closing.');
    const win = await createAppWindow(origin, target.mode === 'local', slot);
    mainWindow = win;
    activeConnection = target;
    win.on('closed', () => {
      if (mainWindow === win) mainWindow = undefined;
    });
    if (persist) {
      try {
        await saveConnectionChoice(app.getPath('userData'), target);
      } catch (error) {
        console.error('Could not save the connection choice:', error);
        void dialog.showMessageBox(win, {
          type: 'warning',
          title: 'Connection preference not saved',
          message: 'Orbit connected, but could not save this choice for the next launch.',
          buttons: ['OK'],
        });
      }
    }
    if (chooserWindow && !chooserWindow.isDestroyed()) chooserWindow.close();
    if (mediaFailure) showMediaNotice();
  } catch (error) {
    if (target.mode === 'local') await stopLocal();
    throw error;
  }
}

function startTransition(choice, persist) {
  if (quitting) throw new Error('Orbit is closing.');
  const task = switchConnection(choice, persist);
  transitionTask = task;
  return task
    .catch(async (error) => {
      // 1.0.3: a switch that fails after closing the app's window opens the chooser with the reason, rather than
      // leaving Orbit running with no window.
      if (!quitting && BrowserWindow.getAllWindows().length === 0)
        await showChooser(error instanceof Error ? error.message : String(error)).catch(() => app.quit());
      throw error;
    })
    .finally(() => {
      if (transitionTask === task) transitionTask = undefined;
    });
}

function isChooserSender(event) {
  return Boolean(
    chooserWindow &&
    !chooserWindow.isDestroyed() &&
    event.sender === chooserWindow.webContents &&
    event.senderFrame === chooserWindow.webContents.mainFrame &&
    event.senderFrame.url === chooserUrl,
  );
}

async function showChooser(initialError, discoverNearby = false) {
  if (chooserWindow && !chooserWindow.isDestroyed()) {
    chooserWindow.focus();
    if (initialError) chooserWindow.webContents.send('nexus-connection:error', initialError);
    if (discoverNearby) chooserWindow.webContents.send('nexus-connection:start-discovery');
    return chooserWindow;
  }
  const chooser = new BrowserWindow({
    title: `Connect to ${branding.name}`,
    icon: path.join(__dirname, '..', 'assets', 'orbit.png'),
    width: 500,
    // 0.68.1 (bug list): tall enough that "Another Orbit server" shows without scrolling (on short screens, the most
    // that fits).
    height: Math.max(450, Math.min(730, screen.getPrimaryDisplay().workAreaSize.height - 40)),
    minWidth: 460,
    minHeight: 450,
    resizable: true,
    backgroundColor: '#07080a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'connection-preload.cjs'),
      partition: 'nexus-connection-chooser',
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  chooserWindow = chooser;
  chooser.webContents.session.setPermissionCheckHandler(() => false);
  chooser.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  chooser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  chooser.webContents.on('will-navigate', (event) => event.preventDefault());
  chooser.on('closed', () => {
    nearbyScanGeneration++;
    nearbyScan?.stop();
    nearbyScan = undefined;
    if (chooserWindow === chooser) chooserWindow = undefined;
  });
  await chooser.loadFile(chooserFile);
  if (initialError) chooser.webContents.send('nexus-connection:error', initialError);
  if (discoverNearby) chooser.webContents.send('nexus-connection:start-discovery');
  return chooser;
}

/** 0.62: the windows a page may open (window.open with these names). */
const CHILD_WINDOWS = {
  'orbit-call': () => ({
    width: 960,
    height: 620,
    minWidth: 420,
    minHeight: 320,
    title: 'Orbit call',
    autoHideMenuBar: true,
    backgroundColor: '#121318',
    icon: path.join(__dirname, '..', 'assets', 'orbit.png'),
  }),
  'orbit-overlay': () => {
    return {
      // 0.67.3 (report 4): where Settings says — the middle of the right side unless the person moved it.
      ...overlayPosition(require('electron').screen.getPrimaryDisplay().workArea, overlayAt),
      ...OVERLAY_SIZE,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      title: 'Orbit overlay',
    };
  },
};

function isMainAppSender(event) {
  return Boolean(
    mainWindow &&
    !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame &&
    sameOrigin(event.senderFrame.url, new URL(mainWindow.webContents.getURL()).origin),
  );
}

function readableConnectionError(error, mode) {
  console.error(`Could not connect to ${mode} Orbit:`, error);
  if (error instanceof ConnectionInputError) return error.message;
  if (mode === 'remote') {
    return 'Could not connect. Check the HTTPS address, the server, and its trusted certificate.';
  }
  return error instanceof Error ? error.message : 'Could not start Orbit on this computer.';
}

async function initialize() {
  desktopPreferences = await readDesktopPreferences(app.getPath('userData'));
  applyGameDetection();
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'orbit.png'));
  if (icon.isEmpty()) throw new Error('Orbit tray icon is missing');
  tray = new Tray(icon.resize({ width: 20, height: 20 }));
  tray.setToolTip(`${branding.name} — running in the background`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${branding.name}`, click: showMainWindow },
      // 0.68.1 (bug list): always reachable, also from a sign-in screen that has no Settings.
      { label: 'Change server…', click: () => void showChooser() },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('double-click', showMainWindow);
  // 1.1 (Linux app): Linux panels send a click (where they send anything; the menu always has Open).
  if (process.platform === 'linux') tray.on('click', showMainWindow);
  // An AppImage that was moved: the login entry follows it.
  if (process.platform === 'linux' && desktopPreferences.startup && startupSupported())
    void setAutostart(true, linuxProgram()).catch((error) => console.error('Could not refresh the login entry:', error));
  ipcMain.handle('nexus-recording:begin', async (event) => {
    if (!isMainAppSender(event) || quitting) throw new Error('Untrusted or closing Orbit window');
    const win = mainWindow;
    if (recordingDialogs.has(win.id) || recordingFiles.hasOpen(win.id))
      throw new Error('A recording is already starting or running');
    recordingDialogs.add(win.id);
    try {
      const selected = await dialog.showSaveDialog(win, {
        title: 'Save call recording',
        defaultPath: path.join(
          app.getPath('videos'),
          `${branding.name} recording ${new Date().toISOString().replace(/[:.]/g, '-')}.webm`,
        ),
        filters: [{ name: 'WebM video', extensions: ['webm'] }],
        properties: ['showOverwriteConfirmation', 'createDirectory'],
      });
      if (selected.canceled || !selected.filePath) return null;
      if (!isMainAppSender(event) || win !== mainWindow || quitting) throw new Error('Orbit is closing');
      const opened = await recordingFiles.begin(win.id, selected.filePath);
      if (!isMainAppSender(event) || win !== mainWindow || quitting) {
        await recordingFiles.abort(win.id, opened.id);
        throw new Error('Orbit is closing');
      }
      return opened;
    } finally {
      recordingDialogs.delete(win.id);
    }
  });
  ipcMain.handle('nexus-recording:append', (event, value) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return recordingFiles.append(mainWindow.id, value?.id, value?.sequence, value?.data);
  });
  ipcMain.handle('nexus-recording:finish', (event, id) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return recordingFiles.finish(mainWindow.id, id);
  });
  ipcMain.handle('nexus-recording:abort', (event, id) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return recordingFiles.abort(mainWindow.id, id);
  });
  ipcMain.handle('nexus-recording:reveal', (event, id) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    shell.showItemInFolder(recordingFiles.reveal(mainWindow.id, id));
  });
  ipcMain.on('nexus-recording:stopped', (event, nonce) => {
    if (!isMainAppSender(event)) return;
    const pending = recordingStops.get(mainWindow.id);
    if (pending?.nonce === nonce) pending.resolve();
  });
  ipcMain.handle('nexus-app:desktop-state', (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return desktopState();
  });
  ipcMain.handle('nexus-app:update-state', async (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (!updateSupported()) return { status: 'unsupported' };
    return { ...updateState, ...(remoteOrigin() ? {} : { status: 'no-server' }), whatsNew: await takeWhatsNew() };
  });
  ipcMain.handle('nexus-app:update-check', (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return checkUpdates();
  });
  ipcMain.handle('nexus-app:update-install', async (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    const update = downloadedUpdate ?? (await waitingUpdate());
    if (!update) throw new Error('There is no downloaded update to install');
    await installUpdate(update);
  });
  ipcMain.handle('nexus-app:trusted-shell-reset', (event, completed) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (completed === true) trustedShellPrepared.add(event.sender);
    return trustedRemoteWindows.has(event.sender) && !trustedShellPrepared.has(event.sender);
  });
  // 0.62.1 (report 3): the clip shortcut as a mouse button (3–5, 0 = off), also while a game is in front.
  ipcMain.handle('nexus-ptt:set-mouse', (event, button) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (![0, 3, 4, 5].includes(button)) throw new Error('Invalid mouse button');
    return pushToTalk.setMouse(button || null);
  });
  // 0.62.1 (report 3): a clip from the shortcut goes straight to Videos\Orbit Clips (no dialog over the game).
  ipcMain.handle('orbit:save-clip', async (event, data, name) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (!(data instanceof Uint8Array) || data.length > 512 * 1024 * 1024) throw new Error('Invalid clip');
    const safe = String(name ?? '').replace(/[^\p{L}\p{N} ._,'()-]/gu, '-').slice(0, 120).trim() || 'Orbit clip';
    const folder = path.join(app.getPath('videos'), 'Orbit Clips');
    await fsp.mkdir(folder, { recursive: true });
    // 0.63.2 (report 2): clips are MP4 now (WebM from older pages).
    const extension = /\.webm$/i.test(safe) ? '.webm' : '.mp4';
    const base = safe.toLowerCase().endsWith(extension) ? safe.slice(0, -extension.length) : safe;
    const file = path.join(folder, `${base}${extension}`);
    await fsp.writeFile(file, data, { flag: 'wx' }).catch(async (error) => {
      if (error.code !== 'EEXIST') throw error;
      await fsp.writeFile(path.join(folder, `${base} ${Date.now()}${extension}`), data, { flag: 'wx' });
    });
    return folder;
  });
  ipcMain.handle('orbit:open-clips', async (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    await shell.openPath(path.join(app.getPath('videos'), 'Orbit Clips'));
  });
  ipcMain.handle('nexus-ptt:set', (event, code) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (code !== '' && (typeof code !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(code)))
      throw new Error('Invalid push-to-talk key');
    return pushToTalk.set(code);
  });
  // 0.57.6 (Day 2 #1): a picture of the Orbit window's own contents (never the rest of the screen), as a PNG data URL.
  ipcMain.handle('orbit:capture-window', async (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return (await event.sender.capturePage()).toDataURL();
  });
  // 0.59 (#9): one id for this PC, kept in Orbit's own folder, so a refused sign-up (under 13) can't simply be
  // tried again with another date. It says nothing about the person.
  ipcMain.handle('orbit:device-id', (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    const file = path.join(app.getPath('userData'), 'orbit-device-id');
    try {
      const saved = readFileSync(file, 'utf8').trim();
      if (/^[A-Za-z0-9_-]{16,128}$/.test(saved)) return saved;
    } catch {
      // No id yet.
    }
    const id = `${randomUUID()}${randomUUID()}`.replace(/-/g, '');
    try {
      writeFileSync(file, id);
    } catch {
      // Still usable for this run.
    }
    return id;
  });
  ipcMain.handle('orbit:overlay-place', (event, x, y) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    overlayAt = overlayPlace(x, y);
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    const at = overlayPosition(require('electron').screen.getPrimaryDisplay().workArea, overlayAt);
    // The size is set again each time: at 125 % scaling, moving alone let the window grow a pixel per move (measured).
    overlayWindow.setBounds({ ...at, ...OVERLAY_SIZE });
  });
  ipcMain.handle('orbit:current-game', (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return withIcon(gameDetector.current());
  });
  ipcMain.handle('orbit:current-music', (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return musicDetector.current();
  });
  ipcMain.handle('nexus-app:desktop-preferences', async (event, value) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (preferencesBusy) throw new Error('Desktop preferences are already being saved');
    if (
      !value ||
      // 0.80.1: and the Listening to switch (0.62) — refused here, every change in Settings → Desktop app failed.
      Object.keys(value).some((key) => !['background', 'startup', 'games', 'music'].includes(key)) ||
      typeof value.background !== 'boolean' ||
      typeof value.startup !== 'boolean' ||
      (value.games !== undefined && typeof value.games !== 'boolean') ||
      (value.music !== undefined && typeof value.music !== 'boolean')
    )
      throw new Error('Invalid desktop preferences');
    if (!startupSupported() && value.startup)
      throw new Error('Starting Orbit with the computer is available in the installed app');
    preferencesBusy = true;
    const previous = desktopPreferences;
    const changeStartup = previous.startup !== value.startup && startupSupported();
    const login = async (enabled) =>
      process.platform === 'linux'
        ? setAutostart(enabled, linuxProgram())
        : app.setLoginItemSettings({
            openAtLogin: enabled,
            path: process.execPath,
            args: ['--nexus-background'],
          });
    try {
      if (changeStartup) await login(value.startup);
      desktopPreferences = await saveDesktopPreferences(app.getPath('userData'), {
        version: 1,
        ...value,
        games: value.games ?? previous.games,
        music: value.music ?? previous.music,
      });
      applyGameDetection();
      return desktopState();
    } catch (error) {
      if (changeStartup) await login(previous.startup).catch(() => {});
      throw error;
    } finally {
      preferencesBusy = false;
    }
  });
  ipcMain.handle('nexus-app:notify', (event, value) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (
      !value ||
      typeof value.title !== 'string' ||
      typeof value.body !== 'string' ||
      !['message', 'call'].includes(value.kind) ||
      value.title.length > 100 ||
      value.body.length > 300
    )
      throw new Error('Invalid notification');
    if (Date.now() - lastNotification[value.kind] < 1000 || !Notification.isSupported()) return false;
    lastNotification[value.kind] = Date.now();
    const notification = new Notification({ title: value.title, body: value.body, icon });
    notification.on('click', showMainWindow);
    notification.show();
    return true;
  });
  // No menu bar: the app has its own title bar; "Choose connection" lives in Settings and Ctrl+Shift+L.
  // 0.80: a Mac needs its menu bar (the Edit menu) for Cmd+C / Cmd+V / Cmd+Q to work at all.
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null,
  );
  const trustedMain = (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    return mainWindow;
  };
  // 0.55: Settings → Clear cache also empties the browser cache of this window's session (pictures, videos).
  // 0.68.5: the key that seals Orbit's local data (encryption keys, offline messages), locked by Windows for this
  // account and tied to the page's server address.
  ipcMain.handle('nexus-app:vault', (event, action, value) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    const origin = new URL(event.senderFrame.url).origin;
    if (action === 'protect') return protectSecret(systemProtection(safeStorage), origin, value);
    if (action === 'unprotect') return unprotectSecret(systemProtection(safeStorage), origin, value);
    throw new Error('Invalid request');
  });
  // 0.68.5: link previews for encrypted messages, made by this PC with the server's own careful fetcher (http(s)
  // only, no private or local addresses even after redirects, size and time limits), so the server never sees the link.
  let linkPreviewer = null;
  const previewTimes = [];
  let previewsRunning = 0;
  ipcMain.handle('nexus-app:link-preview', async (event, value) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//i.test(value)) return null;
    const now = Date.now();
    while (previewTimes.length && now - previewTimes[0] > 60_000) previewTimes.shift();
    // 30 a minute, 3 at once, an answer within 15 seconds: a slow site can't hold this PC's connections open.
    if (previewTimes.length >= 30 || previewsRunning >= 3) return null;
    previewTimes.push(now);
    linkPreviewer ??= require('../dist-server/linkPreview.cjs').createLinkPreviewer();
    previewsRunning++;
    const making = makeLinkPreview(linkPreviewer, value).finally(() => previewsRunning--);
    return Promise.race([making, new Promise((done) => setTimeout(done, 15_000, null).unref())]);
  });
  async function makeLinkPreview(linkPreviewer, value) {
    const preview = await linkPreviewer.preview(value);
    if (!preview) return null;
    let picture = null;
    if (preview.image) {
      const signed = new URL(preview.image, 'http://orbit.invalid');
      const found = await linkPreviewer
        .image(signed.searchParams.get('u') ?? '', signed.searchParams.get('s') ?? '')
        .catch(() => null);
      if (found && found.body.length <= 8_000_000) picture = { type: found.type, data: found.body.toString('base64') };
    }
    const { url, kind, title, description, siteName } = preview;
    return { url, kind, title, description, siteName, picture };
  }
  ipcMain.handle('nexus-app:clear-cache', async (event) => {
    trustedMain(event);
    await event.sender.session.clearCache();
    return true;
  });
  // Unread count on the taskbar button (a small red badge drawn by the page) and a flash for new alerts.
  ipcMain.handle('nexus-app:badge', (event, value) => {
    const win = trustedMain(event);
    const count = Math.max(0, Math.min(9999, Math.floor(Number(value?.count) || 0)));
    const image =
      typeof value?.image === 'string' &&
      value.image.startsWith('data:image/png;base64,') &&
      value.image.length < 40000
        ? nativeImage.createFromDataURL(value.image)
        : null;
    if (process.platform === 'win32') {
      if (count > 0 && image && !image.isEmpty()) win.setOverlayIcon(image, `${count} unread`);
      else win.setOverlayIcon(null, '');
    }
    try {
      app.setBadgeCount(count);
    } catch {
      // Not supported everywhere.
    }
    return true;
  });
  // 0.53: seconds since anyone touched this PC (keyboard or mouse, any app), for the automatic idle status.
  // ORBIT_TEST_ACTIVE=1 (tests only): someone is at the computer — a test machine nobody touches (a PC left alone,
  // GitHub's Mac) would otherwise show the "Out orbiting somewhere?" screen over the app after ten minutes.
  ipcMain.handle('nexus-app:idle-seconds', (event) => {
    trustedMain(event);
    return process.env.ORBIT_TEST_ACTIVE === '1' ? 0 : powerMonitor.getSystemIdleTime();
  });
  ipcMain.handle('nexus-app:attention', (event) => {
    const win = trustedMain(event);
    if (win.isFocused()) return false;
    win.flashFrame(true);
    win.once('focus', () => {
      if (!win.isDestroyed()) win.flashFrame(false);
    });
    return true;
  });
  ipcMain.handle('nexus-window:minimize', (event) => trustedMain(event).minimize());
  ipcMain.handle('nexus-window:toggle-maximize', (event) => {
    const win = trustedMain(event);
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle('nexus-window:close', (event) => trustedMain(event).close());
  ipcMain.handle('nexus-window:state', (event) => ({ maximized: trustedMain(event).isMaximized() }));
  // In-app screen picker: list what can be shared (without Orbit itself), then store the user's pick
  // for the very next getDisplayMedia from this window.
  ipcMain.handle('nexus-screen:sources', (event) => {
    const win = trustedMain(event);
    let ownSourceId = '';
    try {
      ownSourceId = win.getMediaSourceId();
    } catch (error) {
      console.warn('Could not identify the Orbit window for the screen picker:', error);
    }
    return screenPicker.list(event.sender.id, ownSourceId);
  });
  ipcMain.handle('nexus-screen:choose', (event, value) => {
    trustedMain(event);
    return screenPicker.choose(event.sender.id, value);
  });
  ipcMain.handle('nexus-shortcuts:set', (event, value) => {
    trustedMain(event);
    return setVoiceShortcuts(event.sender.id, value);
  });
  // While a "press a key" recorder is open, so the current shortcuts don't fire.
  ipcMain.handle('nexus-shortcuts:suspend', (event, on) => {
    trustedMain(event);
    globalShortcut.setSuspended(on === true);
  });
  // The interface already asked the user (or the site is on their trusted list).
  ipcMain.handle('nexus-app:open-external', (event, value) => {
    openExternalLink(trustedMain(event), typeof value === 'string' ? value : '', false);
  });
  ipcMain.handle('nexus-app:choose-connection', async (event) => {
    trustedMain(event);
    await showChooser();
  });
  // 0.62 (#23): accounts you've signed in with (any server, several on one), and switching between them.
  const accountsFile = () => path.join(app.getPath('userData'), 'accounts.json');
  const readAccounts = () => {
    try {
      const list = JSON.parse(readFileSync(accountsFile(), 'utf8'));
      return Array.isArray(list)
        ? list.filter(
            (entry) =>
              entry && typeof entry.url === 'string' && typeof entry.name === 'string' && validSlot(entry.slot) === entry.slot,
          )
        : [];
    } catch {
      return [];
    }
  };
  const writeAccounts = (list) => writeFileSync(accountsFile(), JSON.stringify(list.slice(0, 20)), { mode: 0o600 });
  const same = (entry, url, slot) => entry.url === url && entry.slot === slot;
  ipcMain.handle('orbit:accounts', (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    const active = activeConnection?.mode === 'remote' ? { url: activeConnection.url, slot: activeConnection.slot ?? 0 } : null;
    return { accounts: readAccounts(), active };
  });
  ipcMain.handle('orbit:accounts:remember', (event, value) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (activeConnection?.mode !== 'remote' || typeof value?.name !== 'string') return false;
    const url = activeConnection.url;
    const slot = activeConnection.slot ?? 0;
    const entry = { url, slot, name: value.name.slice(0, 80), username: String(value.username ?? '').slice(0, 40) };
    writeAccounts([entry, ...readAccounts().filter((item) => !same(item, url, slot))]);
    return true;
  });
  ipcMain.handle('orbit:accounts:switch', async (event, value) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    const slot = validSlot(value?.slot);
    const known = readAccounts().some((item) => same(item, value?.url, slot));
    const adding = value?.add === true && activeConnection?.mode === 'remote';
    if (!known && !adding) throw new Error('That account is not on this PC');
    // A new account on this server takes the first free slot (its own storage, so both stay signed in).
    const url = adding ? activeConnection.url : value.url;
    const free = adding
      ? [...Array(10).keys()].find(
          (n) => n !== (activeConnection.slot ?? 0) && !readAccounts().some((item) => same(item, url, n)),
        )
      : slot;
    if (free === undefined) throw new Error('This PC already has ten accounts on this server');
    await startTransition({ mode: 'remote', url, slot: free }, true);
    return true;
  });
  ipcMain.handle('orbit:accounts:forget', async (event, value) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    const slot = validSlot(value?.slot);
    if (typeof value?.url !== 'string') return false;
    if (activeConnection?.mode === 'remote' && same({ url: activeConnection.url, slot: activeConnection.slot ?? 0 }, value.url, slot))
      throw new Error('Switch to another account before removing this one');
    writeAccounts(readAccounts().filter((item) => !same(item, value.url, slot)));
    // Signed out on this PC: its cookies and stored data go with it.
    await session.fromPartition(remotePartition(value.url, slot)).clearStorageData();
    return true;
  });
  // 0.81 (release): after "Delete my account" the account in use leaves this PC's list too — but only once its server
  // refuses this PC's sign-in for it (deleted, not just a page asking). Then another saved account opens, or sign-in.
  ipcMain.handle('orbit:accounts:forget-deleted', async (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    if (activeConnection?.mode !== 'remote') return false;
    const url = activeConnection.url;
    const slot = activeConnection.slot ?? 0;
    const answer = await signedInFetch(url)(new URL('/api/bootstrap', url).href).catch(() => null);
    if (answer?.status !== 401) return false;
    writeAccounts(readAccounts().filter((item) => !same(item, url, slot)));
    const stored = session.fromPartition(remotePartition(url, slot));
    const next = readAccounts()[0];
    if (!next) {
      await stored.clearStorageData();
      BrowserWindow.fromWebContents(event.sender)?.webContents.reload();
      return true;
    }
    try {
      await startTransition({ mode: 'remote', url: next.url, slot: next.slot }, true);
    } finally {
      await stored.clearStorageData();
    }
    return true;
  });
  ipcMain.handle('nexus-app:discover-nearby', async (event) => {
    if (!isMainAppSender(event)) throw new Error('Untrusted Orbit window');
    await showChooser(undefined, true);
    return { ok: true };
  });
  ipcMain.handle('nexus-connection:state', async (event) => {
    if (!isChooserSender(event)) throw new Error('Untrusted connection chooser');
    return {
      active: activeConnection,
      saved: await readConnectionChoice(app.getPath('userData')),
      branding,
    };
  });
  ipcMain.handle('nexus-connection:choose', async (event, choice) => {
    if (!isChooserSender(event)) throw new Error('Untrusted connection chooser');
    if (connecting) return { ok: false, error: 'A connection is already in progress.' };
    connecting = true;
    try {
      await startTransition(choice || {}, true);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: readableConnectionError(error, choice?.mode) };
    } finally {
      connecting = false;
    }
  });
  ipcMain.handle('nexus-connection:discover', (event) => {
    if (!isChooserSender(event)) throw new Error('Untrusted connection chooser');
    const generation = ++nearbyScanGeneration;
    nearbyScan?.stop();
    nearbyScan = undefined;
    const chooser = chooserWindow;
    const send = (channel, value) => {
      if (generation === nearbyScanGeneration && chooser && !chooser.isDestroyed())
        chooser.webContents.send(channel, value);
    };
    try {
      nearbyScan = scanNearbyServers({
        onUpdate: (servers) => send('nexus-connection:nearby', servers),
        onDone: () => {
          if (generation === nearbyScanGeneration) nearbyScan = undefined;
          send('nexus-connection:nearby-done', true);
        },
        onError: (error) => {
          console.warn('Orbit nearby-server search failed:', error);
          send('nexus-connection:nearby-error', 'Nearby search is unavailable. Enter the address above.');
        },
      });
      return { ok: true };
    } catch (error) {
      console.warn('Orbit nearby-server search could not start:', error);
      return { ok: false, error: 'Nearby search is unavailable. Enter the address above.' };
    }
  });
  const override = process.env.NEXUS_DESKTOP_CONNECTION;
  if (override && override !== 'local') {
    throw new Error(
      'NEXUS_DESKTOP_CONNECTION only accepts local; remote servers must be chosen in the desktop UI.',
    );
  }
  const saved =
    override === 'local' ? { mode: 'local' } : await readConnectionChoice(app.getPath('userData'));
  if (!saved) return showChooser();
  try {
    await startTransition(saved, false);
  } catch (error) {
    await showChooser(readableConnectionError(error, saved.mode));
  }
}

app
  .whenReady()
  .then(initialize)
  .then(() => {
    if (updateSupported()) {
      void removeOldInstallers(updatesFolder(), app.getVersion());
      // 0.71.2: after 10 s running, this version counts as started (the update window keeps a patch only then).
      setTimeout(() => {
        void fsp
          .mkdir(updatesFolder(), { recursive: true })
          .then(() => fsp.writeFile(path.join(updatesFolder(), 'started.txt'), app.getVersion()))
          .catch(() => {});
      }, 10_000).unref();
      setTimeout(() => void checkUpdates(), 5000).unref();
      setInterval(() => void checkUpdates(), 4 * 60 * 60_000).unref();
    }
  })
  .catch(async (error) => {
    console.error('Could not start Orbit:', error);
    dialog.showErrorBox('Orbit could not start', error.message || String(error));
    try {
      await stopLocal();
    } catch (stopError) {
      console.error('Could not stop Orbit after startup failure:', stopError);
    }
    app.quit();
  });
// 1.0.3 (bug: "switch account ... closes the app"): switching accounts closes the window before opening the next one;
// that isn't the last window closing.
app.on('window-all-closed', () => {
  if (!transitionTask) app.quit();
});
app.on('activate', showMainWindow);
app.on('will-quit', () => {
  gameDetector.stop();
  musicDetector.stop();
  pushToTalk.stop();
  tray?.destroy();
  try {
    globalShortcut.unregisterAll();
  } catch (error) {
    console.warn('Could not release global shortcuts:', error);
  }
});
app.on('before-quit', (event) => {
  if (shutdownFinished) return;
  event.preventDefault();
  quitting = true;
  shutdownPromise ??= (async () => {
    try {
      await transitionTask;
    } catch {
      // A failed connection is already shown in the chooser or startup log.
    }
    await finishWindowRecordings(mainWindow);
    await stopLocal();
  })();
  void shutdownPromise
    .catch((error) => console.error('Could not stop Orbit cleanly:', error))
    .finally(() => {
      shutdownFinished = true;
      app.quit();
    });
});
