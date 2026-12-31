// End-to-end check of subagents' cells in the files pop-out window, in a
// trial amux (injected by vite.e2e.config.ts only when VITE_AMUX_E2E=subs).
// The main window opens one chat on target/perf/subs-proj, pops its files
// panel out first, then asks for three subagents (two change a file, one only
// reads), waits, and sends the next message. The main window reports the
// subagent cards and the model's subagents; the files window reports its
// cells. Everything goes to the collector (e2e_collect.py), one JSON line each.
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { answerPermission, chats, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { popOut, popout } from "/src/lib/chat/popout.svelte.ts";
import { subs as cards } from "/src/lib/chat/subagentColumn.svelte.ts";
import { running } from "/src/lib/chat/subagents.ts";
import { createWorkspace, workRead, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/subs-proj`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-subs-5c1d";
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
const text = async (name: string) => {
  try {
    const f = await workRead(DIR, name);
    return f.kind === "text" ? f.text : "";
  } catch {
    return "";
  }
};

/** Answer every pending permission card of the chat in `pane` with "allow". */
async function allowAll(pane: string) {
  const m = chats.byPane[pane]?.model;
  if (!m) return;
  for (const it of m.items) {
    if (it.kind === "permission" && it.state === "pending") {
      say("permission", { tool: it.toolName });
      await answerPermission(pane, it.id, "allow");
    }
  }
}

/** Report the subagent cards and the model's subagents whenever they change. */
function watchMain(pane: string) {
  let last = "";
  setInterval(() => {
    const m = chats.byPane[pane]?.model;
    const st = {
      status: m?.status ?? null,
      cards: (cards.byPane[pane]?.agents ?? []).map(
        (a) => `#${a.no} ${running(a) ? "실행 중" : "끝남"} ${a.description ?? ""}`,
      ),
      subs: Object.values(m?.subs ?? {}).map(
        (s) => `${s.description} 편집 ${s.items.length} ${s.finished ? "끝남" : "진행"}`,
      ),
      popout: [...popout.panes],
    };
    const k = JSON.stringify(st);
    if (k !== last) {
      last = k;
      say("main", st);
    }
  }, 200);
}

const ASK_SUBS = [
  "Agent 도구를 한 번의 응답 안에서 세 번 동시에 호출해서 서브에이전트 셋을 띄워 줘.",
  "셋 다 subagent_type 은 general-purpose, model 은 haiku 로 해.",
  `첫째 서브에이전트 (description: "a 파일 고치기"): "${DIR}/a.txt 를 Read 로 읽고, alpha 라는 줄을 alpha-1 로 Edit 도구로 한 번만 고쳐라. 끝나면 완료라고만 답하라."`,
  `둘째 서브에이전트 (description: "b 파일 고치기"): "${DIR}/b.txt 를 Read 로 읽고, beta 라는 줄을 beta-2 로 Edit 도구로 한 번만 고쳐라. 끝나면 완료라고만 답하라."`,
  `셋째 서브에이전트 (description: "c 파일 읽기만"): "${DIR}/c.txt 를 Read 로 읽고 줄 수만 답하라. 어떤 파일도 고치지 마라."`,
  "너는 파일을 직접 읽거나 고치지 말고, 셋이 다 끝나면 '완료' 라고만 답해.",
].join("\n");

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start");
  // A fresh trial (its own session file) starts with no workspace.
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) say("workspace", await createWorkspace("e2e", "서브에이전트 칸"));
  if (!(await until(() => (app.snapshot?.panes.length ?? 0) >= 1, 30_000))) return say("fail", "no pane");
  const P = app.snapshot!.panes[0].id;
  await until(() => !!paneInfo(P), 10_000);
  await sleep(1500); // the shell's prompt
  await writePane(P, `cd ${DIR}\r`);
  say("cwd", { ok: await until(() => paneInfo(P)?.meta.cwd === DIR, 15_000) });
  await openChat(P);
  const up = await until(() => chats.byPane[P]?.model.status === "idle", 120_000);
  const m = chats.byPane[P]!.model;
  const haiku = m.models.find((o) => /haiku/i.test(`${o.value} ${o.displayName}`))?.value;
  say("chat", { up, haiku });
  if (haiku) setModel(P, haiku);
  watchMain(P);
  await sleep(2000);

  say("step", "1. 파일 탭 팝업을 먼저 엶");
  popOut(P);
  await sleep(6000);

  say("step", "2. 서브에이전트 셋을 띄우는 메시지를 보냄");
  say("sent", await sendMessage(P, ASK_SUBS));
  const done = await until(async () => {
    await allowAll(P);
    const agents = cards.byPane[P]?.agents ?? [];
    return (
      m.status === "idle" &&
      agents.length > 0 &&
      !agents.some(running) &&
      (await text("a.txt")).includes("alpha-1") &&
      (await text("b.txt")).includes("beta-2")
    );
  }, 300_000, 500);
  say("step", { done: "2", ok: done, a: await text("a.txt"), b: await text("b.txt"), c: await text("c.txt") });

  say("step", "3. 다음 메시지 전까지 기다림 (끝난 서브에이전트 칸이 남아 있어야 함)");
  await sleep(12_000);

  say("step", "4. 다음 메시지를 보냄 (서브에이전트 칸이 사라져야 함)");
  say("sent", await sendMessage(P, "고마워. 아무 도구도 쓰지 말고 '네' 라고만 답해."));
  await until(async () => {
    await allowAll(P);
    return m.status === "idle";
  }, 120_000, 500);
  await sleep(8000);
  say("DONE");
}

/** Report the files window's cells, and what each one shows, as they change. */
function watchFiles() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  say("files window up");
  let list = "";
  const acts = new Map<string, string>();
  const tabs = new Map<string, string>();
  setInterval(() => {
    const board = (window as any).__amuxBoard;
    const cells = (board?.cells?.() ?? []).map((c: { key: string; pane: string; label: string }) => ({
      key: c.key,
      sub: c.key !== c.pane,
      label: c.label,
    }));
    const k = JSON.stringify(cells);
    if (k !== list) {
      list = k;
      say("cells", { n: cells.length, subs: cells.filter((c: { sub: boolean }) => c.sub).length, cells });
    }
    for (const c of document.querySelectorAll<HTMLElement>(".cell")) {
      const key = c.dataset.key ?? "?";
      const what = c.querySelector(".activity .what")?.textContent?.trim();
      const ph = c.querySelector(".activity .phase")?.textContent?.trim();
      if (ph) {
        const e = `${what}:${ph}`;
        if (acts.get(key) !== e) {
          acts.set(key, e);
          say("act", { key, e });
        }
      }
      const doc = (c.querySelector(".cm-content") as HTMLElement | null)?.innerText.replace(/\n+$/, "") ?? "";
      if (tabs.get(key) !== doc) {
        tabs.set(key, doc);
        say("doc", { key, doc: doc.slice(0, 200) });
      }
    }
  }, 100);
}

if (import.meta.env.VITE_AMUX_E2E === "subs") {
  if (label === "main") void runMain();
  else if (label === "files") watchFiles();
}
