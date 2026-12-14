function createRemoteMediaPermissionPrompt({
  win,
  webContents,
  origin,
  dialog,
  sameOrigin,
  isRemembered = () => false,
  remember = () => {},
}) {
  let pending = false;

  return async (contents, callback, details) => {
    const trusted = () =>
      !win.isDestroyed() &&
      contents === webContents &&
      details?.isMainFrame === true &&
      sameOrigin(webContents.getURL(), origin) &&
      sameOrigin(details.requestingUrl, origin) &&
      (!details.securityOrigin || sameOrigin(details.securityOrigin, origin));

    if (!trusted()) {
      callback(false);
      return;
    }
    // Asked once per server: an earlier approval for this origin covers later calls and tests.
    if (isRemembered()) {
      callback(true);
      return;
    }
    if (pending) {
      callback(false);
      return;
    }

    pending = true;
    try {
      const types = Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
      const device =
        types.includes('audio') && types.includes('video')
          ? 'microphone and camera'
          : types.includes('audio')
            ? 'microphone'
            : types.includes('video')
              ? 'camera'
              : 'microphone or camera';
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Allow media access?',
        message: `Allow ${origin} to use your ${device}?`,
        detail:
          'Orbit remembers this choice for this server, so calls and device tests will not ask again. You can still mute or turn off your camera at any time.',
        buttons: ['Allow', 'Deny'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      const allowed = response === 0 && trusted();
      if (allowed) remember();
      callback(allowed);
    } catch {
      callback(false);
    } finally {
      pending = false;
    }
  };
}

module.exports = { createRemoteMediaPermissionPrompt };
