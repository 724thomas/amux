// A new chat's conversation is named "<workspace>/<tab>" in Claude Code's own
// UI when its first message goes, not when the chat opens
// (VITE_AMUX_E2E=named):
//   empty:     a chat opened and closed without a message (nothing on disk);
//   named:     "claude/chat" and "시험/탭 1" in a trusted folder, one message;
//   untrusted: a folder nobody trusted (no naming, `--name` only);
//   twice:     "새 대화", then two messages at once (both wait for the naming
//              and land in the same conversation).
// Session ids and timings are reported; the transcripts are checked from
// outside. Reports go to the collector (e2e_collect.py), one JSON line each.
import { app, paneInfo } from "/src/lib/state.svelte.ts";
import { chats, closeChat, newConversation, openChat, sendMessage, setModel } from "/src/lib/chat/chat.svelte.ts";
import { createWorkspace, writePane } from "/src/lib/ipc.ts";

const POST = "http://127.0.0.1:5398/";
const MARK = "amux-e2e-named-4b2e";
const TRUSTED = `${__REPO__}/target/perf/ready-test`;
const EMPTY = `${__REPO__}/target/perf/ready-test-empty`;
const UNTRUSTED = `${__HOME__}/amux-named-untrusted-test`;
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
async function until(f: () => boolean, ms: number, step = 200): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return true;
    await sleep(step);
  }
  return false;
}

/** A new workspace in `dir` with its chat open and started (on haiku). */
async function chatIn(ws: string, tab: string, dir: string) {
  const before = new Set(app.snapshot?.panes.map((p) => p.id) ?? []);
  await createWorkspace(ws, tab);
  await until(() => (app.snapshot?.panes ?? []).some((p) => !before.has(p.id)), 30_000);
  const P = app.snapshot!.panes.find((p) => !before.has(p.id))!.id;
  await sleep(1500);
  await writePane(P, `cd ${dir}\r`);
  await until(() => paneInfo(P)?.meta.cwd === dir, 15_000);
  const t0 = Date.now();
  await openChat(P);
  const started = await until(() => {
    const st = chats.byPane[P]?.model.status;
    return st !== undefined && st !== "starting";
  }, 60_000);
  const openMs = Date.now() - t0;
  const m = chats.byPane[P]!.model;
  const haiku = m.models.find((o) => /haiku/i.test(`${o.value} ${o.displayName}`))?.value;
  if (haiku) setModel(P, haiku);
  await sleep(800);
  return { P, started, openMs };
}

const turns = (P: string) => chats.byPane[P]!.model.items.filter((i) => i.kind === "turn").length;

async function named(ws: string, tab: string, dir: string) {
  const { P, started, openMs } = await chatIn(ws, tab, dir);
  const m = chats.byPane[P]!.model;
  const idBeforeMessage = m.sessionId;
  const nameFirst = chats.byPane[P]!.nameFirst;
  // What Claude reports back (get_settings), not what was asked for.
  await until(() => m.effort !== null, 10_000);
  const effortAtOpen = m.effort;
  const t0 = Date.now();
  const sent = await sendMessage(P, "Reply with exactly: ok");
  const sendMs = Date.now() - t0;
  const done = await until(() => chats.byPane[P]!.model.status === "idle" && turns(P) >= 1, 120_000, 300);
  say("chat", {
    ws, tab, dir, started, openMs, idBeforeMessage, nameFirst, sent, sendMs,
    sessionId: chats.byPane[P]!.model.sessionId, done, status: chats.byPane[P]!.model.status,
    effortAtOpen, effortAfterNaming: chats.byPane[P]!.model.effort,
  });
  return P;
}

async function runMain() {
  window.addEventListener("error", (e) => say("error", String(e.message)));
  window.addEventListener("unhandledrejection", (e) => say("error", String(e.reason)));
  say("start");
  await until(() => app.snapshot !== null, 20_000);

  const empty = await chatIn("빈", "대화", EMPTY);
  await sleep(1500);
  await closeChat(empty.P);
  say("empty", { started: empty.started, openMs: empty.openMs, sessionId: chats.byPane[empty.P]?.model.sessionId ?? null });

  const P = await named("claude", "chat", TRUSTED);
  await named("시험", "탭 1", TRUSTED);
  await named("untrusted", "t", UNTRUSTED);

  // "새 대화", then two messages at once.
  await newConversation(P);
  await until(() => chats.byPane[P]?.model.status === "idle", 60_000);
  const t0 = Date.now();
  const [a, b] = await Promise.all([
    sendMessage(P, "Reply with exactly: one"),
    sendMessage(P, "Reply with exactly: two"),
  ]);
  const sendMs = Date.now() - t0;
  const done = await until(() => chats.byPane[P]!.model.status === "idle" && turns(P) >= 1 && chats.byPane[P]!.model.pendingTurns === 0, 180_000, 300);
  await sleep(1500);
  const m = chats.byPane[P]!.model;
  say("twice", {
    sent: [a, b], sendMs, done, sessionId: m.sessionId, status: m.status, turns: turns(P),
    users: m.items.filter((i) => i.kind === "user").length,
  });
  say("ready");
}

if (import.meta.env.VITE_AMUX_E2E === "named" && label === "main") void runMain();
