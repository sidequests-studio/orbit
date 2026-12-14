import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const project = fileURLToPath(new URL('../', import.meta.url));
const sources = {
  unicode: {
    url: 'https://www.unicode.org/Public/18.0.0/emoji/emoji-test.txt',
    sha256: '8f3735cda1f92a779d78af67cf86066bb1f07143dc22f2ac29394d9bc57ab21a',
  },
  gemoji: {
    url: 'https://raw.githubusercontent.com/github/gemoji/ee6e06c648e85d601756b573d356327d4e51031d/db/emoji.json',
    sha256: 'b174ae2aeb321b52f64adb9ff412f966a7f338839d780784dd15dcad702c2dd6',
  },
  'unicode-license': {
    url: 'https://www.unicode.org/license.txt',
    sha256: 'e7a93b009565cfce55919a381437ac4db883e9da2126fa28b91d12732bc53d96',
  },
  'gemoji-license': {
    url: 'https://raw.githubusercontent.com/github/gemoji/ee6e06c648e85d601756b573d356327d4e51031d/LICENSE',
    sha256: '7ea1d1fd0602e6623b9a65e791499a0ea5a2f5f60f91bfad78cbaeee19da26e6',
  },
};
const localFiles = {};
for (let index = 2; index < process.argv.length; index += 2) {
  const key = process.argv[index].replace(/^--/, '');
  if (!Object.hasOwn(sources, key) || !process.argv[index + 1])
    throw new Error(`Unknown or incomplete source option: ${key}`);
  localFiles[key] = process.argv[index + 1];
}
async function source(key) {
  let bytes;
  if (localFiles[key]) bytes = await readFile(localFiles[key]);
  else {
    const response = await fetch(sources[key].url);
    if (!response.ok) throw new Error(`${key} download failed: ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(bytes).digest('hex') !== sources[key].sha256)
    throw new Error(`${key} checksum changed. Review the new upstream data before updating its pin.`);
  return bytes.toString('utf8');
}
const [unicode, gemojiText, unicodeLicense, gemojiLicense] = await Promise.all(
  Object.keys(sources).map(source),
);
if (!/^# Version: 18\.0$/m.test(unicode)) throw new Error('Expected Unicode Emoji 18.0 data.');
const canonical = (value) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
const symbolKey = (value) => value.replace(/\uFE0F/g, '');
const aliasBySymbol = new Map(JSON.parse(gemojiText).map((emoji) => [symbolKey(emoji.emoji), emoji]));
const entries = [];
let category = '';
for (const line of unicode.split(/\r?\n/)) {
  if (line.startsWith('# group: ')) {
    category = line.slice(9).trim();
    continue;
  }
  const match = line.match(/^([0-9A-F ]+)\s*;\s*fully-qualified\s*#\s*\S+\s+E[0-9.]+\s+(.+)$/);
  if (!match) continue;
  const symbol = String.fromCodePoint(
    ...match[1]
      .trim()
      .split(/\s+/)
      .map((hex) => parseInt(hex, 16)),
  );
  const description = match[2].trim();
  const github = aliasBySymbol.get(symbolKey(symbol));
  const names = [...new Set([...(github?.aliases ?? []), canonical(description)])];
  entries.push({
    name: names[0],
    symbol,
    description,
    category,
    aliases: names.slice(1),
    keywords: github?.tags ?? [],
  });
}
if (entries.length < 3900 || new Set(entries.map((entry) => entry.symbol)).size !== entries.length)
  throw new Error('Incomplete or duplicate Unicode emoji catalog.');
const catalog = { schemaVersion: 1, unicodeVersion: '18.0', sources, entries };
await mkdir(join(project, 'public', 'licenses'), { recursive: true });
await writeFile(join(project, 'public', 'emoji-catalog.json'), JSON.stringify(catalog) + '\n');
await writeFile(join(project, 'public', 'licenses', 'Unicode-LICENSE.txt'), unicodeLicense);
await writeFile(join(project, 'public', 'licenses', 'gemoji-LICENSE.txt'), gemojiLicense);
console.log(`Generated ${entries.length} fully qualified emoji and bundled license notices.`);
