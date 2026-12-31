// End-to-end driver for a trial amux (injected by vite.e2e.config.ts only when
// VITE_AMUX_E2E=1). In the main window it sets up two chat sessions on one
// folder, pops both out to the files window and has each edit the same file;
// in the files window it reports what every cell shows. Everything goes to
// the collector (e2e_collect.py) as one JSON line per report.
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { answerPermission, chats, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { popOut } from "/src/lib/chat/popout.svelte.ts";
import { createWorkspace, splitPane, workRead, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/xsess-proj`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-driver-7f3a";
const label: string = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? "?";

function say(msg: string, data?: unknown) {
  void fetch(POST, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ t: Date.now(), w: label, mark: MARK, msg, data }),
  }).catch(() => {});
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean | Promise<boolean>, ms: number, step = 250): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await f()) return true;
    await sleep(step);
  }
  return false;
}
const fileNow = async () => {
  try {
    const f = await workRead(DIR, "shared.txt");
    return f.kind === "text" ? f.text : "";
  } catch {
    return "";
  }
};

/** Send `text` to the chat in `pane`; done when the file holds `want` and the chat is idle. */
async function ask(pane: string, text: string, want: string): Promise<boolean> {
  const sent = await sendMessage(pane, text);
  say("sent", { pane, sent });
  return until(async () => {
    const m = chats.byPane[pane]?.model;
    if (!m) return false;
    for (const it of m.items) {
      if (it.kind === "permission" && it.state === "pending") {
        say("permission", { pane, tool: it.toolName });
        await answerPermission(pane, it.id, "allow");
      }
    }
    return m.status === "idle" && (await fileNow()).includes(want);
  }, 180_000, 500);
}

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start");
  // A fresh trial (its own session file) starts with no workspace.
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) say("workspace", await createWorkspace("e2e", "두 세션"));
  if (!(await until(() => (app.snapshot?.panes.length ?? 0) >= 1, 30_000))) return say("fail", "no pane");
  const P = app.snapshot!.panes[0].id;
  const Q = await splitPane(P, "horizontal");
  say("panes", { P, Q });
  for (const x of [P, Q]) {
    await until(() => !!paneInfo(x), 10_000);
    await sleep(1500); // the shell's prompt
    await writePane(x, `cd ${DIR}\r`);
    const ok = await until(() => paneInfo(x)?.meta.cwd === DIR, 15_000);
    say("cwd", { pane: x, ok, cwd: paneInfo(x)?.meta.cwd });
  }
  for (const x of [P, Q]) await openChat(x);
  for (const x of [P, Q]) {
    const ok = await until(() => chats.byPane[x]?.model.status === "idle", 120_000);
    const m = chats.byPane[x]?.model;
    const haiku = m?.models.find((o) => /haiku/i.test(`${o.value} ${o.displayName}`))?.value;
    say("chat", { pane: x, ok, cwd: m?.cwd, haiku, models: m?.models.map((o) => o.value) });
    if (haiku) setModel(x, haiku);
  }
  await sleep(2000);
  popOut(P);
  await sleep(1500);
  popOut(Q);
  await sleep(5000);
  say("step", "Q edits");
  const q = await ask(Q, "shared.txt 에서 `two` 라는 줄 하나를 `two-Q` 로 바꿔 줘. 먼저 읽고 Edit 도구로 한 번만 고쳐. 다른 파일은 건드리지 말고, 끝나면 '완료' 라고만 답해.", "two-Q");
  say("step", { done: "Q edits", ok: q, file: await fileNow() });
  await sleep(5000);
  say("step", "P edits");
  const p = await ask(P, "shared.txt 에서 `three` 라는 줄 하나를 `three-P` 로 바꿔 줘. 먼저 읽고 Edit 도구로 한 번만 고쳐. 다른 파일은 건드리지 말고, 끝나면 '완료' 라고만 답해.", "three-P");
  say("step", { done: "P edits", ok: p, file: await fileNow() });
  await sleep(20_000); // Q's cell is idle: it looks every 15 s
  say("step", "hand change");
  await writePane(P, "echo four >> shared.txt\r");
  await sleep(20_000);
  say("step", { done: "hand change", file: await fileNow() });
  say("DONE");
}

function watchFiles() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  say("files window up");
  const acts = new Map<string, string>();
  const docs = new Map<string, string>();
  setInterval(() => {
    for (const c of document.querySelectorAll<HTMLElement>(".cell")) {
      const k = c.dataset.key ?? "?";
      const what = c.querySelector(".activity .what")?.textContent?.trim();
      const ph = c.querySelector(".activity .phase")?.textContent?.trim();
      if (ph) {
        const e = `${what}:${ph}`;
        if (acts.get(k) !== e) {
          acts.set(k, e);
          say("act", { k, e });
        }
      }
      const doc = (c.querySelector(".cm-content") as HTMLElement | null)?.innerText.replace(/\n+$/, "") ?? "";
      if (docs.get(k) !== doc) {
        docs.set(k, doc);
        say("doc", { k, doc: doc.slice(0, 300) });
      }
    }
  }, 100);
}

if (import.meta.env.VITE_AMUX_E2E === "1") {
  if (label === "main") void runMain();
  else if (label === "files") watchFiles();
}
