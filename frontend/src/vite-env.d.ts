/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string
  readonly VITE_OAUTH2_BACKEND_URL?: string
  readonly VITE_CATALOG_CURRENCY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
