// Alt+Enter toggles the window's fullscreen (VITE_AMUX_E2E=fullscreen): sends
// Alt+Enter keydowns to the page and to xterm's hidden textarea (where both
// the window listener and xterm's key handler see the same event, so it must
// flip exactly once), and reports the window's fullscreen state after each.
// Reports go to the collector (e2e_collect.py), one JSON line each.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { app } from "/src/lib/state.svelte.ts";
import { createWorkspace } from "/src/lib/ipc.ts";

const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-fullscreen-7c1d";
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
async function until(f: () => boolean, ms: number, step = 250): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return true;
    await sleep(step);
  }
  return false;
}

function altEnter(target: EventTarget) {
  const ev = new KeyboardEvent("keydown", {
    key: "Enter",
    code: "Enter",
    keyCode: 13,
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(ev);
  return ev.defaultPrevented;
}

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start");
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) await createWorkspace("fullscreen", "전체화면");
  await until(() => (app.snapshot?.panes.length ?? 0) >= 1, 30_000);
  const textarea = () => document.querySelector(".xterm-helper-textarea") as HTMLTextAreaElement | null;
  await until(() => textarea() !== null, 20_000);
  await sleep(1500);
  const me = getCurrentWindow();
  const steps: { where: string; prevented: boolean; fullscreen: boolean }[] = [];
  const step = async (where: string, target: EventTarget) => {
    const prevented = altEnter(target);
    await sleep(1200);
    steps.push({ where, prevented, fullscreen: await me.isFullscreen() });
  };
  say("before", { fullscreen: await me.isFullscreen() });
  await step("page", document.body);
  await step("page", document.body);
  textarea()!.focus();
  await step("xterm", textarea()!);
  await step("xterm", textarea()!);
  say("after", { steps, endFullscreen: await me.isFullscreen() });
  say("ready");
}

if (import.meta.env.VITE_AMUX_E2E === "fullscreen" && label === "main") void runMain();
