import { createHash, createPublicKey, randomUUID, type KeyObject } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import updateConfig from '../electron/update-config.json' with { type: 'json' };
import updates, { type LinuxPackage } from '../electron/updates.cjs';

/**
 * 0.60 (Day 2 #2): automatic app updates. Whoever runs the server uploads a new installer with its signed update file
 * (Settings → Help → App updates); every signed-in desktop app asks for it and installs it. The server checks the
 * signature too (same built-in keys as the app), so a wrong or unsigned file is refused at upload — the apps would
 * refuse it anyway. Only the newest upload is kept.
 */
const MAX_MANIFEST_BYTES = 16 * 1024;
type Manifest = { payload: { version: string; sha256: string; size: number; notes: string }; signature: string };

export function registerAppUpdates(
  app: FastifyInstance,
  options: {
    dataDir: string;
    user: (request: FastifyRequest) => string;
    /** 0.73: may read the published app without signing in (an invite link's page, with a valid invite). */
    guest?: (request: FastifyRequest) => boolean;
    /** 0.67.2: who may publish — whoever runs the server, and the accounts they made publishers. */
    publisher: (userId: string) => boolean;
    rateKey: (request: FastifyRequest) => string;
    /** Tests: other trusted keys than the ones built into the app. */
    publicKeys?: string[];
    /**
     * 0.71.2: a folder with an app patch (`patch.json` + `app.asar.gz`) for desktop apps of the same shell — the
     * cloud server package carries one (`dist-patch`), so its apps update with a few MB instead of the installer.
     */
    patchDir?: string;
  },
) {
  const keys = (options.publicKeys ?? (updateConfig as { publicKeys: string[] }).publicKeys).map((pem) =>
    createPublicKey(pem),
  );
  const fail = (statusCode: number, message: string): never => {
    throw Object.assign(new Error(message), { statusCode });
  };
  // 1.1 (Linux app): a slot for each system's app — the Windows installer and the Linux AppImage, each with its own
  // signed update file. Which one an upload goes to is in its signed update file (`kind`), not in what anyone says.
  type Verify = (raw: unknown, keys: KeyObject[]) => Manifest['payload'];
  const slot = (folder: string, file: string, verify: Verify, name: (version: string) => string) => ({
    folder,
    manifestFile: join(folder, 'manifest.json'),
    file: join(folder, file),
    verify,
    name,
  });
  const windows = slot(join(options.dataDir, 'app-update'), 'installer.exe', updates.verifyManifest, (version) => `Orbit Setup ${version}.exe`);
  const linuxSlot = (linuxPackage: LinuxPackage, file: string, name: (version: string) => string) =>
    slot(join(options.dataDir, 'app-update', linuxPackage), file, (raw, trusted) => updates.verifyLinuxManifest(raw, trusted, linuxPackage), name);
  const appimage = linuxSlot('appimage', 'Orbit.AppImage', (version) => `Orbit-${version}-linux-x86_64.AppImage`);
  const deb = linuxSlot('deb', 'Orbit.deb', (version) => `Orbit-${version}-linux-amd64.deb`);
  type Slot = typeof windows;
  /** Which slot an update file belongs to: the one its signed `kind` names (none: the Windows installer). */
  const slotOf = (manifest: unknown) => {
    const kind = (manifest as { payload?: { kind?: unknown } } | null)?.payload?.kind;
    return kind === updates.LINUX_KINDS.appimage ? appimage : kind === updates.LINUX_KINDS.deb ? deb : windows;
  };
  const published = (target: Slot): Manifest | null => {
    if (!existsSync(target.manifestFile) || !existsSync(target.file)) return null;
    return JSON.parse(readFileSync(target.manifestFile, 'utf8')) as Manifest;
  };
  const verified = (target: Slot, manifest: unknown) => {
    try {
      return target.verify(manifest, keys);
    } catch (error) {
      return fail(400, error instanceof Error ? `This update file was refused: ${error.message}` : 'Invalid update file');
    }
  };

  // 0.71.2: the app patch, checked once at start: one that isn't signed by a trusted key, or whose file doesn't match
  // its size and SHA-256, is never offered (the apps check again anyway).
  const patchFile = options.patchDir ? join(options.patchDir, 'app.asar.gz') : '';
  const patchManifest = ((): unknown => {
    if (!options.patchDir || !existsSync(join(options.patchDir, 'patch.json')) || !existsSync(patchFile)) return null;
    try {
      const raw: unknown = JSON.parse(readFileSync(join(options.patchDir, 'patch.json'), 'utf8'));
      const release = updates.verifyPatchManifest(raw, keys);
      const bytes = readFileSync(patchFile);
      if (bytes.length !== release.size || createHash('sha256').update(bytes).digest('hex') !== release.sha256) return null;
      return raw;
    } catch {
      return null;
    }
  })();
  app.get('/api/app-update/patch', async (request) => {
    options.user(request);
    return patchManifest ?? fail(404, 'No app patch on this server');
  });
  app.get(
    '/api/app-update/patch/file',
    { config: { rateLimit: { max: 20, timeWindow: '1 hour', keyGenerator: options.rateKey } } },
    async (request, reply) => {
      options.user(request);
      if (!patchManifest) fail(404, 'No app patch on this server');
      reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Length', statSync(patchFile).size)
        .header('Content-Disposition', 'attachment; filename="app.asar.gz"');
      return reply.send(createReadStream(patchFile));
    },
  );

  // The signed update file (version, size, SHA-256, what's new), and its installer. 404 = nothing published.
  for (const [base, fileRoute, target] of [
    ['/api/app-update', 'installer', windows],
    ['/api/app-update/appimage', 'file', appimage],
    ['/api/app-update/deb', 'file', deb],
  ] as const) {
    app.get(base, async (request) => {
      if (!options.guest?.(request)) options.user(request);
      return published(target) ?? fail(404, 'No app update has been published on this server');
    });
    app.get(
      `${base}/${fileRoute}`,
      { config: { rateLimit: { max: 20, timeWindow: '1 hour', keyGenerator: options.rateKey } } },
      async (request, reply) => {
        if (!options.guest?.(request)) options.user(request);
        const manifest = published(target) ?? fail(404, 'No app update has been published on this server');
        reply
          .header('Content-Type', 'application/octet-stream')
          .header('Content-Length', statSync(target.file).size)
          .header('Content-Disposition', `attachment; filename="${target.name(manifest.payload.version)}"`);
        return reply.send(createReadStream(target.file));
      },
    );
    app.delete(base, async (request) => {
      if (!options.publisher(options.user(request)))
        fail(403, 'Only the person who runs this server, or a publisher they chose, publishes app updates');
      rmSync(target.manifestFile, { force: true });
      rmSync(target.file, { force: true });
      return { ok: true };
    });
  }

  // The owner and publishers: multipart with the field `manifest` (the update .json text) first, then the file `installer`.
  app.post('/api/app-update', async (request) => {
    if (!options.publisher(options.user(request)))
      fail(403, 'Only the person who runs this server, or a publisher they chose, publishes app updates');
    mkdirSync(windows.folder, { recursive: true });
    let manifest: Manifest | null = null;
    let release: ReturnType<typeof verified> | null = null;
    let target = windows;
    const temporary = join(windows.folder, `.upload-${randomUUID()}`);
    try {
      // 0.81.1 (security): uploads take no fields by default; this route reads its one `manifest` field, capped
      // just past the size it accepts so a bigger one still reads "too large".
      for await (const part of request.parts({ limits: { fields: 1, fieldSize: MAX_MANIFEST_BYTES + 1, parts: 2 } })) {
        if (part.type === 'field' && part.fieldname === 'manifest') {
          const text = String(part.value ?? '');
          if (text.length > MAX_MANIFEST_BYTES) fail(400, 'The update file is too large');
          try {
            manifest = JSON.parse(text) as Manifest;
          } catch {
            fail(400, 'The update file is not valid JSON');
          }
          target = slotOf(manifest);
          release = verified(target, manifest);
        } else if (part.type === 'file' && part.fieldname === 'installer') {
          if (!release) fail(400, 'Send the update file before the installer');
          const hash = createHash('sha256');
          let size = 0;
          await pipeline(
            part.file,
            new Transform({
              transform(chunk: Buffer, _encoding, done) {
                size += chunk.length;
                if (size > release!.size) return done(new Error('The installer is larger than its update file says'));
                hash.update(chunk);
                done(null, chunk);
              },
            }),
            createWriteStream(temporary, { flags: 'wx' }),
          );
          if (part.file.truncated || size !== release!.size || hash.digest('hex') !== release!.sha256)
            fail(400, "This installer doesn't belong to that update file (its size or SHA-256 differs)");
        }
      }
      if (!manifest || !release || !existsSync(temporary))
        fail(400, 'Choose the installer (.exe or .AppImage) and its update file (.json)');
      // Installer first, then the file that announces it: an app never sees a manifest without its installer.
      mkdirSync(target.folder, { recursive: true });
      rmSync(target.manifestFile, { force: true });
      renameSync(temporary, target.file);
      await writeFile(target.manifestFile, JSON.stringify(manifest));
      return { version: release!.version };
    } finally {
      rmSync(temporary, { force: true });
    }
  });
}
