/**
 * @velluto/shared — code the browser apps and the API must agree on.
 *
 * Rules: no Node or DOM APIs, no app imports. Relative imports use `.js`
 * extensions so the same source works under Node, Vite and esbuild.
 */
export * from './leadOptions.js';
export * from './api/errors.js';
export * from './api/health.js';
export * from './auth.js';
export * from './leads.js';
export * from './customers.js';
export * from './pipeline.js';
export * from './estimates.js';
export * from './projects.js';
export * from './invoices.js';
