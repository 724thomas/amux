// "직전 명령" strip in the chat view (VITE_AMUX_E2E=strip): a command typed in
// the terminal must show in the chat's strip, a message sent from the chat
// must join the same log, the unfolded log must float over the conversation,
// and the terminal's strip must show the chat's message after going back.
// Reports go to the collector (e2e_collect.py), one JSON line each.
import { app, paneInfo, recordCommand } from "/src/lib/state.svelte.ts";
import { chats, closeChat, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { createWorkspace, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/subs-proj`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-strip-5b9e";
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

function strip(scope: string) {
  const root = document.querySelector(scope) as HTMLElement | null;
  const wrap = root?.querySelector(".last-input-wrap") as HTMLElement | null;
  const btn = wrap?.querySelector(".last-input") as HTMLElement | null;
  const log = wrap?.querySelector(".li-log") as HTMLElement | null;
  const prev = wrap?.previousElementSibling as HTMLElement | null;
  const next = wrap?.nextElementSibling as HTMLElement | null;
  let hit: string | null = null;
  if (log) {
    const r = log.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
    hit = el ? (log.contains(el) ? "log" : `${el.tagName.toLowerCase()}.${el.className}`) : null;
  }
  return {
    shown: !!wrap,
    label: wrap?.querySelector(".li-label")?.textContent ?? null,
    text: wrap?.querySelector(".li-text")?.textContent ?? null,
    count: wrap?.querySelector(".li-count")?.textContent ?? null,
    rows: log ? [...log.querySelectorAll(".li-row")].map((r) => r.textContent) : null,
    logHit: hit,
    padRight: btn ? getComputedStyle(btn).paddingRight : null,
    stripH: btn?.offsetHeight ?? null,
    prev: prev ? `${prev.tagName.toLowerCase()}.${prev.className.split(" ")[0]}` : null,
    next: next ? `${next.tagName.toLowerCase()}.${next.className.split(" ")[0]}` : null,
  };
}

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  say("start");
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) await createWorkspace("strip", "직전 명령 시험");
  await until(() => (app.snapshot?.panes.length ?? 0) >= 1, 30_000);
  const P = app.snapshot!.panes[0].id;
  await sleep(1500);
  await writePane(P, `cd ${DIR}\r`);
  await until(() => paneInfo(P)?.meta.cwd === DIR, 15_000);
  // What Terminal.svelte records when the person types a line and presses
  // Enter (its keystroke capture is unchanged; this stands in for typing).
  recordCommand(P, "cd subs-proj");
  await sleep(500);
  say("terminal before", strip(".term-stack"));

  await openChat(P);
  await until(() => chats.byPane[P]?.model.status === "idle", 120_000);
  await sleep(1000);
  say("chat opened", strip(".chat"));

  const m = chats.byPane[P]!.model;
  const haiku = m.models.find((o) => /haiku/i.test(`${o.value} ${o.displayName}`))?.value;
  if (haiku) setModel(P, haiku);
  await sleep(1000);
  say("sent", await sendMessage(P, "직전 명령 띠 시험입니다.\n안녕이라고만 답해."));
  await until(() => m.status === "idle" && m.items.some((it) => it.kind === "turn"), 180_000, 500);
  await sleep(500);
  say("chat after send", strip(".chat"));

  (document.querySelector(".chat .last-input") as HTMLElement | null)?.click();
  await sleep(600);
  say("chat log open", strip(".chat"));
  (document.querySelector(".chat .last-input") as HTMLElement | null)?.click();
  await sleep(400);
  say("chat log closed", strip(".chat"));

  await closeChat(P);
  await sleep(1500);
  say("terminal after", strip(".term-stack"));
  say("ready", { P });
}

if (import.meta.env.VITE_AMUX_E2E === "strip" && label === "main") void runMain();
