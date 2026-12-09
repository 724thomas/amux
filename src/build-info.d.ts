/** What this build is, written in by vite.config.ts at build time. */
declare const __AMUX_BUILD__: {
  version: string;
  /** Full git commit the build came from; null outside a git checkout. */
  commit: string | null;
  /** That commit's date (ISO 8601). */
  date: string | null;
  /** Tracked files had uncommitted changes when it was built. */
  dirty: boolean;
};
