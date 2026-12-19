import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  PIN,
  pinnedBuild,
  renderLiveKitConfig,
  verifyPinnedBinary,
  ensureCredentials,
  startLocalLiveKit,
} = require('../electron/livekit-sidecar.cjs');
const restrictedWindowsSandbox = process.platform === 'win32' && tmpdir().toLowerCase().includes('sandbox.');
const root = mkdtempSync(join(tmpdir(), 'nexus-livekit-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const credentials = {
  apiKey: `nexus_${'a'.repeat(32)}`,
  apiSecret: 'b'.repeat(64),
};

describe('self-hosted LiveKit sidecar foundation', () => {
  it('pins the official binary and rejects a changed executable', async () => {
    const build = pinnedBuild();
    const binary = build && resolve('ops/livekit/vendor', build.folder, build.executable);
    if (binary && existsSync(binary)) {
      await expect(verifyPinnedBinary(binary)).resolves.toBe(binary);
    }
    const wrongBinary = join(root, 'livekit-server.exe');
    writeFileSync(wrongBinary, 'not a LiveKit executable');
    await expect(verifyPinnedBinary(wrongBinary)).rejects.toThrow();
    // Even the right bytes are refused as another system's build.
    const other = build === PIN.builds['linux-x64'] ? PIN.builds['win32-x64'] : PIN.builds['linux-x64'];
    if (binary && existsSync(binary)) await expect(verifyPinnedBinary(binary, other)).rejects.toThrow();
    expect(PIN.version).toBe('1.13.7');
    expect(pinnedBuild('linux', 'x64')).toMatchObject({ folder: 'linux-x64', executable: 'livekit-server' });
    expect(pinnedBuild('win32', 'x64')).toMatchObject({
      folder: 'win32-x64',
      executable: 'livekit-server.exe',
    });
    expect(pinnedBuild('darwin', 'arm64')).toBeNull();
  });

  it.skipIf(restrictedWindowsSandbox)(
    'stores a stable private key and refuses to reset malformed credentials',
    async () => {
      const dataDir = join(root, 'credentials');
      const first = await ensureCredentials(dataDir);
      const second = await ensureCredentials(dataDir);
      expect(first.credentials).toEqual(second.credentials);
      expect(first.credentials.apiKey).toMatch(/^nexus_[a-f0-9]{32}$/);
      expect(first.credentials.apiSecret).toMatch(/^[a-f0-9]{64}$/);
      const secretFile = join(first.directory, 'credentials.json');
      if (process.platform === 'win32') {
        const contents = readFileSync(secretFile, 'utf8');
        expect(contents).toContain('dpapi-current-user');
        expect(contents).not.toContain(first.credentials.apiSecret);
      }
      if (process.platform !== 'win32') {
        const { statSync } = await import('node:fs');
        expect(statSync(secretFile).mode & 0o077).toBe(0);
      }
      writeFileSync(secretFile, '{}');
      await expect(ensureCredentials(dataDir)).rejects.toThrow('refusing to replace');
    },
    20_000,
  );

  it('generates local production settings without a public STUN dependency', () => {
    const config = renderLiveKitConfig({}, credentials);
    expect(config).toContain('bind_addresses:\n  - 127.0.0.1');
    expect(config).toContain('use_external_ip: false');
    expect(config).toContain('stun_servers: []');
    expect(config).toContain('enabled: false');
    expect(config).not.toContain('development: true');
    expect(() =>
      renderLiveKitConfig({ bindHost: '0.0.0.0', advertisedIp: '192.168.1.2' }, credentials),
    ).toThrow('allowLan: true');
    expect(() => renderLiveKitConfig({ port: 7881 }, credentials)).toThrow('must differ');
  });
});

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((resolveReady) => server.listen(0, '127.0.0.1', resolveReady));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a local test port');
  await new Promise<void>((resolveClosed) => server.close(() => resolveClosed()));
  return address.port;
}

describe.runIf(process.env.NEXUS_TEST_LIVEKIT_NATIVE === '1' && !restrictedWindowsSandbox)(
  'native LiveKit smoke',
  () => {
    it('migrates an existing plaintext secret atomically to CurrentUser DPAPI', async () => {
      if (process.platform !== 'win32') return;
      const dataDir = join(root, 'legacy-credentials');
      const directory = join(dataDir, 'livekit');
      mkdirSync(directory, { recursive: true });
      const secretFile = join(directory, 'credentials.json');
      writeFileSync(secretFile, JSON.stringify(credentials));
      const migrated = await ensureCredentials(dataDir);
      expect(migrated.credentials).toEqual(credentials);
      const encryptedFile = readFileSync(secretFile, 'utf8');
      expect(encryptedFile).toContain('dpapi-current-user');
      expect(encryptedFile).not.toContain(credentials.apiKey);
      expect(encryptedFile).not.toContain(credentials.apiSecret);
      expect(await ensureCredentials(dataDir)).toMatchObject({ credentials });
      expect(readFileSync(secretFile, 'utf8')).toBe(encryptedFile);
      expect(existsSync(`${secretFile}.tmp`)).toBe(false);
    }, 20_000);

    it('removes pre-existing broad Windows grants from credentials paths', async () => {
      if (process.platform !== 'win32') return;
      const dataDir = join(root, 'permissive');
      const directory = join(dataDir, 'livekit');
      mkdirSync(directory, { recursive: true });
      const sid = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).match(
        /S-\d-\d+(?:-\d+)+/,
      )?.[0];
      expect(sid).toBeTruthy();
      const grantEveryone = (filePath: string) =>
        execFileSync(
          'icacls.exe',
          [filePath, '/grant', filePath === directory ? '*S-1-1-0:(OI)(CI)F' : '*S-1-1-0:F'],
          { encoding: 'utf8' },
        );
      const readAcl = (filePath: string) => {
        const systemRoot = process.env.SystemRoot || 'C:\\Windows';
        const script = [
          "if ($env:NEXUS_ACL_DIRECTORY -eq '1') { $acl = [System.IO.Directory]::GetAccessControl($env:NEXUS_ACL_PATH) } else { $acl = [System.IO.File]::GetAccessControl($env:NEXUS_ACL_PATH) }",
          '$sids = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value })',
          '[pscustomobject]@{ protected = $acl.AreAccessRulesProtected; sids = $sids } | ConvertTo-Json -Compress',
        ].join('; ');
        return JSON.parse(
          execFileSync(
            join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
            ['-NoProfile', '-NonInteractive', '-Command', script],
            {
              encoding: 'utf8',
              env: {
                ...process.env,
                PSModulePath: join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'),
                NEXUS_ACL_PATH: filePath,
                NEXUS_ACL_DIRECTORY: filePath === directory ? '1' : '0',
              },
            },
          ),
        ) as { protected: boolean; sids: string[] };
      };

      grantEveryone(directory);
      const first = await ensureCredentials(dataDir);
      const secretFile = join(directory, 'credentials.json');
      expect(readAcl(directory)).toEqual({ protected: true, sids: [sid] });
      grantEveryone(secretFile);
      expect(readAcl(secretFile).sids).toContain('S-1-1-0');
      await ensureCredentials(dataDir);
      expect(readAcl(secretFile)).toEqual({ protected: true, sids: [sid] });
      expect(first.credentials.apiSecret).toHaveLength(64);
    }, 20_000);

    it('starts the pinned Windows server, responds healthy, and stops', async () => {
      const ports = [await unusedPort(), await unusedPort(), await unusedPort()];
      expect(new Set(ports).size).toBe(3);
      const sidecar = await startLocalLiveKit({
        dataDir: join(root, 'native'),
        port: ports[0],
        tcpPort: ports[1],
        udpPort: ports[2],
        startupTimeoutMs: 20000,
      });
      try {
        expect(sidecar.isRunning()).toBe(true);
        expect(await sidecar.healthy()).toBe(true);
        expect(sidecar.wsUrl).toBe(`ws://127.0.0.1:${ports[0]}`);
        const config = readFileSync(join(root, 'native', 'livekit', 'livekit.yaml'), 'utf8');
        expect(config).toContain(`${sidecar.apiKey}: ${sidecar.apiSecret}`);
        expect(config).not.toContain('devkey');
      } finally {
        await sidecar.stop();
      }
      expect(sidecar.isRunning()).toBe(false);
      expect(existsSync(join(root, 'native', 'livekit', 'livekit.yaml'))).toBe(false);
    }, 30000);

    it('refuses a port already owned by another process before writing credentials', async () => {
      const occupied = createServer();
      await new Promise<void>((resolveReady) => occupied.listen(0, '127.0.0.1', resolveReady));
      const address = occupied.address();
      if (!address || typeof address === 'string') throw new Error('Could not allocate a local test port');
      const dataDir = join(root, 'occupied');
      try {
        await expect(startLocalLiveKit({ dataDir, port: address.port })).rejects.toMatchObject({
          code: 'EADDRINUSE',
        });
        expect(existsSync(join(dataDir, 'livekit', 'credentials.json'))).toBe(false);
      } finally {
        await new Promise<void>((resolveClosed) => occupied.close(() => resolveClosed()));
      }
    });

    it('refuses occupied RTC TCP and UDP media ports before writing credentials', async () => {
      const occupiedTcp = createServer();
      await new Promise<void>((ready) => occupiedTcp.listen(0, '0.0.0.0', ready));
      const tcpAddress = occupiedTcp.address();
      if (!tcpAddress || typeof tcpAddress === 'string') throw new Error('Could not allocate a TCP port');
      const occupiedUdp = createSocket('udp4');
      await new Promise<void>((ready) => occupiedUdp.bind(0, '0.0.0.0', ready));
      const udpAddress = occupiedUdp.address();
      try {
        let signalPort = await unusedPort();
        while ([tcpAddress.port, udpAddress.port].includes(signalPort)) signalPort = await unusedPort();
        let freePort = await unusedPort();
        while ([signalPort, tcpAddress.port, udpAddress.port].includes(freePort))
          freePort = await unusedPort();
        const tcpDataDir = join(root, 'occupied-tcp');
        await expect(
          startLocalLiveKit({
            dataDir: tcpDataDir,
            port: signalPort,
            tcpPort: tcpAddress.port,
            udpPort: freePort,
          }),
        ).rejects.toMatchObject({ code: 'EADDRINUSE' });
        expect(existsSync(join(tcpDataDir, 'livekit', 'credentials.json'))).toBe(false);

        const udpDataDir = join(root, 'occupied-udp');
        await expect(
          startLocalLiveKit({
            dataDir: udpDataDir,
            port: signalPort,
            tcpPort: freePort,
            udpPort: udpAddress.port,
          }),
        ).rejects.toMatchObject({ code: 'EADDRINUSE' });
        expect(existsSync(join(udpDataDir, 'livekit', 'credentials.json'))).toBe(false);
      } finally {
        await new Promise<void>((closed) => occupiedTcp.close(() => closed()));
        await new Promise<void>((closed) => occupiedUdp.close(() => closed()));
      }
    });
  },
);
