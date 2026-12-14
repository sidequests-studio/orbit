import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createNexusServer } from './index.js';
import { createCommonsGifProvider, GifCatalogError } from './gifCatalogProvider.js';
import { removeTestTempDirectory } from '../tests/safeCleanup.js';

const gif = Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex');
function fixtureProvider() {
  return createCommonsGifProvider({
    fetch: (async (url) =>
      String(url).startsWith('https://commons.wikimedia.org/w/api.php')
        ? Response.json({
            query: {
              pages: [
                {
                  pageid: 123,
                  title: 'File:Cat.gif',
                  imageinfo: [
                    {
                      mime: 'image/gif',
                      width: 1,
                      height: 1,
                      size: gif.length,
                      url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.gif',
                      descriptionurl: 'https://commons.wikimedia.org/wiki/File:Cat.gif',
                      extmetadata: {
                        Artist: { value: 'Alice' },
                        Credit: { value: 'Own work' },
                        LicenseShortName: { value: 'CC BY-SA 4.0' },
                        LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
                        AttributionRequired: { value: 'true' },
                      },
                    },
                  ],
                },
              ],
            },
          })
        : new Response(gif, { headers: { 'content-type': 'image/gif' } })) as typeof fetch,
  });
}

test('full host imports an authenticated GIF and preserves attribution through send, forward, deletion and restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-gif-integration-'));
  let host = await createNexusServer({ dataDir: directory, gifCatalogProvider: fixtureProvider() });
  try {
    const account = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'giftester', displayName: 'GIF Tester', password: 'gif-integration-password' },
    });
    expect(account.statusCode).toBe(200);
    const cookie = String(account.headers['set-cookie']).split(';')[0];
    const headers = { cookie, 'x-nexus-account': account.json().user.id };
    const createServer = await host.app.inject({
      method: 'POST',
      url: '/api/servers',
      headers,
      payload: { name: 'GIF Test' },
    });
    expect(createServer.statusCode).toBe(200);
    const channelId = createServer.json().channelId;
    const search = await host.app.inject({ url: '/api/gif-catalog/search?q=cat', headers });
    expect(search.statusCode).toBe(200);
    const result = search.json().items[0];
    expect((await host.app.inject({ url: result.previewUrl, headers })).rawPayload).toEqual(gif);
    const save = await host.app.inject({
      method: 'POST',
      url: `/api/gif-catalog/import/${result.id}`,
      headers,
      payload: {},
    });
    expect(save.statusCode).toBe(200);
    const saved = save.json();
    expect(saved.provenance.artist).toBe('Alice');
    expect((await host.app.inject({ url: '/api/media-library', headers })).json()[0].provenance).toEqual(
      saved.provenance,
    );
    const send = await host.app.inject({
      method: 'POST',
      url: `/api/messages/channel/${channelId}`,
      headers,
      payload: { body: 'saved GIF', mediaLibraryIds: [saved.id], clientNonce: randomUUID() },
    });
    expect(send.statusCode, send.body).toBe(200);
    const sent = send.json();
    expect(sent.attachments[0].provenance).toEqual(saved.provenance);
    const forward = await host.app.inject({
      method: 'POST',
      url: `/api/messages/channel/${channelId}`,
      headers,
      payload: { body: '', forwardedFrom: sent.id, clientNonce: randomUUID() },
    });
    expect(forward.statusCode, forward.body).toBe(200);
    const forwarded = forward.json();
    expect(forwarded.attachments[0].provenance).toEqual(saved.provenance);
    expect(
      (await host.app.inject({ method: 'DELETE', url: `/api/media-library/${saved.id}`, headers }))
        .statusCode,
    ).toBe(200);
    expect(
      (await host.app.inject({ method: 'DELETE', url: `/api/messages/${sent.id}`, headers })).statusCode,
    ).toBe(200);
    expect((await host.app.inject({ url: forwarded.attachments[0].url, headers })).rawPayload).toEqual(gif);
    await host.stop();
    host = await createNexusServer({ dataDir: directory, gifCatalogProvider: fixtureProvider() });
    const history = await host.app.inject({ url: `/api/messages/channel/${channelId}`, headers });
    expect(history.statusCode).toBe(200);
    const list = history.json();
    expect(
      list.messages.find((message: { id: string }) => message.id === forwarded.id).attachments[0].provenance,
    ).toEqual(saved.provenance);
    expect(
      (await host.app.inject({ method: 'DELETE', url: `/api/messages/${forwarded.id}`, headers })).statusCode,
    ).toBe(200);
    expect(host.database.sqlite.prepare('SELECT COUNT(*) AS n FROM gif_catalog_provenance').get()).toEqual({
      n: 0,
    });
  } finally {
    await host.stop();
    removeTestTempDirectory(directory);
  }
});

test('host shows provider backoff clearly and enforces account quota on catalog imports', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-gif-error-'));
  const provider = fixtureProvider();
  const search = provider.search;
  let blocked = false;
  provider.search = async (query) => {
    if (blocked)
      throw new GifCatalogError(503, 'Wikimedia is temporarily limiting GIF requests. Try again later.', 60);
    return search(query);
  };
  const host = await createNexusServer({
    dataDir: directory,
    gifCatalogProvider: provider,
    uploadQuotas: { accountBytes: 1 },
  });
  try {
    const account = await host.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'gifquota', displayName: 'GIF Quota', password: 'gif-quota-password' },
    });
    const headers = { cookie: String(account.headers['set-cookie']).split(';')[0] };
    const results = await host.app.inject({ url: '/api/gif-catalog/search?q=cat', headers });
    const id = results.json().items[0].id;
    const imported = await host.app.inject({
      method: 'POST',
      url: `/api/gif-catalog/import/${id}`,
      headers,
      payload: {},
    });
    expect(imported.statusCode).toBe(413);
    expect(imported.json().error).toBe('Account upload quota is full');
    expect((await host.app.inject({ url: '/api/media-library', headers })).json()).toEqual([]);
    blocked = true;
    const limited = await host.app.inject({ url: '/api/gif-catalog/search?q=dog', headers });
    expect(limited.statusCode).toBe(503);
    expect(limited.json().error).toContain('Wikimedia is temporarily limiting');
    expect(limited.headers['retry-after']).toBe('60');
  } finally {
    await host.stop();
    removeTestTempDirectory(directory);
  }
});
