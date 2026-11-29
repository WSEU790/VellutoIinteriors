import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import type * as SeoFiles from './scripts/seo-files';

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

/**
 * sitemap.xml and robots.txt are generated, not kept in public/: `npm run build`
 * writes them into dist/ (scripts/generate-sitemap.ts) and this serves the same
 * content from the dev server. The module is loaded per request rather than
 * imported here, so editing the route data doesn't restart the dev server.
 */
const devSeoFiles = (): Plugin => ({
  name: 'velluto:dev-seo-files',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const path = req.url?.split('?')[0];
      if (path !== '/sitemap.xml' && path !== '/robots.txt') return next();
      try {
        const seo = (await server.ssrLoadModule('/scripts/seo-files.ts')) as typeof SeoFiles;
        const base = seo.siteUrlFrom(loadEnv(server.config.mode, server.config.envDir, ''));
        const isSitemap = path === '/sitemap.xml';
        res.setHeader('Content-Type', isSitemap ? 'application/xml; charset=utf-8' : 'text/plain; charset=utf-8');
        res.end(isSitemap ? seo.renderSitemap(base) : seo.renderRobots(base));
      } catch (err) {
        next(err);
      }
    });
  },
});

export default defineConfig({
  plugins: [react(), productionBuildGuard(), devSeoFiles()],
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
