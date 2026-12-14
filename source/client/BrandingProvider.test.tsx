// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { BrandingProvider, brandControlStyle, useBranding } from './BrandingProvider';
import { DEFAULT_BRANDING } from '../shared/branding';

const mock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', () => ({ api: mock.api }));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

function BrandExample() {
  const brand = useBranding();
  return (
    <>
      <h1>{brand.name}</h1>
      <div data-testid="mark" style={brandControlStyle(brand)}>
        {brand.mark}
      </div>
      <p>{brand.tagline}</p>
    </>
  );
}
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <BrandingProvider>
        <BrandExample />
      </BrandingProvider>
    </QueryClientProvider>,
  );
}
test('host branding is displayed as text with readable mark colors and an offline cache', async () => {
  const brand = { ...DEFAULT_BRANDING, name: 'Gather <friends>', mark: 'GG', accent: '#FFFFFF' };
  mock.api.mockResolvedValueOnce(brand);
  const first = mount();
  await screen.findByRole('heading', { name: brand.name });
  expect(screen.getByTestId('mark').style.getPropertyValue('--accent-on')).toBe('#000000');
  await waitFor(() => expect(document.title).toBe(brand.name));
  expect(JSON.parse(localStorage.getItem('nexus-branding:v1')!)).toEqual(brand);
  expect(document.querySelector('friends')).toBeNull();
  first.unmount();
  mock.api.mockRejectedValueOnce(new Error('offline'));
  mount();
  await screen.findByRole('heading', { name: brand.name });
  await waitFor(() => expect(document.title).toBe(brand.name));
});

test('invalid host styles retain the previous valid branding', async () => {
  const previous = { ...DEFAULT_BRANDING, name: 'Saved brand' };
  localStorage.setItem('nexus-branding:v1', JSON.stringify(previous));
  mock.api.mockResolvedValueOnce({ ...previous, name: 'Unsafe', accent: 'url(https://invalid.example)' });
  mount();
  await waitFor(() => expect(mock.api).toHaveBeenCalled());
  expect(screen.getByRole('heading', { name: 'Saved brand' })).toBeTruthy();
  expect(screen.getByTestId('mark').style.getPropertyValue('--accent')).not.toContain('url');
});
