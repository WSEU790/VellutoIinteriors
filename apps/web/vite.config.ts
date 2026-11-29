import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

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
  plugins: [react(), productionBuildGuard()],
  // One .env at the repository root serves every app (only VITE_* reach the browser).
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  server: {
    port: 5173,
    strictPort: true,
    // 127.0.0.1 rather than localhost: on Windows, localhost can resolve to ::1 first.
    proxy: { '/api': 'http://127.0.0.1:3001' },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: { manualChunks: { vendor: ['react', 'react-dom', 'react-router-dom', 'react-helmet-async'] } },
    },
  },
});
