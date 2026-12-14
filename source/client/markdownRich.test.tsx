import { expect, test } from 'vitest';
import { rehypeHighlight } from './markdownRich';

test('0.80.4: one code highlighter per set of options, not one per message', () => {
  const options = { detect: true, subset: ['javascript'] };
  expect(rehypeHighlight(options)).toBe(rehypeHighlight(options));
  expect(rehypeHighlight({ detect: true })).not.toBe(rehypeHighlight(options));
});
