// Scheduled runs ("예약"), run from here while amux is open: watches the clock,
// runs the command that comes first, starts Claude in a tab behind what is on
// screen, and writes down how each one ended. What a schedule is and when it is
// due is in schedule.ts; the dialog is SchedulesDialog.svelte.
import { accountOf, loadAccounts } from "./accounts.svelte";
import { chatBusy, chatOf, runChat, type ChatEnd } from "./chat/chat.svelte";
import { LIMIT_LABEL, STALE_AFTER_SEC } from "./chat/meter";
import { isPopped } from "./chat/popout.svelte";
import type { ChatModel } from "./chat/reducer";
import {
  closeTab,
  focusPane,
  folderExists,
  openTab,
  scheduleAlert,
  scheduleCommand,
  schedulesLoad,
  schedulesSave,
  type ClaudeUsage,
  type PaneId,
} from "./ipc";
import {
  addRun,
  composeMessage,
  dateOf,
  daysBetween,
  due,
  LATE,
  missedWhy,
  outcomeText,
  sameEnd,
  startOf,
  timeOf,
  whenText,
  type Job,
  type Outcome,
  type Plan,
  type Run,
  type SchedulesFile,
} from "./schedule";
import { app, historySearch, paneInfo, paneOnScreen, restoreOffer, tabOfPane, tabPanes } from "./state.svelte";

export const schedules = $state<{
  /** The file is read; until then the lists are empty. */
  ready: boolean;
  /** This amux runs them. False: another one does, here they are only shown. */
  owner: boolean;
  /** Nothing runs until the person has brought back the last arrangement or
   *  made a workspace: a tab opened before that would be saved over it. */
  held: boolean;
  /** What to tell the person about the file, "" when it is fine. */
  note: string;
  jobs: Job[];
  /** Newest first. */
  runs: Run[];
}>({ ready: false, owner: false, held: false, note: "", jobs: [], runs: [] });

/** The workspace the tabs of the runs are in. */
const WORKSPACE = "예약";
/** When amux was started: it was not there for what was planned before. */
const launched = Date.now();
const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// ---- the file ----

/** Read the file and start watching the clock. After the state and the
 *  accounts are loaded (App.svelte). */
export async function initSchedules(): Promise<void> {
  schedules.held = restoreFirst();
  await load();
  setInterval(watch, 1000);
  // The amux that runs them may be gone by now, and has changed them until then.
  setInterval(() => {
    if (!schedules.owner) void load();
  }, 30_000);
}

async function load() {
  try {
    const { owner, data, note } = await schedulesLoad();
    const file = data as SchedulesFile | null;
    const known = file === null || file.version === 1;
    schedules.jobs = (known && file?.jobs) || [];
    schedules.runs = (known && file?.runs) || [];
    schedules.note = known ? note : "이 amux가 읽을 수 없는 새 형식의 예약 파일이 있어 예약을 실행하지 않습니다. amux를 새 버전으로 올려 주세요.";
    schedules.owner = owner && known;
  } catch (e) {
    schedules.note = `예약 파일을 읽지 못했습니다: ${e}`;
  }
  schedules.ready = true;
  if (!schedules.owner) return;
  const cut = schedules.runs.filter((r) => r.outcome === "running");
  for (const run of cut) {
    Object.assign(run, { outcome: "cut", why: "" });
    // Its tab is still there when only the page was loaded again, and is a chat
    // like any other from now on.
    if (run.pane) void scheduleAlert(run.pane, null, "", "");
  }
  if (cut.length) await save();
}

const UNSAVED = "예약을 저장하지 못했습니다";
let saving = Promise.resolve();
/** One after the other, each as things are when its turn comes. */
function save(): Promise<void> {
  saving = saving.then(async () => {
    if (!schedules.owner) return;
    try {
      await schedulesSave({ version: 1, jobs: schedules.jobs, runs: schedules.runs } satisfies SchedulesFile);
      if (schedules.note.startsWith(UNSAVED)) schedules.note = "";
    } catch (e) {
      schedules.note = `${UNSAVED}: ${e}`;
    }
  });
  return saving;
}

/** Keep a new schedule (`id` null) or a changed one; its id. */
export async function saveJob(id: string | null, plan: Plan): Promise<string> {
  const now = Date.now();
  let job = schedules.jobs.find((j) => j.id === id);
  if (job) {
    if (whenText(job.when) !== whenText(plan.when)) job.handled = now;
    // Something else is compared from now on.
    if (job.command !== plan.command || job.folder !== plan.folder) job.base = null;
    Object.assign(job, plan);
  } else {
    job = { ...plan, id: newId(), handled: now, base: null };
    schedules.jobs.push(job);
  }
  await save();
  return job.id;
}

export async function deleteJob(id: string): Promise<void> {
  schedules.jobs = schedules.jobs.filter((j) => j.id !== id);
  await save();
}

// ---- the clock ----

const restoreFirst = () => restoreOffer.summary !== null && !app.snapshot?.workspaces.length;

/** Every second. */
function watch() {
  schedules.held &&= restoreFirst();
  if (!schedules.owner) return;
  if (look()) void save();
  if (schedules.held) return;
  for (const job of schedules.jobs) {
    // The clock was ahead and has been set right. Not when it goes back by
    // seconds: a time that was just dealt with would come around again.
    if (job.handled > Date.now() + 60_000) {
      job.handled = Date.now();
      void save();
    }
    const d = due(job.when, job.handled, Date.now());
    if (!d) continue;
    job.handled = d.at;
    if (d.missed) {
      const why = missedWhy(job.when, d.until >= launched);
      add(job, "missed", { planned: d.from, until: d.until, count: d.missed, why });
    }
    if (d.run && !runningOf(job.id)) {
      void run(job, d.at);
      continue;
    }
    if (d.run) add(job, "overlap", { planned: d.at });
    void save();
  }
}

/** Take down what the person did with the runs whose tab is still there. True:
 *  there is something new. */
function look(): boolean {
  let news = false;
  for (const run of schedules.runs) {
    const pane = paneOf(run);
    // With its chat closed, or another one begun, the tab is the person's.
    const chat = chatOf(pane ?? run.pane);
    if (!chat) continue;
    const going = run.outcome === "running";
    const session = going ? chat.model.sessionId : run.session;
    const typed = run.typed || chat.wrote;
    const seen = run.seen || (!going && !!pane && paneOnScreen(pane) && document.hasFocus());
    if (session === run.session && typed === run.typed && seen === run.seen) continue;
    Object.assign(run, { session, typed, seen });
    news = true;
  }
  return news;
}

// ---- the record ----

function add(job: Job, outcome: Outcome, rest: Partial<Run>): string {
  const run: Run = {
    id: newId(),
    job: job.id,
    name: job.name,
    outcome,
    why: "",
    planned: null,
    started: null,
    count: 1,
    until: null,
    denied: 0,
    session: null,
    pane: null,
    seen: false,
    typed: false,
    ...rest,
  };
  schedules.runs = addRun(schedules.runs, run);
  return run.id;
}

/** Looked up each time: `addRun` puts other objects in the list. A run that is
 *  going on is always there. */
const runOf = (id: string) => schedules.runs.find((r) => r.id === id)!;

/** The run of this schedule that is going on. */
export function runningOf(id: string): Run | undefined {
  return schedules.runs.find((r) => r.job === id && r.outcome === "running");
}

/** Whether a run waits for the person's answer. Its chat knows: the pane is no
 *  longer `waiting` once they have looked at it. */
export function waiting(run: Run): boolean {
  return run.outcome === "running" && chatOf(run.pane)?.model.status === "waiting";
}

/** The pane that shows the run's conversation: its own, unless the person has
 *  begun another one there; after a restart of amux, the restored one. */
function paneOf(run: Run): PaneId | undefined {
  const chat = chatOf(run.pane);
  if (run.pane && chat?.open && (run.outcome === "running" || chat.model.sessionId === run.session)) return run.pane;
  return run.session === null ? undefined : app.snapshot?.panes.find((p) => p.claude_session === run.session)?.id;
}

/** 열기: its tab, or the conversation in the history viewer when the tab is gone. */
export function openRun(run: Run): void {
  const pane = paneOf(run);
  if (pane) {
    void focusPane(pane);
  } else {
    historySearch.session = run.session;
    historySearch.open = true;
  }
}

// ---- one run ----

/** 지금 한 번 실행: at once, even when nothing changed. */
export function runNow(id: string): void {
  const job = schedules.jobs.find((j) => j.id === id);
  if (job && schedules.owner && !schedules.held && !runningOf(id)) void run(job, null);
}

/** What a run came to. */
interface End {
  outcome: Outcome;
  why: string;
  /** Nobody needs to hear of it. */
  quiet?: boolean;
}

/** `planned` null: the person ran it. */
async function run(live: Job, planned: number | null) {
  // As it is now: the person may change it while it runs, or delete it.
  const job = $state.snapshot(live);
  const started = Date.now();
  const late = planned !== null && started - planned > LATE;
  const why = !late ? "" : planned < launched ? "amux가 꺼져 있었음" : "제때 시작하지 못함";
  const id = add(job, "running", { planned, started, why });
  await save(); // should amux go away from here on, it reads as cut short

  const { quiet, ...end } = await carryOut(job, id).catch((e): End => ({ outcome: "unable", why: String(e) }));
  const mine = Object.assign(runOf(id), end);
  const went = `${outcomeText(mine)}: ${end.why}`;
  if (mine.pane === null) {
    // There was nothing to start Claude for, or no way to. Several of these in
    // a row are one entry, and are told of once.
    const before = schedules.runs.find((r) => r.job === job.id && r.id !== id);
    const told = before && sameEnd(before, mine);
    schedules.runs = addRun(
      schedules.runs.filter((r) => r.id !== id),
      mine,
    );
    if (!quiet && !told) void scheduleAlert(null, null, job.name, went);
  } else if (end.outcome === "done") {
    const denied = mine.denied ? `. 거부한 일 ${mine.denied}개` : "";
    void scheduleAlert(mine.pane, "done", job.name, `작업이 끝났습니다${denied}`);
  } else {
    void scheduleAlert(mine.pane, end.outcome === "stopped" ? null : "attention", job.name, went);
  }
  await save();
}

async function carryOut(job: Job, id: string): Promise<End> {
  await loadAccounts();
  // Who the own login (null) is, nobody may have asked yet.
  if (job.account !== null && !accountOf(job.account)?.login) {
    const name = accountOf(job.account)?.name;
    return { outcome: "unable", why: name ? `'${name}' 계정의 로그인이 풀림(설정 > Claude 계정에서 로그인)` : "계정이 지워짐" };
  }
  if (!(await folderExists(job.folder))) return { outcome: "unable", why: "폴더가 없음" };

  let out: string | null = null;
  if (job.command) {
    const printed = await scheduleCommand(job.command, job.folder);
    if (!printed.ok) return { outcome: "check", why: printed.why };
    out = printed.out;
    if (runOf(id).planned !== null && out === job.base) return { outcome: "same", why: "", quiet: true };
  }
  const full = fullLimit(accountOf(job.account)?.usage);
  if (full) return { outcome: "unable", why: full, quiet: true };

  const { pane } = await openTab({
    workspace: WORKSPACE,
    name: tabNames(runOf(id))[job.when.every === "hour" ? 1 : 0],
    folder: job.folder,
    account: job.account,
    show: false,
    notifyTitle: job.name,
  });
  runOf(id).pane = pane;
  void save(); // `load` has to know it, should the page be loaded again
  tidy(job.id, pane);
  const { model, how } = await runChat(
    pane,
    { model: job.model, permissionMode: job.onAsk === "deny" ? "dontAsk" : "default", effort: job.effort },
    composeMessage(job.prompt, out, job.base),
  );
  runOf(id).session = model.sessionId;
  runOf(id).denied = model.items.reduce((n, i) => n + (i.kind === "turn" ? i.denied.length : 0), 0);
  const end = judge(model, how);
  if (end.outcome !== "done") return end;
  // Only what a run that went well has dealt with is not news the next time.
  const live = schedules.jobs.find((j) => j.id === job.id);
  if (out !== null && live?.command === job.command && live.folder === job.folder) live.base = out;
  // Why it was late stays.
  return { ...end, why: [runOf(id).why, end.why].filter(Boolean).join(", ") };
}

/** ", 11:40에 풀림", with the date on another day. `at`: epoch seconds. */
function freeAt(at: number | null): string {
  if (at === null) return "";
  return `, ${daysBetween(Date.now(), at * 1000) ? `${dateOf(at * 1000)} ` : ""}${timeOf(at * 1000)}에 풀림`;
}

/** The limit that is full already, as far as the last numbers still hold. */
function fullLimit(usage: ClaudeUsage | null | undefined): string | null {
  const now = Date.now() / 1000;
  if (!usage || now - usage.fetched_at > STALE_AFTER_SEC) return null;
  for (const key of ["five_hour", "seven_day"] as const) {
    const w = usage[key];
    if (w && w.used_percentage >= 100 && (w.resets_at ?? 0) > now) return `${LIMIT_LABEL[key]} 한도가 이미 참${freeAt(w.resets_at)}`;
  }
  return null;
}

const STOPPED: Partial<Record<ChatEnd, string>> = {
  closed: "채팅을 닫음",
  new: "새 대화를 시작함",
  restarted: "Claude를 다시 시작함",
  gone: "탭을 닫음",
};

function judge(m: ChatModel, how: ChatEnd): End {
  const stopped = STOPPED[how];
  if (stopped) return { outcome: "stopped", why: stopped };
  if (how === "left") return { outcome: "done", why: "뒤에서 도는 명령을 남기고 끝남" };
  if (how === "silent") return { outcome: "error", why: "뒤에서 도는 일이 1시간 동안 응답이 없음" };
  const at = m.items.findLastIndex((i) => i.kind === "turn");
  const turn = how === "turn" ? m.items[at] : undefined;
  // What the chat says about it: right after the turn, or last when its Claude
  // is gone.
  const said = turn ? m.items[at + 1] : m.items.at(-1);
  if (turn?.kind === "turn") {
    // `interrupting`: it was only waiting for a subagent, no turn to stop.
    if (turn.interrupted || m.interrupting) return { outcome: "stopped", why: "직접 멈춤" };
    if (turn.ok) return { outcome: "done", why: "" };
  }
  if (said?.kind === "account" && said.why === "limit") {
    return { outcome: "limit", why: `${LIMIT_LABEL[said.window ?? ""] ?? "사용"} 한도${freeAt(said.resetsAt)}` };
  }
  const text = turn?.kind === "turn" ? turn.error : said?.kind === "notice" ? said.text : null;
  return { outcome: "error", why: startOf((text ?? "Claude가 끝남").replace(/\s+/g, " "), 200) };
}

/** What the tab of a run is called, and that of an hourly one: when it is from
 *  tells results apart that nobody has looked at yet. It comes last, for little
 *  is left of the end where a name is cut short. */
function tabNames(run: Run): [string, string] {
  const day = `${run.name} ${dateOf(run.started!)}`;
  return [day, `${day} ${timeOf(run.started!)}`];
}

/** Of the tabs of this schedule's runs before: those the person has seen are
 *  closed, of the others the last two stay next to the new one. A tab that is
 *  in use in any way is left alone. */
function tidy(job: string, opened: PaneId) {
  let unseen = 1;
  for (const run of schedules.runs) {
    const pane = run.job === job ? paneOf(run) : undefined;
    const tab = pane && pane !== opened ? tabOfPane(pane) : null;
    const chat = chatOf(pane);
    if (!pane || !tab || !chat?.open) continue;
    const used =
      app.snapshot?.workspaces.find((w) => w.id === paneInfo(pane)?.workspace)?.name !== WORKSPACE ||
      paneOnScreen(pane) ||
      isPopped(pane) ||
      !tabNames(run).includes(tab.name) ||
      tabPanes(tab).length > 1 ||
      paneInfo(pane)?.status === "done" ||
      chatBusy(pane, chat.model) !== null ||
      run.typed ||
      chat.wrote ||
      chat.draft.trim() !== "";
    if (used) continue;
    if (run.seen || ++unseen > 3) void closeTab(tab.id);
  }
}
