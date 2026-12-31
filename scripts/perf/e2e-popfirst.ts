// Files go straight to the pop-out (VITE_AMUX_E2E=popfirst): the chat's own
// file change and a subagent's must open the "amux 파일 보기" window without a
// files panel ever showing beside the conversation and without taking the
// keyboard from the main window; the subagent column must be 35% of the pane.
// Reports go to the collector (e2e_collect.py), one JSON line each.
import { getCurrentWindow, Window } from "@tauri-apps/api/window";
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { answerPermission, chats, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { popout } from "/src/lib/chat/popout.svelte.ts";
import { createWorkspace, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/subs-proj`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-popfirst-71c3";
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

async function focusState() {
  const main = await getCurrentWindow().isFocused().catch((e) => `err ${e}`);
  const files = await Window.getByLabel("files").catch(() => null);
  return {
    mainFocused: main,
    docHasFocus: document.hasFocus(),
    filesWindow: !!files,
    filesFocused: files ? await files.isFocused().catch((e) => `err ${e}`) : null,
    filesMinimized: files ? await files.isMinimized().catch((e) => `err ${e}`) : null,
  };
}

function inlinePanelShown(): boolean {
  const el = document.querySelector(".chat aside.files") as HTMLElement | null;
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden";
}

function ratio() {
  const row = document.querySelector(".pane-row") as HTMLElement | null;
  const col = row?.querySelector(".subcol") as HTMLElement | null;
  const main = row?.querySelector(".main-part") as HTMLElement | null;
  if (!row || !col || !main) return null;
  return {
    row: row.offsetWidth,
    main: main.offsetWidth,
    sub: col.offsetWidth,
    subPct: Math.round((col.offsetWidth / row.offsetWidth) * 1000) / 10,
    chatClass: col.classList.contains("chat"),
    cards: col.querySelectorAll(".card").length,
  };
}

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start");
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) await createWorkspace("popfirst", "팝업 먼저");
  await until(() => (app.snapshot?.panes.length ?? 0) >= 1, 30_000);
  const P = app.snapshot!.panes[0].id;
  await sleep(1500);
  await writePane(P, `cd ${DIR}\r`);
  await until(() => paneInfo(P)?.meta.cwd === DIR, 15_000);
  await openChat(P);
  await until(() => chats.byPane[P]?.model.status === "idle", 120_000);
  const m = chats.byPane[P]!.model;
  const haiku = m.models.find((o) => /haiku/i.test(`${o.value} ${o.displayName}`))?.value;
  if (haiku) setModel(P, haiku);
  await sleep(1500);
  // The trial window has the keyboard from its launch; note it before.
  say("before", { ...(await focusState()), popped: [...popout.panes] });

  let sawInline = 0;
  let firstPopAt: number | null = null;
  let firstEditAt: number | null = null;
  let bestRatio: ReturnType<typeof ratio> = null;
  const sent = Date.now();
  const tick = setInterval(() => {
    if (inlinePanelShown()) sawInline++;
    if (firstPopAt === null && popout.panes.includes(P)) firstPopAt = Date.now() - sent;
    if (firstEditAt === null && Object.keys(m.edits).length) firstEditAt = Date.now() - sent;
    const r = ratio();
    if (r && (!bestRatio || r.cards > bestRatio.cards)) bestRatio = r;
    for (const it of m.items)
      if (it.kind === "permission" && it.state === "pending") void answerPermission(P, it.id, "allow");
  }, 100);

  const line = `# 팝업 먼저 ${Date.now()}`;
  say(
    "sent",
    await sendMessage(
      P,
      [
        `먼저 Agent 도구로 서브에이전트 하나를 띄워 줘 (subagent_type general-purpose, model haiku, description "a 파일에 줄 추가").`,
        `그 서브에이전트에게: "${DIR}/a.txt 를 Read 로 읽고, 맨 아래에 \`${line}\` 한 줄을 Edit 도구로 한 번만 추가하라. 끝나면 완료라고만 답하라."`,
        `서브에이전트가 끝나면 너는 ${DIR}/main.py 맨 아래에 \`${line}\` 한 줄을 Edit 도구로 한 번만 추가하고, 완료라고만 답해.`,
      ].join("\n"),
    ),
  );
  const done = await until(
    () => m.status === "idle" && m.items.some((it) => it.kind === "tool" && it.name === "Edit" && it.done),
    300_000,
    500,
  );
  await sleep(2000);
  clearInterval(tick);
  say("after", {
    done,
    ...(await focusState()),
    popped: [...popout.panes],
    paneInPopout: popout.panes.includes(P),
    subCells: popout.panes.filter((p) => p !== P).length,
    firstEditMs: firstEditAt,
    firstPopMs: firstPopAt,
    inlinePanelSamples: sawInline,
    panelState: chats.byPane[P]?.panel,
    subColumn: bestRatio,
  });
  say("ready", { P });
}

if (import.meta.env.VITE_AMUX_E2E === "popfirst" && label === "main") void runMain();
