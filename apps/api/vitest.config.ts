import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    env: {
      // Only TEST_* values come from the root .env (e.g. TEST_DATABASE_URL), so a
      // developer's real DATABASE_URL or tokens never leak into the test run.
      ...loadEnv('test', repoRoot, 'TEST_'),
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      LEAD_STORAGE: 'json',
      ADMIN_API_TOKEN: 'test-admin-token-0123456789abcdef0123456789abcdef',
    },
    // Database tests share one PostgreSQL instance (and its advisory lock).
    fileParallelism: false,
  },
});
