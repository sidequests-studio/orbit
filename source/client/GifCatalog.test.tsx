// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GifAttribution, GifCatalog } from './GifCatalog';
import type { GifProvenance } from '../shared/gifCatalog';

const provenance: GifProvenance = {
  provider: 'wikimedia-commons',
  pageId: 123,
  sourceUrl: 'https://commons.wikimedia.org/wiki/File:Cat.gif',
  originalUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Cat.gif',
  title: 'Cat.gif',
  artist: 'Alice',
  credit: 'Own work',
  license: 'CC BY-SA 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
  attributionRequired: true,
};
const id = '11111111-1111-4111-8111-111111111111';
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('keyboard search is explicit, saves an opaque result under the correct account, and preserves attribution', async () => {
  const saved = { id: 'saved', kind: 'gif', name: 'Cat.gif', provenance };
  const fetcher = vi.fn(async (_url: string, init: RequestInit = {}) => ({
    ok: true,
    json: async () =>
      init.method === 'POST'
        ? saved
        : {
            items: [
              {
                id,
                title: 'Cat.gif',
                width: 1,
                height: 1,
                size: 35,
                previewUrl: 'https://evil.test/track',
                provenance,
              },
            ],
          },
  }));
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const notify = vi.fn(),
    onSaved = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <GifCatalog userId="alice" notify={notify} onSaved={onSaved} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Search GIFs'), 'cats');
  expect(fetcher).not.toHaveBeenCalled();
  await user.keyboard('{Enter}');
  await screen.findByRole('button', { name: 'Save GIF' });
  expect(fetcher.mock.calls[0][0]).toBe('/api/gif-catalog/search?q=cats');
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('x-nexus-account')).toBe('alice');
  expect(screen.getByRole('img').getAttribute('src')).toBe(`/api/gif-catalog/previews/${id}`);
  expect(screen.getByRole('link', { name: 'CC BY-SA 4.0' }).getAttribute('href')).toBe(provenance.licenseUrl);
  await user.click(screen.getByRole('button', { name: 'Save GIF' }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
  expect(fetcher.mock.calls[1][0]).toBe(`/api/gif-catalog/import/${id}`);
  expect(fetcher.mock.calls[1][1]?.body).toBe('{}');
  expect(notify).toHaveBeenCalledWith('GIF saved to your library.');
  client.clear();
});

test('unavailable provider explains the failure, and untrusted attribution links are never rendered', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'Wikimedia is temporarily limiting GIF requests. Try again later.' }),
    })),
  );
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <GifCatalog userId="alice" notify={vi.fn()} />
      <GifAttribution provenance={{ ...provenance, licenseUrl: 'javascript:alert(1)' }} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('Search GIFs'), { target: { value: 'cat' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Wikimedia is temporarily limiting');
  expect(screen.queryByRole('link')).toBeNull();
  client.clear();
});
