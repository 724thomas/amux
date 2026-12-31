// The "파일 수정 팝업" setting and the compact notice (VITE_AMUX_E2E=popoff).
// One chat in a trusted folder edits a file three times:
//   1. setting off: no "amux 파일 보기" window, no files panel beside the chat;
//   2. setting on (the control): the window opens as before;
//   3. then "/compact": the "요약하는 중" state shows, then clears, a notice
//      says it was summarized, and the context meter takes the new size.
// The setting is flipped in memory only (no save), so nothing is written to
// the settings store. Reports go to the collector (e2e_collect.py).
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { answerPermission, chats, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { popout } from "/src/lib/chat/popout.svelte.ts";
import { settings } from "/src/lib/settings.svelte.ts";
import { createWorkspace, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/ready-test`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-popoff-93d1";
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

function inlinePanelShown(): boolean {
  const el = document.querySelector(".chat aside.files") as HTMLElement | null;
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden";
}

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start");
  await until(() => app.snapshot !== null, 20_000);
  const before = new Set(app.snapshot?.panes.map((p) => p.id) ?? []);
  await createWorkspace("팝업", "끄고 켜기");
  await until(() => (app.snapshot?.panes ?? []).some((p) => !before.has(p.id)), 30_000);
  const P = app.snapshot!.panes.find((p) => !before.has(p.id))!.id;
  await sleep(1500);
  await writePane(P, `cd ${DIR}\r`);
  await until(() => paneInfo(P)?.meta.cwd === DIR, 15_000);
  await openChat(P);
  await until(() => chats.byPane[P]?.model.status === "idle", 120_000);
  const m = chats.byPane[P]!.model;
  const haiku = m.models.find((o) => /haiku/i.test(`${o.value} ${o.displayName}`))?.value;
  if (haiku) setModel(P, haiku);
  await sleep(1000);

  let inline = 0;
  let compactingSeen = false;
  const tick = setInterval(() => {
    if (inlinePanelShown()) inline++;
    if (m.compacting) compactingSeen = true;
    for (const it of m.items)
      if (it.kind === "permission" && it.state === "pending") void answerPermission(P, it.id, "allow");
  }, 100);

  async function edit(on: boolean, n: number) {
    settings.autoFilesPanel = on;
    inline = 0;
    const edits = m.items.filter((i) => i.kind === "tool" && i.name === "Edit" && i.done).length;
    await sendMessage(P, `${DIR}/a.txt 를 Read 로 읽고, 맨 아래에 "line ${n}" 한 줄을 Edit 도구로 한 번만 추가해. 끝나면 완료라고만 답해.`);
    const done = await until(
      () => m.status === "idle" && m.items.filter((i) => i.kind === "tool" && i.name === "Edit" && i.done).length > edits,
      180_000,
      300,
    );
    await sleep(2500);
    say("edit", {
      setting: on ? "on" : "off",
      done,
      paneInPopout: popout.panes.includes(P),
      inlinePanelSamples: inline,
      panelState: chats.byPane[P]?.panel,
      editsRecorded: Object.keys(m.edits).length,
    });
  }

  await edit(false, 1);
  await edit(true, 2);

  const ctxBefore = m.ctxTokens;
  const notices = m.items.filter((i) => i.kind === "notice").length;
  await sendMessage(P, "/compact");
  const compacted = await until(
    () => m.status === "idle" && m.items.filter((i) => i.kind === "notice").length > notices,
    300_000,
    300,
  );
  await sleep(1500);
  clearInterval(tick);
  const fresh = m.items.filter((i) => i.kind === "notice").slice(notices);
  say("compact", {
    compacted,
    compactingSeen,
    compactingNow: m.compacting,
    status: m.status,
    ctxBefore,
    ctxAfter: m.ctxTokens,
    notices: fresh.map((i) => (i.kind === "notice" ? `${i.tone}: ${i.text}` : "")),
  });
  settings.autoFilesPanel = true;
  say("ready", { P });
}

if (import.meta.env.VITE_AMUX_E2E === "popoff" && label === "main") void runMain();
