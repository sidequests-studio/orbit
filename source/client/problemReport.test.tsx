// @vitest-environment jsdom
// 0.57.6 (Day 2 #1): Report a problem — what goes into the log, and what the report window sends.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { version } from '../package.json';
import { logProblem, problemLog, redact } from './problemLog';
import { openReportProblem, ReportProblemHost } from './problemReport';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('secrets are cut out of the log; ordinary words and routes stay', () => {
  expect(redact('login failed password: hunter2 then token=abc123')).toBe(
    'login failed password: [removed] then token=[removed]',
  );
  expect(redact('{"password":"hunter2"}')).toBe('{"password":"[removed]"}');
  expect(redact(`cookie nexus_session=${'a1'.repeat(32)}`)).toBe('cookie [removed]');
  expect(redact('Could not pin message')).toBe('Could not pin message');
  expect(redact('PATCH /conversations/0f8c2a5e-1b2c-4d3e-8f90-123456789abc/messages: 403')).toBe(
    'PATCH /conversations/[removed]/messages: 403',
  );
});

test('the log keeps error text only (never objects, which could hold messages) and the newest 300 lines', () => {
  logProblem('error', 'Send failed', { body: 'my private message' }, new TypeError('x is undefined'));
  expect(problemLog()).toMatch(/error: Send failed \(object\) TypeError: x is undefined/);
  expect(problemLog()).not.toContain('my private message');
  for (let index = 0; index < 320; index++) logProblem('warn', `line ${index}`);
  const lines = problemLog().split('\n');
  expect(lines.filter((line) => /^\d{4}-/.test(line))).toHaveLength(300);
  expect(lines.at(-1)).toMatch(/warn: line 319$/);
});

test('the report window sends what you wrote, the details and the log; without the desktop app no picture', async () => {
  const sent: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ id: 'x' }), { headers: { 'content-type': 'application/json' } });
    }),
  );
  render(<ReportProblemHost />);
  await act(() => openReportProblem());
  expect(screen.getByText(/No picture/)).toBeTruthy();
  const send = screen.getByRole('button', { name: 'Send report' }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'The chat list stayed empty.' } });
  await act(async () => fireEvent.click(send));
  expect(await screen.findByText(/Your report was sent/)).toBeTruthy();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    text: 'The chat list stayed empty.',
    screenshot: null,
    details: { 'Orbit version': version, App: 'Browser' },
  });
  expect((sent[0] as { log: string }).log).toContain('line 319');
});
