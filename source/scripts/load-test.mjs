// Orbit capacity test (Day 2 item 15, 0.78). How many people, messages and calls one Orbit server copes with.
//
// It starts a throwaway Orbit server on this PC (127.0.0.1 only, its own data folder, the online server's settings:
// privacy rules and spam cooldown on), makes test accounts straight in its database (so sign-up limits don't apply),
// and then behaves like many Orbit apps at once: opening the app, staying connected, sending chat messages and
// fetching what the apps fetch when one arrives, ringing direct calls and joining voice channels.
// It measures the server's memory, CPU time and event-loop lag, and prints a table (also saved as results-*.json).
//
// Usage (in source/):
//   node scripts/load-test.mjs --data <new empty scratch folder> [options]
//     --users 2000                    test accounts (all in one big community server, groups of 10, a few friends)
//     --phases writes,bootstrap,connections,storm,messages,groups,calls
//     --steps 100,250,500,1000,2000   people online, stepped up in the connections phase
//     --storm 500,2000                the server restarts with this many online; the apps reconnect by themselves
//     --down 2                        seconds the server is down in a restart
//     --online 100,250,500,1000       people online in the message phase (stops at the first size that gives way)
//     --rate 2                        messages per second in the busy channel
//     --group-online 1000             people online in the group-chat and call phases
//     --seconds 30 --idle 30          length of each message/call run, and of each idle measurement
//     --watch 0.3                     share of people who have the busy chat open on screen
//     --port 3799 --host 127.0.0.1    only 127.0.0.1, localhost or ::1: it refuses any other host
//     --bundle <folder>/index.cjs     run a built server (tsup, like dist-server) instead of the TypeScript source;
//                                     its memory is what the online server uses (tsx adds its own)
//     --profile                       save a CPU profile of the server (server-*.cpuprofile in the data folder)
//     --app 0.79                      how the test apps react to live notices: 0.79 keeps badges from the notices
//                                     (start-up data at most once a minute); 0.78 fetches it after every message
// It never sends anything to another computer. Delete the data folder afterwards (it holds test sign-ins).
import { fork } from 'node:child_process';
import { createHash, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '::1'];
const scriptPath = fileURLToPath(import.meta.url);
const sourceDir = resolve(dirname(scriptPath), '..');
const { values: opts } = parseArgs({
  options: {
    serve: { type: 'boolean', default: false },
    data: { type: 'string' },
    users: { type: 'string', default: '2000' },
    phases: { type: 'string', default: 'writes,bootstrap,connections,storm,messages,groups,calls' },
    steps: { type: 'string', default: '100,250,500,1000,2000' },
    storm: { type: 'string', default: '500,2000' },
    down: { type: 'string', default: '2' },
    online: { type: 'string', default: '100,250,500,1000' },
    rate: { type: 'string', default: '2' },
    'group-online': { type: 'string', default: '1000' },
    seconds: { type: 'string', default: '30' },
    idle: { type: 'string', default: '30' },
    watch: { type: 'string', default: '0.3' },
    port: { type: 'string', default: '3799' },
    host: { type: 'string', default: '127.0.0.1' },
    bundle: { type: 'string' },
    profile: { type: 'boolean', default: false },
    app: { type: 'string', default: '0.79' },
  },
});
if (!LOCAL_HOSTS.includes(opts.host)) {
  console.error(
    `Refusing "${opts.host}": this tool only loads a test server on this PC (${LOCAL_HOSTS.join(', ')}).`,
  );
  process.exit(2);
}
if (!opts.data) {
  console.error('Give --data <new empty scratch folder>.');
  process.exit(2);
}
const list = (text) => text.split(',').filter(Boolean).map(Number);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const pct = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]);
};
const MB = (bytes) => Math.round(bytes / 1048576);
// About the size of a sealed message envelope; plain text, so the host also indexes it for search (a bit more work).
const words =
  'orbit load test message about the game tonight and who brings snacks for the stream later'.split(' ');
const messageText = () =>
  Array.from({ length: 40 }, () => words[Math.floor(Math.random() * words.length)])
    .join(' ')
    .slice(0, 400);
const SDP = `v=0\r\n${'a=candidate:1 1 udp 2122260223 192.0.2.1 54400 typ host generation 0\r\n'.repeat(30)}`;

// ---------------------------------------------------------------- the server (a child process with its own memory)
async function serve() {
  const dataDir = join(resolve(opts.data), 'server');
  const entry = opts.bundle ? resolve(opts.bundle) : join(sourceDir, 'server/index.ts');
  const { createNexusServer, HOST_PRIVACY } = await import(pathToFileURL(entry).href);
  const startedAt = performance.now();
  const server = await createNexusServer({
    dataDir,
    host: opts.host,
    port: Number(opts.port),
    privacy: HOST_PRIVACY,
    spamCooldown: true,
  });
  await server.start();
  const startMs = Math.round(performance.now() - startedAt);
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  let mark = { cpu: process.cpuUsage(), at: performance.now() };
  let rssMax = 0;
  let heapMax = 0;
  setInterval(() => {
    const memory = process.memoryUsage();
    rssMax = Math.max(rssMax, memory.rss);
    heapMax = Math.max(heapMax, memory.heapUsed);
  }, 100).unref();
  const sqlite = server.database.sqlite;
  const handlers = {
    seed: (message) => seed(server, message),
    stats({ reset = false, gc = false }) {
      if (gc) for (let i = 0; i < 3; i++) global.gc?.();
      const memory = process.memoryUsage();
      const cpu = process.cpuUsage(mark.cpu);
      const result = {
        rss: memory.rss,
        heap: memory.heapUsed,
        external: memory.external + memory.arrayBuffers,
        rssMax: Math.max(rssMax, memory.rss),
        heapMax: Math.max(heapMax, memory.heapUsed),
        cpuMs: (cpu.user + cpu.system) / 1000,
        wallMs: performance.now() - mark.at,
        lagP50: lag.percentile(50) / 1e6,
        lagP99: lag.percentile(99) / 1e6,
        lagMax: lag.max / 1e6,
        sockets: server.io.engine.clientsCount,
      };
      if (reset) {
        mark = { cpu: process.cpuUsage(), at: performance.now() };
        rssMax = memory.rss;
        heapMax = memory.heapUsed;
        lag.reset();
      }
      return result;
    },
    dbBytes() {
      sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return (
        sqlite.prepare('PRAGMA page_count').get().page_count *
        sqlite.prepare('PRAGMA page_size').get().page_size
      );
    },
    async stop() {
      await server.stop();
      setTimeout(() => process.exit(0), 50);
      return true;
    },
  };
  process.on('message', async (message) => {
    try {
      process.send({ id: message.id, result: await handlers[message.cmd](message) });
    } catch (error) {
      process.send({ id: message.id, error: String(error?.stack ?? error) });
    }
  });
  process.send({ ready: true, startMs });
}

/**
 * Test accounts straight in the database, as sign-up stores them (server/auth.ts, authRepository.registerAccount):
 * sign-up has rate limits and a slow password hash. Everything else goes through the API.
 */
async function seed(server, { users: count }) {
  const password = randomUUID(); // one throwaway password for the sign-in cost check
  const salt = randomBytes(16).toString('hex');
  const key = await new Promise((done, fail) =>
    scrypt(password, salt, 64, (error, result) => (error ? fail(error) : done(result))),
  );
  const passwordHash = `${salt}:${key.toString('hex')}`;
  const sqlite = server.database.sqlite;
  const now = Date.now();
  const addUser = sqlite.prepare(
    'INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  const addSettings = sqlite.prepare('INSERT INTO user_settings (user_id) VALUES (?)');
  const addSession = sqlite.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at, device) VALUES (?, ?, ?, ?, ?)',
  );
  const people = [];
  sqlite.exec('BEGIN');
  for (let i = 0; i < count; i++) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    addUser.run(id, `load_${i}`, `Load ${i}`, passwordHash, now);
    addSettings.run(id);
    addSession.run(
      createHash('sha256').update(token).digest('hex'),
      id,
      now + 30 * 86_400_000,
      now,
      'Load test',
    );
    people.push({ id, cookie: `nexus_session=${token}` });
  }
  sqlite.exec('COMMIT');
  // Friends: everyone in your group of ten, and ten more people.
  const befriend = sqlite.prepare(
    "INSERT OR IGNORE INTO friendships (user_a, user_b, requester_id, status, created_at, accepted_at) VALUES (?, ?, ?, 'accepted', ?, ?)",
  );
  const friends = (a, b) => {
    if (a === b) return;
    const [first, second] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    befriend.run(first, second, first, now, now);
  };
  sqlite.exec('BEGIN');
  for (let i = 0; i < count; i++) {
    const group = i - (i % 10);
    for (let j = group; j < Math.min(group + 10, count); j++) if (j > i) friends(people[i], people[j]);
    for (let k = 0; k < 10; k++) friends(people[i], people[Math.floor(Math.random() * count)]);
  }
  sqlite.exec('COMMIT');
  const call = async (person, method, url, payload) => {
    const response = await server.app.inject({ method, url, headers: { cookie: person.cookie }, payload });
    if (response.statusCode >= 400)
      throw new Error(`${method} ${url}: ${response.statusCode} ${response.body}`);
    return response.json();
  };
  // One big community server everyone is in: #general and 25 voice channels.
  const community = await call(people[0], 'POST', '/api/servers', { name: 'Load test' });
  const voiceIds = [];
  for (let v = 0; v < 25; v++)
    voiceIds.push(
      (
        await call(people[0], 'POST', `/api/servers/${community.id}/channels`, {
          name: `voice-${v}`,
          type: 'voice',
        })
      ).id,
    );
  const join = sqlite.prepare(
    "INSERT INTO server_members (server_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
  );
  sqlite.exec('BEGIN');
  for (const person of people.slice(1)) join.run(community.id, person.id, now);
  sqlite.exec('COMMIT');
  // A quiet server for measuring what one message costs to store (nobody else reads it).
  const quiet = await call(people[1], 'POST', '/api/servers', { name: 'Quiet' });
  const quietMembers = people.slice(2, 52).map((_, index) => index + 2);
  sqlite.exec('BEGIN');
  for (const index of quietMembers) join.run(quiet.id, people[index].id, now);
  sqlite.exec('COMMIT');
  // Group chats of ten, and a direct chat between the first two of each group (for calls).
  const groups = [];
  const directs = [];
  for (let first = 0; first + 10 <= count; first += 10) {
    const members = Array.from({ length: 10 }, (_, k) => first + k);
    const ids = members.slice(1).map((index) => people[index].id);
    groups.push({
      id: (await call(people[first], 'POST', '/api/conversations', { userIds: ids })).id,
      members,
    });
    directs.push({
      id: (await call(people[first], 'POST', '/api/conversations', { userIds: [people[first + 1].id] })).id,
      a: first,
      b: first + 1,
    });
  }
  return {
    people,
    password,
    communityId: community.id,
    generalId: community.channelId,
    voiceIds,
    quietId: quiet.channelId,
    quietMembers,
    groups,
    directs,
  };
}

// ---------------------------------------------------------------- the apps (this process)
async function drive() {
  const { io } = await import('socket.io-client');
  const runDir = resolve(opts.data);
  if (existsSync(join(runDir, 'server'))) {
    console.error(`${runDir} already holds a test server; give a new empty folder.`);
    process.exit(2);
  }
  mkdirSync(runDir, { recursive: true });
  const base = `http://${opts.host === '::1' ? '[::1]' : opts.host}:${opts.port}`;
  const seconds = Number(opts.seconds);
  const results = {
    when: new Date().toISOString(),
    cpu: cpus()[0]?.model,
    node: process.version,
    server: opts.bundle ? 'bundle' : 'tsx',
    users: Number(opts.users),
  };
  const rows = (name) => (results[name] ??= []);

  // The server child and questions to it.
  let child = null;
  let stopping = false;
  let asked = 0;
  const waiting = new Map();
  const startServer = () =>
    new Promise((ready, fail) => {
      const log = openSync(join(runDir, 'server.log'), 'a');
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith('NEXUS_')),
      );
      const bundle = opts.bundle ? ['--bundle', resolve(opts.bundle)] : [];
      child = fork(
        scriptPath,
        ['--serve', '--data', runDir, '--port', opts.port, '--host', opts.host, ...bundle],
        {
          cwd: sourceDir,
          execArgv: [
            ...(opts.bundle ? [] : ['--import', 'tsx']),
            '--expose-gc',
            ...(opts.profile
              ? ['--cpu-prof', `--cpu-prof-dir=${runDir}`, '--cpu-prof-name=server-${pid}.cpuprofile']
              : []),
          ],
          // Like the online server (logs go to the journal there). A bundle finds its packages in source/node_modules.
          env: {
            ...env,
            NEXUS_LOG_STDOUT: '1',
            ...(opts.bundle ? { NODE_PATH: join(sourceDir, 'node_modules') } : {}),
          },
          stdio: ['ignore', log, log, 'ipc'],
        },
      );
      child.on('message', (message) => {
        if (message.ready) return ready(message);
        const entry = waiting.get(message.id);
        waiting.delete(message.id);
        if (message.error) entry?.fail(new Error(message.error));
        else entry?.done(message.result);
      });
      child.once('exit', (code) => {
        if (!stopping) fail(new Error(`The test server stopped (${code}); see server.log`));
        for (const entry of waiting.values()) entry.fail(new Error('The test server stopped'));
        waiting.clear();
      });
    });
  const ask = (cmd, args = {}) =>
    new Promise((done, fail) => {
      const id = ++asked;
      waiting.set(id, { done, fail });
      child.send({ id, cmd, ...args });
    });
  const killServer = async () => {
    stopping = true;
    const exited = new Promise((done) => child.once('exit', done));
    child.kill('SIGKILL');
    await exited;
    stopping = false;
  };
  const stopServer = async () => {
    stopping = true;
    const exited = new Promise((done) => child.once('exit', done));
    await ask('stop').catch(() => {});
    await exited;
    stopping = false;
  };

  // Requests, as the apps make them, with their times.
  let requests = new Map();
  const record = (kind, ms, problem) => {
    const entry = requests.get(kind) ?? { times: [], errors: {} };
    entry.times.push(ms);
    if (problem) entry.errors[problem] = (entry.errors[problem] ?? 0) + 1;
    requests.set(kind, entry);
  };
  let inFlight = 0;
  const http = async (app, method, path, body, kind, parse) => {
    const started = performance.now();
    inFlight++;
    try {
      const response = await fetch(base + path, {
        method,
        headers: { cookie: app.cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      // Big answers (the start-up data) aren't parsed, so this process keeps up.
      const data = parse && response.ok ? await response.json() : (await response.arrayBuffer(), true);
      record(kind, performance.now() - started, response.ok ? null : String(response.status));
      return response.ok ? data : null;
    } catch (error) {
      record(
        kind,
        performance.now() - started,
        error?.name === 'TimeoutError' ? 'timeout' : `network ${error?.cause?.code ?? ''}`,
      );
      return null;
    } finally {
      inFlight--;
    }
  };
  const requestSummary = (wallMs) =>
    Object.fromEntries(
      [...requests].map(([kind, { times, errors }]) => [
        kind,
        {
          n: times.length,
          perS: Math.round((times.length / wallMs) * 1000),
          p50: pct(times, 50),
          p95: pct(times, 95),
          errors,
        },
      ]),
    );

  // What a test is watching for (message, voice and call events).
  let tracker = {};
  let drops = 0;
  let socketErrors = {};
  let reconnectErrors = 0;
  // The live refresh of the apps (client/liveRefresh.ts): what changed is fetched again within a request budget.
  const COST = { messages: 5, bootstrap: 1, notifications: 1 };
  // 0.79 apps (client/badgeUpdates.ts): badges from the notices; the start-up data once a minute after changes.
  const oldApp = opts.app === '0.78';
  const BADGE_CHECK_MS = 60_000;
  class App {
    constructor(index, person) {
      Object.assign(this, { index, id: person.id, cookie: person.cookie });
      this.pending = new Set();
      this.credits = 32;
      this.creditedAt = Date.now();
      this.react = false;
      this.chat = null;
      this.socket = null;
    }
    get online() {
      return !!this.socket?.connected;
    }
    async open() {
      if (this.socket) this.close();
      if (!(await http(this, 'GET', '/api/bootstrap', null, 'bootstrap', false))) return false;
      const socket = io(base, {
        transports: ['websocket'],
        extraHeaders: { cookie: this.cookie },
        forceNew: true,
        timeout: 30_000,
      });
      this.socket = socket;
      this.listen(socket);
      const connected = new Promise((done) => {
        socket.once('connect', () => done(true));
        socket.once('connect_error', (error) => {
          socketErrors[error.message] = (socketErrors[error.message] ?? 0) + 1;
          done(false);
        });
      });
      const [ok] = await Promise.all([
        connected,
        http(this, 'GET', '/api/notifications?summary=1', null, 'notifications', false),
        this.chat ? this.loadChat() : null,
      ]);
      // Back after a drop: the app fetches its start-up data and the inbox again (Workspace's 'connect' handler).
      socket.on('connect', async () => {
        const [boot] = await Promise.all([
          http(this, 'GET', '/api/bootstrap', null, 'bootstrap', false),
          http(this, 'GET', '/api/notifications?summary=1', null, 'notifications', false),
        ]);
        if (boot) this.backAt ??= performance.now();
      });
      socket.io.on('reconnect_error', () => {
        reconnectErrors++;
      });
      return ok;
    }
    close() {
      clearInterval(this.badgeCheck);
      clearTimeout(this.timer);
      this.timer = null;
      this.pending.clear();
      this.closing = true;
      this.socket?.disconnect();
      this.socket = null;
      this.closing = false;
    }
    listen(socket) {
      socket.on('message:changed', (event) => {
        tracker.message?.(this, event);
        if (!this.react) return;
        if (this.chat?.type === event.type && this.chat.id === event.id) this.enqueue('messages');
        if (oldApp) {
          this.enqueue('bootstrap');
          this.enqueue('notifications');
          return;
        }
        this.badgesChanged = true;
        const forYou =
          event.authorId !== this.id &&
          (event.mentionUserIds?.includes(this.id) || event.everyone || event.replyToAuthorId === this.id);
        if (event.kind === 'created' && (forYou || !event.authorId)) this.enqueue('notifications');
        if (event.kind === 'created' && !event.authorId) this.enqueue('bootstrap');
      });
      socket.on('navigation:updated', (event) => {
        if (!this.react) return;
        if (event?.reason === 'message' || event?.reason === 'read') {
          // 0.79 apps: a read with its counts, or a message in a chat they list, needs nothing more.
          if (!oldApp && (typeof event.unread === 'number' || event.id)) return;
          this.enqueue('bootstrap');
          this.enqueue('notifications');
        } else void this.fetch('bootstrap');
      });
      if (!oldApp)
        this.badgeCheck = setInterval(() => {
          if (!this.badgesChanged || !this.react) return;
          this.badgesChanged = false;
          this.enqueue('bootstrap');
        }, BADGE_CHECK_MS);
      socket.on('user:updated', () => this.react && void this.fetch('bootstrap'));
      socket.on('voice:state', (event) => tracker.voice?.(this, event));
      socket.on('call:incoming', (event) => tracker.incoming?.(this, event));
      socket.on('disconnect', () => {
        if (!this.closing) drops++;
      });
    }
    enqueue(key) {
      this.pending.add(key);
      this.arm();
    }
    refill() {
      const now = Date.now();
      this.credits = Math.min(32, this.credits + (now - this.creditedAt) / 500);
      this.creditedAt = now;
    }
    arm() {
      if (this.timer || this.running || !this.pending.size) return;
      this.refill();
      const first = this.pending.values().next().value;
      this.timer = setTimeout(() => void this.flush(), Math.max(250, (COST[first] - this.credits) * 500));
    }
    async flush() {
      this.timer = null;
      this.refill();
      this.running = true;
      const picked = [];
      for (const key of this.pending) {
        if (COST[key] > this.credits) break;
        this.credits -= COST[key];
        picked.push(key);
      }
      for (const key of picked) this.pending.delete(key);
      await Promise.all(picked.map((key) => this.fetch(key)));
      this.running = false;
      if (this.socket) this.arm();
    }
    fetch(key) {
      if (key === 'bootstrap') return http(this, 'GET', '/api/bootstrap', null, 'bootstrap', false);
      if (key === 'notifications')
        return http(this, 'GET', '/api/notifications?summary=1', null, 'notifications', false);
      return this.refreshChat();
    }
    async loadChat() {
      const page = await http(
        this,
        'GET',
        `/api/messages/${this.chat.type}/${this.chat.id}`,
        null,
        'history',
        true,
      );
      if (!page) return;
      this.revision = page.revision;
      this.tail = page.messages.at(-1)?.id;
    }
    async refreshChat() {
      if (!this.chat) return;
      const { type, id } = this.chat;
      const window = await http(
        this,
        'POST',
        `/api/messages/${type}/${id}/live`,
        { since: this.revision, after: this.tail, newer: true },
        'live',
        true,
      );
      if (!window) return;
      this.revision = window.revision;
      if (!window.newer.length) return;
      this.tail = window.newer.at(-1).id;
      tracker.seen?.(this, window.newer);
      // On screen, a new message is read at once (and the app says so).
      if (type === 'channel') await http(this, 'POST', `/api/reads/channel/${id}`, {}, 'read', false);
      else {
        const messageIds = window.newer
          .filter((message) => message.authorId !== this.id)
          .map((message) => message.id);
        if (messageIds.length)
          await http(this, 'POST', `/api/reads/conversation/${id}`, { messageIds }, 'read', false);
      }
    }
  }

  const pool = async (items, limit, work) => {
    let next = 0;
    const out = new Array(items.length);
    await Promise.all(
      Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
          const index = next++;
          out[index] = await work(items[index], index);
        }
      }),
    );
    return out;
  };
  const driverLag = monitorEventLoopDelay({ resolution: 10 });
  driverLag.enable();

  await startServer();
  console.log('Making test accounts…');
  const seeded = await ask('seed', { users: Number(opts.users) });
  const apps = seeded.people.map((person, index) => new App(index, person));
  const base0 = await ask('stats', { gc: true, reset: true });
  results.empty = { rssMB: MB(base0.rss), heapMB: MB(base0.heap) };
  console.log(
    `Empty server with ${apps.length} accounts: ${results.empty.rssMB} MB RSS, ${results.empty.heapMB} MB heap`,
  );

  /** The first n apps open (gently, 20 at a time), the rest closed. Returns how long each opening took. */
  const ensureOnline = async (n) => {
    for (const app of apps.slice(n)) if (app.socket) app.close();
    const closed = apps.slice(0, n).filter((app) => !app.online);
    return pool(closed, 20, async (app) => {
      const started = performance.now();
      const ok = await app.open();
      return { ok, ms: performance.now() - started };
    });
  };
  const setChats = async (n, chatOf) => {
    const watching = [];
    for (const app of apps.slice(0, n)) {
      app.chat = chatOf(app);
      app.react = true;
      if (app.chat) watching.push(app);
    }
    await pool(watching, 20, (app) => app.loadChat());
    return watching.length;
  };
  /** No more reactions, and wait (up to 2 minutes) until the apps' last requests are answered. */
  const quiet = async () => {
    for (const app of apps) {
      app.react = false;
      app.chat = null;
      clearTimeout(app.timer);
      app.timer = null;
      app.pending.clear();
    }
    const until = performance.now() + 120_000;
    while (inFlight > 0 && performance.now() < until) await sleep(250);
    await sleep(2000);
  };
  const isWatcher = (app) => app.index % Math.max(1, Math.round(1 / Number(opts.watch))) === 0;

  /** Sends one message after another at `rate` a second (senders take turns), for `seconds`. */
  const sendLoop = async (turns, rate, sent) => {
    const started = performance.now();
    const inflight = [];
    for (let k = 0; performance.now() - started < seconds * 1000; k++) {
      const wait = started + (k * 1000) / rate - performance.now();
      if (wait > 0) await sleep(wait);
      const { app, scope } = turns(k);
      if (!app.online) continue;
      inflight.push(
        (async () => {
          const at = performance.now();
          const message = await http(
            app,
            'POST',
            `/api/messages/${scope.type}/${scope.id}`,
            { body: messageText(), clientNonce: randomUUID() },
            'send',
            true,
          );
          if (message?.id) sent.set(message.id, at);
        })(),
      );
    }
    await Promise.all(inflight);
    return inflight.length;
  };
  /** One message run: delivery times (the live event), and for people with the chat open, when it's on screen. */
  const messageRun = async (label, n, watching, turns, rate, expectedPerMessage) => {
    const sent = new Map();
    const received = [];
    const seen = [];
    tracker = {
      message: (app, event) =>
        event.kind === 'created' &&
        event.authorId !== app.id &&
        received.push([event.messageId, performance.now()]),
      seen: (app, messages) => {
        const now = performance.now();
        for (const message of messages) if (message.authorId !== app.id) seen.push([message.id, now]);
      },
    };
    await sleep(2000);
    requests = new Map();
    drops = 0;
    driverLag.reset();
    await ask('stats', { reset: true });
    const count = await sendLoop(turns, rate, sent);
    await sleep(5000); // the last refreshes
    const server = await ask('stats');
    const latency = (pairs) => pairs.filter(([id]) => sent.has(id)).map(([id, at]) => at - sent.get(id));
    const delivered = latency(received);
    const onScreen = latency(seen);
    const row = {
      run: label,
      online: n,
      watching,
      msgPerS: rate,
      sent: sent.size,
      failedSends: count - sent.size,
      deliveredPct: Math.round((delivered.length / Math.max(1, sent.size * expectedPerMessage)) * 100),
      deliverP50: pct(delivered, 50),
      deliverP95: pct(delivered, 95),
      deliverP99: pct(delivered, 99),
      onScreenP50: pct(onScreen, 50),
      onScreenP95: pct(onScreen, 95),
      serverCpuPct: Math.round((server.cpuMs / server.wallMs) * 100),
      lagP99: Math.round(server.lagP99),
      lagMax: Math.round(server.lagMax),
      rssMaxMB: MB(server.rssMax),
      drops,
      driverLagP99: Math.round(driverLag.percentile(99) / 1e6),
      requests: requestSummary(server.wallMs),
    };
    tracker = {};
    return row;
  };
  const gaveWay = (row) =>
    row.serverCpuPct >= 90 ||
    row.lagP99 >= 500 ||
    (row.deliverP95 ?? 0) >= 2000 ||
    row.deliveredPct < 98 ||
    row.failedSends > 0;

  const phases = {
    async writes() {
      // What storing one message costs, with nobody reading along (6 each: the spam cooldown allows 6 in 5 s).
      const before = await ask('dbBytes');
      await ask('stats', { reset: true });
      requests = new Map();
      let count = 0;
      for (const index of seeded.quietMembers)
        for (let k = 0; k < 6; k++) {
          await http(
            apps[index],
            'POST',
            `/api/messages/channel/${seeded.quietId}`,
            { body: messageText(), clientNonce: randomUUID() },
            'send',
            true,
          );
          count++;
        }
      const server = await ask('stats', { reset: true });
      const after = await ask('dbBytes');
      const send = requests.get('send');
      // Signing in (the password check is meant to be slow); 10, under the sign-in limit.
      requests = new Map();
      for (let k = 0; k < 10; k++)
        await fetch(`${base}/api/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: `load_${k + 2}`, password: seeded.password }),
        }).then((response) => record('login', 0, response.ok ? null : String(response.status)));
      const logins = await ask('stats', { reset: true });
      results.writes = {
        messages: count,
        cpuMsPerMessage: +(server.cpuMs / count).toFixed(2),
        sendP50: pct(send.times, 50),
        sendP95: pct(send.times, 95),
        sendErrors: send.errors,
        dbBytesPerMessage: Math.round((after - before) / count),
        cpuMsPerSignIn: +(logins.cpuMs / 10).toFixed(1),
        signInErrors: requests.get('login').errors,
      };
      console.table([results.writes]);
    },
    async connections() {
      for (const step of list(opts.steps).filter((n) => n <= apps.length)) {
        await ask('stats', { reset: true });
        requests = new Map();
        const opened = await ensureOnline(step);
        const busy = await ask('stats', { reset: true });
        await sleep(5000);
        const memory = await ask('stats', { gc: true, reset: true });
        await sleep(Number(opts.idle) * 1000);
        const idle = await ask('stats');
        const failed = opened.filter((entry) => !entry.ok).length;
        const times = opened.map((entry) => entry.ms);
        const row = {
          online: apps.filter((app) => app.online).length,
          openP50: pct(times, 50),
          openP95: pct(times, 95),
          failed,
          cpuMsPerOpen: opened.length ? +(busy.cpuMs / opened.length).toFixed(1) : null,
          bootstrapP50: pct(requests.get('bootstrap')?.times ?? [], 50),
          rssMB: MB(memory.rss),
          heapMB: MB(memory.heap),
          rssKBPerPerson: Math.round((memory.rss - base0.rss) / step / 1024),
          heapKBPerPerson: Math.round((memory.heap - base0.heap) / step / 1024),
          idleCpuPct: +((idle.cpuMs / idle.wallMs) * 100).toFixed(1),
          idleLagP99: Math.round(idle.lagP99),
          drops,
        };
        rows('connections').push(row);
        console.table([row]);
        if (failed > step * 0.01) break;
      }
    },
    async storm() {
      for (const n of list(opts.storm).filter((count) => count <= apps.length)) {
        await ensureOnline(n);
        await quiet();
        for (const app of apps) app.backAt = null;
        // A restart: the process ends at once (no goodbye to the apps), and is back after --down seconds.
        await killServer();
        await sleep(Number(opts.down) * 1000);
        const { startMs } = await startServer();
        const started = performance.now();
        await ask('stats', { reset: true });
        requests = new Map();
        reconnectErrors = 0;
        const back = apps.slice(0, n);
        const until = started + 120_000;
        while (back.some((app) => !app.backAt) && performance.now() < until) await sleep(250);
        await sleep(1000);
        const server = await ask('stats', { reset: true });
        const times = back.filter((app) => app.backAt).map((app) => app.backAt - started);
        const row = {
          online: n,
          downS: Number(opts.down),
          startMs,
          back: times.length,
          backP50: pct(times, 50),
          backP95: pct(times, 95),
          allBackMs: times.length === n ? pct(times, 100) : null,
          retriedConnects: reconnectErrors,
          serverCpuS: +(server.cpuMs / 1000).toFixed(1),
          rssMaxMB: MB(server.rssMax),
          heapMaxMB: MB(server.heapMax),
          lagMax: Math.round(server.lagMax),
          requests: requestSummary(server.wallMs),
        };
        rows('storm').push(row);
        console.table([{ ...row, requests: undefined }]);
        console.log(JSON.stringify(row.requests));
      }
    },
    async bootstrap() {
      // What one answer costs the server, one after another (the apps fetch these again after each new message).
      const cost = async (path) => {
        await ask('stats', { reset: true });
        requests = new Map();
        for (let k = 0; k < 50; k++) await http(apps[k % 10], 'GET', path, null, 'x', false);
        const server = await ask('stats', { reset: true });
        return { cpuMs: +(server.cpuMs / 50).toFixed(1), p50: pct(requests.get('x').times, 50) };
      };
      const response = await fetch(`${base}/api/bootstrap`, { headers: { cookie: apps[0].cookie } });
      results.bootstrap = {
        accounts: apps.length,
        bootstrapKB: Math.round((await response.arrayBuffer()).byteLength / 1024),
        bootstrap: await cost('/api/bootstrap'),
        notifications: await cost('/api/notifications?summary=1'),
      };
      console.log(JSON.stringify(results.bootstrap));
    },
    async messages() {
      for (const n of list(opts.online).filter((count) => count <= apps.length)) {
        await ensureOnline(n);
        const general = { type: 'channel', id: seeded.generalId };
        const watching = await setChats(n, (app) => (isWatcher(app) ? general : null));
        const rate = Number(opts.rate);
        // Each sender sends one message every two seconds or less (under the spam cooldown).
        const senders = apps
          .slice(0, n)
          .filter((app) => app.index % 7 === 3)
          .slice(0, Math.max(4, Math.ceil(rate * 2)));
        const online = apps.filter((app) => app.online).length;
        const row = await messageRun(
          'channel',
          online,
          watching,
          (k) => ({ app: senders[k % senders.length], scope: general }),
          rate,
          online - 1,
        );
        row.gaveWay = gaveWay(row);
        await quiet();
        rows('messages').push(row);
        console.table([{ ...row, requests: undefined }]);
        console.log(JSON.stringify(row.requests));
        if (row.gaveWay) break;
      }
    },
    async groups() {
      const n = Math.min(Number(opts['group-online']), apps.length);
      await ensureOnline(n);
      const groups = seeded.groups.filter((group) => group.members.every((index) => index < n));
      const groupOf = new Map(groups.flatMap((group) => group.members.map((index) => [index, group])));
      const watching = await setChats(n, (app) =>
        groupOf.has(app.index) && app.index % 2 === 0
          ? { type: 'conversation', id: groupOf.get(app.index).id }
          : null,
      );
      // Every group chat gets a message every 5 s, from a different member each time.
      const rate = groups.length / 5;
      const turns = (k) => {
        const group = groups[k % groups.length];
        const member = group.members[Math.floor(k / groups.length) % group.members.length];
        return { app: apps[member], scope: { type: 'conversation', id: group.id } };
      };
      const row = await messageRun('groups', n, watching, turns, rate, 9);
      row.groups = groups.length;
      row.gaveWay = gaveWay(row);
      await quiet();
      rows('messages').push(row);
      console.table([{ ...row, requests: undefined }]);
      console.log(JSON.stringify(row.requests));
    },
    async calls() {
      const n = Math.min(Number(opts['group-online']), apps.length);
      await quiet();
      await ensureOnline(n);
      for (const app of apps.slice(0, n)) app.react = true;
      // Direct calls: ring, answer, both join, swap the connection offers. Spread over the run, each lasts 10 s.
      const directs = seeded.directs.filter((chat) => chat.b < n);
      const ringing = new Map();
      tracker = { incoming: (app, event) => ringing.get(`${app.id}:${event.conversationId}`)?.(event) };
      const ackOf = (socket, event, payload) =>
        new Promise((done) =>
          socket
            .timeout(15_000)
            .emit(event, payload, (error, reply) => done(error ? { error: 'timeout' } : reply)),
        );
      const once = (socket, event, match, ms = 15_000) =>
        new Promise((done) => {
          const timer = setTimeout(() => {
            socket.off(event, listener);
            done(null);
          }, ms);
          const listener = (payload) => {
            if (!match(payload)) return;
            clearTimeout(timer);
            socket.off(event, listener);
            done(payload);
          };
          socket.on(event, listener);
        });
      const ring = async ({ id, a: first, b: second }) => {
        const [a, b] = [apps[first], apps[second]];
        const scope = { type: 'conversation', id };
        const started = performance.now();
        const fail = (step) => ({ ok: false, step });
        if ((await ackOf(a.socket, 'call:join', scope))?.error) return fail('join');
        const incoming = new Promise((done) => {
          ringing.set(`${b.id}:${id}`, done);
          setTimeout(() => done(null), 15_000);
        });
        if (!(await ackOf(a.socket, 'call:invite', { conversationId: id, video: false }))?.ok)
          return fail('invite');
        const invite = await incoming;
        if (!invite) return fail('ring');
        const rangMs = performance.now() - started;
        if (!(await ackOf(b.socket, 'call:check', { invitationId: invite.invitationId }))?.ok)
          return fail('check');
        if (
          !(await ackOf(b.socket, 'call:resolve', { invitationId: invite.invitationId, decision: 'accept' }))
            ?.ok
        )
          return fail('accept');
        const peer = once(a.socket, 'call:peer-joined', (event) => event.userId === b.id);
        if ((await ackOf(b.socket, 'call:join', scope))?.error) return fail('join2');
        if (!(await peer)) return fail('peer');
        const offer = once(b.socket, 'call:signal', (event) => event.signal?.type === 'offer');
        a.socket.emit('call:signal', { ...scope, target: b.socket.id, signal: { type: 'offer', sdp: SDP } });
        if (!(await offer)) return fail('offer');
        const answer = once(a.socket, 'call:signal', (event) => event.signal?.type === 'answer');
        b.socket.emit('call:signal', { ...scope, target: a.socket.id, signal: { type: 'answer', sdp: SDP } });
        if (!(await answer)) return fail('answer');
        const setupMs = performance.now() - started;
        await sleep(10_000);
        a.socket?.emit('call:leave', scope);
        b.socket?.emit('call:leave', scope);
        return { ok: true, rangMs, setupMs };
      };
      await sleep(2000);
      requests = new Map();
      await ask('stats', { reset: true });
      const calls = await Promise.all(
        directs.map(async (chat, index) => {
          await sleep((index * seconds * 1000) / directs.length);
          return ring(chat);
        }),
      );
      await sleep(3000);
      const callServer = await ask('stats', { reset: true });
      const done = calls.filter((call) => call.ok);
      const failures = calls
        .filter((call) => !call.ok)
        .reduce((count, call) => ({ ...count, [call.step]: (count[call.step] ?? 0) + 1 }), {});
      const callRow = {
        online: n,
        calls: calls.length,
        failures,
        ringP50: pct(
          done.map((call) => call.rangMs),
          50,
        ),
        ringP95: pct(
          done.map((call) => call.rangMs),
          95,
        ),
        setupP50: pct(
          done.map((call) => call.setupMs),
          50,
        ),
        setupP95: pct(
          done.map((call) => call.setupMs),
          95,
        ),
        setupP99: pct(
          done.map((call) => call.setupMs),
          99,
        ),
        serverCpuPct: Math.round((callServer.cpuMs / callServer.wallMs) * 100),
        cpuMsPerCall: +(callServer.cpuMs / Math.max(1, calls.length)).toFixed(1),
        lagP99: Math.round(callServer.lagP99),
        requests: requestSummary(callServer.wallMs),
      };
      rows('calls').push(callRow);
      console.table([{ ...callRow, requests: undefined, failures: JSON.stringify(failures) }]);
      await quiet(); // the calls' own refreshes don't count here
      // Voice channels: four people in each of the 25 channels, joining over 10 s; everyone online sees who's in.
      const joiners = apps
        .slice(0, n)
        .filter((app) => app.index % 10 >= 2)
        .slice(0, 100);
      const joinedAt = new Map();
      const seenBy = new Map();
      const fanout = [];
      tracker = {
        voice: (app, event) => {
          const now = performance.now();
          for (const member of event.members ?? []) {
            const key = `${event.id}:${member.userId}`;
            const at = joinedAt.get(key);
            if (at === undefined || member.userId === app.id) continue;
            const seen = seenBy.get(key) ?? new Set();
            if (seen.has(app.index)) continue;
            seen.add(app.index);
            seenBy.set(key, seen);
            fanout.push(now - at);
          }
        },
      };
      requests = new Map();
      const joinResults = await Promise.all(
        joiners.map(async (app, index) => {
          await sleep((index * 10_000) / joiners.length);
          const channelId = seeded.voiceIds[Math.floor(index / 4) % seeded.voiceIds.length];
          joinedAt.set(`${channelId}:${app.id}`, performance.now());
          const reply = await ackOf(app.socket, 'call:join', { type: 'channel', id: channelId });
          return { app, channelId, ok: !reply?.error };
        }),
      );
      await sleep(3000);
      for (const { app, channelId } of joinResults)
        app.socket?.emit('call:leave', { type: 'channel', id: channelId });
      await sleep(2000);
      const voiceServer = await ask('stats', { reset: true });
      const voiceRow = {
        online: n,
        joins: joiners.length,
        failedJoins: joinResults.filter((result) => !result.ok).length,
        seenPct: Math.round((fanout.length / Math.max(1, joiners.length * (n - 1))) * 100),
        seenP50: pct(fanout, 50),
        seenP95: pct(fanout, 95),
        seenP99: pct(fanout, 99),
        cpuMsPerJoinAndLeave: +(voiceServer.cpuMs / Math.max(1, joiners.length)).toFixed(1),
        lagP99: Math.round(voiceServer.lagP99),
        requests: requestSummary(voiceServer.wallMs),
      };
      tracker = {};
      await quiet();
      rows('voice').push(voiceRow);
      console.table([{ ...voiceRow, requests: undefined }]);
    },
  };

  try {
    for (const name of opts.phases.split(',').filter(Boolean)) {
      if (!phases[name]) throw new Error(`Unknown phase ${name}`);
      console.log(`\n== ${name}`);
      await phases[name]();
    }
  } finally {
    for (const app of apps) app.close();
    const file = join(runDir, `results-${Date.now()}.json`);
    writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
    console.log(`\nSaved ${file}`);
    await stopServer().catch(() => {});
  }
}

if (opts.serve) await serve();
else await drive();
