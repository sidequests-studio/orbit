// @vitest-environment jsdom
import { act } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { plainLines, SafeMarkdown, spoilerSafePreview } from './SafeMarkdown';

describe('SafeMarkdown', () => {
  it('highlights fenced code without interpreting markup inside it', async () => {
    const { container } = render(
      <SafeMarkdown>{'```js\nconst value = "<img src=x onerror=alert(1)>";\n```'}</SafeMarkdown>,
    );
    // 0.70.4: code colouring loads the first time a message needs it.
    await vi.waitFor(
      () => expect(container.querySelector('code.hljs.language-js .hljs-keyword')?.textContent).toBe('const'),
      { timeout: 10_000 },
    );
    expect(container.querySelector('code')?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.querySelector('img')).toBeNull();
    // 0.70.5: the lazy load can pass vitest's 5 s per-test limit when the whole suite runs at once.
  }, 20_000);

  it('reveals inline spoilers within ordinary Markdown without weakening safe links', () => {
    const { container, getAllByRole, getByRole } = render(
      <SafeMarkdown>
        {
          'Visible **bold** ||hidden *detail* [inside](https://example.com)|| then ||second|| [outside](https://example.org) [unsafe](javascript:alert(1))'
        }
      </SafeMarkdown>,
    );
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelectorAll('.inline-spoiler')).toHaveLength(2);
    expect(container.querySelector('details')).toBeNull();
    const hidden = container.querySelector('.inline-spoiler-content');
    expect(hidden?.getAttribute('aria-hidden')).toBe('true');
    expect(hidden?.hasAttribute('inert')).toBe(true);
    expect(hidden?.querySelector('em')?.textContent).toBe('detail');
    expect(getByRole('link', { name: 'outside' }).getAttribute('href')).toBe('https://example.org/');
    expect(hidden?.querySelector('a')?.getAttribute('href')).toBe('https://example.com/');
    expect(container.querySelectorAll('a')).toHaveLength(2);
    const buttons = getAllByRole('button', { name: 'Reveal spoiler' });
    expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
    expect(buttons[0].getAttribute('aria-controls')).toBe(hidden?.id);
    act(() => buttons[0].click());
    expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
    expect(hidden?.getAttribute('aria-hidden')).toBe('false');
    expect(hidden?.hasAttribute('inert')).toBe(false);
    act(() => buttons[0].click());
    expect(hidden?.getAttribute('aria-hidden')).toBe('true');
  });

  it('retains whole-message spoilers and leaves code and unmatched markers literal', () => {
    const whole = render(<SafeMarkdown>{'||hidden **bold**||'}</SafeMarkdown>);
    // 0.50: a short visible pill; the accessible name stays descriptive.
    const toggle = whole.container.querySelector('.message-spoiler .spoiler-toggle');
    expect(toggle?.textContent).toBe('Reveal');
    expect(toggle?.getAttribute('aria-label')).toBe('Reveal spoiler');
    expect(whole.container.querySelector('.inline-spoiler')).toBeNull();

    const mixed = render(<SafeMarkdown>{'`||literal||` and ||real|| plus ||unfinished'}</SafeMarkdown>);
    expect(mixed.container.querySelector('code')?.textContent).toBe('||literal||');
    expect(mixed.container.querySelectorAll('.inline-spoiler')).toHaveLength(1);
    expect(mixed.container.textContent).toContain('||unfinished');
  });

  it('keeps single line breaks as real breaks outside code', () => {
    const { container } = render(<SafeMarkdown>{'first line\nsecond line\n```\na\nb\n```'}</SafeMarkdown>);
    expect(container.querySelector('p')?.querySelectorAll('br')).toHaveLength(1);
    expect(container.querySelector('pre code')?.textContent).toBe('a\nb\n');
  });

  it('redacts whole and inline spoilers from plain-text previews', () => {
    expect(spoilerSafePreview('||private **text**||')).toBe('[spoiler]');
    expect(spoilerSafePreview('See **bold** ||secret|| and [site](https://example.com)')).toBe(
      'See bold [spoiler] and site',
    );
    expect(spoilerSafePreview('Start ||hidden|| finish', 16)).toBe('Start [spoiler]…');
  });

  it('keeps underscores inside names but drops underscore emphasis', () => {
    expect(spoilerSafePreview('Hey @view_a, _really_ __now__')).toBe('Hey @view_a, really now');
  });

  it('renders trusted mention spans as controls without linking code or Markdown links', () => {
    const body = 'Hi @bob in #general, but `@bob` and [@bob](https://example.com) are plain.';
    const first = body.indexOf('@bob');
    const channel = body.indexOf('#general');
    const inCode = body.indexOf('@bob', channel);
    const inLink = body.indexOf('@bob', inCode + 1);
    const onMention = vi.fn();
    const { getByRole, queryAllByRole } = render(
      <SafeMarkdown
        mentions={[
          { kind: 'user', id: 'user-b', start: first, end: first + 4, label: '@bob' },
          { kind: 'channel', id: 'channel-a', start: channel, end: channel + 8, label: '#general' },
          { kind: 'user', id: 'user-b', start: inCode, end: inCode + 4, label: '@bob' },
          { kind: 'user', id: 'user-b', start: inLink, end: inLink + 4, label: '@bob' },
        ]}
        onMention={onMention}
      >
        {body}
      </SafeMarkdown>,
    );
    expect(queryAllByRole('button', { name: '@bob' })).toHaveLength(1);
    expect(queryAllByRole('button', { name: '#general' })).toHaveLength(1);
    act(() => getByRole('button', { name: '@bob' }).click());
    expect(onMention).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'user', id: 'user-b', start: first }),
    );
    expect(getByRole('link', { name: '@bob' }).getAttribute('href')).toBe('https://example.com/');
  });

  it('keeps whole-message spoiler mentions hidden until the spoiler is opened', () => {
    const onMention = vi.fn();
    const { container } = render(
      <SafeMarkdown
        mentions={[{ kind: 'user', id: 'user-b', start: 8, end: 12, label: '@bob' }]}
        onMention={onMention}
      >
        {'||Hello @bob||'}
      </SafeMarkdown>,
    );
    const spoiler = container.querySelector('.message-spoiler');
    expect(spoiler?.getAttribute('data-state')).toBe('hidden');
    act(() => (container.querySelector('.spoiler-toggle') as HTMLButtonElement).click());
    expect(spoiler?.getAttribute('data-state')).toBe('revealed');
    act(() => (container.querySelector('.message-mention') as HTMLButtonElement).click());
    expect(onMention).toHaveBeenCalledWith(expect.objectContaining({ start: 8, end: 12 }));
  });

  // 0.52: plain messages skip the Markdown pipeline; they must come out exactly the same.
  it('renders plain messages exactly as the Markdown pipeline does', () => {
    const plain = [
      'hello',
      'Hi there, how are you?',
      'two\nlines',
      'one\ntwo\nthree',
      "it's 5 o'clock (almost) - see you!",
      'a = b; c / d % e',
      'Ünïcödé ✨ 🎉',
      '123',
    ];
    for (const body of plain) {
      expect(plainLines(body)).not.toBeNull();
      // A mention that matches nothing forces the full pipeline without changing the output.
      const never = [
        { kind: 'user' as const, id: 'x', start: body.length + 5, end: body.length + 6, label: 'x' },
      ];
      const fast = render(<SafeMarkdown>{body}</SafeMarkdown>).container.innerHTML;
      const full = render(<SafeMarkdown mentions={never}>{body}</SafeMarkdown>).container.innerHTML;
      expect(fast).toBe(full);
    }
  });

  // 0.81.1 (security): each picture is a request the viewer's browser makes on their own account — a message full of
  // ![](/api/users?1) used up its rate limit and locked every viewer out of Orbit.
  it('shows pictures only from Orbit’s own picture routes, lazily, and at most ten different ones', () => {
    const file = (n: number) => `/api/attachments/0b9f6c1e-2b7a-4c3e-9f1a-${String(n).padStart(12, '0')}`;
    const refused = render(
      <SafeMarkdown>
        {[
          '![users](/api/users?1)',
          '![boot](/api/bootstrap)',
          `![abs](${window.location.origin}/api/friends)`,
          `![dots](${file(1)}/../../users)`,
          `![query](${file(1)}?again=1)`,
          '![away](https://example.com/pixel.png)',
          '![ref][r]\n\n[r]: /api/notifications',
        ].join(' ')}
      </SafeMarkdown>,
    );
    expect(refused.container.querySelector('img')).toBeNull();
    expect(refused.container.textContent).toContain('users');
    expect(refused.container.textContent).toContain('ref');

    const many = Array.from({ length: 15 }, (_, n) => `![p${n}](${file(n)})`).join(' ');
    const shown = render(<SafeMarkdown>{`${many} ![again](${file(0)}) <:wave:0123456789abcdef>`}</SafeMarkdown>);
    const images = [...shown.container.querySelectorAll('img')];
    expect(images.map((image) => image.getAttribute('src'))).toEqual([
      ...Array.from({ length: 10 }, (_, n) => file(n)),
      file(0),
    ]);
    expect(images.every((image) => image.getAttribute('loading') === 'lazy')).toBe(true);
    expect(shown.container.textContent).toContain('p14');
    expect(shown.container.textContent).toContain(':wave:');
  });

  it('sends anything that could be Markdown through the full pipeline', () => {
    for (const body of [
      '**bold**',
      '- item',
      '1. first',
      '2) second',
      '# heading',
      '> quote',
      'Title\n===',
      'a\n\nb',
      '    code',
      'trailing  ',
      'see https://example.com',
      'www.example.com',
      'mail me@example.com',
      '||spoiler||',
      '++underline++',
      'a & b',
      'a <b>',
      '`code`',
      '~~gone~~',
      'snake_case',
      'a\tb',
      'line\n',
      '',
    ])
      expect(plainLines(body)).toBeNull();
  });
});
