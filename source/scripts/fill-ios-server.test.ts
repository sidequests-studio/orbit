// 0.80: the iPhone app gets its server address without losing anything else in the .ipa (fill-ios-server.cjs).
import { describe, expect, it } from 'vitest';
import { crc32 } from 'node:zlib';
import { createRequire } from 'node:module';

const { rewriteZipEntry, readZipEntry, SERVER_FILE } = createRequire(import.meta.url)(
  './fill-ios-server.cjs',
) as {
  rewriteZipEntry: (zip: Buffer, name: string, content: Buffer) => Buffer;
  readZipEntry: (zip: Buffer, name: string) => Buffer | null;
  SERVER_FILE: string;
};

const EXECUTABLE = 0o100755 << 16;

/** A zip like the one GitHub's Mac makes: stored files, sizes after the data, extra fields, Unix permissions. */
function makeZip(files: { name: string; data: string; mode: number }[]) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const data = Buffer.from(file.data);
    const extra = Buffer.from('UT\x05\x00\x01abcd', 'latin1');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x08, 6);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc32(data), 4);
    descriptor.writeUInt32LE(data.length, 8);
    descriptor.writeUInt32LE(data.length, 12);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(0x031e, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x08, 8);
    record.writeUInt32LE(crc32(data), 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt16LE(extra.length, 30);
    record.writeUInt32LE(file.mode >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    parts.push(local, name, extra, data, descriptor);
    directory.push(record, name, extra);
    offset += local.length + name.length + extra.length + data.length + descriptor.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

/** Each file's Unix permissions, from the zip's central directory. */
function modes(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = zip.readUInt32LE(end + 16);
  const found: Record<string, number> = {};
  for (let index = 0; index < zip.readUInt16LE(end + 10); index++) {
    const nameLength = zip.readUInt16LE(at + 28);
    found[zip.subarray(at + 46, at + 46 + nameLength).toString()] = zip.readUInt32LE(at + 38) >>> 16;
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return found;
}

describe('0.80: fill-ios-server', () => {
  const app = makeZip([
    { name: 'Payload/Orbit.app/Orbit', data: 'the program', mode: EXECUTABLE },
    { name: SERVER_FILE, data: '{ "origin": "" }\n', mode: 0o100644 << 16 },
    { name: 'Payload/Orbit.app/Info.plist', data: '<plist/>', mode: 0o100644 << 16 },
  ]);
  const content = Buffer.from('{"origin":"https://example.test"}\n');

  it('changes only the server file and keeps every other file and its permissions', () => {
    const result = rewriteZipEntry(app, SERVER_FILE, content);
    expect(readZipEntry(result, SERVER_FILE)?.toString()).toBe(content.toString());
    expect(readZipEntry(result, 'Payload/Orbit.app/Orbit')?.toString()).toBe('the program');
    expect(readZipEntry(result, 'Payload/Orbit.app/Info.plist')?.toString()).toBe('<plist/>');
    expect(modes(result)['Payload/Orbit.app/Orbit']).toBe(0o100755);
    // Done twice (a second address) it still reads back.
    const again = rewriteZipEntry(result, SERVER_FILE, Buffer.from('{"origin":"https://other.test"}\n'));
    expect(readZipEntry(again, SERVER_FILE)?.toString()).toContain('other.test');
    expect(readZipEntry(again, 'Payload/Orbit.app/Orbit')?.toString()).toBe('the program');
  });

  it('refuses an app without the server file, or something that is not a zip', () => {
    const other = makeZip([{ name: 'Payload/Other.app/Other', data: 'x', mode: EXECUTABLE }]);
    expect(() => rewriteZipEntry(other, SERVER_FILE, content)).toThrow('is not in the app');
    expect(() => rewriteZipEntry(Buffer.from('not a zip at all, sorry'), SERVER_FILE, content)).toThrow(
      'Not a zip file',
    );
  });
});
