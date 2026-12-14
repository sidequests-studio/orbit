import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { thirdPartyNotices } from './scripts/third-party-notices.mjs';

function offlineShellBuild() {
  let output = '';
  let source = '';
  return {
    name: 'nexus-offline-shell-build',
    apply: 'build' as const,
    configResolved(config: { root: string; build: { outDir: string } }) {
      output = resolve(config.root, config.build.outDir);
      source = join(config.root, 'public', 'sw.js');
    },
    closeBundle() {
      const hash = createHash('sha256');
      for (const file of ['index.html', 'asset-manifest.json', 'emoji-catalog.json', 'favicon.svg'])
        hash.update(readFileSync(join(output, file)));
      const worker = readFileSync(source, 'utf8');
      if (!worker.includes('__NEXUS_SHELL_BUILD__'))
        throw new Error('Offline shell build marker is missing.');
      writeFileSync(join(output, 'sw.js'), worker.replace('__NEXUS_SHELL_BUILD__', hash.digest('hex')));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), offlineShellBuild(), thirdPartyNotices()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:3497',
      '/uploads': 'http://127.0.0.1:3497',
      '/socket.io': { target: 'http://127.0.0.1:3497', ws: true },
    },
  },
  build: { outDir: 'dist', manifest: 'asset-manifest.json' },
});
