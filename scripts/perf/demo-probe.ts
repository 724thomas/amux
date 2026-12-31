// A 15-second recording probe (VITE_AMUX_E2E=demoprobe): one workspace on a
// demo project with a terminal that keeps printing, and its files panel
// popped out, so both the main window and "amux 파일 보기" exist and move
// while scripts/perf/screencast.py records them.
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { popOut } from "/src/lib/chat/popout.svelte.ts";
import { createWorkspace, writePane } from "/src/lib/ipc.ts";

const DIR = `${__HOME__}/IdeaProjects/dev/nebula-web`;
const POST = "http://127.0.0.1:5398/";
const label: string = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? "?";

function say(msg: string, data?: unknown) {
  void fetch(POST, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ t: Date.now(), w: label, mark: "amux-demo-probe", msg, data }),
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

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  say("start", { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio });
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) await createWorkspace("nebula", "웹");
  if (!(await until(() => (app.snapshot?.panes.length ?? 0) >= 1, 30_000))) return say("fail", "no pane");
  const P = app.snapshot!.panes[0].id;
  await sleep(1500);
  await writePane(P, ` unset HISTFILE; cd ${DIR}; PS1='\\W$ '; clear\r`);
  await until(() => paneInfo(P)?.meta.cwd === DIR, 15_000);
  say("popout", await popOut(P, false));
  await sleep(1000);
  await writePane(P, ` for i in $(seq 1 600); do echo "line $i $(date +%T.%N)"; sleep 0.25; done\r`);
  say("ready");
}

if (import.meta.env.VITE_AMUX_E2E === "demoprobe") {
  if (label === "main") void runMain();
  else say("files window up", { w: window.innerWidth, h: window.innerHeight });
}
