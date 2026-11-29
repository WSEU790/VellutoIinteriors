/**
 * Builds the website's sitemap.xml and robots.txt from the route data.
 *
 * They are generated, never committed: `npm run build` writes them into
 * dist/ (scripts/generate-sitemap.ts) and the dev server serves them from
 * memory (vite.config.ts). Keep this module free of Node APIs so the dev
 * server can load it with ssrLoadModule.
 */
import { services } from '../src/data/services';
import { projects } from '../src/data/projects';
import { areas } from '../src/data/areas';

/** The public site URL without a trailing slash: SITE_URL, else VITE_SITE_URL. */
export function siteUrlFrom(env: Record<string, string | undefined>): string {
  return (env.SITE_URL || env.VITE_SITE_URL || 'https://www.example.com').replace(/\/$/, '');
}

export function sitemapRoutes(): { path: string; priority: string; freq: string }[] {
  return [
    { path: '/', priority: '1.0', freq: 'weekly' },
    { path: '/services', priority: '0.9', freq: 'monthly' },
    { path: '/portfolio', priority: '0.8', freq: 'weekly' },
    { path: '/about', priority: '0.6', freq: 'yearly' },
    { path: '/service-areas', priority: '0.8', freq: 'monthly' },
    { path: '/contact', priority: '0.9', freq: 'yearly' },
    ...services.map((s) => ({ path: `/services/${s.slug}`, priority: '0.8', freq: 'monthly' })),
    ...areas.map((a) => ({ path: `/service-areas/${a.slug}`, priority: '0.8', freq: 'monthly' })),
    ...projects.map((p) => ({ path: `/portfolio/${p.slug}`, priority: '0.6', freq: 'monthly' })),
  ];
}

/** `lastmod` is the generation date (YYYY-MM-DD, UTC), as before. */
export function renderSitemap(base: string, lastmod = new Date().toISOString().slice(0, 10)): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapRoutes().map((r) => `  <url><loc>${base}${r.path}</loc><lastmod>${lastmod}</lastmod><changefreq>${r.freq}</changefreq><priority>${r.priority}</priority></url>`).join('\n')}
</urlset>
`;
}

export function renderRobots(base: string): string {
  return `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${base}/sitemap.xml\n`;
}
