import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('Arabic, accented and emoji filenames download through real HTTP with their original name', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nexus-download-name-'));
  const host = await createNexusServer({ dataDir: folder, port: 0 });
  try {
    const address = await host.start();
    const registered = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'downloadname', displayName: 'Download Name', password: 'download-name-password' },
    });
    const cookie = registered.headers['set-cookie']!.toString().split(';')[0];
    for (const [filename, storedName] of [
      ['ملف résumé 📄.txt', 'ملف résumé 📄.txt'],
      ['a'.repeat(179) + '📄', 'a'.repeat(179) + '📄'],
      ['a'.repeat(179) + '📄.txt', 'a'.repeat(176) + '.txt'],
      ["notes (A)*'s.txt", "notes (A)*'s.txt"],
    ]) {
      const form = new FormData();
      form.append('file', new Blob(['download proof'], { type: 'text/plain' }), filename);
      const uploaded = await fetch(address + '/api/uploads', {
        method: 'POST',
        headers: { cookie, Connection: 'close' },
        body: form,
      });
      expect(uploaded.status).toBe(200);
      const file = (await uploaded.json()) as { id: string; name: string };
      expect(file.name).toBe(storedName);
      const downloaded = await fetch(address + '/api/attachments/' + file.id, {
        headers: { cookie, Connection: 'close' },
      });
      expect(downloaded.status).toBe(200);
      expect(await downloaded.text()).toBe('download proof');
      const disposition = downloaded.headers.get('content-disposition')!;
      expect(disposition).toMatch(/^attachment; filename="[ -~]+"; filename\*=UTF-8''/);
      expect(decodeURIComponent(disposition.split("filename*=UTF-8''")[1])).toBe(storedName);
    }
  } finally {
    await host.stop();
    removeTestTempDirectory(folder);
  }
});
