const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { constants } = require('node:fs');

const MAX_CHUNK = 1024 * 1024;
const MAX_PENDING = 4 * MAX_CHUNK;
async function snapshot(file) {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Choose a regular recording file');
    return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
async function publishWithoutOverwrite(source, destination) {
  try {
    await fs.link(source, destination);
  } catch (error) {
    if (!['EPERM', 'EXDEV', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
    await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
    const copied = await fs.open(destination, 'r+');
    try {
      await copied.sync();
    } finally {
      await copied.close();
    }
  }
}

class RecordingFiles {
  records = new Map();
  completed = new Map();
  pendingBegins = new Set();
  recoveries = new Map();
  async begin(owner, chosenPath) {
    if (this.pendingBegins.has(owner) || [...this.records.values()].some((record) => record.owner === owner))
      throw new Error('A recording is already open');
    this.pendingBegins.add(owner);
    try {
      let destination = path.resolve(chosenPath);
      if (path.extname(destination).toLowerCase() !== '.webm') destination += '.webm';
      const previous = await snapshot(destination);
      const id = randomUUID();
      const temporary = path.join(
        path.dirname(destination),
        `.${path.basename(destination)}.${id}.partial.webm`,
      );
      const handle = await fs.open(temporary, 'wx', 0o600);
      const record = {
        id,
        owner,
        destination,
        previous,
        temporary,
        handle,
        bytes: 0,
        pending: 0,
        sequence: 0,
        ending: false,
        chain: Promise.resolve(),
        error: null,
      };
      this.records.set(id, record);
      return { id, name: path.basename(destination) };
    } finally {
      this.pendingBegins.delete(owner);
    }
  }
  get(owner, id) {
    const record = typeof id === 'string' ? this.records.get(id) : undefined;
    if (!record || record.owner !== owner) throw new Error('Recording is no longer available');
    return record;
  }
  append(owner, id, sequence, data) {
    const record = this.get(owner, id);
    if (record.ending || record.error) throw new Error('Recording has stopped');
    if (
      !(data instanceof Uint8Array) ||
      !data.byteLength ||
      data.byteLength > MAX_CHUNK ||
      record.pending + data.byteLength > MAX_PENDING
    )
      throw new Error('Recording chunk exceeds the safe write limit');
    if (!Number.isSafeInteger(sequence) || sequence !== record.sequence)
      throw new Error('Recording chunks arrived out of order');
    const bytes = Buffer.from(data);
    if (sequence === 0 && (bytes.length < 4 || !bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'))))
      throw new Error('Invalid WebM recording header');
    record.sequence++;
    record.pending += bytes.length;
    const write = record.chain.then(async () => {
      if (record.error) throw record.error;
      let offset = 0;
      while (offset < bytes.length) {
        const result = await record.handle.write(bytes, offset, bytes.length - offset, null);
        if (!result.bytesWritten) throw new Error('The recording could not be written');
        offset += result.bytesWritten;
        record.bytes += result.bytesWritten;
      }
      return { bytes: record.bytes };
    });
    record.chain = write.catch((error) => {
      record.error = error;
    });
    return write.finally(() => {
      record.pending -= bytes.length;
    });
  }
  finish(owner, id) {
    const record = this.get(owner, id);
    if (record.ending) return record.completion;
    record.ending = true;
    record.completion = this.finalize(record);
    return record.completion;
  }
  async finalize(record) {
    const { id, owner } = record;
    try {
      await record.chain;
      if (record.error) throw record.error;
      if (!record.bytes) throw new Error('No recording data was captured');
      await record.handle.sync();
      await record.handle.close();
      if ((await snapshot(record.destination)) !== record.previous)
        throw new Error('The destination file changed during recording; the original was preserved');
      if (record.previous !== null) {
        record.previousBackup = path.join(
          path.dirname(record.destination),
          `.${path.basename(record.destination)}.${randomUUID()}.previous.webm`,
        );
        await fs.rename(record.destination, record.previousBackup);
        if ((await snapshot(record.previousBackup)) !== record.previous) {
          await publishWithoutOverwrite(record.previousBackup, record.destination).catch(() => {});
          throw new Error('The destination changed during saving; its data was preserved');
        }
      }
      await publishWithoutOverwrite(record.temporary, record.destination);
      await fs.unlink(record.temporary);
      this.completed.set(id, { owner, path: record.destination });
      while (this.completed.size > 20) this.completed.delete(this.completed.keys().next().value);
      return {
        id,
        path: record.destination,
        name: path.basename(record.destination),
        bytes: record.bytes,
        ...(record.previousBackup ? { previousBackup: record.previousBackup } : {}),
      };
    } catch (error) {
      await record.handle.close().catch(() => {});
      if (!record.bytes) await fs.rm(record.temporary, { force: true });
      else this.rememberPartial(record);
      const reason =
        error.code === 'EEXIST'
          ? 'Another file appeared at the save location and was preserved.'
          : error.code === 'ENOSPC'
            ? 'There is not enough free space to save the recording.'
            : error.message;
      throw new Error(
        `${reason}${record.bytes ? ` A partial recording was preserved at ${record.temporary}` : ''}${record.previousBackup ? ` The previous file was kept at ${record.previousBackup}` : ''}`,
        { cause: error },
      );
    } finally {
      this.records.delete(id);
    }
  }
  rememberPartial(record) {
    const pending = this.recoveries.get(record.owner) ?? [];
    this.recoveries.set(record.owner, [...pending.slice(-19), record.temporary]);
  }
  async abort(owner, id) {
    const record = this.get(owner, id);
    if (record.ending) {
      await record.completion.catch(() => {});
      return null;
    }
    record.ending = true;
    record.completion = (async () => {
      await record.chain;
      await record.handle.sync().catch(() => {});
      await record.handle.close().catch(() => {});
      this.records.delete(id);
      if (!record.bytes) await fs.rm(record.temporary, { force: true });
      else this.rememberPartial(record);
      return record.bytes ? record.temporary : null;
    })();
    return record.completion;
  }
  hasOpen(owner) {
    return [...this.records.values()].some((record) => record.owner === owner);
  }
  async closeOwner(owner) {
    for (const record of [...this.records.values()].filter((item) => item.owner === owner))
      await this.abort(owner, record.id);
    const partials = this.recoveries.get(owner) ?? [];
    this.recoveries.delete(owner);
    return partials;
  }
  reveal(owner, id) {
    const saved = this.completed.get(id);
    if (!saved || saved.owner !== owner) throw new Error('Saved recording is no longer available');
    return saved.path;
  }
}
module.exports = { RecordingFiles, MAX_CHUNK, MAX_PENDING };
