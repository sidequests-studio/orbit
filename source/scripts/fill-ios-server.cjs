/* eslint-disable @typescript-eslint/no-require-imports -- a plain Node script, run directly. */
// 0.80: writes the online server's address into the iPhone app built on GitHub's Mac,
// like build-android-app.cjs does for Android — the address is never in the project or on GitHub. Run from source/:
//   node scripts/fill-ios-server.cjs Orbit-unsigned.ipa https://YOURNAME.duckdns.org release/Orbit-<version>.ipa
// Only Payload/Orbit.app/orbit-server.json changes; every other file is copied byte for byte, so the app's own
// program keeps its "executable" mark (unzipping and zipping again on Windows would lose it).
const fs = require('fs');
const zlib = require('zlib');

const SERVER_FILE = 'Payload/Orbit.app/orbit-server.json';

/** The zip's files as listed in its central directory (no ZIP64: an .ipa is a few MB). */
function entries(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Not a zip file');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('ZIP64 files are not supported');
  const list = [];
  for (let index = 0; index < count; index++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('Broken zip directory');
    const nameLength = zip.readUInt16LE(at + 28);
    const record = zip.subarray(at, at + 46 + nameLength);
    const localAt = record.readUInt32LE(42);
    if (zip.readUInt32LE(localAt) !== 0x04034b50) throw new Error('Broken zip entry');
    const dataAt = localAt + 30 + zip.readUInt16LE(localAt + 26) + zip.readUInt16LE(localAt + 28);
    list.push({
      name: record.subarray(46).toString('utf8'),
      record,
      data: zip.subarray(dataAt, dataAt + record.readUInt32LE(20)),
    });
    at += 46 + nameLength + record.readUInt16LE(30) + record.readUInt16LE(32);
  }
  return list;
}

/** A copy of `zip` with the file `name` holding `content`; the file must already be there. */
function rewriteZipEntry(zip, name, content) {
  const list = entries(zip);
  if (!list.some((entry) => entry.name === name)) throw new Error(`${name} is not in the app`);
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const entry of list) {
    const record = Buffer.from(entry.record);
    let data = entry.data;
    if (entry.name === name) {
      data = zlib.deflateRawSync(content);
      record.writeUInt16LE(8, 10);
      record.writeUInt32LE(zlib.crc32(content), 16);
      record.writeUInt32LE(data.length, 20);
      record.writeUInt32LE(content.length, 24);
    }
    // Sizes always in the header (no trailing data descriptor), no extra fields or comments.
    record.writeUInt16LE(record.readUInt16LE(8) & ~0x08, 8);
    record.writeUInt16LE(0, 30);
    record.writeUInt16LE(0, 32);
    record.writeUInt32LE(offset, 42);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    record.copy(local, 4, 6, 30); // version needed, flags, method, time, date, crc, sizes, name length
    locals.push(local, record.subarray(46), data);
    directory.push(record);
    offset += 30 + record.length - 46 + data.length;
  }
  const directorySize = directory.reduce((sum, record) => sum + record.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(list.length, 8);
  end.writeUInt16LE(list.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...directory, end]);
}

/** Reads one file back out of a zip (for the check below and the tests). */
function readZipEntry(zip, name) {
  const entry = entries(zip).find((item) => item.name === name);
  if (!entry) return null;
  return entry.record.readUInt16LE(10) === 8 ? zlib.inflateRawSync(entry.data) : Buffer.from(entry.data);
}

function main() {
  const [input, address, output] = process.argv.slice(2);
  if (!input || !address || !output)
    throw new Error('Usage: fill-ios-server.cjs <in.ipa> https://… <out.ipa>');
  const origin = new URL(address);
  if (origin.protocol !== 'https:') throw new Error('Give the online server as https://…');
  const content = Buffer.from(`${JSON.stringify({ origin: origin.origin })}\n`);
  const result = rewriteZipEntry(fs.readFileSync(input), SERVER_FILE, content);
  if (!readZipEntry(result, SERVER_FILE)?.equals(content))
    throw new Error('The new app file did not check out');
  fs.writeFileSync(output, result);
  console.log(`Wrote ${output} (${(result.length / 1048576).toFixed(1)} MB) with the server address.`);
}

if (require.main === module) main();
module.exports = { rewriteZipEntry, readZipEntry, SERVER_FILE };
