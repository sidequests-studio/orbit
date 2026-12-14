// @vitest-environment jsdom
import { useEffect } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import App from './App';
import { useUI } from './store';
import { api } from './api';

const state = vi.hoisted(() => ({ user: 'user-a', disposed: vi.fn(), cache: vi.fn(), bind: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  api: vi.fn(async () => ({ me: { id: state.user } })),
}));
vi.mock('./offline', () => ({
  getLocalSignOutStatus: () => null,
  cacheBootstrap: state.cache,
  bindMediaUser: state.bind,
  cachedBootstrap: vi.fn(async () => null),
  beginLocalSignOut: vi.fn(),
  clearLocalSignOut: vi.fn(),
  clearLocalData: vi.fn(),
  finishLocalSignOut: vi.fn(),
}));
vi.mock('./BrandingProvider', () => ({
  useBranding: () => ({ name: 'Orbit', mark: 'N', tagline: '', accent: '#8B7CF6' }),
  brandControlStyle: () => ({}),
}));
vi.mock('./Workspace', () => ({
  default: function Workspace({ data }: { data: { me: { id: string } } }) {
    useEffect(() => () => state.disposed(data.me.id), [data.me.id]);
    return <p>Workspace {data.me.id}</p>;
  },
}));

const clients: QueryClient[] = [];
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <App />
    </QueryClientProvider>,
  );
  return client;
}
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  localStorage.clear();
  useUI.getState().resetSession();
  state.user = 'user-a';
  vi.clearAllMocks();
});

test('a changed account drops private queries and navigation before mounting its workspace', async () => {
  const client = setup();
  await screen.findByText('Workspace user-a');
  client.setQueryData(['messages', 'private-channel'], { body: 'Previous account private data' });
  client.setQueryData(['branding'], { name: 'Public brand' });
  useUI.getState().select({ type: 'channel', id: 'private-channel' });
  state.user = 'user-b';
  await act(async () => client.invalidateQueries({ queryKey: ['bootstrap'] }));
  await screen.findByText('Workspace user-b');
  expect(state.disposed).toHaveBeenCalledWith('user-a');
  expect(client.getQueryData(['messages', 'private-channel'])).toBeUndefined();
  expect(client.getQueryData(['branding'])).toEqual({ name: 'Public brand' });
  expect(useUI.getState().selection).toBeNull();
  expect(localStorage.getItem('nexus-last-account:v1')).toBe('user-b');
});

test('a cancelled bootstrap response cannot overwrite the last account or bind an old media cache', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(api).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const client = setup();
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  await act(async () => {
    await client.cancelQueries({ queryKey: ['bootstrap'] });
    finish({ me: { id: 'old-account' } });
    await Promise.resolve();
  });
  expect(state.cache).not.toHaveBeenCalled();
  expect(state.bind).not.toHaveBeenCalled();
  expect(localStorage.getItem('nexus-last-account:v1')).toBeNull();
});
