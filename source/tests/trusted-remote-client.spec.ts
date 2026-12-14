import { test, expect, _electron as electron } from '@playwright/test';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createNexusServer } from '../server/index';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, openServerDialog } from './firstScreens';

test('a selected HTTPS host supplies API data and sockets but cannot replace the desktop interface', async () => {
  test.setTimeout(60000);
  const directory = mkdtempSync(join(tmpdir(), 'nexus-trusted-remote-'));
  const evil = join(directory, 'host-ui');
  mkdirSync(evil);
  writeFileSync(
    join(evil, 'index.html'),
    '<html><script>window.hostInjected=true;document.body.textContent="Host replaced the app"</script></html>',
  );
  const cert = readFileSync(resolve('tests/fixtures/trusted-ui-test.crt'));
  const key = readFileSync(resolve('tests/fixtures/trusted-ui-test.key'));
  const host = await createNexusServer({
    dataDir: join(directory, 'host'),
    staticDir: evil,
    tls: { key, cert },
    port: 0,
  });
  let hostInterfaceRequests = 0;
  host.app.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/api/')) hostInterfaceRequests++;
  });
  host.app.get('/api/unsafe-code', async (_request, reply) =>
    reply.type('application/javascript').send('window.hostInjected=true'),
  );
  host.app.get('/seed-worker', async (_request, reply) =>
    reply.type('text/html').send('<script src="/seed-worker.js"></script>'),
  );
  host.app.get('/seed-worker.js', async (_request, reply) =>
    reply
      .type('application/javascript')
      .send(
        "navigator.serviceWorker.register('/host-worker.js').then(() => navigator.serviceWorker.ready).then(() => document.body.textContent='Old worker ready')",
      ),
  );
  host.app.get('/host-worker.js', async (_request, reply) =>
    reply
      .type('application/javascript')
      .send(
        "self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',event=>event.waitUntil(clients.claim()));self.addEventListener('fetch',event=>{if(event.request.mode==='navigate')event.respondWith(new Response('<h1>Host worker replaced app</h1>',{headers:{'content-type':'text/html'}}))})",
      ),
  );
  const origin = new URL(await host.start()).origin;
  const partition = `persist:nexus-remote-${createHash('sha256').update(origin).digest('hex').slice(0, 24)}`;
  const fingerprint = 'sha256/' + createHash('sha256').update(new X509Certificate(cert).raw).digest('base64');
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: '',
      NEXUS_PROFILE_DIR: join(directory, 'profile'),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  try {
    const chooser = await app.firstWindow();
    await handleFirstScreens(chooser);
    await app.evaluate(
      ({ session }, fixture) => {
        session.fromPartition(fixture.partition).setCertificateVerifyProc((request, callback) => {
          callback(
            request.hostname === '127.0.0.1' && request.certificate.fingerprint === fixture.fingerprint
              ? 0
              : -3,
          );
        });
      },
      { partition, fingerprint },
    );
    await app.evaluate(
      async ({ BrowserWindow }, fixture) => {
        const legacy = new BrowserWindow({
          show: false,
          webPreferences: {
            partition: fixture.partition,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        });
        await legacy.loadURL(`${fixture.origin}/seed-worker`);
      },
      { partition, origin },
    );
    // Playwright learns of a new window a moment after it opens.
    await expect.poll(() => app.windows().some((window) => window.url().endsWith('/seed-worker'))).toBe(true);
    const legacy = app.windows().find((window) => window.url().endsWith('/seed-worker'))!;
    await expect(legacy.getByText('Old worker ready', { exact: true })).toBeVisible();
    await legacy.evaluate(async () => {
      localStorage.setItem('nexus-preserved-private-marker', 'preserved');
      const oldShell = await caches.open('nexus-shell-v2-11111111-1111-4111-8111-111111111111');
      await oldShell.put('/', new Response('<script>window.hostInjected=true</script>'));
      const oldMetadata = await caches.open('nexus-shell-meta-v2');
      await oldMetadata.put('/untrusted-shell-marker', new Response('old host interface'));
      const media = await caches.open('nexus-media-preserved');
      await media.put(
        '/api/attachments/11111111-1111-4111-8111-111111111111',
        new Response('private cached data'),
      );
    });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.webContents.getURL().endsWith('/seed-worker'))
        ?.destroy(),
    );
    hostInterfaceRequests = 0;
    await chooser.getByLabel('Server address').fill(origin);
    const closed = chooser.waitForEvent('close');
    await chooser.getByRole('button', { name: 'Connect to server' }).click();
    await expect
      // The chooser can close while its alert is being read.
      .poll(
        async () =>
          chooser.isClosed()
            ? 'closed'
            : await chooser
                .getByRole('alert')
                .textContent({ timeout: 1_000 })
                .catch(() => (chooser.isClosed() ? 'closed' : null)),
        {
          timeout: 20000,
        },
      )
      .toBe('closed');
    await closed;
    const page = app.windows().find((window) => !window.url().startsWith('file:'))!;
    await handleFirstScreens(page);
    await expect(page.getByRole('heading', { name: 'Welcome to Orbit' })).toBeVisible();
    expect(new URL(page.url()).origin).toBe(origin);
    expect(
      await page.evaluate(() => (window as typeof window & { hostInjected?: boolean }).hostInjected),
    ).toBeUndefined();
    expect(hostInterfaceRequests).toBe(0);
    expect(
      await page.evaluate(async () =>
        (await caches.keys()).includes('nexus-shell-v2-11111111-1111-4111-8111-111111111111'),
      ),
    ).toBe(false);
    expect(
      await page.evaluate(
        async () => !!(await (await caches.open('nexus-shell-meta-v2')).match('/untrusted-shell-marker')),
      ),
    ).toBe(false);
    expect(await page.evaluate(() => localStorage.getItem('nexus-preserved-private-marker'))).toBe(
      'preserved',
    );
    expect(
      await page.evaluate(async () =>
        (
          await (
            await caches.open('nexus-media-preserved')
          ).match('/api/attachments/11111111-1111-4111-8111-111111111111')
        )?.text(),
      ),
    ).toBe('private cached data');

    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('trustedremote');
    await page.getByPlaceholder('How others see you').fill('Trusted Remote');
    await page.getByPlaceholder('At least 10 characters').fill('trusted-remote-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.locator('[aria-label="Connected to host"]')).toBeAttached();
    await openServerDialog(page);
    await page.getByPlaceholder('My community').fill('Remote secure UI');
    await page.getByRole('button', { name: 'Create server' }).click();
    await page.getByPlaceholder(/^Message #/).fill('Sent through the packaged interface');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByText('Sent through the packaged interface', { exact: true })).toBeVisible();
    const injected = await page.evaluate(async () => {
      const response = await fetch('/api/unsafe-code');
      return { status: response.status, type: response.headers.get('content-type') };
    });
    expect(injected.status).toBe(502);
    expect(injected.type).toBe('application/json');
    await page.reload();
    await expect(page.getByText('Sent through the packaged interface', { exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => (window as typeof window & { hostInjected?: boolean }).hostInjected),
    ).toBeUndefined();
    expect(hostInterfaceRequests).toBe(0);
  } finally {
    await app.close();
    await host.stop();
    removeTestTempDirectory(directory);
  }
});
