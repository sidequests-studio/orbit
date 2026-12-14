import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';

const origin = 'https://nexus.test';
function shellHarness() {
  const stored = new Map<string, Map<string, Response>>();
  const network = new Map<string, Response>();
  let offline = false;
  const url = (input: string | Request | { url: string }) =>
    new URL(typeof input === 'string' ? input : input.url, origin).href;
  const caches = {
    keys: async () => [...stored.keys()],
    delete: async (name: string) => stored.delete(name),
    open: async (name: string) => {
      if (!stored.has(name)) stored.set(name, new Map());
      const items = stored.get(name)!;
      return {
        keys: async () => [...items.keys()].map((key) => new Request(key)),
        match: async (input: string | Request) => items.get(url(input))?.clone(),
        put: async (input: string | Request, response: Response) => {
          items.set(url(input), response.clone());
        },
        delete: async (input: string | Request) => items.delete(url(input)),
      };
    },
  };
  const worker = (build: string) => {
    const handlers = new Map<string, (event: any) => void>();
    runInNewContext(
      readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8').replace('__NEXUS_SHELL_BUILD__', build),
      {
        self: {
          location: { origin },
          addEventListener: (event: string, callback: (event: any) => void) => handlers.set(event, callback),
          skipWaiting: async () => undefined,
          clients: { claim: async () => undefined },
        },
        caches,
        crypto: webcrypto,
        AbortSignal,
        Request,
        Response,
        URL,
        Map,
        Number,
        Promise,
        setTimeout,
        clearTimeout,
        fetch: async (input: string | Request) => {
          if (offline) throw new Error('offline');
          return network.get(url(input))?.clone() ?? new Response('missing', { status: 404 });
        },
      },
    );
    const event = async (name: string) => {
      let pending!: Promise<unknown>;
      handlers.get(name)!({
        waitUntil: (promise: Promise<unknown>) => {
          pending = promise;
        },
      });
      return pending;
    };
    return {
      install: () => event('install'),
      activate: () => event('activate'),
      fetch: async (path: string, navigate = false) => {
        let pending!: Promise<Response>;
        handlers.get('fetch')!({
          request: { url: url(path), method: 'GET', mode: navigate ? 'navigate' : 'same-origin' },
          respondWith: (promise: Promise<Response>) => {
            pending = promise;
          },
        });
        return pending;
      },
    };
  };
  function build(version: string, failWorkspace = false) {
    const manifest = {
      entry: {
        file: `assets/main-${version}.js`,
        isEntry: true,
        css: [`assets/main-${version}.css`],
        assets: ['assets/argon-worker.js'],
      },
      'client/Workspace.tsx': {
        file: `assets/Workspace-${version}.js`,
        imports: ['entry'],
        dynamicImports: ['sdk', 'crypto'],
      },
      sdk: { file: 'assets/livekit-client.js' },
      crypto: { file: 'assets/crypto-engine.js', assets: ['assets/crypto.wasm'] },
    };
    const html = `<script src="/assets/main-${version}.js"></script><link href="/assets/main-${version}.css">`;
    network.set(url('/'), new Response(html));
    network.set(url('/asset-manifest.json'), new Response(JSON.stringify(manifest)));
    for (const path of [
      'favicon.svg',
      'emoji-catalog.json',
      `assets/main-${version}.js`,
      `assets/main-${version}.css`,
      `assets/Workspace-${version}.js`,
      'assets/livekit-client.js',
      'assets/crypto-engine.js',
      'assets/crypto.wasm',
      'assets/argon-worker.js',
    ])
      network.set(
        url('/' + path),
        new Response(path, { status: failWorkspace && path.startsWith('assets/Workspace') ? 503 : 200 }),
      );
    return html;
  }
  return {
    stored,
    worker,
    build,
    caches,
    offline: () => {
      offline = true;
    },
  };
}

describe('atomic offline workspace generations', () => {
  it('caches the workspace and its static dependencies before activation, and keeps navigation coherent offline', async () => {
    const harness = shellHarness();
    const html = harness.build('a');
    const worker = harness.worker('build-a');
    await worker.install();
    await worker.activate();
    harness.offline();
    expect(await (await worker.fetch('/', true)).text()).toBe(html);
    expect(await (await worker.fetch('/assets/Workspace-a.js')).text()).toBe('assets/Workspace-a.js');
    expect((await worker.fetch('/assets/livekit-client.js')).status).toBe(200);
    expect(await (await worker.fetch('/assets/crypto.wasm')).text()).toBe('assets/crypto.wasm');
    expect(await (await worker.fetch('/assets/argon-worker.js')).text()).toBe('assets/argon-worker.js');
  });
  it('does not promote a partial update or destroy the previous working workspace', async () => {
    const harness = shellHarness();
    const html = harness.build('a');
    const first = harness.worker('build-a');
    await first.install();
    await first.activate();
    const metadata = await harness.caches.open('nexus-shell-meta-v2');
    const previous = await (await metadata.match('/__nexus_shell_latest'))!.text();
    harness.build('b', true);
    await expect(harness.worker('build-b').install()).rejects.toThrow('incomplete');
    expect(await (await metadata.match('/__nexus_shell_latest'))!.text()).toBe(previous);
    expect([...harness.stored.keys()].filter((name) => name.startsWith('nexus-shell-v2-'))).toHaveLength(1);
    harness.offline();
    expect(await (await first.fetch('/', true)).text()).toBe(html);
  });
  it('retains the previous complete generation for open clients and prunes older shells without clearing private media', async () => {
    const harness = shellHarness();
    await (
      await harness.caches.open('nexus-media-user-a')
    ).put('/api/attachments/private', new Response('private media'));
    for (const version of ['a', 'b', 'c']) {
      harness.build(version);
      const worker = harness.worker('build-' + version);
      await worker.install();
      await worker.activate();
    }
    expect([...harness.stored.keys()].filter((name) => name.startsWith('nexus-shell-v2-'))).toHaveLength(2);
    expect(
      await (await (
        await harness.caches.open('nexus-media-user-a')
      ).match('/api/attachments/private'))!.text(),
    ).toBe('private media');
    harness.offline();
    expect(await (await harness.worker('build-c').fetch('/assets/Workspace-b.js')).text()).toBe(
      'assets/Workspace-b.js',
    );
    expect((await harness.worker('build-c').fetch('/assets/Workspace-a.js')).status).toBe(503);
  });
});
