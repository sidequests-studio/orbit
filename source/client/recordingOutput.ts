type BrowserWritable = {
  write: (data: Blob | Uint8Array) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
};
declare global {
  interface Window {
    showSaveFilePicker?: (options: {
      suggestedName: string;
      types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<{ name: string; createWritable: () => Promise<BrowserWritable> }>;
  }
}
export type RecordingOutput = {
  id: string;
  name: string;
  write: (chunk: Blob) => Promise<number>;
  finish: () => Promise<{ name: string; path?: string; previousBackup?: string; bytes: number }>;
  abort: () => Promise<string | null>;
  reveal?: () => Promise<void>;
};
export async function chooseRecordingOutput(brandName = 'Orbit'): Promise<RecordingOutput | null> {
  const native = window.nexusDesktop?.recordings;
  if (native) {
    const chosen = await native.begin();
    if (!chosen) return null;
    let sequence = 0,
      written = 0;
    return {
      ...chosen,
      write: async (chunk) => {
        for (let offset = 0; offset < chunk.size; offset += 1024 * 1024) {
          const data = new Uint8Array(await chunk.slice(offset, offset + 1024 * 1024).arrayBuffer());
          written = (await native.append({ id: chosen.id, sequence: sequence++, data })).bytes;
        }
        return written;
      },
      finish: () => native.finish(chosen.id),
      abort: () => native.abort(chosen.id),
      reveal: () => native.reveal(chosen.id),
    };
  }
  if (window.nexusDesktop) throw new Error('Update the desktop app to use recording');
  if (!window.showSaveFilePicker)
    throw new Error('Recording needs the Orbit desktop app or a browser that can save directly to a file');
  let chosen;
  try {
    chosen = await window.showSaveFilePicker({
      suggestedName: `${brandName} recording ${new Date().toISOString().replace(/[:.]/g, '-')}.webm`,
      types: [{ description: 'WebM recording', accept: { 'video/webm': ['.webm'] } }],
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
  const writable = await chosen.createWritable();
  let bytes = 0;
  return {
    id: crypto.randomUUID(),
    name: chosen.name,
    write: async (chunk) => {
      await writable.write(chunk);
      bytes += chunk.size;
      return bytes;
    },
    finish: async () => {
      await writable.close();
      return { name: chosen.name, bytes };
    },
    abort: async () => {
      if (bytes) {
        try {
          await writable.close();
          return chosen.name;
        } catch (cause) {
          await writable.abort().catch(() => {});
          throw new Error('The browser could not preserve the partial recording', { cause });
        }
      }
      await writable.abort();
      return null;
    },
  };
}
