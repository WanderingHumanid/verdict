interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** Test builds only: use browser SpeechRecognition instead of server STT. */
  readonly VITE_BROWSER_SPEECH?: string;
  /** Force the local-model section visible even when not on a loopback host. */
  readonly VITE_LOCAL_MODELS?: string;
  readonly PROD: boolean;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
