/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const apiPort = process.env.PORT ?? '4220';

export default defineConfig({
  root: here,
  plugins: [react()],
  resolve: { alias: { '@shared': path.resolve(here, '../shared') } },
  build: { outDir: path.resolve(here, '../dist/web'), emptyOutDir: true, sourcemap: false },
  server: {
    port: Number(process.env.WEB_PORT ?? 4221),
    strictPort: true,
    proxy: { '/api': { target: `http://127.0.0.1:${apiPort}` } },
  },
  test: {
    environment: 'jsdom',
    globals: false,
    setupFiles: [path.resolve(here, 'src/test-setup.ts')],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
});
