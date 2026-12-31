// Structured Claude chats, one per pane, and every action a chat view can take.
//
// Kept at module scope and keyed by pane id, for the same reason as
// `paneCommands` in state.svelte.ts: splitting or drag-moving a pane remounts
// its PaneView, and a conversation kept inside the component would be wiped
// by every split.
//
// The process side lives in src-tauri/src/chat.rs. This module builds every
// line sent to Claude (user messages, answers to permission cards, control
// requests) and feeds every line received into reducer.ts.
import { listen } from "@tauri-apps/api/event";
import {
  accountsCheck,
  chatAccount,
  chatHandback,
  chatNamedSession,
  chatRunning,
  chatStart,
  chatStop,
  chatWrite,
  sessionHistory,
  termAccount,
  termClaudeEnd,
  termClaudeLink,
  type AccountId,
  type ChatEventPayload,
  type ClaudeLink,
  type PaneId,
  type SubEntry,
} from "../ipc";
import { accountName, accountOf, agreedToMove, loadAccounts, takeAccounts } from "../accounts.svelte";
import { splitMessage } from "../schedule";
import { app, askClose, paneInfo, recordCommand, restoreOffer, SUBAGENT_SILENCE_MS, tabOfPane } from "../state.svelte";
import { subs } from "./subagentColumn.svelte.js";
import { lastTermOf } from "./subagentLinks.svelte";
import { running } from "./subagents";
import { initSubPanels } from "./subPanels.svelte";
import {
  applyExit,
  applyLine,
  applyStderr,
  createModel,
  noteCardAnswered,
  noteControlFailed,
  noteClosed,
  noteContext,
  noteControlSent,
  noteOtherAccount,
  noteSendFailed,
  noteUserSent,
  pushNotice,
  editedElsewhere,
  type ChatModel,
  type FileFeed,
} from "./reducer";
import { rememberWindow } from "./usage.svelte";

export interface ChatSession {
  /** The chat view is on screen, covering the pane's terminal. */
  open: boolean;
  /** Generation of the running process; null while none runs (or one starts). */
  gen: number | null;
  model: ChatModel;
  draft: string;
  /** The files panel: `auto` opens by itself when Claude starts changing a
   *  file, `closed` means the person closed it (it opens by itself again
   *  from their next message on, see `holdSeq`). */
  panel: "auto" | "open" | "closed";
  /** The request (`model.userSeq`) in which the person closed the panel or
   *  put it back from the pop-out window: until their next message the
   *  panel is left as they put it. -1: none. */
  holdSeq: number;
  /** When the running process was started (ms since the epoch), null when
   *  not known (adopted after a reload). The subagent column uses it to tell
   *  this run's subagents from ones an earlier run left unfinished. */
  startedMs: number | null;
  /** The chat took its conversation over from a terminal Claude it ended:
   *  closing the chat gives it back (`claude --resume` typed there). */
  tookOver: boolean;
  /** When the chat was last closed (ms), to tell whether a terminal Claude
   *  ran in the pane after it. */
  closedAt: number;
  /** The conversation so far, drawn above the chat's own turns, when the
   *  chat picked up a terminal Claude's session (null: none). */
  history: ChatHistory | null;
  /** The effort the person picked here, given to every (re)start as
   *  `--effort` so a restart keeps it. Starts at START_EFFORT. null:
   *  Claude's own setting. */
  effortPick: string | null;
  /** A new conversation not yet begun in Claude Code's own UI: its first
   *  message names it there first (see `nameBeforeFirst`). */
  nameFirst: boolean;
  /** The person wrote here themselves, or went on in the terminal under it,
   *  where they may have (see `runChat`). */
  wrote: boolean;
}

export interface ChatHistory {
  session: string;
  state: "loading" | "ready" | "error";
  entries: SubEntry[];
  /** Earlier entries left out. */
  omitted: number;
  /** Compacted: what came before is only a summary to Claude now. */
  compacted: boolean;
  error: string | null;
}

/** Every chat starts at max effort (the person's choice, 2026-12-08). As a
 *  start flag, not CLAUDE_CODE_EFFORT_LEVEL: that variable pins it for the
 *  whole session and the effort menu's live changes would do nothing; with
 *  the flag they still apply. `max` itself is a start flag only, Claude
 *  ignores it as a setting (claude 2.1.339, scripts/perf/effort-probe.py). */
const START_EFFORT = "max";

function newSession(model: ChatModel = createModel()): ChatSession {
  return {
    open: true,
    gen: null,
    model,
    draft: "",
    panel: "auto",
    holdSeq: -1,
    startedMs: null,
    tookOver: false,
    closedAt: 0,
    history: null,
    effortPick: START_EFFORT,
    nameFirst: false,
    wrote: false,
  };
}

// A short line over a pane: how the hand-over between terminal and chat went
// (or why it did not happen). Goes away by itself.
export const paneNotes = $state<{ byPane: Record<PaneId, { text: string; tone: "info" | "error"; seq: number }> }>({
  byPane: {},
});
let noteSeq = 0;
export function notePane(pane: PaneId, text: string, tone: "info" | "error" = "info", ms = 6000) {
  const seq = ++noteSeq;
  paneNotes.byPane[pane] = { text, tone, seq };
  setTimeout(() => {
    if (paneNotes.byPane[pane]?.seq === seq) delete paneNotes.byPane[pane];
  }, ms);
}

export const chats = $state<{ byPane: Record<PaneId, ChatSession> }>({ byPane: {} });

export function chatOf(pane: PaneId | null | undefined): ChatSession | undefined {
  return pane ? chats.byPane[pane] : undefined;
}

/** When the chats other than the one feeding `feed` last touched each file:
 *  a files panel takes those changes quietly (see FilesPanel `elsewhere`). */
export function editedBesides(feed: FileFeed): Record<string, number> {
  return editedElsewhere(
    Object.values(chats.byPane).map((s) => s.model),
    feed,
  );
}

export function chatOpen(pane: PaneId | null | undefined): boolean {
  return chatOf(pane)?.open === true;
}

// Lines that arrive while `chat_start` is still in flight, before we know the
// new process's generation. Plain (not reactive): nobody renders them.
const early = new Map<PaneId, ChatEventPayload[]>();
const starting = new Map<PaneId, Promise<void>>();

let seq = 0;
const requestId = (kind: string) => `amux-${kind}-${Date.now().toString(36)}-${++seq}`;

/** What ended a conversation amux began by itself (`runChat`). */
export type ChatEnd =
  /** It is done; the last `turn` in it says how that went. */
  | "turn"
  /** It went well, and a command still runs in the background. */
  | "left"
  /** So it did, but a subagent or the like there no longer says anything. */
  | "silent"
  /** Its Claude ended, or did not start. */
  | "exit"
  /** The person closed the chat, */
  | "closed"
  /** began another conversation in it, */
  | "new"
  /** started its Claude again (another effort), */
  | "restarted"
  /** or closed its tab. */
  | "gone";
/** The conversations somebody waits for the end of. */
const begun = new Map<
  ChatModel,
  {
    tell: (how: ChatEnd) => void;
    /** What is at work in the background, by kind; null: nothing was yet. */
    tasks: string[] | null;
    /** When its Claude last said anything, or was waiting for the person. */
    heard: number;
    /** When it was last looked at, whether it is over. */
    looked: number;
    /** When it is to be woken to go on, as it asked (`ScheduleWakeup`); 0: not. */
    wake: number;
    timer?: ReturnType<typeof setInterval>;
  }
>();
/** The first thing to end it is what ended it. */
function ended(m: ChatModel, how: ChatEnd) {
  const run = begun.get(m);
  begun.delete(m);
  clearInterval(run?.timer);
  run?.tell(how);
}

/** What `lookForEnd` reads in a line of Claude's. */
interface EndLine {
  type?: unknown;
  subtype?: unknown;
  tasks?: { task_type: string; ambient?: boolean }[];
  message?: { content?: string | { tool_use_id?: string }[] };
}

/** With a turn, the conversation is over too, unless it sent a subagent or a
 *  command to the background, or asked to be woken. The end of one starts
 *  another turn, some 20 ms after it or after the turn it came in the middle of;
 *  or none, when that turn took it in, or the person stopped it (claude
 *  2.1.358). So then it is over once none is left and nothing has followed, or
 *  once nothing was heard for half an hour when only commands are left (they say
 *  nothing, and a dev server never ends), for an hour with anything else (see
 *  SUBAGENT_SILENCE_MS). */
function lookForEnd(m: ChatModel, line: EndLine | null) {
  const run = begun.get(m);
  if (!run) return;
  run.heard = run.looked = Date.now();
  // A turn begins: it is awake. Before that time it is the person's.
  if (line?.subtype === "init" && run.heard > run.wake - 5000) run.wake = 0;
  const results = line?.type === "user" ? line.message?.content : null;
  for (const { tool_use_id = "" } of Array.isArray(results) ? results : []) {
    const call = m.items[m.toolIds[tool_use_id]];
    if (call?.kind !== "tool" || call.name !== "ScheduleWakeup" || call.isError) continue;
    // Claude Code makes it a minute at least, and an hour at most.
    const { stop, delaySeconds } = call.input as { stop?: boolean; delaySeconds: number };
    run.wake = stop ? 0 : run.heard + Math.min(Math.max(delaySeconds, 60), 3600) * 1000;
  }
  if (line?.subtype === "background_tasks_changed") {
    // `ambient`: Claude Code itself does not count it as work.
    run.tasks = (line.tasks ?? []).filter((t) => !t.ambient).map((t) => t.task_type);
  } else if (line?.type !== "result") return;
  const look = () => {
    const now = Date.now();
    // Not looked at for so long, the computer was asleep, and its Claude too.
    if (now - run.looked > 5 * 60_000) run.heard += now - run.looked;
    run.looked = now;
    const last = m.items.findLast((i) => i.kind === "turn");
    if (!last || m.pendingTurns > 0) return;
    const tasks = run.tasks ?? [];
    const commands = !run.wake && tasks.every((t) => t === "local_bash");
    const quiet = now - Math.max(run.heard, run.wake);
    if (!(tasks.length || run.wake) || !last.ok) ended(m, "turn");
    else if (m.status === "waiting") run.heard = now;
    else if (quiet > (commands ? 30 * 60_000 : SUBAGENT_SILENCE_MS)) ended(m, commands ? "left" : "silent");
  };
  clearInterval(run.timer);
  if (run.tasks || run.wake) run.timer = setInterval(look, 3000);
  else look();
}

function handle(s: ChatSession, ev: ChatEventPayload) {
  if (ev.kind === "line") {
    let obj: unknown;
    try {
      obj = JSON.parse(ev.data);
    } catch {
      return;
    }
    applyLine(s.model, obj);
    // A turn's end reports the model's context window: keep it for the
    // next chats on that model.
    if ((obj as { type?: unknown } | null)?.type === "result") {
      rememberWindow(s.model.ctxModel ?? s.model.model, s.model.ctxWindow);
    }
    lookForEnd(s.model, obj as EndLine | null);
  } else if (ev.kind === "stderr") {
    applyStderr(s.model, ev.data);
  } else if (ev.kind === "exit") {
    applyExit(s.model, ev.data);
    s.gen = null;
    ended(s.model, "exit");
  }
}

let listening: Promise<unknown> | null = null;

/** Start listening for chat output. Idempotent; called once at app start. */
export function initChats() {
  initSubPanels();
  listening ??= listen<ChatEventPayload>("chat:event", (e) => {
    const ev = e.payload;
    if (ev.kind === "exit") sending.delete(ev.gen);
    const s = chats.byPane[ev.pane];
    if (!s) return;
    if (s.gen === null) {
      const buf = early.get(ev.pane);
      if (buf && buf.length < 1000) buf.push(ev);
      return;
    }
    if (ev.gen === s.gen) handle(s, ev);
  });
  return listening;
}

/** The engine flag says this pane shows a chat, but this webview has no
 *  record of it. Either the page was reloaded: re-attach to the running
 *  process (Claude still holds the conversation; only the drawn history is
 *  gone). Or no process runs: the pane was a chat when amux last closed (a
 *  restored session), so the chat opens again, on the pane's conversation
 *  when it has one (drawn above from its transcript), else a new one. */
const adopting = new Set<PaneId>();
export async function adoptChat(pane: PaneId) {
  if (chats.byPane[pane] || adopting.has(pane)) return;
  adopting.add(pane);
  try {
    const gen = await chatRunning(pane);
    if (chats.byPane[pane]) return;
    if (gen == null) {
      await paneReady(pane);
      if (chats.byPane[pane]) return;
      const session = paneInfo(pane)?.claude_session ?? null;
      if (session) takeOver(pane, session, false);
      else chats.byPane[pane] = newSession();
      chats.byPane[pane].open = true;
      // The restore card's effort is for every Claude pane it brings back. The
      // engine puts it on the `claude --resume` line it types into terminal
      // panes, but skips chat panes (they come back here), so a chat pane
      // takes the card's pick here. null ("설정 그대로"): the chat's default.
      if (restoreOffer.effort) chats.byPane[pane].effortPick = restoreOffer.effort;
      await startProcess(pane, session);
      return;
    }
    const model = createModel();
    model.status = "idle";
    model.account = paneInfo(pane)?.claude_account ?? null;
    chats.byPane[pane] = { ...newSession(model), gen };
    pushNotice(
      chats.byPane[pane].model,
      "info",
      "화면을 다시 불러와서 이전 대화 내용은 여기에 보이지 않습니다. Claude 는 대화를 그대로 기억하고 있으니 이어서 쓰면 됩니다.",
    );
  } catch {
    // The pane may be gone already; nothing to adopt.
  } finally {
    adopting.delete(pane);
  }
}

/** A pane just made (or restored): wait until it is in the snapshot with its
 *  folder known, so a chat starts there rather than in the home folder. At
 *  most a few seconds; then go on with what is known. */
async function paneReady(pane: PaneId) {
  for (let i = 0; i < 100 && !paneInfo(pane)?.meta.cwd; i++) await new Promise((r) => setTimeout(r, 30));
}

/** Open the chat in the first pane of a tab just made (the "기본 채팅 모드"
 *  setting): wait for the tab to show up in the snapshot, then for its pane. */
export async function openChatInNewTab(findPane: () => PaneId | null) {
  let pane: PaneId | null = null;
  for (let i = 0; i < 100 && !(pane = findPane()); i++) await new Promise((r) => setTimeout(r, 30));
  if (!pane) return;
  await paneReady(pane);
  await openChat(pane);
}

/** `--permission-mode` spells "default" as "manual". */
function flagMode(mode: string | null): string | null {
  if (!mode) return null;
  return mode === "default" ? "manual" : mode;
}

/** What a new conversation in `pane` is called: "<workspace>/<tab>", the
 *  names on screen (a tab nobody named is "탭 1" and so on). */
function chatName(pane: PaneId): string | null {
  const ws = app.snapshot?.workspaces.find((w) => w.id === paneInfo(pane)?.workspace);
  const tab = tabOfPane(pane);
  return ws && tab ? `${ws.name}/${tab.name}` : null;
}

/** A new conversation for `pane`, begun in Claude Code's own UI under its
 *  name so that `claude --resume` lists it; null when that did not work out. */
async function namedSession(pane: PaneId, name: string): Promise<string | null> {
  try {
    return await chatNamedSession(pane, name);
  } catch {
    return null; // an older backend, or the pane is gone
  }
}

const naming = new Map<PaneId, Promise<void>>();

/** Before the first message of a new conversation: begin the conversation in
 *  Claude Code's own UI under "<workspace>/<tab>" so that `claude --resume`
 *  lists it, and carry it on in a fresh chat process (the running one has no
 *  conversation yet, nothing is lost). Only now, not when the chat opens: a
 *  chat closed without a message leaves nothing in that list. When it does
 *  not work out (a folder nobody trusted, say), the running process stays,
 *  started with `--name`. Messages sent meanwhile wait for it. */
function nameBeforeFirst(pane: PaneId, s: ChatSession): Promise<void> {
  const pending = naming.get(pane);
  if (pending) return pending;
  const m = s.model;
  if (!s.nameFirst || m.sessionId) return Promise.resolve();
  s.nameFirst = false;
  const name = chatName(pane);
  if (!name) return Promise.resolve();
  const run = (async () => {
    const before = m.status;
    m.status = "starting";
    const from = await namedSession(pane, name);
    // "새 대화" meanwhile: that conversation is another one, leave it be.
    if (from && s.model === m && !m.sessionId) {
      // Known before the start below can fail: reopening the chat then
      // continues this named conversation instead of naming another.
      m.sessionId = from;
      await startProcess(pane, from);
    } else if (m.status === "starting") {
      m.status = before;
    }
  })();
  naming.set(pane, run);
  void run.finally(() => naming.delete(pane));
  return run;
}

/** `account` is the one the pane is on, which `chat_start` reads itself; it is
 *  given only when the snapshot does not know it yet (just switched). */
function startProcess(
  pane: PaneId,
  resume: string | null,
  account: AccountId = paneInfo(pane)?.claude_account ?? null,
): Promise<void> {
  const pending = starting.get(pane);
  if (pending) return pending;
  const s = chats.byPane[pane];
  if (!s) return Promise.resolve();
  // Work in the background goes with the process it is in.
  if (s.model.userSeq > 0) ended(s.model, "restarted");
  const run = (async () => {
    s.gen = null;
    s.model.status = "starting";
    s.model.account = account;
    s.model.exitCode = null;
    early.set(pane, []);
    try {
      const startedMs = Date.now();
      // Every new conversation comes through here (a first chat, "새 대화",
      // a restored chat pane that had none). Its first message names it in
      // Claude Code's own UI (nameBeforeFirst); till then, and for good where
      // that does not work out, `--name` carries the name.
      if (resume === null) s.nameFirst = true;
      const gen = await chatStart(pane, {
        resume,
        name: resume === null ? chatName(pane) : null,
        model: s.model.model,
        permissionMode: flagMode(s.model.permissionMode),
        effort: s.effortPick,
      });
      s.gen = gen;
      s.startedMs = startedMs;
      const buf = early.get(pane) ?? [];
      early.delete(pane);
      if (!s.open) {
        // Closed again while it was starting: don't leave it running unseen.
        s.gen = null;
        noteClosed(s.model);
        await chatStop(pane);
        return;
      }
      for (const ev of buf) if (ev.gen === gen && s.gen === gen) handle(s, ev);
      // The handshake fills the model picker, and the settings tell the
      // effort in use (no model call, nothing billed).
      if (s.gen === gen) await control(pane, { subtype: "initialize" });
      if (s.gen === gen) await control(pane, { subtype: "get_settings" });
    } catch (e) {
      early.delete(pane);
      s.model.status = "exited";
      // `OTHER_ACCOUNT` in src-tauri/src/accounts.rs.
      const other = String(e).match(/^other-account:(.*)$/);
      if (other) noteOtherAccount(s.model, other[1]);
      else pushNotice(s.model, "error", `채팅을 시작하지 못했습니다: ${e}`);
      ended(s.model, "exit");
    }
  })();
  starting.set(pane, run);
  void run.finally(() => starting.delete(pane));
  return run;
}

/** Panes whose terminal conversation is being handed to the chat, or that are
 *  changing accounts. */
const handing = new Set<PaneId>();

/** Subagents of `session` still work in `pane`. One sent off in the background
 *  does while the main conversation waits for input, and ending its Claude
 *  would end it too. */
function agentsBusy(pane: PaneId, session: string | null): boolean {
  const col = subs.byPane[pane];
  return session !== null && col?.session === session && col.agents.some(running);
}

/** Why the Claude in `pane`'s terminal must not be ended now; null: it may. */
function termBusy(pane: PaneId, link: ClaudeLink): string | null {
  const status = paneInfo(pane)?.status;
  if (link.status !== "idle" || status === "processing" || status === "waiting") {
    return "터미널의 Claude 가 일하는 중이라";
  }
  return agentsBusy(pane, link.session) ? "터미널의 Claude 가 맡긴 서브에이전트가 아직 일하는 중이라" : null;
}

/** Show the chat in `pane`, starting Claude if it isn't running. The pane's
 *  conversation goes on in it, the same session:
 *    a Claude Code running in the terminal under the chat is ended (only
 *    while it waits for input) and its session continues here;
 *    one that ran and ended after the chat was last closed is picked up;
 *    otherwise the chat's own conversation continues (as before). */
export async function openChat(pane: PaneId) {
  const before = chats.byPane[pane];
  if (before && before.gen !== null) {
    before.open = true;
    return;
  }
  if (handing.has(pane)) return;
  handing.add(pane);
  try {
    let link: ClaudeLink | null = null;
    try {
      link = await termClaudeLink(pane);
    } catch {
      link = null; // an older backend
    }
    if (link) {
      const why = termBusy(pane, link);
      if (why) {
        notePane(pane, `${why} 채팅으로 넘기지 않았습니다. 끝난 뒤 다시 눌러 주세요.`, "error");
        return;
      }
      notePane(pane, "터미널의 Claude 대화를 채팅으로 넘겨받는 중…", "info", 15000);
      try {
        await termClaudeEnd(pane, link.session);
      } catch (e) {
        notePane(pane, `채팅으로 넘기지 못했습니다: ${e}`, "error");
        return;
      }
      takeOver(pane, link.session, true);
      delete paneNotes.byPane[pane];
    } else {
      const seen = lastTermOf(pane);
      if (seen && seen.at > (before?.closedAt ?? 0)) takeOver(pane, seen.session, false);
    }
    let s = chats.byPane[pane];
    if (!s) {
      chats.byPane[pane] = newSession();
      s = chats.byPane[pane];
    }
    s.open = true;
    if (s.gen !== null) return;
    await startProcess(pane, s.model.sessionId);
  } finally {
    handing.delete(pane);
  }
}

/** The chat continues `session`, a terminal Claude's: a fresh model on it
 *  (the model and mode picks kept), and the conversation so far loaded from
 *  its transcript to draw above. `ended`: we ended that Claude, so closing
 *  the chat gives the conversation back to the terminal. */
function takeOver(pane: PaneId, session: string, ended: boolean) {
  const old = chats.byPane[pane];
  const model = createModel();
  if (old) {
    model.model = old.model.model;
    model.permissionMode = old.model.permissionMode;
    model.models = old.model.models;
    model.commands = old.model.commands;
  }
  model.sessionId = session;
  chats.byPane[pane] = {
    ...newSession(model),
    effortPick: old?.effortPick ?? START_EFFORT,
    draft: old?.draft ?? "",
    panel: old?.panel ?? "auto",
    closedAt: old?.closedAt ?? 0,
    tookOver: ended,
    wrote: old?.wrote ?? false,
    history: { session, state: "loading", entries: [], omitted: 0, compacted: false, error: null },
  };
  const s = chats.byPane[pane];
  sessionHistory(session).then(
    (h) => {
      if (s.history?.session !== session) return;
      s.history = { ...s.history, state: "ready", entries: h.entries, omitted: h.omitted, compacted: h.compacted };
      // How full the context already is, until the chat's own first reply.
      if (h.lastReply && s.model.ctxTokens === null) noteContext(s.model, h.lastReply);
    },
    (e) => {
      if (s.history?.session !== session) return;
      s.history = { ...s.history, state: "error", error: String(e) };
    },
  );
}

/** End the chat process and hand the pane back to its terminal. The drawn
 *  conversation stays, so reopening continues where it left off. */
export async function closeChat(pane: PaneId) {
  const s = chats.byPane[pane];
  // Taken over from the terminal's Claude: give the conversation back there.
  const giveBack = s?.tookOver ? s.model.sessionId : null;
  if (s) {
    ended(s.model, "closed");
    s.open = false;
    s.wrote = true;
    s.closedAt = Date.now();
    s.tookOver = false;
    // Forget the process now; its late `exit` line then finds no match.
    if (s.gen !== null) {
      s.gen = null;
      noteClosed(s.model);
    }
  }
  if (giveBack) {
    try {
      const typed = await chatHandback(pane, giveBack);
      if (!typed) {
        notePane(
          pane,
          `터미널이 다른 일을 하고 있어 Claude 를 다시 열지 않았습니다. 이어 하려면 claude --resume ${giveBack}`,
          "info",
          15000,
        );
      }
    } catch (e) {
      notePane(pane, `터미널에서 대화를 다시 열지 못했습니다: ${e}`, "error");
    }
    return;
  }
  try {
    await chatStop(pane);
  } catch {
    // Pane already gone.
  }
}

export function toggleChat(pane: PaneId | null | undefined) {
  if (!pane) return;
  if (chatOpen(pane)) void closeChat(pane);
  else void openChat(pane);
}

/** Start over with an empty conversation in the same pane. */
export async function newConversation(pane: PaneId) {
  const s = chats.byPane[pane];
  if (!s) return openChat(pane);
  ended(s.model, "new");
  const keep = { model: s.model.model, permissionMode: s.model.permissionMode, models: s.model.models, commands: s.model.commands };
  try {
    await chatStop(pane);
  } catch {
    // ignore
  }
  const fresh = createModel();
  fresh.model = keep.model;
  fresh.permissionMode = keep.permissionMode;
  fresh.models = keep.models;
  fresh.commands = keep.commands;
  s.model = fresh;
  s.gen = null;
  s.open = true;
  // Its requests count from 0 again.
  s.holdSeq = -1;
  // A new conversation: nothing taken over any more, nothing to give back.
  s.history = null;
  s.tookOver = false;
  await startProcess(pane, null);
}

/** Why `pane`'s Claude cannot change accounts now; null when it can. The
 *  account is fixed when a Claude starts, so changing it ends the running one,
 *  and that must not cut anything off. */
export function chatBusy(pane: PaneId, m: ChatModel): string | null {
  if (m.status === "starting") return "Claude 를 시작하는 중이라";
  if (m.status !== "exited" && (m.status !== "idle" || m.pendingTurns > 0)) return "Claude 가 일하는 중이라";
  return agentsBusy(pane, m.sessionId) ? "Claude 가 맡긴 서브에이전트가 아직 일하는 중이라" : null;
}

/** The conversation goes to another account from now on, the files Claude read
 *  along with it. Asked once for each pair of accounts, as Claude Code does in
 *  its own UI. */
async function agreeToMove(from: AccountId, to: AccountId): Promise<boolean> {
  // Somebody else may have been signed in there from a terminal: an earlier yes
  // was not about them, and the question has to name them.
  await loadAccounts();
  if (agreedToMove(from, to)) return true;
  await accountsCheck(to).then(takeAccounts, () => {});
  const email = accountOf(to)?.login?.email;
  return askClose(
    `이 대화를 '${accountName(to)}' 계정으로 이어 갈까요?`,
    `지금까지 나눈 대화와 Claude 가 읽은 파일 내용이 ${email ? `${email} ` : "그 "}계정으로 보내집니다. ` +
      `확인하면 다음부터 '${accountName(from)}' → '${accountName(to)}' 전환은 다시 묻지 않습니다.`,
  );
}

/** Put `pane` on another Claude account (null: the person's own login), its
 *  conversation going on there: the chat's when the chat is on screen, else
 *  the terminal's. Only this pane changes. `then` is sent to the chat once it
 *  runs again. */
export async function switchAccount(pane: PaneId, to: AccountId, then?: string) {
  const from = paneInfo(pane)?.claude_account ?? null;
  if (to === from || handing.has(pane)) return;
  const look = async () => {
    const s = chats.byPane[pane];
    const m = s?.open ? s.model : null;
    const link = m ? null : await termClaudeLink(pane);
    return {
      chat: m !== null,
      session: m ? m.sessionId : (link?.session ?? null),
      busy: m ? chatBusy(pane, m) : link && termBusy(pane, link),
    };
  };
  handing.add(pane);
  try {
    let now = await look();
    if (!now.busy && now.session) {
      if (!(await agreeToMove(from, to))) return;
      // A background task that ended may have set it to work while the question
      // stood there.
      now = await look();
    }
    if (now.busy) {
      notePane(pane, `${now.busy} 계정을 바꾸지 않았습니다. 끝난 뒤 다시 골라 주세요.`, "error");
      return;
    }
    if (now.chat) {
      await chatAccount(pane, to, now.session);
      await startProcess(pane, now.session, to);
    } else {
      await termAccount(pane, to, now.session);
    }
    notePane(pane, `이 칸은 이제 '${accountName(to)}' 계정으로 Claude 를 씁니다.`);
    void loadAccounts(); // the pair just agreed to
  } catch (e) {
    notePane(pane, `계정을 바꾸지 못했습니다: ${e}`, "error", 12000);
    return;
  } finally {
    handing.delete(pane);
  }
  if (then) await sendMessage(pane, then);
}

/** The person's answer on the card about a conversation another account
 *  started: carry it on with `account`, the pane's own or the one it began on. */
export async function carryOn(pane: PaneId, account: AccountId) {
  const s = chats.byPane[pane];
  if (!s || s.gen !== null) return;
  // Only with the pane's own does it go somewhere new: that is the yes to
  // remember.
  const stays = account === (paneInfo(pane)?.claude_account ?? null);
  try {
    await chatAccount(pane, account, stays ? s.model.sessionId : null);
  } catch (e) {
    pushNotice(s.model, "error", `이어 가지 못했습니다: ${e}`);
    return;
  }
  await startProcess(pane, s.model.sessionId, account);
}

/** Restart a chat whose process ended, continuing the same conversation. */
export async function restartChat(pane: PaneId) {
  const s = chats.byPane[pane];
  if (!s || s.gen !== null) return;
  await startProcess(pane, s.model.sessionId);
}

/** The last line on its way to each running Claude, by `gen`. The app takes every
 *  call by itself, so the next one would get ahead of a line that is still to be
 *  read. */
const sending = new Map<number, Promise<void>>();

async function write(pane: PaneId, obj: unknown): Promise<void> {
  const gen = chats.byPane[pane]?.gen ?? null;
  if (gen === null) throw new Error("채팅이 실행 중이 아닙니다");
  const line = JSON.stringify(obj);
  const sent = (sending.get(gen) ?? Promise.resolve()).then(() => chatWrite(pane, gen, line));
  sending.set(
    gen,
    sent.catch(() => {}),
  );
  await sent;
}

/** `note`: what the answer should be read as, when the subtype alone does not
 *  say (it is kept with the request id until the answer comes). */
async function control(pane: PaneId, request: { subtype: string } & Record<string, unknown>, note?: string) {
  const s = chats.byPane[pane];
  if (!s) return false;
  const id = requestId(request.subtype);
  noteControlSent(s.model, id, note ?? request.subtype);
  try {
    await write(pane, { type: "control_request", request_id: id, request });
    return true;
  } catch (e) {
    noteControlFailed(s.model, id, String(e));
    return false;
  }
}

async function respond(pane: PaneId, id: string, response: Record<string, unknown>) {
  const s = chats.byPane[pane];
  try {
    await write(pane, {
      type: "control_response",
      response: { subtype: "success", request_id: id, response },
    });
  } catch (e) {
    if (s) pushNotice(s.model, "error", `응답을 보내지 못했습니다: ${e}`);
  }
}

/** Send one message of the person's. Starts (or restarts) Claude first when
 *  needed, and names a new conversation before its first message
 *  (nameBeforeFirst); while a turn runs, the message queues and runs right
 *  after it. */
export async function sendMessage(pane: PaneId, text: string): Promise<boolean> {
  const s = chats.byPane[pane];
  const body = text.trim();
  if (!s || !body) return false;
  s.wrote = true;
  // `gen` is known a moment before the start is over: who waited for that
  // (`runChat`) goes first.
  if (s.gen === null || starting.has(pane)) await startProcess(pane, s.model.sessionId);
  if (s.gen === null) return false;
  await nameBeforeFirst(pane, s);
  if (s.gen === null) return false;
  return post(pane, s, body);
}

/** Hand a message to the Claude that runs. */
async function post(pane: PaneId, s: ChatSession, body: string): Promise<boolean> {
  noteUserSent(s.model, body);
  try {
    await write(pane, { type: "user", message: { role: "user", content: body } });
    // Into the pane's command log too, the one the terminal's typed commands
    // go to: the strip at the top shows it in either mode. Only once sent: a
    // failed send puts the text back in the composer to send again. Without
    // the outputs a schedule attaches to its task.
    recordCommand(pane, splitMessage(body).task);
    return true;
  } catch (e) {
    noteSendFailed(s.model, String(e));
    return false;
  }
}

/** Begin a conversation in a pane just made, with nobody at the keyboard:
 *  `text` is its first message. Resolves when it has ended. */
export async function runChat(
  pane: PaneId,
  setup: { model: string | null; permissionMode: string; effort: string },
  text: string,
): Promise<{ model: ChatModel; how: ChatEnd }> {
  await paneReady(pane);
  // As if the files panel had been closed in this request: nobody asked for
  // it to open.
  const fresh = { ...createModel(), model: setup.model, permissionMode: setup.permissionMode };
  chats.byPane[pane] = { ...newSession(fresh), effortPick: setup.effort, holdSeq: 1 };
  const s = chats.byPane[pane];
  const m = s.model;
  const end = new Promise<ChatEnd>((tell) => begun.set(m, { tell, tasks: null, heard: 0, looked: 0, wake: 0 }));
  await startProcess(pane, null);
  if (s.gen !== null) await nameBeforeFirst(pane, s);
  // Not when something ended it meanwhile. What the person wrote meanwhile
  // waits for the naming too, and goes after this.
  if (!begun.has(m) || s.gen === null || !(await post(pane, s, text.trim()))) ended(m, "exit");
  let how = await end;
  if (how === "exit") {
    // Closing a tab ends its Claude too, and that may be heard of first.
    await new Promise((r) => setTimeout(r, 500));
    if (!paneInfo(pane)) how = "gone";
  }
  return { model: m, how };
}

export type PermissionChoice = "allow" | "allowRemember" | "deny";

export async function answerPermission(pane: PaneId, itemId: number, choice: PermissionChoice) {
  const s = chats.byPane[pane];
  const item = s?.model.items[itemId];
  if (!s || !item || item.kind !== "permission" || item.state !== "pending") return;
  const input = JSON.parse(JSON.stringify(item.input));
  const suggestions = JSON.parse(JSON.stringify(item.suggestions));
  const response: Record<string, unknown> =
    choice === "deny"
      ? { behavior: "deny", message: "The user denied this tool use in the amux chat view." }
      : choice === "allowRemember" && suggestions.length > 0
        ? { behavior: "allow", updatedInput: input, updatedPermissions: suggestions }
        : { behavior: "allow", updatedInput: input };
  noteCardAnswered(s.model, itemId, choice === "deny" ? "denied" : "allowed");
  await respond(pane, item.requestId, response);
}

/** `answers` maps each question's text to the chosen label(s); null skips. */
export async function answerQuestion(pane: PaneId, itemId: number, answers: Record<string, string> | null) {
  const s = chats.byPane[pane];
  const item = s?.model.items[itemId];
  if (!s || !item || item.kind !== "question" || item.state !== "pending") return;
  const input = JSON.parse(JSON.stringify(item.input));
  const response: Record<string, unknown> = answers
    ? { behavior: "allow", updatedInput: { ...input, answers } }
    : { behavior: "deny", message: "The user skipped these questions." };
  noteCardAnswered(s.model, itemId, answers ? "answered" : "skipped", answers ?? undefined);
  await respond(pane, item.requestId, response);
}

export function interrupt(pane: PaneId) {
  const s = chats.byPane[pane];
  if (!s || s.gen === null || s.model.interrupting) return;
  void control(pane, { subtype: "interrupt" });
}

export function setModel(pane: PaneId, model: string) {
  void control(pane, { subtype: "set_model", model });
}

export function setPermissionMode(pane: PaneId, mode: string) {
  void control(pane, { subtype: "set_permission_mode", mode });
}

/** Effort levels a running chat changes live; `max` is a start flag only
 *  (Claude ignores it as a setting, checked against claude 2.1.319). */
const LIVE_EFFORT = new Set(["low", "medium", "high", "xhigh"]);

/** Change how hard Claude thinks, from its next answer on. low..xhigh go to
 *  the running process (`apply_flag_settings`); `max` restarts it on the same
 *  conversation with `--effort max`, which only happens between turns. The
 *  pick is kept for later restarts either way, and the picker shows what
 *  Claude reports back (`get_settings`), not what was asked. */
export async function setEffort(pane: PaneId, level: string) {
  const s = chats.byPane[pane];
  if (!s || s.gen === null || level === s.model.effort) return;
  if (LIVE_EFFORT.has(level)) {
    s.effortPick = level;
    // Its success answer sets the picker (see the `effort:` note in the reducer).
    await control(pane, { subtype: "apply_flag_settings", settings: { effortLevel: level } }, `effort:${level}`);
    return;
  }
  if (level !== "max") return;
  const m = s.model;
  if (m.status !== "idle" || m.pendingTurns > 0) {
    pushNotice(m, "info", "max 는 Claude 를 다시 시작해야 적용됩니다. 지금 차례가 끝난 뒤 다시 골라 주세요.");
    return;
  }
  s.effortPick = level;
  // Same conversation, new process: chat_start ends the old one, whose late
  // lines carry the old generation and are dropped.
  await startProcess(pane, m.sessionId);
}

/** Drop the chats of panes that no longer exist (the processes are already
 *  stopped by the app when their pane closes). */
export function pruneChats(alive: Set<PaneId>) {
  for (const id of Object.keys(chats.byPane)) {
    if (alive.has(id)) continue;
    ended(chats.byPane[id].model, "gone");
    delete chats.byPane[id];
  }
}

// Keyboard routing: a chat view registers how to focus its composer, so an
// active-pane change by any means lands the keyboard in the chat, not in the
// terminal hidden under it.
const chatFocus = new Map<PaneId, () => void>();

export function registerChatFocus(pane: PaneId, focus: () => void): () => void {
  chatFocus.set(pane, focus);
  return () => {
    if (chatFocus.get(pane) === focus) chatFocus.delete(pane);
  };
}

/** Focus the pane's chat composer. False when the pane shows no chat. */
export function focusChat(pane: PaneId | null | undefined): boolean {
  if (!pane || !chatOpen(pane)) return false;
  const focus = chatFocus.get(pane);
  if (!focus) return false;
  focus();
  return true;
}
