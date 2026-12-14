// @vitest-environment jsdom
// 0.78: Server settings → Word and link filter keeps your unsaved typing when another admin saves.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Server, ServerFilter } from '../shared/types';

// Like the server: it keeps a cleaned copy (here, lower case) and returns it.
const put = vi.fn(async (_path: string, body: ServerFilter) => ({
  ...body,
  words: body.words.map((word) => word.toLowerCase()),
}));
vi.mock('./api', () => ({
  api: vi.fn(),
  post: vi.fn(),
  put: (...args: unknown[]) => put(...(args as [string, ServerFilter])),
  remove: vi.fn(),
}));
import { FilterSettings } from './ServerModeration';

const server = (filter: ServerFilter) => ({ id: 's1', timeouts: {}, filter }) as unknown as Server;
const words = () => screen.getByRole('textbox', { name: 'BLOCKED WORDS' }) as HTMLTextAreaElement;
afterEach(cleanup);

test('follows another admin’s save while untouched, keeps unsaved typing and says so', () => {
  const view = render(
    <FilterSettings
      server={server({ words: ['spam'], blockLinks: false, allowedSites: [] })}
      onChanged={() => {}}
    />,
  );
  expect(words().value).toBe('spam');

  // Untouched: another admin's save shows up.
  view.rerender(
    <FilterSettings
      server={server({ words: ['spam', 'scam'], blockLinks: false, allowedSites: [] })}
      onChanged={() => {}}
    />,
  );
  expect(words().value).toBe('spam\nscam');
  expect(screen.queryByRole('status')).toBeNull();

  // Typing, then another save: the typing stays and a note says Save would replace theirs.
  fireEvent.change(words(), { target: { value: 'spam\nscam\nbadword' } });
  view.rerender(
    <FilterSettings
      server={server({ words: ['other'], blockLinks: false, allowedSites: [] })}
      onChanged={() => {}}
    />,
  );
  expect(words().value).toBe('spam\nscam\nbadword');
  expect(screen.getByRole('status').textContent).toContain('Another admin saved the filter');
  expect((screen.getByRole('button', { name: 'Save filter' }) as HTMLButtonElement).disabled).toBe(false);
});

test('after this admin saves, the boxes follow the saved filter again', async () => {
  const onChanged = vi.fn();
  const view = render(
    <FilterSettings
      server={server({ words: [], blockLinks: false, allowedSites: [] })}
      onChanged={onChanged}
    />,
  );
  fireEvent.change(words(), { target: { value: 'Spam' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save filter' }));
  await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(put).toHaveBeenCalledWith('/servers/s1/filter', {
    words: ['Spam'],
    blockLinks: false,
    allowedSites: [],
  });
  expect(words().value).toBe('spam'); // what the server kept, at once
  view.rerender(
    <FilterSettings
      server={server({ words: ['spam'], blockLinks: false, allowedSites: [] })}
      onChanged={onChanged}
    />,
  );
  expect(words().value).toBe('spam');
  expect(screen.queryByRole('status')).toBeNull();
});

test('a save the server cleans back to the old filter still keeps typing safe from the next admin', async () => {
  const onChanged = vi.fn();
  const saved = server({ words: ['spam'], blockLinks: false, allowedSites: [] });
  const view = render(<FilterSettings server={saved} onChanged={onChanged} />);
  fireEvent.change(words(), { target: { value: 'SPAM' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save filter' }));
  await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(words().value).toBe('spam'); // stored as it already was: the saved filter doesn't change
  fireEvent.change(words(), { target: { value: 'spam\nnew' } });
  view.rerender(
    <FilterSettings
      server={server({ words: ['other'], blockLinks: false, allowedSites: [] })}
      onChanged={onChanged}
    />,
  );
  expect(words().value).toBe('spam\nnew');
  expect(screen.getByRole('status').textContent).toContain('Another admin saved the filter');
});
