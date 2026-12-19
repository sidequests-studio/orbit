const { createHash, randomBytes } = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const dgram = require('node:dgram');
const net = require('node:net');
const path = require('node:path');

const execFileAsync = promisify(execFile);
const windowsSystemRoot = process.env.SystemRoot || 'C:\\Windows';
const windowsPowerShell = path.join(
  windowsSystemRoot,
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
const windowsModulePath = path.join(windowsSystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules');
const dpapiScript = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Security',
  '$inputText = [Console]::In.ReadToEnd()',
  "if ($env:NEXUS_DPAPI_MODE -eq 'protect') {",
  '  $bytes = [System.Text.Encoding]::UTF8.GetBytes($inputText)',
  '  $result = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '  [Console]::Out.Write([Convert]::ToBase64String($result))',
  "} elseif ($env:NEXUS_DPAPI_MODE -eq 'unprotect') {",
  '  $bytes = [Convert]::FromBase64String($inputText)',
  '  $result = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '  [Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($result))',
  "} else { throw 'Invalid DPAPI operation' }",
].join('; ');
// 1.1 (Linux app): the pinned official release for each system whose app runs its own call server ("This computer").
// archiveSha256 is LiveKit's published checksum; executableSha256 is of the server inside it.
const BUILDS = Object.freeze({
  'win32-x64': Object.freeze({
    folder: 'win32-x64',
    executable: 'livekit-server.exe',
    archiveSha256: 'e539e7d2f75807b9c9202cd2a0bf2cb3d52fc4c52978a6953e0f47bc339fe77f',
    executableSha256: '951f9466cd4450b3c3c7f1a5830a05a9bb97cc11d93cf1be9ebcd3b47cc316d1',
  }),
  'linux-x64': Object.freeze({
    folder: 'linux-x64',
    executable: 'livekit-server',
    archiveSha256: '6634aeeb2fb1366b6723708ae4320b9d5408106a4c63457c5e845ae3979c90e2',
    executableSha256: '7827d8be422458b7dd9fe6302764232deabab7c0193b60357bcb4649df2dadc5',
  }),
});
const PIN = Object.freeze({ version: '1.13.7', builds: BUILDS });
/** This system's pinned build, or null where the app has no call server of its own (a Mac). */
const pinnedBuild = (platform = process.platform, arch = process.arch) =>
  BUILDS[`${platform}-${arch}`] ?? null;

function validatePort(value, label) {
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    throw new Error(`${label} must be an integer from 1024 through 65535`);
  }
  return value;
}

function validateOptions(options = {}) {
  const port = validatePort(options.port ?? 7880, 'LiveKit signaling port');
  const tcpPort = validatePort(options.tcpPort ?? 7881, 'LiveKit ICE/TCP port');
  const udpPort = validatePort(options.udpPort ?? 7882, 'LiveKit ICE/UDP port');
  if (new Set([port, tcpPort, udpPort]).size !== 3) {
    throw new Error('LiveKit signaling, ICE/TCP, and ICE/UDP ports must differ');
  }
  const bindHost = options.bindHost ?? '127.0.0.1';
  const advertisedIp = options.advertisedIp ?? (bindHost === '127.0.0.1' ? '127.0.0.1' : undefined);
  if (!['127.0.0.1', '0.0.0.0'].includes(bindHost)) {
    throw new Error('LiveKit bindHost must be 127.0.0.1 or 0.0.0.0');
  }
  if (bindHost === '0.0.0.0' && options.allowLan !== true) {
    throw new Error('LAN binding requires allowLan: true and a separately secured signaling endpoint');
  }
  if (!advertisedIp || net.isIP(advertisedIp) !== 4 || advertisedIp === '0.0.0.0') {
    throw new Error('LiveKit advertisedIp must be a reachable IPv4 address');
  }
  return { port, tcpPort, udpPort, bindHost, advertisedIp, allowLan: options.allowLan === true };
}

function renderLiveKitConfig(options, credentials) {
  const network = validateOptions(options);
  if (!/^nexus_[a-f0-9]{32}$/.test(credentials.apiKey) || !/^[a-f0-9]{64}$/.test(credentials.apiSecret)) {
    throw new Error('Invalid LiveKit credentials');
  }
  return [
    `port: ${network.port}`,
    'bind_addresses:',
    `  - ${network.bindHost}`,
    'rtc:',
    `  tcp_port: ${network.tcpPort}`,
    `  udp_port: ${network.udpPort}`,
    '  use_external_ip: false',
    `  node_ip: ${network.advertisedIp}`,
    '  stun_servers: []',
    'turn:',
    '  enabled: false',
    'keys:',
    `  ${credentials.apiKey}: ${credentials.apiSecret}`,
    '',
  ].join('\n');
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyPinnedBinary(binaryPath, build = pinnedBuild()) {
  if (!build) throw new Error('The bundled LiveKit sidecar supports Windows x64 and Linux x64 only');
  const stats = await fs.lstat(binaryPath);
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('LiveKit binary must be a regular file');
  if ((await sha256File(binaryPath)) !== build.executableSha256) {
    throw new Error(`LiveKit binary does not match the pinned v${PIN.version} release`);
  }
  return binaryPath;
}

async function secureDataDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stats = await fs.lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink())
    throw new Error('LiveKit data path must be a directory');
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync(
      path.join(windowsSystemRoot, 'System32', 'whoami.exe'),
      ['/user', '/fo', 'csv', '/nh'],
      {
        windowsHide: true,
      },
    );
    const sid = stdout.match(/S-\d-\d+(?:-\d+)+/)?.[0];
    if (!sid) throw new Error('Could not determine the current Windows user SID for LiveKit credentials');
    await replaceWindowsAcl(directory, sid, true);
    return sid;
  } else {
    await fs.chmod(directory, 0o700);
    return null;
  }
}

async function replaceWindowsAcl(filePath, sid, directory) {
  // Replace the whole DACL: /grant:r and /inheritance:r leave unrelated explicit ACEs intact.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$identity = [System.Security.Principal.SecurityIdentifier]::new($env:NEXUS_ACL_SID)',
    "if ($env:NEXUS_ACL_DIRECTORY -eq '1') { $acl = [System.IO.Directory]::GetAccessControl($env:NEXUS_ACL_PATH) } else { $acl = [System.IO.File]::GetAccessControl($env:NEXUS_ACL_PATH) }",
    '$acl.SetAccessRuleProtection($true, $false)',
    'foreach ($oldRule in @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))) { [void]$acl.RemoveAccessRuleSpecific($oldRule) }',
    '$flags = [System.Security.AccessControl.InheritanceFlags]::None',
    "if ($env:NEXUS_ACL_DIRECTORY -eq '1') { $flags = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit }",
    '$rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, [System.Security.AccessControl.FileSystemRights]::FullControl, $flags, [System.Security.AccessControl.PropagationFlags]::None, [System.Security.AccessControl.AccessControlType]::Allow)',
    '[void]$acl.AddAccessRule($rule)',
    '$acl.SetOwner($identity)',
    "if ($env:NEXUS_ACL_DIRECTORY -eq '1') { [System.IO.Directory]::SetAccessControl($env:NEXUS_ACL_PATH, $acl); $check = [System.IO.Directory]::GetAccessControl($env:NEXUS_ACL_PATH) } else { [System.IO.File]::SetAccessControl($env:NEXUS_ACL_PATH, $acl); $check = [System.IO.File]::GetAccessControl($env:NEXUS_ACL_PATH) }",
    '$rules = @($check.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))',
    "if (-not $check.AreAccessRulesProtected -or $check.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $identity.Value -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $identity.Value -or $rules[0].AccessControlType -ne 'Allow') { throw 'LiveKit ACL verification failed' }",
  ].join('; ');
  await execFileAsync(windowsPowerShell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    env: {
      ...process.env,
      PSModulePath: windowsModulePath,
      NEXUS_ACL_PATH: filePath,
      NEXUS_ACL_SID: sid,
      NEXUS_ACL_DIRECTORY: directory ? '1' : '0',
    },
  });
}

async function secureFile(filePath, sid) {
  if (process.platform === 'win32') {
    await replaceWindowsAcl(filePath, sid, false);
  } else {
    await fs.chmod(filePath, 0o600);
  }
}

async function currentUserDpapi(mode, input) {
  if (process.platform !== 'win32') throw new Error('Windows CurrentUser DPAPI is unavailable');
  if (!['protect', 'unprotect'].includes(mode) || input.length > 16_384) {
    throw new Error('Invalid LiveKit DPAPI request');
  }
  return new Promise((resolve, reject) => {
    const child = spawn(windowsPowerShell, ['-NoProfile', '-NonInteractive', '-Command', dpapiScript], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PSModulePath: windowsModulePath, NEXUS_DPAPI_MODE: mode },
    });
    let output = '';
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error('Windows DPAPI operation timed out'));
    }, 10_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.length > 16_384) {
        child.kill();
        fail(new Error('Windows DPAPI returned oversized data'));
      }
    });
    // Do not forward stderr: a malformed encrypted payload may include private data.
    child.stderr.resume();
    child.once('error', (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return fail(new Error('Windows CurrentUser DPAPI could not read LiveKit credentials'));
      if (!settled) {
        settled = true;
        resolve(output);
      }
    });
    child.stdin.once('error', fail);
    child.stdin.end(input);
  });
}

function validateCredentials(credentials) {
  if (
    !credentials ||
    !/^nexus_[a-f0-9]{32}$/.test(credentials.apiKey) ||
    !/^[a-f0-9]{64}$/.test(credentials.apiSecret)
  ) {
    throw new Error('LiveKit credentials file is invalid; refusing to replace an existing secret');
  }
  return credentials;
}

async function protectCredentials(credentials) {
  const ciphertext = await currentUserDpapi('protect', JSON.stringify(credentials));
  const protectedFile = { version: 1, protection: 'dpapi-current-user', ciphertext };
  const roundTrip = JSON.parse(await currentUserDpapi('unprotect', ciphertext));
  validateCredentials(roundTrip);
  if (roundTrip.apiKey !== credentials.apiKey || roundTrip.apiSecret !== credentials.apiSecret) {
    throw new Error('LiveKit DPAPI credential verification failed');
  }
  return JSON.stringify(protectedFile);
}

async function writeCredentialsAtomically(credentialsPath, contents, sid) {
  const temporaryPath = `${credentialsPath}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporaryPath, contents, { flag: 'wx', mode: 0o600 });
    await secureFile(temporaryPath, sid);
    await fs.rename(temporaryPath, credentialsPath);
  } finally {
    await fs.rm(temporaryPath, { force: true });
  }
}

async function ensureCredentials(dataDir) {
  if (!dataDir || !path.isAbsolute(dataDir)) throw new Error('LiveKit dataDir must be an absolute path');
  const directory = path.join(dataDir, 'livekit');
  const sid = await secureDataDirectory(directory);
  const credentialsPath = path.join(directory, 'credentials.json');
  let credentials;
  let existing = false;
  try {
    const stats = await fs.lstat(credentialsPath);
    if (!stats.isFile() || stats.isSymbolicLink())
      throw new Error('LiveKit credentials must be a regular file');
    existing = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (existing) {
    await secureFile(credentialsPath, sid);
    const stored = JSON.parse(await fs.readFile(credentialsPath, 'utf8'));
    if (stored.protection === 'dpapi-current-user' && stored.version === 1) {
      if (typeof stored.ciphertext !== 'string') throw new Error('LiveKit encrypted credentials are invalid');
      credentials = JSON.parse(await currentUserDpapi('unprotect', stored.ciphertext));
    } else {
      credentials = validateCredentials(stored);
      if (process.platform === 'win32') {
        await writeCredentialsAtomically(credentialsPath, await protectCredentials(credentials), sid);
      }
    }
  } else {
    credentials = {
      apiKey: `nexus_${randomBytes(16).toString('hex')}`,
      apiSecret: randomBytes(32).toString('hex'),
    };
    const contents =
      process.platform === 'win32' ? await protectCredentials(credentials) : JSON.stringify(credentials);
    try {
      await fs.writeFile(credentialsPath, contents, { flag: 'wx', mode: 0o600 });
    } catch (writeError) {
      if (writeError.code !== 'EEXIST') throw writeError;
      return ensureCredentials(dataDir);
    }
  }
  validateCredentials(credentials);
  await secureFile(credentialsPath, sid);
  return { directory, credentials, sid };
}

async function writeConfig(directory, options, credentials, sid) {
  const configPath = path.join(directory, 'livekit.yaml');
  const temporaryPath = path.join(directory, `livekit.${randomBytes(8).toString('hex')}.tmp`);
  try {
    await fs.writeFile(temporaryPath, renderLiveKitConfig(options, credentials), { flag: 'wx', mode: 0o600 });
    await secureFile(temporaryPath, sid);
    await fs.rename(temporaryPath, configPath);
  } finally {
    await fs.rm(temporaryPath, { force: true });
  }
  await secureFile(configPath, sid);
  return configPath;
}

async function assertTcpPortFree(port, host) {
  const server = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
}

async function assertUdpPortFree(port) {
  const socket = dgram.createSocket('udp4');
  let bound = false;
  try {
    await new Promise((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(port, '0.0.0.0', () => {
        bound = true;
        resolve();
      });
    });
  } finally {
    if (bound) await new Promise((resolve) => socket.close(resolve));
    else {
      try {
        socket.close();
      } catch {
        // A failed bind can leave no socket handle to close.
      }
    }
  }
}

async function healthy(httpUrl) {
  try {
    const response = await fetch(httpUrl, { signal: AbortSignal.timeout(1000) });
    return response.status === 200 && (await response.text()).trim() === 'OK';
  } catch {
    return false;
  }
}

async function startLocalLiveKit(options) {
  if (!options?.dataDir) throw new Error('LiveKit dataDir is required');
  const network = validateOptions(options);
  const build = pinnedBuild();
  if (!build) throw new Error('The bundled LiveKit sidecar supports Windows x64 and Linux x64 only');
  const binaryDir = options.binaryDir ?? path.join(__dirname, '..', 'ops', 'livekit', 'vendor', build.folder);
  const binaryPath = path.join(binaryDir, build.executable);
  await verifyPinnedBinary(binaryPath, build);
  await assertTcpPortFree(network.port, network.bindHost);
  await assertTcpPortFree(network.tcpPort, '0.0.0.0');
  await assertUdpPortFree(network.udpPort);
  const { directory, credentials, sid } = await ensureCredentials(options.dataDir);
  // A prior app version persisted this plaintext file. Replace it with the current runtime config.
  const configPath = await writeConfig(directory, network, credentials, sid);
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('LIVEKIT_') || ['NODE_IP', 'UDP_PORT', 'REDIS_HOST', 'REDIS_PASSWORD'].includes(key)) {
      delete env[key];
    }
  }
  let child;
  try {
    child = spawn(binaryPath, ['--config', configPath], {
      cwd: directory,
      env,
      stdio: 'ignore',
      windowsHide: true,
    });
  } catch (error) {
    await fs.rm(configPath, { force: true });
    throw error;
  }
  let exit = null;
  let resolveExit;
  const exited = new Promise((resolve) => {
    resolveExit = resolve;
  });
  child.once('error', (error) => {
    exit = { error };
    resolveExit(exit);
  });
  child.once('exit', (code, signal) => {
    exit = { code, signal };
    resolveExit(exit);
  });
  const stopped = exited.then(async (result) => {
    await fs.rm(configPath, { force: true });
    return result;
  });
  const httpUrl = `http://127.0.0.1:${network.port}`;
  const startedAt = Date.now();
  const startupTimeoutMs = options.startupTimeoutMs ?? 15000;
  while (!exit && Date.now() - startedAt < startupTimeoutMs) {
    if (await healthy(`${httpUrl}/`)) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (exit || !(await healthy(`${httpUrl}/`))) {
    if (!exit) child.kill('SIGTERM');
    await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 2000))]);
    if (exit) await stopped;
    throw new Error(`LiveKit v${PIN.version} did not become healthy on ${httpUrl}`);
  }
  let stopPromise;
  return {
    httpUrl,
    wsUrl: `ws://127.0.0.1:${network.port}`,
    apiKey: credentials.apiKey,
    apiSecret: credentials.apiSecret,
    pid: child.pid,
    isRunning: () => !exit,
    healthy: () => !exit && healthy(`${httpUrl}/`),
    stopped,
    stop: () => {
      stopPromise ??= (async () => {
        if (exit) return stopped;
        child.kill('SIGTERM');
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
        if (!exit) child.kill('SIGKILL');
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
        if (!exit) throw new Error('LiveKit sidecar did not stop');
        await stopped;
      })();
      return stopPromise;
    },
  };
}

module.exports = {
  PIN,
  pinnedBuild,
  renderLiveKitConfig,
  sha256File,
  verifyPinnedBinary,
  ensureCredentials,
  startLocalLiveKit,
};
