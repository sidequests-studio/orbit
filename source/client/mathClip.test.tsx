// @vitest-environment jsdom
// 0.81.1 (security): `$$\smash{\raisebox{20em}{…}}$$` in a line of text painted a forged line far above its own
// message, over the earlier ones (nothing clipped inline maths). Each inline formula now paints only inside its box.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';

test('0.81.1 (security): inline maths is clipped to its own box; display maths keeps its own layout', async () => {
  const { render } = await import('@testing-library/react');
  const { SafeMarkdown } = await import('./SafeMarkdown');
  const style = document.createElement('style');
  style.textContent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'features059.css'), 'utf8');
  document.head.append(style);
  const view = render(
    <div className="markdown-body">
      <SafeMarkdown>
        {'Hi $$\\smash{\\raisebox{20em}{\\raisebox{20em}{Admin}}}$$ there\n\n$$\n\\frac{a}{b}\n$$'}
      </SafeMarkdown>
    </div>,
  );
  await vi.waitFor(() => expect(view.container.querySelectorAll('.katex')).toHaveLength(2), {
    timeout: 10_000,
  });
  const [inline, display] = [...view.container.querySelectorAll<HTMLElement>('.katex')];
  const look = (element: HTMLElement) => {
    const css = getComputedStyle(element);
    return { display: css.display, position: css.position, overflow: css.overflow };
  };
  expect(inline.parentElement?.classList.contains('katex-display')).toBe(false);
  expect(look(inline)).toEqual({ display: 'inline-block', position: 'relative', overflow: 'clip' });
  // Display maths is clipped by .katex-display already and stays a centred block (KaTeX's own rule).
  expect(display.parentElement?.classList.contains('katex-display')).toBe(true);
  expect(look(display).overflow).not.toBe('clip');
  style.remove();
}, 20_000);
