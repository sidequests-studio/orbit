const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('nexusDesktop', {
  trustedRemoteInterface: process.argv.includes('--nexus-trusted-remote-interface'),
  needsTrustedShellReset: () => ipcRenderer.invoke('nexus-app:trusted-shell-reset'),
  completedTrustedShellReset: () => ipcRenderer.invoke('nexus-app:trusted-shell-reset', true),
  // 0.68.5: the key that seals Orbit's local data, locked by Windows for this account (electron/vault.cjs).
  protectSecret: (text) => ipcRenderer.invoke('nexus-app:vault', 'protect', text),
  unprotectSecret: (blob) => ipcRenderer.invoke('nexus-app:vault', 'unprotect', blob),
  // 0.68.5: a link preview made by this PC (encrypted messages: the server never sees the link).
  linkPreview: (url) => ipcRenderer.invoke('nexus-app:link-preview', url),
  recordings: {
    begin: () => ipcRenderer.invoke('nexus-recording:begin'),
    append: (value) => ipcRenderer.invoke('nexus-recording:append', value),
    finish: (id) => ipcRenderer.invoke('nexus-recording:finish', id),
    abort: (id) => ipcRenderer.invoke('nexus-recording:abort', id),
    reveal: (id) => ipcRenderer.invoke('nexus-recording:reveal', id),
    onStopRequest: (callback) => {
      const listener = (_event, nonce) => {
        Promise.resolve()
          .then(callback)
          .finally(() => ipcRenderer.send('nexus-recording:stopped', nonce))
          .catch(() => {});
      };
      ipcRenderer.on('nexus-recording:stop-request', listener);
      return () => ipcRenderer.removeListener('nexus-recording:stop-request', listener);
    },
  },
  discoverNearby: () => ipcRenderer.invoke('nexus-app:discover-nearby'),
  getState: () => ipcRenderer.invoke('nexus-app:desktop-state'),
  updates: {
    getState: () => ipcRenderer.invoke('nexus-app:update-state'),
    check: () => ipcRenderer.invoke('nexus-app:update-check'),
    // 0.60: downloads happen by themselves; this closes Orbit and installs the downloaded update.
    install: () => ipcRenderer.invoke('nexus-app:update-install'),
    onStatus: (callback) => {
      const listener = (_event, value) => callback(value);
      ipcRenderer.on('nexus-app:update-state', listener);
      return () => ipcRenderer.removeListener('nexus-app:update-state', listener);
    },
  },
  setPreferences: (value) => ipcRenderer.invoke('nexus-app:desktop-preferences', value),
  notify: (value) => ipcRenderer.invoke('nexus-app:notify', value),
  setBadge: (value) => ipcRenderer.invoke('nexus-app:badge', value),
  // The disk cache is emptied by the main process; pictures still held in this window's memory are dropped here.
  clearCache: async () => {
    const cleared = await ipcRenderer.invoke('nexus-app:clear-cache');
    webFrame.clearCache();
    return cleared;
  },
  requestAttention: () => ipcRenderer.invoke('nexus-app:attention'),
  // 0.53: seconds since the PC was last used (for the automatic idle status).
  idleSeconds: () => ipcRenderer.invoke('nexus-app:idle-seconds'),
  onVisibility: (callback) => {
    const listener = (_event, visible) => callback(Boolean(visible));
    ipcRenderer.on('nexus-app:visibility', listener);
    return () => ipcRenderer.removeListener('nexus-app:visibility', listener);
  },
  openExternal: (url) => ipcRenderer.invoke('nexus-app:open-external', url),
  // 0.50: upload progress through the online-server relay.
  onUploadProgress: (callback) => {
    const listener = (_event, value) =>
      callback({ id: String(value?.id ?? ''), loaded: Number(value?.loaded) || 0 });
    ipcRenderer.on('orbit:upload-progress', listener);
    return () => ipcRenderer.removeListener('orbit:upload-progress', listener);
  },
  chooseConnection: () => ipcRenderer.invoke('nexus-app:choose-connection'),
  // 0.57 (#6): push-to-talk while another window is in front (the key as a KeyboardEvent.code; '' = off).
  pushToTalk: {
    set: (code) => ipcRenderer.invoke('nexus-ptt:set', code),
    // 0.62.1 (report 3): the clip shortcut as a mouse button (3–5, 0 = off).
    setMouse: (button) => ipcRenderer.invoke('nexus-ptt:set-mouse', button),
    onState: (callback) => {
      const listener = (_event, down) => callback(down === true);
      ipcRenderer.on('nexus-ptt:state', listener);
      return () => ipcRenderer.removeListener('nexus-ptt:state', listener);
    },
  },
  // 0.57.6 (Day 2 #1): a PNG of the Orbit window only, for "Report a problem".
  captureWindow: () => ipcRenderer.invoke('orbit:capture-window'),
  // 0.62.1 (report 3): clips from the shortcut, saved in Videos\Orbit Clips.
  clips: {
    save: (data, name) => ipcRenderer.invoke('orbit:save-clip', data, name),
    openFolder: () => ipcRenderer.invoke('orbit:open-clips'),
  },
  // 0.59 (#9): this PC's id (for the sign-up age check).
  deviceId: () => ipcRenderer.invoke('orbit:device-id'),
  // 0.67.3 (report 4): where the in-game overlay's window sits (0–1 from the left and the top of the screen).
  overlay: { place: (x, y) => ipcRenderer.invoke('orbit:overlay-place', x, y) },
  // 0.57 (#1): the game running on this PC ({ key, name, storeUrl, icon } or null) and its changes.
  games: {
    current: () => ipcRenderer.invoke('orbit:current-game'),
    onChange: (callback) => {
      const listener = (_event, game) => callback(game ?? null);
      ipcRenderer.on('orbit:game', listener);
      return () => ipcRenderer.removeListener('orbit:game', listener);
    },
  },
  // 0.62 (#23): your accounts on this PC and switching between them.
  accounts: {
    list: () => ipcRenderer.invoke('orbit:accounts'),
    remember: (value) => ipcRenderer.invoke('orbit:accounts:remember', value),
    switchTo: (value) => ipcRenderer.invoke('orbit:accounts:switch', value),
    forget: (value) => ipcRenderer.invoke('orbit:accounts:forget', value),
    // 0.81 (release): the account in use was just deleted (main checks its server agrees).
    forgetDeleted: () => ipcRenderer.invoke('orbit:accounts:forget-deleted'),
  },
  // 0.62 (#5): the song a music app is playing ({ title, artist } or null) and its changes.
  music: {
    current: () => ipcRenderer.invoke('orbit:current-music'),
    onChange: (callback) => {
      const listener = (_event, song) => callback(song ?? null);
      ipcRenderer.on('orbit:music', listener);
      return () => ipcRenderer.removeListener('orbit:music', listener);
    },
  },
  // In-app screen picker: list sources, then store the pick right before getDisplayMedia (null clears it).
  screenShare: {
    listSources: () => ipcRenderer.invoke('nexus-screen:sources'),
    choose: (value) => ipcRenderer.invoke('nexus-screen:choose', value ?? null),
  },
  // System-wide mute/deafen toggles (press only), in Electron accelerator syntax.
  voiceShortcuts: {
    set: (value) => ipcRenderer.invoke('nexus-shortcuts:set', value),
    suspend: (on) => ipcRenderer.invoke('nexus-shortcuts:suspend', on === true),
    onAction: (callback) => {
      const listener = (_event, action) => {
        if (action === 'toggleMute' || action === 'toggleDeafen' || action === 'clip') callback(action);
      };
      ipcRenderer.on('nexus-shortcuts:action', listener);
      return () => ipcRenderer.removeListener('nexus-shortcuts:action', listener);
    },
  },
  // 0.80: a Mac window keeps its own title bar and traffic lights, so the app draws no buttons of its own there.
  windowControls:
    process.platform === 'darwin'
      ? undefined
      : {
          minimize: () => ipcRenderer.invoke('nexus-window:minimize'),
          toggleMaximize: () => ipcRenderer.invoke('nexus-window:toggle-maximize'),
          close: () => ipcRenderer.invoke('nexus-window:close'),
          getState: () => ipcRenderer.invoke('nexus-window:state'),
          onState: (callback) => {
            const listener = (_event, state) => callback({ maximized: Boolean(state?.maximized) });
            ipcRenderer.on('nexus-window:state', listener);
            return () => ipcRenderer.removeListener('nexus-window:state', listener);
          },
        },
});
