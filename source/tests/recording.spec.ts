import { test, expect, chromium, _electron as electron, type Page } from '@playwright/test';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTestTempDirectory } from './safeCleanup';
import { handleFirstScreens, showChats } from './firstScreens';

async function ports() {
  const values = new Set<number>();
  while (values.size < 3) {
    const socket = createServer();
    await new Promise<void>((resolve) => socket.listen(0, '127.0.0.1', resolve));
    const address = socket.address();
    if (!address || typeof address === 'string') throw new Error('Could not allocate media port');
    values.add(address.port);
    await new Promise<void>((resolve) => socket.close(() => resolve()));
  }
  return [...values];
}
async function inspectRecording(page: Page, file: string) {
  const bytes = readFileSync(file);
  expect(bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
  expect(bytes.length).toBeGreaterThan(1000);
  return page.evaluate(async (encoded) => {
    const video = document.createElement('video');
    video.playsInline = true;
    document.body.append(video);
    const url = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))], {
        type: 'video/webm',
      }),
    );
    const context = new AudioContext();
    const source = context.createMediaElementSource(video);
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    const gain = context.createGain();
    gain.gain.value = 0;
    source.connect(analyser);
    analyser.connect(gain);
    gain.connect(context.destination);
    try {
      const metadata = new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('Saved WebM could not decode'));
      });
      video.src = url;
      await metadata;
      await context.resume();
      await video.play();
      let maximumRms = 0;
      const samples = new Float32Array(analyser.fftSize);
      for (let index = 0; index < 15; index++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        analyser.getFloatTimeDomainData(samples);
        maximumRms = Math.max(
          maximumRms,
          Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length),
        );
      }
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const drawing = canvas.getContext('2d')!;
      drawing.drawImage(video, 0, 0);
      return {
        width: video.videoWidth,
        height: video.videoHeight,
        played: video.currentTime,
        rms: maximumRms,
        pixels: [...drawing.getImageData(100, 100, 1, 1).data],
      };
    } finally {
      video.pause();
      video.remove();
      URL.revokeObjectURL(url);
      await context.close();
    }
  }, bytes.toString('base64'));
}

test('a real desktop recorder saves playable SFU call media, respects mute/deafen, and finishes when quitting from the tray', async () => {
  test.setTimeout(90000);
  const directory = mkdtempSync(join(tmpdir(), 'nexus-recording-ui-'));
  const [signalPort, tcpPort, udpPort] = await ports();
  const firstFile = join(directory, 'audible-call.webm');
  const screenFile = join(directory, 'screen-call.webm');
  const secondFile = join(directory, 'muted-call.webm');
  const browserFile = join(directory, 'browser-call.webm');
  let browserClosed = false;
  const app = await electron.launch({
    ...(process.env.NEXUS_TEST_PACKAGED_RECORDING === '1'
      ? {
          executablePath: resolve('release/win-unpacked/Orbit.exe'),
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        }
      : { args: ['.', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }),
    env: {
      ...process.env,
      NEXUS_DESKTOP_CONNECTION: 'local',
      NEXUS_SPAM_COOLDOWN: 'off',
      NEXUS_PORT: '0',
      NEXUS_DATA_DIR: join(directory, 'host'),
      NEXUS_PROFILE_DIR: join(directory, 'profile'),
      NEXUS_LIVEKIT_PORT: String(signalPort),
      NEXUS_LIVEKIT_TCP_PORT: String(tcpPort),
      NEXUS_LIVEKIT_UDP_PORT: String(udpPort),
      NEXUS_LOG_LEVEL: 'error',
    },
  });
  const browser = await chromium.launch({
    channel: process.env.NEXUS_TEST_BROWSER ?? 'chrome',
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  let closed = false;
  try {
    const page = await app.firstWindow();
    await handleFirstScreens(page);
    await page.getByRole('button', { name: 'New here? Create an account' }).click();
    await page.getByPlaceholder('Your username').fill('recordalice');
    await page.getByPlaceholder('How others see you').fill('Recording Alice');
    await page.getByPlaceholder('At least 10 characters').fill('recording-password');
    await page.getByRole('combobox', { name: 'Day' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Month' }).selectOption('2');
    await page.getByRole('combobox', { name: 'Year' }).selectOption('1991');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.locator('[aria-label="Connected to host"]')).toBeAttached();
    const origin = new URL(page.url()).origin;
    expect(
      await page.evaluate(async () => (await (await fetch('/api/bootstrap')).json()).calling.sfuAvailable),
    ).toBe(true);
    const peer = await browser.newContext({
      baseURL: origin,
      permissions: ['camera', 'microphone', 'local-network-access'],
    });
    const registration = await peer.request.post('/api/auth/register', {
      data: { username: 'recordbob', displayName: 'Recording Bob', password: 'recording-password' },
    });
    expect(registration.ok()).toBe(true);
    const bobId = (await registration.json()).user.id as string;
    // Friends first: on the PC app's own server you message friends and people you share a server with.
    expect(
      (await peer.request.post('/api/friends/requests', { data: { username: 'recordalice' } })).ok(),
    ).toBe(true);
    expect(
      await page.evaluate(
        async (id) => (await fetch(`/api/friends/${id}/accept`, { method: 'POST' })).ok,
        bobId,
      ),
    ).toBe(true);
    const conversation = await page.evaluate(
      async (id) =>
        await (
          await fetch('/api/conversations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userIds: [id] }),
          })
        ).json(),
      bobId,
    );
    const pageBob = await peer.newPage();
    await handleFirstScreens(pageBob);
    await pageBob.goto('/');
    await expect(pageBob.locator('[aria-label="Connected to host"]')).toBeAttached();
    await showChats(page);
    await page.locator('.dm-row').filter({ hasText: 'Recording Bob' }).click();
    await page.getByRole('button', { name: 'Start video call' }).click();
    await pageBob
      .getByRole('alert')
      .filter({ hasText: 'is calling' })
      .getByRole('button', { name: 'Join' })
      .click();
    await expect(page.getByText('2 participant(s)')).toBeVisible({ timeout: 15000 });
    await expect(pageBob.getByText('2 participant(s)')).toBeVisible({ timeout: 15000 });
    await app.evaluate(
      ({ dialog }, files) => {
        const state = globalThis as typeof globalThis & { nexusSaveAsks: number };
        state.nexusSaveAsks = 0;
        dialog.showSaveDialog = async () =>
          state.nexusSaveAsks++ === 0
            ? { canceled: true, filePath: '' }
            : { canceled: false, filePath: files[state.nexusSaveAsks - 2] };
      },
      [firstFile, screenFile, secondFile],
    );
    // 0.62: a recording starts from the call's More options, once everyone else in the call allows it; then the
    // desktop app asks where to save it (a browser asks first, straight after the click).
    const askToRecord = async (asker: Page, other: Page) => {
      await asker.locator('.call-view').getByRole('button', { name: 'More options' }).click();
      await asker.getByRole('menuitem', { name: 'Ask everyone to record' }).click();
      await expect(other.getByText('wants to record this call')).toBeVisible({ timeout: 15_000 });
      await other.getByRole('button', { name: 'Allow recording' }).click();
    };
    const recording = page.getByRole('region', { name: 'Call recording' });
    await askToRecord(page, pageBob);
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as typeof globalThis & { nexusSaveAsks: number }).nexusSaveAsks),
      )
      .toBe(1);
    await expect(recording.getByRole('button', { name: /Stop recording/ })).toHaveCount(0);
    expect(
      await (await peer.request.get(`/api/call-recordings/conversation/${conversation.id}`)).json(),
    ).toHaveLength(0);
    await askToRecord(page, pageBob);
    await expect(recording.getByRole('button', { name: /Stop recording/ })).toBeVisible();
    await expect(
      pageBob.getByText('Recording Alice is recording this call.', { exact: false }),
    ).toBeVisible();
    await pageBob.exposeFunction('nexusWriteTestPart', (data: string) =>
      writeFileSync(browserFile, Buffer.from(data, 'base64'), { flag: 'a' }),
    );
    await pageBob.exposeFunction('nexusCloseTestFile', () => {
      browserClosed = true;
    });
    await pageBob.evaluate(() => {
      const bridge = window as typeof window & {
        nexusWriteTestPart: (data: string) => Promise<void>;
        nexusCloseTestFile: () => Promise<void>;
      };
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async () => ({
          name: 'browser-call.webm',
          createWritable: async () => ({
            write: async (chunk: Blob | Uint8Array) => {
              const bytes = chunk instanceof Blob ? new Uint8Array(await chunk.arrayBuffer()) : chunk;
              await bridge.nexusWriteTestPart(
                btoa(Array.from(bytes, (value) => String.fromCharCode(value)).join('')),
              );
            },
            close: () => bridge.nexusCloseTestFile(),
            abort: async () => {},
          }),
        }),
      });
    });
    const bobRecording = pageBob.getByRole('region', { name: 'Call recording' });
    await askToRecord(pageBob, page);
    await expect(
      recording.getByText('Recording Bob is recording this call.', { exact: false }),
    ).toBeVisible();
    await expect(bobRecording.getByRole('button', { name: /Stop recording · 0:02/ })).toBeVisible({
      timeout: 7000,
    });
    await bobRecording.getByRole('button', { name: /Stop recording/ }).click();
    await expect(pageBob.getByText('Saved recording: browser-call.webm', { exact: false })).toBeVisible();
    expect(browserClosed).toBe(true);
    expect(readFileSync(browserFile).subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    await expect
      .poll(async () =>
        Number(
          (await recording.getByRole('button', { name: /Stop recording/ }).textContent())?.match(
            /0:(\d+)/,
          )?.[1] ?? 0,
        ),
      )
      .toBeGreaterThanOrEqual(3);
    await recording.getByRole('button', { name: /Stop recording/ }).click();
    await expect(page.getByText('Saved recording: audible-call.webm', { exact: false })).toBeVisible();
    await expect(pageBob.getByText('Recording Alice is recording this call.', { exact: false })).toHaveCount(
      0,
    );
    const player = await browser.newPage();
    await handleFirstScreens(player);
    const audible = await inspectRecording(player, firstFile);
    expect([audible.width, audible.height]).toEqual([1280, 720]);
    expect(audible.played).toBeGreaterThan(0.25);
    expect(audible.rms).toBeGreaterThan(0.0001);
    await page.locator('.call-controls').getByRole('button', { name: 'Mute', exact: true }).click();
    await page.locator('.call-controls').getByRole('button', { name: 'Deafen', exact: true }).click();
    await page.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 1280;
        canvas.height = 720;
        const drawing = canvas.getContext('2d')!;
        drawing.fillStyle = '#20d080';
        drawing.fillRect(0, 0, 1280, 720);
        const stream = canvas.captureStream(15);
        const audio = new AudioContext();
        await audio.resume();
        const tone = audio.createOscillator();
        tone.frequency.value = 440;
        const gain = audio.createGain();
        gain.gain.value = 0.1;
        const target = audio.createMediaStreamDestination();
        tone.connect(gain);
        gain.connect(target);
        tone.start();
        for (const track of target.stream.getAudioTracks()) stream.addTrack(track);
        return stream;
      };
    });
    await page.locator('.call-controls').getByRole('button', { name: 'Share screen', exact: true }).click();
    // The desktop app's own picker: a screen, then Go live (the stream itself is the green test canvas above).
    const picker = page.getByRole('dialog', { name: 'Share your screen' });
    await picker.getByRole('radiogroup', { name: 'Screens' }).getByRole('radio').first().click();
    await picker.getByRole('button', { name: 'Go live' }).click();
    await expect(
      page.locator('.call-controls').getByRole('button', { name: 'Stop sharing', exact: true }),
    ).toBeVisible();
    await askToRecord(page, pageBob);
    await expect(recording.getByRole('button', { name: /Stop recording · 0:02/ })).toBeVisible({
      timeout: 7000,
    });
    await page.locator('.call-controls').getByRole('button', { name: 'Stop sharing', exact: true }).click();
    await expect(
      page.locator('.call-controls').getByRole('button', { name: 'Share screen', exact: true }),
    ).toBeVisible();
    await expect(recording.getByRole('button', { name: /Stop recording · 0:03/ })).toBeVisible({
      timeout: 7000,
    });
    await recording.getByRole('button', { name: /Stop recording/ }).click();
    await expect(page.getByText('Saved recording: screen-call.webm', { exact: false })).toBeVisible();
    const screen = await inspectRecording(player, screenFile);
    expect(screen.rms).toBeGreaterThan(0.001);
    // Compare the lossy encoded frame, not exact source RGB bytes.
    expect(Math.abs(screen.pixels[0] - 32)).toBeLessThan(25);
    expect(Math.abs(screen.pixels[1] - 208)).toBeLessThan(25);
    expect(Math.abs(screen.pixels[2] - 128)).toBeLessThan(25);
    const browserRecording = await inspectRecording(player, browserFile);
    expect([browserRecording.width, browserRecording.height]).toEqual([1280, 720]);
    await askToRecord(page, pageBob);
    await expect(recording.getByRole('button', { name: /Stop recording · 0:02/ })).toBeVisible({
      timeout: 7000,
    });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(
      false,
    );
    await app.close();
    closed = true;
    expect(existsSync(secondFile)).toBe(true);
    const silent = await inspectRecording(player, secondFile);
    expect([silent.width, silent.height]).toEqual([1280, 720]);
    expect(silent.played).toBeGreaterThan(0.25);
    expect(silent.rms).toBeLessThan(0.0001);
    expect(readdirSync(directory).some((name) => name.endsWith('partial.webm'))).toBe(false);
  } finally {
    if (!closed) await app.close();
    await browser.close();
    removeTestTempDirectory(directory);
  }
});
