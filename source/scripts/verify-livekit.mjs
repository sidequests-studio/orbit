import { access, constants, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PIN, pinnedBuild, verifyPinnedBinary } = require('../electron/livekit-sidecar.cjs');
// 1.1: the build for the system being packaged on (Windows x64 or Linux x64).
const build = pinnedBuild();
if (!build) throw new Error(`No pinned LiveKit build for ${process.platform}-${process.arch}`);
const vendorDir = resolve('ops/livekit/vendor', build.folder);
const executable = resolve(vendorDir, build.executable);

await verifyPinnedBinary(executable, build);
if (process.platform !== 'win32') await access(executable, constants.X_OK);
const license = await readFile(resolve(vendorDir, 'LICENSE'), 'utf8');
if (!/^\s*Apache License\s+Version 2\.0/.test(license)) {
  throw new Error('LiveKit upstream license is missing or unexpected');
}
console.log(`Verified LiveKit v${PIN.version} ${build.folder} server and upstream license for packaging`);
