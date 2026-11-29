import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Locates the repository root and this package's manifest by walking up from
 * this file. Works the same from `src/` (tsx), the `dist/` bundle and tests,
 * on Linux and Windows, regardless of the current working directory.
 */
const here = path.dirname(fileURLToPath(import.meta.url));

interface PackageJson {
  name?: string;
  version?: string;
  workspaces?: unknown;
}

function readPackageJson(dir: string): PackageJson | undefined {
  try {
    return JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    return undefined;
  }
}

function findUp(start: string, match: (dir: string) => boolean): string | undefined {
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (match(dir)) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

let cachedRoot: string | undefined;

/** The monorepo root (the directory whose package.json declares `workspaces`). */
export function projectRoot(): string {
  cachedRoot ??= findUp(here, (dir) => Array.isArray(readPackageJson(dir)?.workspaces)) ?? process.cwd();
  return cachedRoot;
}

/** Name and version of the API package, for health checks and logs. */
export function apiPackage(): { name: string; version: string } {
  const dir = findUp(here, (d) => readPackageJson(d)?.name === '@velluto/api');
  const pkg = dir ? readPackageJson(dir) : undefined;
  return { name: pkg?.name ?? '@velluto/api', version: pkg?.version ?? '0.0.0' };
}
