import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Vite honours NODE_ENV from .env files, so `NODE_ENV=development` there makes
 * `vite build` emit unminified React development bundles. Fail loudly instead.
 */
const productionBuildGuard = (): Plugin => ({
  name: 'velluto:production-build-guard',
  apply: 'build',
  configResolved(config) {
    if (config.mode === 'production' && !config.isProduction) {
      throw new Error('NODE_ENV=development is set (check the root .env) and would produce a development build. Remove that line, or set NODE_ENV=production.');
    }
  },
});

export default defineConfig({
  // Served by the API under /admin/ in production; same origin as /api.
  base: '/admin/',
  plugins: [react(), productionBuildGuard()],
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  server: {
    port: 5174,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3001' },
  },
  build: { outDir: 'dist', sourcemap: false },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
});
