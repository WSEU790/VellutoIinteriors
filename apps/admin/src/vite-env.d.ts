/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** Optional: point the dashboard at an API on another origin. Defaults to same origin. */
  readonly VITE_API_BASE_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
