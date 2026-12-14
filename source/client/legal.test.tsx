// @vitest-environment jsdom
// 0.82 (legal): which addresses show a document, the documents filled with this server's details, the sign-up
// consent, and the one-time notice for accounts made before the Terms.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { LEGAL_VERSION } from '../shared/legal';

const answers: Record<string, unknown> = {};
const api = vi.fn(async (path: string) => answers[path]);
const post = vi.fn(async (_path: string, _body: unknown) => ({ ok: true }));
vi.mock('./api', async (original) => ({
  ...(await original<object>()),
  api: (path: string) => api(path),
  post: (path: string, body: unknown) => post(path, body),
}));
import { fillLegal, legalDocAt, SignUpConsent, TermsNotice } from './legal';

const wrap = (children: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('only the four document addresses show a document', () => {
  expect(legalDocAt('/terms')).toBe('terms');
  expect(legalDocAt('/privacy/')).toBe('privacy');
  expect(legalDocAt('/licenses')).toBe('licenses');
  expect(legalDocAt('/')).toBeNull();
  expect(legalDocAt('/constructor')).toBeNull();
  expect(legalDocAt('/invite/abc')).toBeNull();
});

test("the documents name who runs the server and how to reach them, and can't be turned into markup", () => {
  expect(fillLegal('{{operator}} at {{contact}}')).toBe(
    'whoever runs this Orbit server at (no contact address yet: ask the person who runs this server)',
  );
  const info = {
    version: LEGAL_VERSION,
    operator: 'Sidequests [Studio](javascript:x)',
    contact: 'legal@example.com',
  };
  expect(fillLegal('{{operator}}: {{contact}}', info)).toBe(
    'Sidequests \\[Studio\\]\\(javascript:x\\): [legal@example\\.com](mailto:legal@example.com)',
  );
  expect(fillLegal('{{contact}}', { ...info, contact: 'https://example.com/legal' })).toBe(
    '<https://example.com/legal>',
  );
});

test('the sign-up consent opens the Terms in place', async () => {
  answers['/auth/legal'] = { version: LEGAL_VERSION, operator: 'Sidequests Studio', contact: null };
  render(wrap(<SignUpConsent />));
  fireEvent.click(screen.getByRole('button', { name: 'Terms of Service' }));
  expect(await screen.findByRole('heading', { name: '1. Who can use Orbit' })).toBeTruthy();
  expect(await screen.findByText(/agreement between you and Sidequests Studio/)).toBeTruthy();
});

test('an account from before the Terms agrees once; Sign out is the other way on', async () => {
  answers['/legal/me'] = { needed: true };
  const signOut = vi.fn();
  render(wrap(<TermsNotice onSignOut={signOut} />));
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  expect(signOut).toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Agree and continue' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Agree and continue' })).toBeNull());
  expect(post).toHaveBeenCalledWith('/legal/accept', { version: LEGAL_VERSION });
});

test('an account that already agreed sees nothing', async () => {
  answers['/legal/me'] = { needed: false };
  render(wrap(<TermsNotice onSignOut={() => {}} />));
  await waitFor(() => expect(api).toHaveBeenCalledWith('/legal/me'));
  expect(screen.queryByRole('button', { name: 'Agree and continue' })).toBeNull();
});
