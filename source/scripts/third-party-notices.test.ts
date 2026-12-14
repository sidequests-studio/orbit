// 0.82 (legal): the open-source notices list every shipped package once, with its license text.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { expect, test } from 'vitest';
import { dependencyClosure, noticesText, packageDirOf } from './third-party-notices.mjs';

test('a bundled module maps to its package folder, scoped and pnpm ones too', () => {
  const at = (...parts: string[]) => parts.join(sep);
  expect(
    packageDirOf(at('', 'app', 'node_modules', '.pnpm', 'react@19', 'node_modules', 'react', 'index.js')),
  ).toBe(at('', 'app', 'node_modules', '.pnpm', 'react@19', 'node_modules', 'react'));
  expect(packageDirOf('/app/node_modules/@radix-ui/react-dialog/dist/index.mjs?commonjs-proxy')).toBe(
    at('', 'app', 'node_modules', '@radix-ui', 'react-dialog'),
  );
  expect(packageDirOf('/app/client/main.tsx')).toBeNull();
  expect(packageDirOf('\0vite/preload-helper')).toBeNull();
});

test('the runtime dependencies are followed, and each package is listed once with its license', () => {
  const root = mkdtempSync(join(tmpdir(), 'orbit-notices-'));
  const pkg = (dir: string, json: object, license?: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(json));
    if (license) writeFileSync(join(dir, 'LICENSE'), license);
  };
  try {
    pkg(
      join(root, 'node_modules', 'alpha'),
      { name: 'alpha', version: '1.0.0', license: 'MIT', dependencies: { beta: '1' } },
      'MIT text',
    );
    pkg(join(root, 'node_modules', 'alpha', 'node_modules', 'beta'), {
      name: 'beta',
      version: '2.0.0',
      licenses: [{ type: 'ISC' }],
    });
    pkg(join(root, 'node_modules', 'gamma'), {
      name: 'gamma',
      version: '3.0.0',
      license: 'Apache-2.0',
      optionalDependencies: { missing: '1' },
    });
    const dirs = dependencyClosure(root, ['alpha', 'gamma', 'alpha']);
    expect(dirs.size).toBe(3);
    const text = noticesText([...dirs, join(root, 'node_modules', 'alpha')]);
    expect(text.startsWith('3 packages')).toBe(true);
    expect(text).toContain('alpha 1.0.0 — MIT\n\nMIT text');
    expect(text).toContain('beta 2.0.0 — ISC\n\n(The package has no license file. Its license: ISC.)');
    expect(text.indexOf('alpha')).toBeLessThan(text.indexOf('gamma 3.0.0 — Apache-2.0'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
