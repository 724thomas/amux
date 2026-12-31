// A longer look at subagents' cells, to watch (VITE_AMUX_E2E=subslong): the
// parent fills main.py while three background subagents fill sub1.py,
// sub2.py and sub3.py, six TODOs each, one Edit per TODO. Reports go to the
// collector (e2e_collect.py), one JSON line each, as in e2e-subs.ts.
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { answerPermission, chats, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { popOut, popout } from "/src/lib/chat/popout.svelte.ts";
import { subs as cards } from "/src/lib/chat/subagentColumn.svelte.ts";
import { running } from "/src/lib/chat/subagents.ts";
import { createWorkspace, workRead, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/subs-proj`;
const FILES = ["main.py", "sub1.py", "sub2.py", "sub3.py"];
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-subs-long-9b2e";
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
const todos = async (name: string) => ((await text(name)).match(/# TODO \d/g) ?? []).length;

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

/** Report the cards (when they change) and the TODOs left in each file. */
function watchMain(pane: string) {
  let last = "";
  let left = "";
  setInterval(async () => {
    const m = chats.byPane[pane]?.model;
    const st = {
      status: m?.status ?? null,
      cards: (cards.byPane[pane]?.agents ?? []).map(
        (a) => `#${a.no} ${running(a) ? "실행 중" : "끝남"} ${a.description ?? ""}`,
      ),
      popout: popout.panes.length,
    };
    const k = JSON.stringify(st);
    if (k !== last) {
      last = k;
      say("main", st);
    }
    const counts: Record<string, number> = {};
    for (const f of FILES) counts[f] = await todos(f);
    const l = JSON.stringify(counts);
    if (l !== left) {
      left = l;
      say("todo", counts);
    }
  }, 500);
}

/** TODOs per file (one Edit each): more of them, a longer watch. */
const TODOS = 20;

const sub = (n: number, theme: string) =>
  `${n}번째 서브에이전트 (description: "sub${n}.py ${theme} 채우기"): "${DIR}/sub${n}.py 를 Read 로 읽어라. ` +
  `파일에 # TODO 1 부터 # TODO ${TODOS} 까지 ${TODOS}줄이 있다. 위에서부터 차례로, Edit 호출 한 번에 TODO 하나씩만, ` +
  "그 TODO 줄을 주석에 적힌 일을 하는 짧은 파이썬 함수(한 줄 독스트링 포함, 4~8줄)로 바꿔라. " +
  `Edit 는 정확히 ${TODOS}번 하고, Write 나 MultiEdit 는 쓰지 마라. 다 끝나면 완료라고만 답하라."`;

const ASK = [
  "다음을 순서대로 해 줘.",
  "1. Agent 도구를 한 응답 안에서 세 번 호출해 서브에이전트 셋을 띄워. 셋 다 subagent_type 은 general-purpose, model 은 haiku, run_in_background 는 true 로.",
  sub(1, "문자열 도구"),
  sub(2, "리스트 도구"),
  sub(3, "딕셔너리 도구"),
  `2. 서브에이전트들이 도는 동안 너도 ${DIR}/main.py 를 Read 로 읽고, 똑같이 위에서부터 Edit 한 번에 TODO 하나씩, ${TODOS}번에 걸쳐 짧은 파이썬 함수로 채워. Write 나 MultiEdit 는 쓰지 마. sub1.py, sub2.py, sub3.py 는 건드리지 마.`,
  "3. 서브에이전트 셋이 모두 끝날 때까지 기다렸다가 '완료' 라고만 답해.",
].join("\n");

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start");
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) say("workspace", await createWorkspace("e2e", "서브에이전트 셋"));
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
  await sleep(3000);

  say("step", "1. 파일 탭 팝업을 먼저 엶");
  popOut(P);
  await sleep(8000);

  say("step", "2. 부모와 서브에이전트 셋이 파일 넷을 채우게 함");
  say("sent", await sendMessage(P, ASK));
  const done = await until(async () => {
    await allowAll(P);
    const agents = cards.byPane[P]?.agents ?? [];
    if (m.status !== "idle" || agents.length < 3 || agents.some(running)) return false;
    for (const f of FILES) if ((await todos(f)) > 0) return false;
    return true;
  }, 900_000, 1000);
  say("step", { done: "2", ok: done });

  say("step", "3. 다음 메시지 전까지 20초 기다림 (끝난 서브에이전트 칸이 남아 있어야 함)");
  await sleep(20_000);

  say("step", "4. 다음 메시지를 보냄 (서브에이전트 칸이 사라져야 함)");
  say("sent", await sendMessage(P, "고마워. 아무 도구도 쓰지 말고 '네' 라고만 답해."));
  await until(async () => {
    await allowAll(P);
    return m.status === "idle";
  }, 120_000, 500);
  await sleep(10_000);
  say("DONE");
}

/** Report the files window's cells, and what each one does, as they change. */
function watchFiles() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  say("files window up");
  let list = "";
  const acts = new Map<string, string>();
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
      if (!ph) continue;
      const e = `${what}:${ph}`;
      if (acts.get(key) !== e) {
        acts.set(key, e);
        say("act", { key, sub: c.classList.contains("sub"), e });
      }
    }
  }, 100);
}

if (import.meta.env.VITE_AMUX_E2E === "subslong") {
  if (label === "main") void runMain();
  else if (label === "files") watchFiles();
}
