// 1.1 (Linux app): installs a signed Orbit .deb update, as root. The app runs it through pkexec (the system asks for
// the password):
//   pkexec /usr/bin/env ELECTRON_RUN_AS_NODE=1 /opt/Orbit/orbit /opt/Orbit/resources/app.asar/electron/linux-update.cjs \
//     <the .deb> <its signed update file>
// All it trusts is root's: this file, updates.cjs and update-config.json beside it in the app, installed by the .deb. The two
// files it is given are the person's, which any of their programs could change while the password is asked, so it
// copies them where only root can write, checks the copies itself (the signature with the key built into Orbit, then
// size and SHA-256) and installs only that copy.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const updates = require('./updates.cjs');

const MAX_MANIFEST_BYTES = 64 * 1024;

/** Copies `file` into `folder` (root's), refusing anything but a regular file. */
function copyIn(file, folder, name) {
  if (!path.isAbsolute(file)) throw new Error('The update must be given by its full path');
  if (!fs.lstatSync(file).isFile()) throw new Error('The update must be a regular file');
  const copy = path.join(folder, name);
  fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  return copy;
}

/** `install(copy)` gets the checked copy; `temporaryRoot` is where root's private folder is made. */
async function installSignedDeb(deb, manifestFile, { config, install, temporaryRoot = os.tmpdir() }) {
  const keys = updates.trustedKeys(config);
  if (!keys.length) throw new Error('Updates are switched off in this Orbit');
  const folder = fs.mkdtempSync(path.join(temporaryRoot, 'orbit-update-'));
  try {
    const manifest = copyIn(manifestFile, folder, 'update.json');
    if (fs.statSync(manifest).size > MAX_MANIFEST_BYTES) throw new Error('The update file is too large');
    const release = updates.verifyLinuxManifest(JSON.parse(fs.readFileSync(manifest, 'utf8')), keys, 'deb');
    const copy = copyIn(deb, folder, 'Orbit.deb');
    if (!(await updates.verifyFile(copy, release))) throw new Error('The update failed its check');
    install(copy);
    return release;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** The system's installer: no questions (there's no one to answer them), the person's changed settings kept. */
function aptInstall(file) {
  execFileSync('/usr/bin/apt-get', ['install', '-y', '-o', 'Dpkg::Options::=--force-confold', file], {
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', DEBIAN_FRONTEND: 'noninteractive' },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
}

if (require.main === module) {
  const [deb, manifest] = process.argv.slice(2);
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'update-config.json'), 'utf8'));
  installSignedDeb(deb ?? '', manifest ?? '', { config, install: aptInstall }).then(
    (release) => console.log(`Orbit ${release.version} is installed.`),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}

module.exports = { installSignedDeb };
