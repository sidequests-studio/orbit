// @vitest-environment jsdom
// 0.68.1 (bug list): someone who picked "This computer" by mistake was stuck on that sign-in screen (Orbit remembers
// the choice and Settings needs an account). The desktop app's sign-in screen now says which server it is for and
// opens the connection chooser.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(async () => ({ registrationMode: 'open' })),
}));

import { AuthScreen } from './AuthScreen';

afterEach(() => {
  cleanup();
  delete window.nexusDesktop;
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthScreen onSuccess={() => {}} />
    </QueryClientProvider>,
  );
const desktop = (remote: boolean) => {
  const chooseConnection = vi.fn(async () => {});
  window.nexusDesktop = {
    trustedRemoteInterface: remote,
    chooseConnection,
  } as unknown as typeof window.nexusDesktop;
  return chooseConnection;
};

test('on this computer: the sign-in screen offers connecting to a server instead', () => {
  const chooseConnection = desktop(false);
  show();
  expect(screen.getByText('Using the Orbit server on this computer.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Connect to a server instead…' }));
  expect(chooseConnection).toHaveBeenCalledOnce();
});

test('on a server: it names the server and offers changing it', () => {
  const chooseConnection = desktop(true);
  show();
  expect(screen.getByText(window.location.host)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change server…' }));
  expect(chooseConnection).toHaveBeenCalledOnce();
});

test('in a browser (no desktop app) nothing is added', () => {
  show();
  expect(screen.queryByText(/Connect to a server instead|Change server/)).toBeNull();
});

// 1.0.0: the Android and iPhone apps ask which server to join, so their sign-in screen can change it too.
const phone = (agent: string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);

test('in the Android app 1.0.0: Change server… asks the app', () => {
  const postMessage = vi.fn();
  Object.assign(window, { OrbitAndroid: { postMessage, onmessage: null } });
  phone('Mozilla/5.0 (Linux; Android 15) OrbitAndroid/1.0.0');
  try {
    show();
    expect(screen.getByText(window.location.host)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change server…' }));
    expect(postMessage).toHaveBeenCalledWith(JSON.stringify({ type: 'server' }));
  } finally {
    delete (window as { OrbitAndroid?: unknown }).OrbitAndroid;
    vi.restoreAllMocks();
  }
});

test('an Android app older than 1.0.0 (it can only open its own server) gets no button', () => {
  Object.assign(window, { OrbitAndroid: { postMessage: vi.fn(), onmessage: null } });
  phone('Mozilla/5.0 (Linux; Android 15) OrbitAndroid/0.81.1');
  try {
    show();
    expect(screen.queryByText(/Change server/)).toBeNull();
  } finally {
    delete (window as { OrbitAndroid?: unknown }).OrbitAndroid;
    vi.restoreAllMocks();
  }
});

test('in the iPhone app 1.0.0: Change server… asks the app', () => {
  const postMessage = vi.fn(async () => true);
  Object.assign(window, { webkit: { messageHandlers: { orbit: { postMessage } } } });
  phone('Mozilla/5.0 (iPhone) OrbitIOS/1.0.0');
  try {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Change server…' }));
    expect(postMessage).toHaveBeenCalledWith({ type: 'server' });
  } finally {
    delete window.webkit;
    vi.restoreAllMocks();
  }
});
