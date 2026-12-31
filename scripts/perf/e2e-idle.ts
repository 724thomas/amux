// Idle cost probe (VITE_AMUX_E2E=idle): sets up a terminal pane and a chat
// pane, then leaves them alone and reports, every 5 s, what the page keeps
// doing: animation frames requested, timers set, calls to the app (by
// command), and the animations running (CSS and Web Animations). Reports go
// to the collector (e2e_collect.py), one JSON line each.
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { answerPermission, chats, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { createWorkspace, splitPane, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/subs-proj`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-idle-3f7c";
const label: string = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? "?";

const origFetch = window.fetch.bind(window);
function say(msg: string, data?: unknown) {
  void origFetch(POST, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ t: Date.now(), w: label, mark: MARK, msg, data }),
  }).catch(() => {});
}
if (import.meta.env.VITE_AMUX_E2E === "idle") say("loaded");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms: number, step = 250): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return true;
    await sleep(step);
  }
  return false;
}

// ---- counters (the page's own calls from here on) ----
let raf = 0;
let timeouts = 0;
const invokes = new Map<string, number>();
const origRaf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb: FrameRequestCallback) => {
  raf++;
  return origRaf(cb);
};
const origTimeout = window.setTimeout.bind(window);
(window as any).setTimeout = (fn: TimerHandler, ms?: number, ...rest: unknown[]) => {
  timeouts++;
  return origTimeout(fn as any, ms, ...rest);
};
let invokeNote = "counted";
try {
  const internals = (window as any).__TAURI_INTERNALS__;
  const origInvoke = internals.invoke.bind(internals);
  Object.defineProperty(internals, "invoke", {
    configurable: true,
    writable: true,
    value: (cmd: string, ...rest: unknown[]) => {
      invokes.set(cmd, (invokes.get(cmd) ?? 0) + 1);
      return origInvoke(cmd, ...rest);
    },
  });
} catch (e) {
  invokeNote = `not counted: ${e}`;
}

function report(phase: string) {
  const anims = document.getAnimations().map((a) => {
    const t = (a.effect as KeyframeEffect | null)?.target as HTMLElement | null;
    const name = (a as CSSAnimation).animationName ?? a.constructor.name;
    return `${name} @ ${t?.tagName?.toLowerCase() ?? "?"}.${String(t?.className ?? "").slice(0, 40)}`;
  });
  say("rate", {
    phase,
    rafPerSec: raf / 5,
    timeoutsPerSec: timeouts / 5,
    invokes: Object.fromEntries([...invokes].sort((a, b) => b[1] - a[1]).slice(0, 8)),
    anims,
    hidden: document.hidden,
  });
  raf = 0;
  timeouts = 0;
  invokes.clear();
}

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  say("start", { vblankTimer: import.meta.env.VITE_AMUX_VBLANK ?? "?", invokes: invokeNote });
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) await createWorkspace("idle", "대기 측정");
  await until(() => (app.snapshot?.panes.length ?? 0) >= 1, 30_000);
  const P = app.snapshot!.panes[0].id;
  await sleep(1500);
  const Q = await splitPane(P, "horizontal");
  await sleep(1500);
  await writePane(Q, `cd ${DIR}\r`);
  await until(() => paneInfo(Q)?.meta.cwd === DIR, 15_000);
  await openChat(Q);
  await until(() => chats.byPane[Q]?.model.status === "idle", 120_000);
  const m = chats.byPane[Q]!.model;
  const haiku = m.models.find((o) => /haiku/i.test(`${o.value} ${o.displayName}`))?.value;
  if (haiku) setModel(Q, haiku);
  if (import.meta.env.VITE_AMUX_IDLE_EDIT === "1") {
    // One edit, so the files panel opens and plays it; then leave it be.
    await sleep(1500);
    // A new line each run (an earlier run's line would leave nothing to add).
    const line = `# 대기 측정 ${Date.now()}`;
    say("sent", await sendMessage(Q, `main.py 맨 아래에 \`${line}\` 이라는 한 줄을 Edit 도구로 한 번만 추가해. 끝나면 완료라고만 답해.`));
    await until(() => {
      for (const it of m.items)
        if (it.kind === "permission" && it.state === "pending") void answerPermission(Q, it.id, "allow");
      return m.status === "idle" && m.items.some((it) => it.kind === "tool" && it.name === "Edit" && it.done);
    }, 180_000, 500);
    say("edited", { panel: chats.byPane[Q]?.panel });
  }
  say("ready", { P, Q });
  let phase = "settling";
  setTimeout(() => (phase = "idle"), 10_000);
  setInterval(() => report(phase), 5000);
}

if (import.meta.env.VITE_AMUX_E2E === "idle" && label === "main") void runMain();
