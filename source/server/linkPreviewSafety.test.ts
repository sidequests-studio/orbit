import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { createLinkPreviewer } from './linkPreview';

// 0.81.1 (security): a crafted or slow link must not freeze the server or pin its memory.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const site = createServer(handler);
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${(site.address() as AddressInfo).port}`,
    close: () => {
      site.closeAllConnections();
      site.close();
    },
  };
}

/** Asks for a picture the way the app does: through its signed picture address. */
function pictureThrough(previews: ReturnType<typeof createLinkPreviewer>, href: string) {
  const signed = new URL(previews.picture(href), 'http://orbit.invalid');
  return previews.image(signed.searchParams.get('u')!, signed.searchParams.get('s')!);
}

test('0.81.1 (security): pages full of unclosed <meta or <title tags are read in linear time', async () => {
  const pages: Record<string, string> = {
    '/metas': '<meta '.repeat(100_000),
    '/titles': '<title'.repeat(33_000),
    '/titles-closed': `${'<title'.repeat(30_000)}>`,
    '/honest':
      '<html><head><TITLE>Cats &amp; dogs</TITLE><meta name="description" content="All about pets"></head></html>',
  };
  const site = await serve((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(pages[request.url ?? ''] ?? '');
  });
  try {
    const previews = createLinkPreviewer({ allowPrivate: true });
    for (const path of ['/metas', '/titles', '/titles-closed']) {
      const started = performance.now();
      expect(await previews.preview(`${site.base}${path}`)).toBeNull();
      // The old patterns took about 1 to 28 s on these, with the whole server frozen.
      expect(performance.now() - started).toBeLessThan(500);
    }
    expect(await previews.preview(`${site.base}/honest`)).toMatchObject({
      title: 'Cats & dogs',
      description: 'All about pets',
    });
  } finally {
    site.close();
  }
}, 120_000);

test('0.81.1 (security): a site that never finishes answering is given up on', async () => {
  const site = await serve((request, response) => {
    const picture = request.url === '/slow.png';
    response.writeHead(200, { 'Content-Type': picture ? 'image/png' : 'text/html' });
    response.write(picture ? PNG : '<html><head>');
    // A byte at a time, often enough that the 5 s idle timeout never fires.
    const drip = setInterval(() => response.write(' '), 500);
    response.on('close', () => clearInterval(drip));
  });
  try {
    const previews = createLinkPreviewer({ allowPrivate: true });
    const started = performance.now();
    const [page, picture] = await Promise.all([
      previews.preview(`${site.base}/slow-page`),
      pictureThrough(previews, `${site.base}/slow.png`),
    ]);
    expect(page).toBeNull();
    expect(picture).toBeNull();
    expect(performance.now() - started).toBeLessThan(12_000);
  } finally {
    site.close();
  }
}, 20_000);

test('0.81.1 (security): only a few pictures are fetched at once; the rest wait their turn', async () => {
  let open = 0;
  let most = 0;
  const site = await serve((_request, response) => {
    most = Math.max(most, ++open);
    setTimeout(() => {
      open--;
      response.writeHead(200, { 'Content-Type': 'image/png' });
      response.end(PNG);
    }, 100);
  });
  try {
    const previews = createLinkPreviewer({ allowPrivate: true });
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, n) => pictureThrough(previews, `${site.base}/cat-${n}.png`)),
    );
    expect(answers.every((answer) => answer?.body.equals(PNG))).toBe(true);
    expect(most).toBeLessThanOrEqual(8);
  } finally {
    site.close();
  }
});
