// See https://svelte.dev/docs/kit/types#app
declare global {
  namespace App {
    interface Platform {
      env: Record<string, unknown>;
      context: ExecutionContext;
      caches: CacheStorage;
      cf?: IncomingRequestCfProperties;
    }
  }

  interface ImportMetaEnv {
    /** `native` for the Tauri/Capacitor static build; absent for the web Worker. */
    readonly BUILD_TARGET?: string;
    readonly VITE_THEIA_IMAGE_URL?: string;
    readonly VITE_THEIA_WISP_SERVERS?: string;
    readonly VITE_THEIA_DEVICES?: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
}

export {};
