// The README demo clips, played in a trial amux (VITE_AMUX_E2E=demo) on the
// invisible GNOME Shell of scripts/perf/demo/headless.sh while
// scripts/perf/demo/record.py records that screen.
//
// One clip at a time, so a failed one is redone alone: after the common setup
// each clip prepares its screen, says "<clip> ready", waits for the file
// <RUN>/go-<clip> (the recorder is started first), plays and says
// "<clip> end". <RUN>/clips (e.g. "A,B,C") picks the clips to play.
//   A  chat mode: Claude writes pipeline/__init__.py itself, then three haiku
//      subagents take a module each; the files window types four cells.
//   B  CLI mode: `claude` in the terminal edits the pricing page (files
//      window, one cell); Ctrl+Shift+M turns the same conversation into the
//      chat for a follow-up, then back to the terminal.
//   C  CLI mode: a terminal Claude hands two routes to two haiku subagents;
//      their cards stack beside the terminal (no files window).
//   D  chat mode: twenty haiku subagents at once, a module each; the files
//      window types all twenty cells (a scale-1 2560x1440 desktop: 21 cells
//      need 5 x 5 of at least 360 x 260 CSS px, more than 1600 x 900).
//
// Marks are posted with the wall clock (Date.now(), the clock of the frame
// file names). `seg` says how the GIF plays the time up to the next mark:
// "live" at real speed (typing, switching, the result), "work" sped up.
import { app, paneInfo, paneOfTab } from "/src/lib/state.svelte.ts";
import { chats, openChat, sendMessage, setEffort, setModel, setPermissionMode, toggleChat } from "/src/lib/chat/chat.svelte.ts";
import { dockBack, popOut, popout } from "/src/lib/chat/popout.svelte.ts";
import { subs as cards } from "/src/lib/chat/subagentColumn.svelte.ts";
import { running } from "/src/lib/chat/subagents.ts";
import { createWorkspace, focusPane, focusTab, focusWorkspace, newTab, workRead, writePane, type PaneId } from "/src/lib/ipc.ts";
import { setSidebarWidth, settings } from "/src/lib/settings.svelte.ts";

const DEV = `${__HOME__}/IdeaProjects/dev`;
// Clip D's project, outside home (make-repos.py): no user name in a folder
// path that a subagent's command may put on screen.
const ORBIT = "/tmp/dev/orbit-kit";
const RUN = `${__REPO__}/target/perf/demo/run`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-demo-clips";
const label: string = (window as any).__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? "?";

const origFetch = window.fetch.bind(window);
function say(msg: string, data?: unknown, seg?: "live" | "work") {
  void origFetch(POST, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ t: Date.now(), w: label, mark: MARK, msg, seg, data }),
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
async function readRun(name: string): Promise<string | null> {
  try {
    const f = await workRead(RUN, name);
    return f.kind === "text" ? f.text : null;
  } catch {
    return null;
  }
}

/** The person's terminal, made plain for the demo: no history file, a short
 *  prompt with only the folder's name, and `claude` as a function that starts
 *  the demo Claude (Sonnet, medium effort, edits and `node`/`python3`
 *  allowed, and an empty status line: theirs shows user@host and the full
 *  path). amux's hand-back from the chat types `claude --resume <id>`, so
 *  that one goes through the function too. Their own `claude` alias goes
 *  first, on a line of its own: bash expands aliases for a whole line before
 *  running any of it, so on the same line the function's name would become
 *  their alias and fail. Leading space: not kept in history either. */
async function shellSetup(p: PaneId, dir: string) {
  await writePane(p, " unalias claude 2>/dev/null; unset HISTFILE\r");
  await sleep(300);
  await writePane(
    p,
    ` function claude { command claude --model sonnet --effort medium --permission-mode acceptEdits` +
      ` --allowedTools 'Bash(node:*)' 'Bash(python3:*)' 'Bash(ls:*)'` +
      ` --settings '{"statusLine":{"type":"command","command":"true"}}' "$@"; };` +
      ` cd ${dir}; PS1='\\[\\e[36m\\]\\W\\[\\e[0m\\] $ '; clear\r`,
  );
}

async function preparePane(p: PaneId, dir: string) {
  await until(() => !!paneInfo(p), 10_000);
  await sleep(1500); // the shell's first prompt
  await shellSetup(p, dir);
  const ok = await until(() => paneInfo(p)?.meta.cwd === dir, 15_000);
  say("pane", { p, dir, ok, cwd: paneInfo(p)?.meta.cwd ?? null });
}

async function paneOf(tab: string): Promise<PaneId> {
  await until(() => !!paneOfTab(tab), 15_000);
  return paneOfTab(tab)!;
}

/** Type into the pane's input box like a person would, then Enter. */
async function typeTerminal(p: PaneId, text: string, cps = 22) {
  await focusPane(p);
  await sleep(300);
  const ta = document.querySelector<HTMLTextAreaElement>(".pane.focused .term-layer .composer textarea");
  if (!ta) {
    say("warn", "no terminal composer; writing to the pane");
    await writePane(p, text + "\r");
    return;
  }
  ta.focus();
  for (let i = 1; i <= [...text].length; i++) {
    ta.value = [...text].slice(0, i).join("");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(1000 / cps);
  }
  await sleep(450);
  // Ctrl+Enter puts the line in without Enter; Enter follows on its own. The
  // composer writes a one-line draft and its Enter in one go, and Claude Code
  // takes a long burst for a paste, Enter included: the prompt would stay
  // unsent with a new line in its input.
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(350);
  await writePane(p, "\r");
}

/** The terminal Claude in `p` is done for good: not working, no subagent
 *  of its still running (a background one wakes it again when it ends), and
 *  so for `quiet` ms in a row. */
async function terminalSettled(p: PaneId, ms: number, quiet = 12_000) {
  let since = 0;
  return until(
    () => {
      const busy =
        paneInfo(p)?.status === "processing" || (cards.byPane[p]?.agents ?? []).some(running);
      if (busy) since = 0;
      else if (!since) since = Date.now();
      return since > 0 && Date.now() - since >= quiet;
    },
    ms,
    500,
  );
}

/** The same for a chat: idle, no subagent of it still running, `quiet` ms
 *  in a row (each background subagent's end wakes it for a moment). */
async function chatSettled(p: PaneId, ms: number, quiet = 12_000) {
  let since = 0;
  return until(
    () => {
      const busy = chats.byPane[p]?.model.status !== "idle" || (cards.byPane[p]?.agents ?? []).some(running);
      if (busy) since = 0;
      else if (!since) since = Date.now();
      return since > 0 && Date.now() - since >= quiet;
    },
    ms,
    500,
  );
}

/** The same in the chat's message box. */
async function typeChat(p: PaneId, text: string, cps = 22) {
  const s = chats.byPane[p];
  if (!s) return say("warn", "no chat");
  for (let i = 1; i <= [...text].length; i++) {
    s.draft = [...text].slice(0, i).join("");
    await sleep(1000 / cps);
  }
  await sleep(450);
  await sendComposer(p, text);
}

/** Send the chat composer's text (`text`) with Enter, as a person does. */
async function sendComposer(p: PaneId, text: string) {
  const s = chats.byPane[p];
  if (!s) return say("warn", "no chat");
  const ta = [...document.querySelectorAll<HTMLTextAreaElement>(".pane textarea")].find((t) => t.value === text);
  if (ta) {
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
    // The composer's submit() empties the draft at once and puts it back if
    // the send fails: an empty draft and a working pane prove the Enter sent.
    const sent = await until(() => s.draft === "" && paneInfo(p)?.status === "processing", 5000, 100);
    say("send", { path: "enter", sent, draft: s.draft.length, status: paneInfo(p)?.status ?? null });
    if (sent || s.draft !== text) return; // never both: a second send would ask twice
    say("warn", "Enter did not send; sending directly");
  } else say("warn", "chat composer not found; sending directly");
  s.draft = "";
  const ok = await sendMessage(p, text);
  say("send", { path: "direct", ok });
}

/** The chat on `p` on Sonnet (or `pick`) at medium effort, edits allowed. */
async function chatSettings(p: PaneId, pick = /sonnet/i) {
  await until(() => chats.byPane[p]?.model.status === "idle", 120_000);
  const m = chats.byPane[p]!.model;
  const sonnet = m.models.find((o) => pick.test(`${o.value} ${o.displayName}`))?.value;
  if (sonnet) setModel(p, sonnet);
  setPermissionMode(p, "acceptEdits");
  await setEffort(p, "medium");
  await sleep(1500);
  say("chat settings", { p, model: m.model, effort: m.effort, mode: m.permissionMode, models: m.models.length });
}

/** The terminal Claude in `p` went to work and is done (amux's status). */
async function terminalTurn(p: PaneId, ms: number) {
  const began = await until(() => paneInfo(p)?.status === "processing", 60_000, 200);
  const ended = await until(() => paneInfo(p)?.status !== "processing", ms, 300);
  return { began, ended, status: paneInfo(p)?.status };
}

/** Claude Code's own screen is up in the terminal of `p`: its SessionStart
 *  hook told amux the conversation's id (or it set the terminal's title). */
async function claudeUp(p: PaneId) {
  const up = await until(() => !!paneInfo(p)?.claude_session || /claude/i.test(paneInfo(p)?.meta.title ?? ""), 25_000, 200);
  await sleep(1800);
  return { up, session: paneInfo(p)?.claude_session ?? null, title: paneInfo(p)?.meta.title ?? null };
}

async function go(clip: string) {
  say(`${clip} ready`, { files: [...popout.panes] });
  await until(async () => (await readRun(`go-${clip}`)) !== null, 3_600_000, 300);
  await sleep(1200); // a still first second
}

async function run() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start", { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio });
  await until(() => app.snapshot !== null, 20_000);
  const clips = ((await readRun("clips")) ?? "A,B,C").split(/[\s,]+/).filter(Boolean);
  say("clips", clips);

  // ---- setup: four projects in three workspaces ----
  const nebula = await createWorkspace("nebula", "웹");
  await until(() => !!app.snapshot?.workspaces.find((w) => w.id === nebula), 15_000);
  const webTab = app.snapshot!.workspaces.find((w) => w.id === nebula)!.tabs[0].id;
  const NW = await paneOf(webTab);
  await preparePane(NW, `${DEV}/nebula-web`);
  const apiTab = await newTab(nebula, "API");
  const NA = await paneOf(apiTab);
  await preparePane(NA, `${DEV}/nebula-api`);

  const pixel = await createWorkspace("pixel-forge", "리팩터링");
  await until(() => !!app.snapshot?.workspaces.find((w) => w.id === pixel), 15_000);
  const PF = await paneOf(app.snapshot!.workspaces.find((w) => w.id === pixel)!.tabs[0].id);
  await preparePane(PF, `${DEV}/pixel-forge`);

  const atlas = await createWorkspace("atlas-docs", "문서");
  await until(() => !!app.snapshot?.workspaces.find((w) => w.id === atlas), 15_000);
  const AD = await paneOf(app.snapshot!.workspaces.find((w) => w.id === atlas)!.tabs[0].id);
  await preparePane(AD, `${DEV}/atlas-docs`);

  const orbit = await createWorkspace("orbit-kit", "유틸");
  await until(() => !!app.snapshot?.workspaces.find((w) => w.id === orbit), 15_000);
  const OK = await paneOf(app.snapshot!.workspaces.find((w) => w.id === orbit)!.tabs[0].id);
  await preparePane(OK, ORBIT);
  say("setup", { NW, NA, PF, AD, OK });

  // ---- A: chat mode, four cells typing in the files window ----
  if (clips.includes("A")) {
    await focusWorkspace(pixel);
    await openChat(PF);
    await chatSettings(PF);
    await popOut(PF, false);
    await until(() => popout.panes.includes(PF), 10_000);
    await go("A");
    say("A type", null, "live");
    await typeChat(
      PF,
      "먼저 pipeline/__init__.py 에 세 모듈의 공개 함수를 모은 __all__ 을 직접 써 줘. 그다음 resize.py, blur.py, export.py 에 타입 힌트와 한 줄 docstring 을 다는 일을 파일마다 서브에이전트(haiku) 하나씩, 셋을 한 번에 띄워 맡겨 줘. 실행해서 확인하지는 마.",
    );
    say("A sent", null, "work");
    const m = chats.byPane[PF]!.model;
    await until(() => (cards.byPane[PF]?.agents.length ?? 0) > 0, 240_000, 300);
    say("A subagents", { n: cards.byPane[PF]?.agents.length ?? 0 }, "work");
    const ok = await until(() => m.status === "idle" && !(cards.byPane[PF]?.agents ?? []).some(running), 600_000, 400);
    say("A done", { ok, cards: (cards.byPane[PF]?.agents ?? []).map((a) => a.description) }, "live");
    await sleep(4500);
    say("A end");
  }

  // ---- B: CLI mode, the same conversation as a chat, then back ----
  if (clips.includes("B")) {
    await focusWorkspace(nebula);
    await focusTab(webTab);
    if (!popout.panes.includes(NW)) await popOut(NW, false);
    await until(() => popout.panes.includes(NW), 10_000);
    for (const p of popout.panes) if (p !== NW) dockBack(p);
    await sleep(1500);
    await go("B");
    say("B type", null, "live");
    await typeTerminal(NW, "claude");
    say("B boot", null, "work");
    const up = await claudeUp(NW);
    say("B prompt", up, "live");
    await typeTerminal(NW, "가격표에 월간 / 연간 결제 토글을 넣어 줘.");
    say("B sent", null, "work");
    const t = await terminalTurn(NW, 600_000);
    say("B turn done", t, "live");
    await sleep(2500);
    say("B to chat", null, "work");
    toggleChat(NW);
    await until(() => chats.byPane[NW]?.model.status === "idle", 120_000);
    setPermissionMode(NW, "acceptEdits");
    await setEffort(NW, "medium");
    say("B chat up", null, "live");
    await sleep(2000);
    say("B chat type", null, "live");
    await typeChat(NW, "연간을 고르면 Pro 카드에 '2개월 무료' 배지도 보여 줘.");
    say("B chat sent", null, "work");
    await until(() => chats.byPane[NW]?.model.status !== "idle", 30_000, 200);
    const ok = await until(() => chats.byPane[NW]?.model.status === "idle", 600_000, 400);
    say("B chat done", { ok }, "live");
    await sleep(3000);
    say("B to terminal", null, "work");
    toggleChat(NW);
    await sleep(5000);
    say("B back", null, "live");
    await sleep(3500);
    say("B end");
  }

  // ---- C: CLI mode, subagents' cards beside the terminal ----
  if (clips.includes("C")) {
    await focusWorkspace(nebula);
    await focusTab(apiTab);
    for (const p of [...popout.panes]) dockBack(p);
    await until(() => popout.panes.length === 0, 10_000);
    await sleep(1500);
    await go("C");
    say("C type", null, "live");
    await typeTerminal(NA, "claude");
    say("C boot", null, "work");
    const up = await claudeUp(NA);
    say("C prompt", up, "live");
    await typeTerminal(
      NA,
      "invoices, users 라우트에 id 형식 검증(inv_ 뒤 숫자 3자리, u_ 뒤 숫자 2자리)을 넣고 node:test 테스트도 써 줘. 라우트마다 서브에이전트(haiku) 하나씩 동시에 맡겨.",
    );
    say("C sent", null, "work");
    await until(() => (cards.byPane[NA]?.agents.length ?? 0) > 0, 240_000, 300);
    say("C subagents", { n: cards.byPane[NA]?.agents.length ?? 0 }, "work");
    // Its 12 s of quiet at the end still count as work (sped up in the GIF).
    const settled = await terminalSettled(NA, 600_000);
    say("C done", { settled, status: paneInfo(NA)?.status, cards: (cards.byPane[NA]?.agents ?? []).map((a) => a.description) }, "live");
    await sleep(4000);
    say("C end");
  }

  // ---- D: chat mode, twenty subagents typing in the files window at once ----
  if (clips.includes("D")) {
    await focusWorkspace(orbit);
    // A narrow main window (the files window takes the rest): a narrower
    // sidebar, not saved (only the setters save; put back at the end).
    settings.sidebarWidth = 150;
    await openChat(OK);
    // All twenty at once needs each subagent to work longer than Claude
    // takes to send them all off (it writes the calls one by one: about a
    // second each for a 270-character instruction, 19 s for twenty; Haiku
    // was hardly faster). So: three functions per module (make-repos.py) and
    // a one-line instruction per subagent (the prompt asks for it).
    await chatSettings(OK);
    for (const p of [...popout.panes]) if (p !== OK) dockBack(p);
    if (!popout.panes.includes(OK)) await popOut(OK, false);
    await until(() => popout.panes.includes(OK), 10_000);
    // Each subagent also writes a test file: with the module edit alone a
    // haiku subagent was done in ~15 s, as long as it took Claude to send
    // all twenty off, and at most 12 ran at once.
    const prompt =
      "src 아래 모듈 20개 모두에 JSDoc 과 잘못된 입력이면 TypeError 를 던지는 검사를 넣고, test/ 에 모듈마다 node:test 테스트 파일도 써 줘. 모듈마다 서브에이전트(sonnet) 하나씩, 20개를 한 메시지에서 한꺼번에 백그라운드로 띄워. 서브에이전트에게는 'src/x.js: JSDoc, TypeError 검사, test/x.test.js' 처럼 한 줄로만 주고, 셸 명령과 실행 확인은 하지 마. 정리는 20개가 다 끝난 뒤 한 번만 짧게.";
    // Already in the composer when the recording starts (the README shows a
    // prepared prompt being sent, not typed): Enter 1.5 s in.
    const chat = chats.byPane[OK];
    if (chat) chat.draft = prompt;
    await sleep(1500);
    await go("D");
    say("D type", null, "live");
    await sleep(1500);
    await sendComposer(OK, prompt);
    say("D sent", null, "work");
    // The chat follows the bottom by itself, but a list that gets shorter
    // pulls the scroll up and amux reads that as the person scrolling up to
    // read: take 9 stopped following at 57 s and never showed the summary.
    // amux is not changed for the demo; the driver scrolls down as the person
    // would, only when the view stayed off the bottom for 0.6 s (amux's own
    // follow catches up within a frame), and counts it.
    let unstuck = 0;
    const offSince = new Map<HTMLElement, number>();
    const keepDown = setInterval(() => {
      for (const el of document.querySelectorAll<HTMLElement>(".scroller")) {
        if (!el.offsetParent || el.classList.contains("hidden")) continue;
        if (el.scrollHeight - el.scrollTop - el.clientHeight <= 48) offSince.delete(el);
        else if (!offSince.has(el)) offSince.set(el, Date.now());
        else if (Date.now() - offSince.get(el)! >= 600) {
          el.scrollTop = el.scrollHeight;
          offSince.delete(el);
          unstuck++;
          say("D unstuck", { n: unstuck });
        }
      }
    }, 200);
    // How many at once, measured (not inferred): cards up and cards running,
    // every half second, and how long from the first card to the 20th.
    const peak = { cards: 0, running: 0, firstCard: 0, twentieth: 0, runningWhen20: 0 };
    const sampler = setInterval(() => {
      const list = cards.byPane[OK]?.agents ?? [];
      const r = list.filter(running).length;
      if (list.length && !peak.firstCard) peak.firstCard = Date.now();
      if (list.length >= 20 && !peak.twentieth) {
        peak.twentieth = Date.now();
        peak.runningWhen20 = r;
      }
      peak.cards = Math.max(peak.cards, list.length);
      peak.running = Math.max(peak.running, r);
    }, 500);
    await until(() => (cards.byPane[OK]?.agents.length ?? 0) > 0, 300_000, 300);
    say("D subagents", { n: cards.byPane[OK]?.agents.length ?? 0 }, "work");
    const settled = await chatSettled(OK, 1_500_000);
    clearInterval(sampler);
    say(
      "D done",
      {
        settled,
        ...peak,
        spreadMs: peak.firstCard && peak.twentieth ? peak.twentieth - peak.firstCard : null,
        cards: (cards.byPane[OK]?.agents ?? []).map((a) => a.description),
      },
      "live",
    );
    await sleep(5000);
    clearInterval(keepDown);
    say("D end", { unstuck });
    setSidebarWidth(230);
  }
  say("DONE");
}

/** The files window's board as the person sees it, posted when it changes:
 *  its size, columns and cells, and whether it scrolls (sh > h). */
function watchBoard() {
  let last = "";
  setInterval(() => {
    const g = document.querySelector<HTMLElement>(".grid");
    if (!g) return;
    const s = {
      w: g.clientWidth,
      h: g.clientHeight,
      sh: g.scrollHeight,
      cols: getComputedStyle(g).getPropertyValue("--cols").trim(),
      cells: g.querySelectorAll(":scope > .cell:not(.gone)").length,
      win: [window.innerWidth, window.innerHeight],
    };
    const k = JSON.stringify(s);
    if (k !== last) {
      last = k;
      say("board", s);
    }
  }, 1000);
}

if (import.meta.env.VITE_AMUX_E2E === "demo") {
  if (label === "main") void run();
  else {
    say("files window up", { w: window.innerWidth, h: window.innerHeight });
    watchBoard();
  }
}
