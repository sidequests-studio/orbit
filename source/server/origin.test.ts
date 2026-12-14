import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect } from 'socket.io-client';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { createNexusServer } from './index';

test('non-loopback hosting requires HTTPS', async () => {
  await expect(createNexusServer({ host: '0.0.0.0' })).rejects.toThrow('Remote binding requires HTTPS');
});

test('local hosting rejects rebinding Host headers for HTTP and Socket.IO', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-local-host-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const address = await server.start();
  try {
    const hostileHost = 'rebinding.example:3497';
    const hostileOrigin = `http://${hostileHost}`;
    const rejected = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: hostileHost, origin: hostileOrigin },
      payload: { username: 'rebound', displayName: 'Rebound', password: 'test-password-123' },
    });
    expect(rejected.statusCode).toBe(403);
    expect(rejected.json()).toEqual({ error: 'Invalid host' });
    const rejectedHealth = await server.app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { host: hostileHost },
    });
    expect(rejectedHealth.statusCode).toBe(403);

    const registration = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: new URL(address).host, origin: address },
      payload: { username: 'localhostuser', displayName: 'Local User', password: 'test-password-123' },
    });
    expect(registration.statusCode).toBe(200);
    const cookie = registration.headers['set-cookie']!.toString().split(';')[0];

    const hostileSocket = connect(address, {
      extraHeaders: { Host: hostileHost, Origin: hostileOrigin, cookie },
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Rebinding socket was not rejected')), 5000);
        hostileSocket.once('connect', () => {
          clearTimeout(timeout);
          reject(new Error('Rebinding socket connected'));
        });
        hostileSocket.once('connect_error', () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    } finally {
      hostileSocket.disconnect();
    }

    const hostilePollingStatus = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${address}/socket.io/?EIO=4&transport=polling`,
        { headers: { Host: hostileHost, cookie } },
        (response) => {
          response.resume();
          response.once('end', () => resolve(response.statusCode ?? 0));
        },
      );
      request.once('error', reject);
      request.end();
    });
    expect(hostilePollingStatus).toBe(403);

    const localSocket = connect(address, {
      extraHeaders: { cookie, Origin: address },
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Local socket did not connect')), 5000);
        localSocket.once('connect', () => {
          clearTimeout(timeout);
          resolve();
        });
        localSocket.once('connect_error', (cause) => {
          clearTimeout(timeout);
          reject(cause);
        });
      });
    } finally {
      localSocket.disconnect();
    }
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 12_000);

test('a different localhost port cannot read through CORS or mutate through HTTP and WebSocket', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-origin-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  const address = await server.start();
  try {
    const registration = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'originuser', displayName: 'Origin User', password: 'test-password-123' },
    });
    expect(registration.statusCode).toBe(200);
    const cookie = registration.headers['set-cookie']!.toString().split(';')[0];
    const foreignOrigin = 'http://127.0.0.1:5173';
    const foreignRead = await server.app.inject({
      method: 'GET',
      url: '/api/bootstrap',
      headers: { cookie, origin: foreignOrigin },
    });
    expect(foreignRead.statusCode).toBe(200);
    expect(foreignRead.headers['access-control-allow-origin']).toBeUndefined();
    const foreignWrite = await server.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { cookie, origin: foreignOrigin },
      payload: { notifications: false },
    });
    expect(foreignWrite.statusCode).toBe(403);
    const sameOriginWrite = await server.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { cookie, origin: address, host: new URL(address).host },
      payload: { notifications: false },
    });
    expect(sameOriginWrite.statusCode).toBe(200);

    const socket = connect(address, {
      extraHeaders: { cookie, Origin: foreignOrigin },
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      const error = await new Promise<Error>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Foreign socket was not rejected')), 5000);
        socket.once('connect', () => {
          clearTimeout(timeout);
          reject(new Error('Foreign socket connected'));
        });
        socket.once('connect_error', (cause) => {
          clearTimeout(timeout);
          resolve(cause);
        });
      });
      expect(error).toBeInstanceOf(Error);
    } finally {
      socket.disconnect();
    }
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('the explicitly enabled Vite proxy can write and connect from its fixed loopback origin', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-dev-origin-'));
  const server = await createNexusServer({ dataDir, port: 0, developmentProxyOrigin: true });
  const address = await server.start();
  try {
    const developmentOrigin = 'http://127.0.0.1:5173';
    const registration = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin: developmentOrigin },
      payload: { username: 'devoriginuser', displayName: 'Dev User', password: 'test-password-123' },
    });
    expect(registration.statusCode).toBe(200);
    const cookie = registration.headers['set-cookie']!.toString().split(';')[0];
    const blocked = await server.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { cookie, origin: 'http://127.0.0.1:5174' },
      payload: { notifications: false },
    });
    expect(blocked.statusCode).toBe(403);

    const socket = connect(address, {
      extraHeaders: { cookie, Origin: developmentOrigin },
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Development socket did not connect')), 5000);
        socket.once('connect', () => {
          clearTimeout(timeout);
          resolve();
        });
        socket.once('connect_error', (cause) => {
          clearTimeout(timeout);
          reject(cause);
        });
      });
    } finally {
      socket.disconnect();
    }
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('a loopback HTTPS proxy can use one public origin with Secure cookies and WebSockets', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-public-origin-'));
  const publicOrigin = 'https://chat.example.com';
  const publicHost = 'chat.example.com';
  const server = await createNexusServer({ dataDir, port: 0, publicOrigin, registrationMode: 'open' });
  const address = await server.start();
  try {
    const unauthenticatedPoll = await fetch(`${address}/socket.io/?EIO=4&transport=polling`, {
      headers: { host: publicHost },
    });
    expect(unauthenticatedPoll.status).toBe(403);
    const registration = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: publicHost, origin: publicOrigin },
      payload: { username: 'publicuser', displayName: 'Public User', password: 'test-password-123' },
    });

    expect(registration.statusCode).toBe(200);
    expect(registration.headers['set-cookie']).toContain('; Secure');
    const cookie = registration.headers['set-cookie']!.toString().split(';')[0];
    const allowed = await server.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { host: publicHost, origin: publicOrigin, cookie },
      payload: { notifications: false },
    });
    expect(allowed.statusCode).toBe(200);

    const wrongOrigin = await server.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { host: publicHost, origin: 'https://evil.example.com', cookie },
      payload: { notifications: true },
    });
    expect(wrongOrigin.statusCode).toBe(403);
    const noOrigin = await server.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { host: publicHost, cookie },
      payload: { notifications: true },
    });
    expect(noOrigin.statusCode).toBe(403);
    const wrongHost = await server.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      headers: { host: 'evil.example.com', origin: publicOrigin, cookie },
      payload: { notifications: true },
    });
    expect(wrongHost.statusCode).toBe(403);
    const wrongPeer = await server.app.inject({
      method: 'GET',
      url: '/api/bootstrap',
      headers: { host: publicHost, cookie, 'x-forwarded-for': '127.0.0.1' },
      remoteAddress: '203.0.113.9',
    });
    expect(wrongPeer.statusCode).toBe(403);

    const localRegistration = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { host: new URL(address).host, origin: address },
      payload: { username: 'localuser', displayName: 'Local User', password: 'test-password-123' },
    });
    expect(localRegistration.statusCode).toBe(200);
    expect(localRegistration.headers['set-cookie']).not.toContain('; Secure');

    const socket = connect(address, {
      extraHeaders: { Host: publicHost, Origin: publicOrigin, cookie },
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Public proxy socket did not connect')), 5000);
        socket.once('connect', () => {
          clearTimeout(timeout);
          resolve();
        });
        socket.once('connect_error', (cause) => {
          clearTimeout(timeout);
          reject(cause);
        });
      });
    } finally {
      socket.disconnect();
    }

    // Same-origin polling GETs may omit Origin; browser cross-origin polling sends one.
    const pollingSocket = connect(address, {
      extraHeaders: { Host: publicHost, cookie },
      transports: ['polling'],
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Public polling socket did not connect')), 5000);
        pollingSocket.once('connect', () => {
          clearTimeout(timeout);
          resolve();
        });
        pollingSocket.once('connect_error', (cause) => {
          clearTimeout(timeout);
          reject(cause);
        });
      });
    } finally {
      pollingSocket.disconnect();
    }

    const wrongSocket = connect(address, {
      extraHeaders: { Host: publicHost, Origin: 'https://evil.example.com', cookie },
      transports: ['websocket'],
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Wrong-origin socket was not rejected')), 5000);
        wrongSocket.once('connect', () => {
          clearTimeout(timeout);
          reject(new Error('Wrong-origin socket connected'));
        });
        wrongSocket.once('connect_error', () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    } finally {
      wrongSocket.disconnect();
    }
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
}, 12_000);

test('one public client cannot consume another client’s login allowance behind the proxy', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-public-limit-'));
  const publicOrigin = 'https://chat.example.com';
  const server = await createNexusServer({ dataDir, port: 0, publicOrigin });
  try {
    // A different name each try: this checks the per-address limit, not the per-account one (0.81.1).
    const login = (clientIp: string, forwardedFor: string, username = `nobody-${forwardedFor}`) =>
      server.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: {
          host: 'chat.example.com',
          origin: publicOrigin,
          'x-nexus-client-ip': clientIp,
          'x-forwarded-for': forwardedFor,
        },
        payload: { username, password: 'wrong' },
      });
    for (let attempt = 0; attempt < 12; attempt++) {
      expect((await login('198.51.100.2', `203.0.113.${attempt + 1}`)).statusCode).toBe(401);
    }
    expect((await login('198.51.100.2', '203.0.113.250')).statusCode).toBe(429);
    expect((await login('198.51.100.3', '198.51.100.2')).statusCode).toBe(401);
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
