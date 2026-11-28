import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const shim = (name: string) => path.resolve(here, 'src/shims', name);

/**
 * Emits sw.js with the list of built files, so the page opens offline after one visit. The cache
 * name carries a hash of those files, so a new build replaces the old cache.
 */
function offlineWorker(): Plugin {
  return {
    name: 'duka-demo-offline',
    generateBundle(_options, bundle) {
      const files = ['./', './index.html', ...Object.keys(bundle).map((f) => `./${f}`)];
      const hash = createHash('sha256');
      for (const [name, item] of Object.entries(bundle)) {
        hash.update(name);
        hash.update(item.type === 'chunk' ? item.code : (item.source as string | Uint8Array));
      }
      const source = fs
        .readFileSync(path.resolve(here, 'sw.template.js'), 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify([...new Set(files), './favicon.svg']));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

/** The page may talk to its own origin and, for the payments gateway, to that one origin and no other. */
function gatewayCsp(): Plugin {
  return {
    name: 'duka-demo-gateway-csp',
    transformIndexHtml(html) {
      const url =
        process.env.VITE_GATEWAY_URL ?? 'https://mpesa-gateway.victorwambua004.workers.dev';
      const origin = (() => {
        try {
          return url === 'off' ? '' : new URL(url).origin;
        } catch {
          return '';
        }
      })();
      return html.replace("connect-src 'self'", `connect-src 'self'${origin ? ` ${origin}` : ''}`);
    },
  };
}

export default defineConfig({
  root: here,
  base: './',
  plugins: [react(), offlineWorker(), gatewayCsp()],
  resolve: {
    alias: [
      { find: '@shared', replacement: path.resolve(root, 'shared') },
      // The server's Node-only modules, replaced for the browser bundle.
      {
        find: /^(?:\.{1,2}\/)+db\/connection\.js$/,
        replacement: path.resolve(here, 'src/connection.ts'),
      },
      { find: 'node:crypto', replacement: shim('crypto.ts') },
      { find: 'node:fs', replacement: shim('fs.ts') },
      { find: 'node:path', replacement: shim('path.ts') },
      { find: 'node:buffer', replacement: shim('buffer.ts') },
    ],
  },
  server: { port: Number(process.env.DEMO_PORT ?? 8941), strictPort: true },
  preview: { port: Number(process.env.DEMO_PORT ?? 8941), strictPort: true },
  build: { outDir: path.resolve(root, 'dist/demo'), emptyOutDir: true, sourcemap: false },
});
