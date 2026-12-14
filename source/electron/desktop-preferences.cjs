const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
// 0.57: games — show the game you're playing (missing in older files = on). 0.62: music — the song you're playing.
const defaults = { version: 1, background: true, startup: false, games: true, music: true };
function normalize(value) {
  if (
    !value ||
    value.version !== 1 ||
    typeof value.background !== 'boolean' ||
    typeof value.startup !== 'boolean' ||
    (value.games !== undefined && typeof value.games !== 'boolean') ||
    (value.music !== undefined && typeof value.music !== 'boolean')
  )
    throw new Error('Invalid desktop preferences');
  return {
    version: 1,
    background: value.background,
    startup: value.startup,
    games: value.games ?? true,
    music: value.music ?? true,
  };
}
async function readDesktopPreferences(directory) {
  try {
    const file = path.join(directory, 'desktop-preferences.json');
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096)
      throw new Error('Invalid desktop preference file');
    return normalize(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError || /Invalid desktop/.test(error.message))
      return { ...defaults };
    throw error;
  }
}
async function saveDesktopPreferences(directory, value) {
  const normalized = normalize(value);
  await fs.mkdir(directory, { recursive: true });
  const destination = path.join(directory, 'desktop-preferences.json');
  const temporary = `${destination}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(normalized), { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return normalized;
}
module.exports = { readDesktopPreferences, saveDesktopPreferences };
