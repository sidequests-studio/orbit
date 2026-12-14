import { realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { sep } from 'node:path';

export function removeTestTempDirectory(directory: string) {
  const resolved = realpathSync(directory);
  if (!resolved.startsWith(realpathSync(tmpdir()) + sep)) {
    throw new Error('Unsafe test cleanup path');
  }
  rmSync(resolved, { recursive: true, force: true });
}
