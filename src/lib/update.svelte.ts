// Is there a newer amux? Asked once per launch; the empty start screen shows
// the answer (UpdateNotice.svelte). "Newer" is newer commits on GitHub `main`
// than the one this build came from (src-tauri/src/update.rs says why).
import { updateCheck, type UpdateInfo } from "./ipc";

/** What this build is, written in at build time (vite.config.ts). */
export const build = __AMUX_BUILD__;

/** Where amux lives; the backend asks this repository (REPO in update.rs). */
export const REPO_URL = "https://github.com/724thomas/amux";

export const update = $state<{
  state: "idle" | "checking" | "done" | "error";
  info: UpdateInfo | null;
  error: string | null;
}>({ state: "idle", info: null, error: null });

/** Ask GitHub, once. */
export function checkForUpdate() {
  if (update.state !== "idle") return;
  update.state = "checking";
  updateCheck(build.commit).then(
    (info) => {
      update.info = info;
      update.state = "done";
    },
    (e) => {
      update.error = String(e);
      update.state = "error";
    },
  );
}
