/**
 * Production build: bundles the API into dist/server.js, dist/migrate.js and
 * dist/users.js (staff account CLI) and dist/leads.js (lead import CLI).
 *
 * Our own source and the @velluto/* workspace packages (published as TypeScript
 * source) are inlined. npm dependencies stay external and load from node_modules.
 */
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('.', import.meta.url));

/** @type {import('esbuild').Plugin} */
const externalizeNpmPackages = {
  name: 'externalize-npm-packages',
  setup(b) {
    b.onResolve({ filter: /^[^./]/ }, (args) => {
      if (args.kind === 'entry-point' || args.path.startsWith('@velluto/')) return undefined;
      return { path: args.path, external: true };
    });
  },
};

await rm(new URL('./dist', import.meta.url), { recursive: true, force: true });
await build({
  absWorkingDir: root,
  entryPoints: { server: 'src/server.ts', migrate: 'src/db/cli.ts', users: 'src/cli/users.ts', leads: 'src/cli/leads.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: true,
  legalComments: 'none',
  plugins: [externalizeNpmPackages],
  logLevel: 'info',
});
