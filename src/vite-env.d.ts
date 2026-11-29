/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SANDBOX_ORIGIN: string;
  readonly VITE_CROWD_ORCHESTRATOR_URL: string;
  readonly VITE_CONTENT_ORIGIN: string;
  readonly VITE_CLOUDFLARE_ACCOUNT_ID: string;
  readonly VITE_APP_VERSION: string;
  readonly VITE_GIT_COMMIT: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
