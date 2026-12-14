import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PIN, verifyPinnedBinary } = require('../electron/livekit-sidecar.cjs');
const vendorDir = resolve('ops/livekit/vendor/win32-x64');

await verifyPinnedBinary(resolve(vendorDir, 'livekit-server.exe'));
const license = await readFile(resolve(vendorDir, 'LICENSE'), 'utf8');
if (!/^\s*Apache License\s+Version 2\.0/.test(license)) {
  throw new Error('LiveKit upstream license is missing or unexpected');
}
console.log(`Verified LiveKit v${PIN.version} Windows x64 server and upstream license for packaging`);
