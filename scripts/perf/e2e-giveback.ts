// The keyboard stays with the main window when a chat's file change opens the
// pop-out by itself (VITE_AMUX_E2E=giveback): samples, every 50 ms from the
// message on, whether the main window and the pop-out have the focus, and
// whether the composer is still the focused element, and reports how long
// the main window was without the keyboard. Reports go to the collector
// (e2e_collect.py), one JSON line each.
import { getCurrentWindow, Window } from "@tauri-apps/api/window";
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { answerPermission, chats, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { popout } from "/src/lib/chat/popout.svelte.ts";
import { createWorkspace, writePane } from "/src/lib/ipc.ts";

const DIR = `${__REPO__}/target/perf/subs-proj`;
const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-giveback-2f81";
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

const composer = () => document.querySelector(".chat textarea") as HTMLTextAreaElement | null;

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start");
  await until(() => app.snapshot !== null, 20_000);
  if ((app.snapshot?.panes.length ?? 0) === 0) await createWorkspace("giveback", "키보드 되돌리기");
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
  composer()?.focus();
  const me = getCurrentWindow();
  say("before", {
    mainFocused: await me.isFocused(),
    composerActive: document.activeElement === composer(),
    filesWindow: !!(await Window.getByLabel("files")),
  });

  // Focus timeline from the message on: one entry per change.
  const sent = Date.now();
  const timeline: { ms: number; main: boolean; files: boolean | null; composer: boolean }[] = [];
  let popAt: number | null = null;
  let stop = false;
  void (async () => {
    let last = "";
    while (!stop) {
      const files = await Window.getByLabel("files");
      const s = {
        ms: Date.now() - sent,
        main: await me.isFocused(),
        files: files ? await files.isFocused() : null,
        composer: document.activeElement === composer(),
      };
      const key = `${s.main}|${s.files}|${s.composer}`;
      if (key !== last) timeline.push(s);
      last = key;
      if (popAt === null && popout.panes.includes(P)) popAt = Date.now() - sent;
      for (const it of m.items)
        if (it.kind === "permission" && it.state === "pending") void answerPermission(P, it.id, "allow");
      await sleep(50);
    }
  })();

  const line = `# 키보드 되돌리기 ${Date.now()}`;
  say("sent", await sendMessage(P, `${DIR}/main.py 맨 아래에 \`${line}\` 한 줄을 Edit 도구로 한 번만 추가해. 끝나면 완료라고만 답해.`));
  // sendMessage leaves the composer focused, as typing Enter would.
  composer()?.focus();
  const done = await until(
    () => m.status === "idle" && m.items.some((it) => it.kind === "tool" && it.name === "Edit" && it.done),
    240_000,
    500,
  );
  await sleep(3000);
  stop = true;
  await sleep(200);
  // How long the main window was without the keyboard after the pop-out opened.
  let lostFor = 0;
  for (let i = 0; i < timeline.length; i++) {
    if (!timeline[i].main) lostFor += (timeline[i + 1]?.ms ?? Date.now() - sent) - timeline[i].ms;
  }
  say("after", {
    done,
    popMs: popAt,
    timeline,
    mainLostMs: lostFor,
    endMain: await me.isFocused(),
    endComposerActive: document.activeElement === composer(),
    paneInPopout: popout.panes.includes(P),
  });
  say("ready", { P });
}

if (import.meta.env.VITE_AMUX_E2E === "giveback" && label === "main") void runMain();
