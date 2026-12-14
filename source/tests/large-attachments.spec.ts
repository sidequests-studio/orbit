import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, readdirSync, statSync, openSync, ftruncateSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { request as httpRequest } from 'node:http';
import { createNexusServer } from '../server/index';
import { MAX_ATTACHMENT_BYTES } from '../shared/fileLimits';
import { sealedSize } from '../shared/e2ee';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openServerDialog, openSettingsTopic } from './firstScreens';

function streamUpload(address: string, cookie: string, size: number, mime = 'application/octet-stream') {
  const boundary = `nexus-${randomUUID()}`;
  const start = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="large.bin"\r\nContent-Type: ${mime}\r\n\r\n`,
  );
  const end = Buffer.from(`\r\n--${boundary}--\r\n`);
  const req = httpRequest(`${address}/api/uploads`, {
    method: 'POST',
    headers: {
      cookie,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': start.length + size + end.length,
    },
  });
  const result = new Promise<{ status: number; body: string }>((resolve, reject) => {
    req.once('response', (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.once('end', () => resolve({ status: response.statusCode!, body }));
      response.once('error', reject);
    });
    req.once('error', reject);
  });
  const chunk = Buffer.alloc(1024 * 1024);
  const write = pipeline(
    Readable.from(
      (async function* () {
        yield start;
        for (let remaining = size; remaining > 0; remaining -= chunk.length)
          yield chunk.subarray(0, Math.min(remaining, chunk.length));
        yield end;
      })(),
    ),
    req,
  );
  return Promise.all([result, write]).then(([response]) => response);
}

async function downloadedHash(address: string, cookie: string, id: string) {
  const response = await fetch(`${address}/api/attachments/${id}`, { headers: { cookie } });
  expect(response.status).toBe(200);
  expect(Number(response.headers.get('Content-Length'))).toBe(MAX_ATTACHMENT_BYTES);
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(response.body as any)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}

function zeroHash(size: number) {
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(1024 * 1024);
  for (let remaining = size; remaining > 0; remaining -= chunk.length)
    hash.update(chunk.subarray(0, Math.min(remaining, chunk.length)));
  return hash.digest('hex');
}

test('HTTP accepts exactly 500 MiB, rejects one extra byte, preserves profile limit and releases failed uploads', async () => {
  test.setTimeout(180_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-large-http-'));
  const host = await createNexusServer({ dataDir, port: 0 });
  try {
    const address = await host.start();
    const auth = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'largeowner', displayName: 'Large Owner', password: 'large-file-password' },
    });
    expect(auth.statusCode).toBe(200);
    const cookie = auth.headers['set-cookie']!.toString().split(';')[0];
    const accepted = await streamUpload(address, cookie, MAX_ATTACHMENT_BYTES);
    expect(accepted.status, accepted.body).toBe(200);
    const id = JSON.parse(accepted.body).id;
    expect(statSync(join(dataDir, 'uploads', id)).size).toBe(MAX_ATTACHMENT_BYTES);
    expect(await downloadedHash(address, cookie, id)).toEqual({
      bytes: MAX_ATTACHMENT_BYTES,
      sha256: zeroHash(MAX_ATTACHMENT_BYTES),
    });
    const rejected = await streamUpload(address, cookie, MAX_ATTACHMENT_BYTES + 1);
    expect(rejected.status, rejected.body).toBe(413);
    expect(readdirSync(join(dataDir, 'uploads'))).toEqual([id]);
    const image = await streamUpload(address, cookie, 26 * 1024 * 1024, 'image/png');
    expect(image.status).toBe(200);
    const profile = await host.app.inject({
      method: 'PATCH',
      url: '/api/me',
      headers: { cookie },
      payload: { avatarId: JSON.parse(image.body).id },
    });
    expect(profile.statusCode).toBe(400);
    expect(profile.json().error).toContain('25 MiB');
    expect((await streamUpload(address, cookie, 1)).status).toBe(200);
  } finally {
    await host.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('500 MiB survives offline staging and reload, sends on recovery, downloads and remains readable offline', async ({
  browserName: _browserName,
}, testInfo) => {
  test.setTimeout(360_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-large-ui-'));
  const filePath = join(dataDir, 'exact-500-MiB.bin');
  const oversizedPath = join(dataDir, 'over-500-MiB.bin');
  for (const [path, size] of [
    [filePath, MAX_ATTACHMENT_BYTES],
    [oversizedPath, MAX_ATTACHMENT_BYTES + 1],
  ] as const) {
    const fd = openSync(path, 'w');
    ftruncateSync(fd, size);
    closeSync(fd);
  }
  const packaged = process.env.NEXUS_TEST_PACKAGED_LARGE_FILE === '1';
  const app = await electron.launch({
    executablePath: packaged ? join(process.cwd(), 'release/win-unpacked/Orbit.exe') : undefined,
    args: packaged ? [] : ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: join(dataDir, 'host'),
      NEXUS_PROFILE_DIR: join(dataDir, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('largeuiowner');
    await page.getByPlaceholder('How others see you').fill('Large UI Owner');
    await page.getByPlaceholder('At least 10 characters').fill('large-ui-password-123');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await openSettingsTopic(page, 'This PC');
    await settings.getByLabel('DOWNLOADED FILE CACHE (MiB, 0–512)').fill('512');
    await expect(settings.getByText('Cache limit applied.')).toBeVisible();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Large Files');
    await page.getByRole('button', { name: 'Create server' }).click();
    const traffic: unknown[] = [];
    page.on('response', (response) => {
      if (response.request().method() === 'POST' && /\/api\/(uploads|messages\/)/.test(response.url()))
        void response
          .text()
          .then((body) => traffic.push({ status: response.status(), url: response.url(), body }))
          .catch(() => {});
    });
    page.on('requestfailed', (request) => {
      if (request.method() === 'POST') traffic.push({ url: request.url(), failure: request.failure() });
    });
    await page.context().setOffline(true);
    await page.locator('.message-main input[type="file"]').setInputFiles(filePath);
    await expect(page.getByText('Waiting to upload')).toBeVisible({ timeout: 90_000 });
    await page.reload();
    await expect(page.getByText('Waiting to upload')).toBeVisible({ timeout: 90_000 });
    await page.getByPlaceholder(/^Message #/).fill('Full size offline attachment');
    await page.getByRole('button', { name: 'Send message' }).click();
    const pending = page.locator('.message-main .pending-row');
    await expect(pending.getByText('Queued for delivery')).toBeVisible({ timeout: 90_000 });
    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(pending)
      .toHaveCount(0, { timeout: 90_000 })
      .catch(async (error) => {
        await testInfo.attach('large-upload-failure', {
          body: Buffer.from(
            JSON.stringify(
              {
                traffic,
                pending: await pending.allTextContents(),
                files: readdirSync(join(dataDir, 'host/uploads')).map((name) => ({
                  name,
                  size: statSync(join(dataDir, 'host/uploads', name)).size,
                })),
              },
              null,
              2,
            ),
          ),
          contentType: 'application/json',
        });
        throw error;
      });
    const message = page
      .locator('.message-main .message-row')
      .filter({ hasText: 'Full size offline attachment' });
    // 0.80: server channels are end-to-end encrypted, so the file went up sealed (this device sealed it once it was
    // back online): it shows as an encrypted download, and the host only ever had sealed bytes — a little bigger
    // than the file, and not its zeros.
    await expect(message.getByRole('button', { name: /exact-500-MiB\.bin/ })).toContainText('Encrypted');
    const url = await page.evaluate(async () => {
      const bootstrap = (await (await fetch('/api/bootstrap')).json()) as {
        servers: { channels: { id: string; type: string }[] }[];
      };
      const channel = bootstrap.servers[0].channels.find((entry) => entry.type === 'text')!;
      const history = (await (await fetch(`/api/messages/channel/${channel.id}`)).json()) as {
        messages: { attachments?: { url: string }[] }[];
      };
      return history.messages.find((entry) => entry.attachments?.length)!.attachments![0].url;
    });
    expect(url).toBeTruthy();
    const sealedBytes = { bytes: sealedSize(MAX_ATTACHMENT_BYTES), readable: false };
    const readFile = async () =>
      page.evaluate(async (url) => {
        const response = await fetch(url!);
        if (!response.ok) throw new Error(`Download failed: ${response.status}`);
        const reader = response.body!.getReader();
        let bytes = 0;
        let readable = true;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) return { bytes, readable };
          if (readable && chunk.value.some((value) => value !== 0)) readable = false;
          bytes += chunk.value.length;
        }
      }, url);
    expect(await readFile()).toEqual(sealedBytes);
    await expect
      .poll(
        async () =>
          page.evaluate(async (url) => {
            const names = (await caches.keys()).filter((name) => name.startsWith('nexus-media-'));
            for (const name of names)
              if (
                (await (await caches.open(name)).keys()).some(
                  (key) => key.url === new URL(url!, location.origin).href,
                )
              )
                return true;
            return false;
          }, url),
        { timeout: 90_000 },
      )
      .toBe(true);
    await page.context().setOffline(true);
    expect(await readFile()).toEqual(sealedBytes);
    await page.context().setOffline(false);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await openSettingsTopic(page, 'This PC');
    await settings.getByLabel('DOWNLOADED FILE CACHE (MiB, 0–512)').fill('100');
    await expect(settings.getByText('Cache limit applied.')).toBeVisible();
    await expect(settings.getByText('0 cached files · 0.0 MiB used')).toBeVisible();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    expect(await readFile()).toEqual(sealedBytes);
    expect(
      await page.evaluate(async () => {
        let count = 0;
        for (const name of (await caches.keys()).filter((name) => name.startsWith('nexus-media-')))
          count += (await (await caches.open(name)).keys()).length;
        return count;
      }),
    ).toBe(0);
    let uploads = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/api/uploads')) uploads++;
    });
    await page.locator('.message-main input[type="file"]').setInputFiles(oversizedPath);
    await expect(page.locator('.toast')).toContainText('500 MiB upload limit');
    expect(uploads).toBe(0);
    await expect(page.locator('.staged-files')).toHaveCount(0);
  } finally {
    await app.close();
    removeTestTempDirectory(dataDir);
  }
});
