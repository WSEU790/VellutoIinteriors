/**
 * Writes sitemap.xml and robots.txt into dist/ (the build output the API
 * serves at /). Runs automatically after `vite build` in `npm run build`.
 * Nothing under public/ is touched, so a build leaves the git tree clean.
 * Uses SITE_URL (or VITE_SITE_URL).
 */
import { config as loadEnv } from 'dotenv';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderRobots, renderSitemap, siteUrlFrom, sitemapRoutes } from './seo-files';

const webRoot = fileURLToPath(new URL('..', import.meta.url));
loadEnv({ path: join(webRoot, '..', '..', '.env') }); // repository-root .env

const base = siteUrlFrom(process.env);
const outDir = join(webRoot, 'dist');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'sitemap.xml'), renderSitemap(base));
writeFileSync(join(outDir, 'robots.txt'), renderRobots(base));
console.log(`dist/sitemap.xml: ${sitemapRoutes().length} URLs for ${base}`);
