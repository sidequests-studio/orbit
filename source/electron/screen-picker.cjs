// In-app screen picker: the interface lists screens and windows, the user picks one, and that
// single-use choice answers the next getDisplayMedia request. Nothing is shared without a fresh pick.
const CHOICE_TTL_MS = 15_000;
const THUMBNAIL_SIZE = { width: 320, height: 180 };
const THUMBNAIL_QUALITY = 72;
const MAX_SOURCE_ID_LENGTH = 256;

function imageUrl(image, kind) {
  try {
    if (!image || typeof image.isEmpty !== 'function' || image.isEmpty()) return null;
    return kind === 'jpeg'
      ? `data:image/jpeg;base64,${image.toJPEG(THUMBNAIL_QUALITY).toString('base64')}`
      : `data:image/png;base64,${image.toPNG().toString('base64')}`;
  } catch {
    return null;
  }
}

// window:<HWND>:<other> — the HWND part identifies a top-level window.
function windowHandle(id) {
  const parts = String(id || '').split(':');
  return parts[0] === 'window' && parts[1] ? parts[1] : '';
}

function createScreenPicker({ desktopCapturer, platform = process.platform, now = Date.now }) {
  const listed = new Map(); // webContentsId -> Map(sourceId -> name), from the latest listing
  const listings = new Map(); // webContentsId -> number of the latest listing started
  let listingCount = 0;
  const pending = new Map(); // webContentsId -> { id, name, audio, expires }

  async function list(ownerId, ownMediaSourceId = '') {
    const generation = ++listingCount;
    listings.set(ownerId, generation);
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: THUMBNAIL_SIZE,
      fetchWindowIcons: true,
    });
    const own = windowHandle(ownMediaSourceId);
    const rows = [];
    for (const source of Array.isArray(sources) ? sources : []) {
      if (!source || typeof source.id !== 'string' || source.id.length > MAX_SOURCE_ID_LENGTH) continue;
      const kind = source.id.startsWith('screen:')
        ? 'screen'
        : source.id.startsWith('window:')
          ? 'window'
          : '';
      // Orbit's own window is never offered: sharing it would mirror the call into itself.
      if (!kind || (kind === 'window' && own && windowHandle(source.id) === own)) continue;
      const name =
        typeof source.name === 'string' && source.name.trim()
          ? source.name
          : kind === 'screen'
            ? 'Screen'
            : 'Untitled window';
      rows.push({
        id: source.id,
        name,
        kind,
        displayId: typeof source.display_id === 'string' ? source.display_id : '',
        thumbnail: imageUrl(source.thumbnail, 'jpeg'),
        icon: kind === 'window' ? imageUrl(source.appIcon, 'png') : null,
      });
    }
    // Screens first, then windows, otherwise in the order the system returned them.
    const shown = [
      ...rows.filter((row) => row.kind === 'screen'),
      ...rows.filter((row) => row.kind === 'window'),
    ];
    // An older listing that finishes late must not replace the allow-list of a newer one.
    if (listings.get(ownerId) === generation)
      listed.set(ownerId, new Map(shown.map((row) => [row.id, row.name])));
    return shown;
  }

  function choose(ownerId, value) {
    if (value === null || value === undefined) {
      pending.delete(ownerId);
      return false;
    }
    if (
      typeof value !== 'object' ||
      Array.isArray(value) ||
      typeof value.id !== 'string' ||
      !value.id ||
      value.id.length > MAX_SOURCE_ID_LENGTH ||
      typeof value.audio !== 'boolean'
    )
      throw new Error('Invalid screen choice');
    const name = listed.get(ownerId)?.get(value.id);
    if (name === undefined)
      throw new Error('That screen or window is no longer available. Refresh the list.');
    pending.set(ownerId, { id: value.id, name, audio: value.audio, expires: now() + CHOICE_TTL_MS });
    return true;
  }

  // Peek only: the display-media handler consumes the choice later with take().
  const hasPending = (ownerId) => (pending.get(ownerId)?.expires ?? 0) > now();

  function take(ownerId) {
    const choice = pending.get(ownerId);
    pending.delete(ownerId);
    return choice && choice.expires > now() ? choice : null;
  }

  // 'loopback' keeps the sharer's own speakers playing; 'loopbackWithMute' would silence their PC.
  const streamsFor = (choice, request) => ({
    video: { id: choice.id, name: choice.name },
    ...(choice.audio === true && request?.audioRequested === true && platform === 'win32'
      ? { audio: 'loopback' }
      : {}),
  });

  function forget(ownerId) {
    listed.delete(ownerId);
    listings.delete(ownerId);
    pending.delete(ownerId);
  }

  return { list, choose, hasPending, take, streamsFor, forget };
}

module.exports = { createScreenPicker, CHOICE_TTL_MS };
