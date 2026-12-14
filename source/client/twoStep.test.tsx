// @vitest-environment jsdom
// 0.81 (release): two-step sign-in — turning it on in Settings, and the sign-in screen's code step.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const host = vi.hoisted(() => ({ on: false }));
const backupCodes = Array.from({ length: 10 }, (_, index) => `abcd${index}-efgh${index}`);
const calls = vi.hoisted(() => ({
  api: vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/account/two-step') return { on: host.on, backupCodesLeft: host.on ? 10 : 0 };
    return { registrationMode: 'open' };
  }),
  post: vi.fn(async (_path: string, _body?: unknown, _headers?: unknown): Promise<unknown> => ({})),
}));
vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), ...calls }));

import { ApiError } from './api';
import { AuthScreen } from './AuthScreen';
import { TwoStepSettings } from './TwoStep';

const wrap = (node: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  host.on = false;
});

test('turning it on: password, then the key and link, then a 6-digit code, then the backup codes', async () => {
  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  const uri = `otpauth://totp/Orbit:amy?secret=${secret}&issuer=Orbit`;
  calls.post.mockImplementation(async (path: string) => {
    if (path === '/account/two-step/setup') return { secret, uri };
    host.on = true;
    return { backupCodes };
  });
  const writeText = vi.fn(async () => {});
  Object.assign(navigator, { clipboard: { writeText } });
  wrap(<TwoStepSettings userId="me" username="amy" />);

  expect(await screen.findByText('Two-step sign-in is off.')).toBeTruthy();
  expect(button('Turn on two-step sign-in').disabled).toBe(true);
  type('YOUR PASSWORD', 'amy-password');
  fireEvent.click(button('Turn on two-step sign-in'));
  expect(await screen.findByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeTruthy();
  expect(screen.getByRole('img', { name: 'QR code for your authenticator app' })).toBeTruthy();
  expect(calls.post).toHaveBeenCalledWith(
    '/account/two-step/setup',
    { password: 'amy-password' },
    { 'X-Nexus-Account': 'me' },
  );
  fireEvent.click(button('Copy key'));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(secret));
  fireEvent.click(button('Copy link'));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(uri));

  type('CODE FROM THE APP', '12345');
  expect(button('Turn on').disabled).toBe(true);
  type('CODE FROM THE APP', '123456');
  fireEvent.click(button('Turn on'));
  expect(await screen.findByText('abcd0-efgh0')).toBeTruthy();
  expect(calls.post).toHaveBeenCalledWith(
    '/account/two-step/enable',
    { code: '123456' },
    { 'X-Nexus-Account': 'me' },
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(10);
  fireEvent.click(button('Copy codes'));
  await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(backupCodes.join('\n')));
  expect(await screen.findByText(/Two-step sign-in is on\. 10 backup codes left\./)).toBeTruthy();
  expect(button('Turn off two-step sign-in').disabled).toBe(true);
});

test('signing in asks for the code after the password; a wrong code stays, a timed-out sign-in goes back', async () => {
  const onSuccess = vi.fn();
  let codeReplies = 0;
  calls.post.mockImplementation(async (path: string) => {
    if (path === '/auth/login') return { twoStepToken: 'pending-token' };
    codeReplies += 1;
    if (codeReplies === 1) throw new ApiError(401, 'That code isn’t right.');
    if (codeReplies === 2) return { user: { id: 'amy-id' } };
    throw new ApiError(410, 'That sign-in timed out. Enter your password again.');
  });
  wrap(<AuthScreen onSuccess={onSuccess} />);

  type('USERNAME', 'amy');
  type('PASSWORD', 'amy-password');
  fireEvent.click(button('Sign in'));
  expect(await screen.findByLabelText('TWO-STEP CODE')).toBeTruthy();
  expect(calls.post).toHaveBeenCalledWith(
    '/auth/login',
    { username: 'amy', password: 'amy-password', twoStep: true },
    // 0.81.1 (security): the device id goes with the sign-in, so a device that signed in before isn't locked out.
    { 'X-Orbit-Device': expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/) },
  );
  expect(onSuccess).not.toHaveBeenCalled();
  expect(screen.queryByText('New here? Create an account')).toBeNull();

  type('TWO-STEP CODE', '000000');
  fireEvent.click(button('Sign in'));
  expect(await screen.findByText('That code isn’t right.')).toBeTruthy();
  type('TWO-STEP CODE', '123456');
  fireEvent.click(button('Sign in'));
  await waitFor(() => expect(onSuccess).toHaveBeenCalledWith('amy-id'));
  expect(calls.post).toHaveBeenLastCalledWith('/auth/two-step', { token: 'pending-token', code: '123456' });
  cleanup();

  // A sign-in that ended (too slow, too many wrong codes) goes back to the password, saying why.
  wrap(<AuthScreen onSuccess={onSuccess} />);
  type('USERNAME', 'amy');
  type('PASSWORD', 'amy-password');
  fireEvent.click(button('Sign in'));
  fireEvent.change(await screen.findByLabelText('TWO-STEP CODE'), { target: { value: '654321' } });
  fireEvent.click(button('Sign in'));
  expect(await screen.findByText('That sign-in timed out. Enter your password again.')).toBeTruthy();
  expect(screen.getByLabelText('PASSWORD')).toBeTruthy();
  expect(screen.queryByLabelText('TWO-STEP CODE')).toBeNull();
});
