/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" shows built-in demo data instead of calling the API. */
  readonly VITE_MOCK?: string;
  readonly VITE_NICHE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
