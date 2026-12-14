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
  window.nexusDesktop = { trustedRemoteInterface: remote, chooseConnection } as unknown as typeof window.nexusDesktop;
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
