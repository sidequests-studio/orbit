// 0.82 (legal): writes dist/third-party-notices.txt on every `vite build` — the name, version, license and license
// text of every package Orbit ships: those bundled into the interface, and the server's runtime dependencies (with
// theirs). Settings → Help → Legal → Open-source licenses shows it, and so does /licenses.
import { copyFileSync, existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i;

/** The folder of the package a bundled module comes from, or null for Orbit's own files. */
export function packageDirOf(moduleId) {
  const path = moduleId.replace(/^\0/, '').split('?')[0].replace(/[\\/]/g, sep);
  const marker = `${sep}node_modules${sep}`;
  const at = path.lastIndexOf(marker);
  if (at < 0) return null;
  const rest = path.slice(at + marker.length).split(sep);
  const parts = rest[0].startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1);
  if (!parts.every(Boolean)) return null;
  return path.slice(0, at + marker.length) + parts.join(sep);
}

/** Node's lookup: the nearest node_modules/<name> above `from`. */
function resolvePackage(from, name) {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

/** `names` (and the package folders `dirs`) and everything they depend on, as package folders (optional ones only
 * when installed). A bundled package's dependencies count too: some, like livekit-client, carry copies inside. */
export function dependencyClosure(root, names, dirs = []) {
  const found = new Set();
  const visit = (from, name) => visitDir(resolvePackage(from, name));
  const visitDir = (dir) => {
    if (!dir || found.has(dir)) return;
    found.add(dir);
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    for (const dependency of Object.keys({ ...json.dependencies, ...json.optionalDependencies }))
      visit(dir, dependency);
  };
  for (const name of names) visit(root, name);
  for (const dir of dirs) visitDir(dir);
  return found;
}

function licenseName(json) {
  if (typeof json.license === 'string') return json.license;
  if (json.license?.type) return json.license.type;
  if (Array.isArray(json.licenses)) return json.licenses.map((item) => item.type ?? item).join(' OR ');
  return 'UNKNOWN';
}

/** The notices text for these package folders (each name@version once, sorted). */
export function noticesText(dirs) {
  const entries = new Map();
  for (const dir of dirs) {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const key = `${json.name}@${json.version}`;
    if (!json.name || entries.has(key)) continue;
    const texts = readdirSync(dir)
      .filter((file) => LICENSE_FILE.test(file))
      .sort()
      .map((file) => readFileSync(join(dir, file), 'utf8').trim());
    entries.set(key, { name: json.name, version: json.version, license: licenseName(json), texts });
  }
  const list = [...entries.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
  const body = list.map((item) =>
    [
      `${item.name} ${item.version} — ${item.license}`,
      item.texts.length
        ? item.texts.join('\n\n')
        : `(The package has no license file. Its license: ${item.license}.)`,
    ].join('\n\n'),
  );
  return `${list.length} packages\n\n${body.join(`\n\n${'-'.repeat(78)}\n\n`)}\n`;
}

/** The Vite plugin: the bundled packages plus the server's runtime dependencies. */
export function thirdPartyNotices() {
  const bundled = new Set();
  let root = '';
  let output = '';
  return {
    name: 'orbit-third-party-notices',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      output = resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle))
        for (const id of item.type === 'chunk' ? [...Object.keys(item.modules), ...item.moduleIds] : []) {
          const dir = packageDirOf(id);
          if (dir && existsSync(join(dir, 'package.json'))) bundled.add(realpathSync(dir));
        }
    },
    closeBundle() {
      const own = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      const shipped = dependencyClosure(root, Object.keys(own.dependencies ?? {}), [...bundled]);
      // Orbit's own license, next to the notices (the repository's LICENSE, beside or above source/).
      const license = [join(root, 'LICENSE'), join(root, '..', 'LICENSE')].find((file) => existsSync(file));
      if (!license) throw new Error("Orbit's LICENSE file is missing.");
      copyFileSync(license, join(output, 'LICENSE.txt'));
      const extras = readFileSync(join(root, 'scripts', 'third-party-extras.txt'), 'utf8').trim();
      writeFileSync(
        join(output, 'third-party-notices.txt'),
        `${extras}\n\n${'='.repeat(78)}\n\n${noticesText(shipped)}`,
      );
    },
  };
}
