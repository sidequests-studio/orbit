import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bundle = require('../dist-server/index.cjs');
if (typeof bundle.createNexusServer !== 'function') {
  throw new Error('Built Orbit server does not export createNexusServer');
}
// 0.68.5: the desktop app makes link previews for encrypted messages itself, with the server's careful fetcher.
if (typeof require('../dist-server/linkPreview.cjs').createLinkPreviewer !== 'function') {
  throw new Error('Built Orbit server does not include linkPreview.cjs (createLinkPreviewer)');
}
