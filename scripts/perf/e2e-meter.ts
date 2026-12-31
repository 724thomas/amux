// Chat header meter check (VITE_AMUX_E2E=meter): opens a chat in subs-proj,
// reports the `[ctx] / [limits]` meter before any reply (limits only), then
// after one short reply on haiku ([ctx] too), with where it sits next to the
// effort picker, and once more a minute later (the time left must move).
// Reports go to the collector (e2e_collect.py), one JSON line each.
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { chats, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { createWorkspace, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/subs-proj`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-meter-8d21";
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

function meter(pane: number, phase: string) {
  const header = document.querySelector(".chat header") as HTMLElement | null;
  const el = header?.querySelector(".meter") as HTMLElement | null;
  const next = el?.nextElementSibling as HTMLElement | null;
  const prev = el?.previousElementSibling as HTMLElement | null;
  const r = el?.getBoundingClientRect();
  const nr = next?.getBoundingClientRect();
  const m = chats.byPane[pane]?.model;
  say("meter", {
    phase,
    text: el?.textContent ?? null,
    title: el?.title ?? null,
    colored: [...(el?.querySelectorAll("span") ?? [])].map((s) => `${s.className.split(" ").find((c) => c.startsWith("t-"))}:${s.textContent}`),
    prev: prev?.className ?? null,
    next: next ? `${next.tagName.toLowerCase()}.${next.className} "${next.textContent?.trim().slice(0, 20)}"` : null,
    sameRowAsNext: r && nr ? Math.abs(r.top - nr.top) < 8 : null,
    gapToNext: r && nr ? Math.round(nr.left - r.right) : null,
    headerH: header?.offsetHeight ?? null,
    model: m ? { ctxTokens: m.ctxTokens, ctxModel: m.ctxModel, ctxWindow: m.ctxWindow, model: m.model, status: m.status } : null,
    windows: localStorage.getItem("amux.ctxWindows"),
  });
}

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  say("start");
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) await createWorkspace("meter", "문맥 표시 시험");
  await until(() => (app.snapshot?.panes.length ?? 0) >= 1, 30_000);
  const P = app.snapshot!.panes[0].id;
  await sleep(1500);
  await writePane(P, `cd ${DIR}\r`);
  await until(() => paneInfo(P)?.meta.cwd === DIR, 15_000);
  await openChat(P);
  await until(() => chats.byPane[P]?.model.status === "idle", 120_000);
  await sleep(2500);
  meter(P, "before any reply");
  const m = chats.byPane[P]!.model;
  const haiku = m.models.find((o) => /haiku/i.test(`${o.value} ${o.displayName}`))?.value;
  if (haiku) setModel(P, haiku);
  await sleep(1500);
  say("sent", await sendMessage(P, "안녕이라고만 답해."));
  const done = await until(() => m.status === "idle" && m.items.some((it) => it.kind === "turn"), 180_000, 500);
  await sleep(500);
  meter(P, done ? "after one reply" : "reply timed out");
  await sleep(65_000);
  meter(P, "a minute later");
  say("ready", { P });
}

if (import.meta.env.VITE_AMUX_E2E === "meter" && label === "main") void runMain();
