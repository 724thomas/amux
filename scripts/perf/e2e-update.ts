// The version box on the empty start screen (VITE_AMUX_E2E=update): reports
// its text once the check is done, without touching the screen (the window
// stays as a person would see it). Then asks the backend about two other
// builds, results reported only: the previous install (2d55c62, behind main)
// and a commit GitHub does not have (unpushed work).
// Reports go to the collector (e2e_collect.py), one JSON line each.
import { update, build } from "/src/lib/update.svelte.ts";
import { updateCheck } from "/src/lib/ipc.ts";

const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-update-5e7a";
const label: string = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? "?";

const origFetch = window.fetch.bind(window);
function say(msg: string, data?: unknown) {
  void origFetch(POST, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ t: Date.now(), w: label, mark: MARK, msg, data }),
  }).catch(() => {});
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  const t0 = Date.now();
  say("start", { build });
  while (update.state === "idle" || update.state === "checking") {
    if (Date.now() - t0 > 30_000) break;
    await sleep(200);
  }
  await sleep(300);
  const box = document.querySelector(".update") as HTMLElement | null;
  say("screen", { state: update.state, ms: Date.now() - t0, text: box?.innerText ?? null, info: update.info, error: update.error });

  for (const [what, commit] of [
    ["previous install", "2d55c62477696df16624e8c92d8226596a6b43d2"],
    ["not on GitHub", "0123456789abcdef0123456789abcdef01234567"],
  ] as const) {
    try {
      say("check", { what, info: await updateCheck(commit) });
    } catch (e) {
      say("check", { what, error: String(e) });
    }
  }
  say("ready");
}

const which = import.meta.env.VITE_AMUX_E2E;
if ((which === "update" || which === "update-old") && label === "main") void runMain();
