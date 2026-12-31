// Scheduled runs through the real UI, see schedules_run.py for the phases. The
// clock is moved ahead instead of waited for: everything reads `Date.now()`.
import { emit, listen } from "@tauri-apps/api/event";
import { takeAccounts } from "/src/lib/accounts.svelte.ts";
import { answerPermission, chats, closeChat, interrupt, newConversation, openChat, sendMessage, setEffort, setPermissionMode } from "/src/lib/chat/chat.svelte.ts";
import { popout } from "/src/lib/chat/popout.svelte.ts";
import { accountsCheck, accountsRemove, closeTab, closeWorkspace, createWorkspace, focusPane, getSnapshot, openTab, renameTab, setPaneDone, splitPane, termClaudeLink, writePane, type Snapshot } from "/src/lib/ipc.ts";
import { dateOf, nextAt, timeOf, whyText, type Outcome, type Plan, type Run } from "/src/lib/schedule.ts";
import { deleteJob, runNow, runningOf, saveJob, schedules } from "/src/lib/schedules.svelte.ts";
import { app, attentionItems, dialogs, historySearch, paneInfo, restoreOffer, restorePreviousSession, tabOfPane } from "/src/lib/state.svelte.ts";
import { LAB, WORK, ask, click, expect, find, shot, sleep, start, until } from "/scripts/perf/e2e-lib.ts";

const real = Date.now.bind(Date);
let ahead = 0;
Date.now = () => real() + ahead;
/** What is looked at every 3 s, whether a run is over. */
const looks = new Set<() => void>();
const every = window.setInterval.bind(window);
window.setInterval = ((f: () => void, ms: number) => {
  if (ms === 3000) looks.add(f);
  return every(f, ms);
}) as typeof window.setInterval;
/** Time goes by with the computer awake: that is looked at all along. When only
 *  the clock is ahead, the computer slept, or its clock was set. */
function passes(minutes: number) {
  for (let left = minutes; left > 0; left -= 4) {
    ahead += Math.min(left, 4) * 60_000;
    looks.forEach((look) => look());
  }
}

const NAME = "아침 변경 요약";
const plan = (over: Partial<Plan> = {}): Plan => ({
  name: NAME,
  folder: WORK,
  when: { every: "hour", minute: 30 },
  command: "",
  prompt: "지난번과 달라진 것을 요약해 줘",
  onAsk: "deny",
  model: "sonnet",
  effort: "medium",
  account: null,
  ...over,
});

const jobOf = (id: string) => schedules.jobs.find((j) => j.id === id)!;
const last = (id: string) => schedules.runs.find((r) => r.job === id)!;
const counted = (id: string) => schedules.runs.reduce((n, r) => n + (r.job === id ? r.count : 0), 0);
const over = (id: string) => until("the run ends", () => !runningOf(id), 60_000);
/** The clock gets to the next planned time of a schedule. */
async function comes(id: string) {
  const before = counted(id);
  ahead += nextAt(jobOf(id).when, Date.now()) - Date.now();
  await until("it comes due", () => counted(id) > before, 5000);
}
/** What became of the next planned one. */
async function next(id: string): Promise<Run> {
  await comes(id);
  await over(id);
  return last(id);
}

const told = async () => JSON.parse(await ask("notifications")) as [string, string][];
const used = async () => JSON.parse(await ask("used")) as [number, number];
/** The lines to ("in") and from ("out") the last Claude of a pane's chat. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const said = async (pane: string, dir: "in" | "out"): Promise<any[]> =>
  (JSON.parse(await ask("said", pane)) as [string, string][]).filter((l) => l[0] === dir).map((l) => JSON.parse(l[1]));
/** The messages it got, whole. */
const messages = async (pane: string) => (await said(pane, "in")).filter((l) => l.type === "user").map((l) => l.message.content as string);

/** What the tab of an hourly run is called. */
const tabName = (run: Run) => `${run.name} ${dateOf(run.started!)} ${timeOf(run.started!)}`;
/** The schedule's name in it. */
const bare = (tab: string) => tab.replace(/ \d\d-\d\d( \d\d:\d\d)?$/, "");

// ---- the person, who works on something else all the while ----

const onScreen = () => {
  const ws = app.snapshot!.workspaces.find((w) => w.id === app.snapshot!.active_workspace)!;
  return `${ws.name}/${bare(ws.tabs.find((t) => t.id === ws.active_tab)!.name)}`;
};
const moves: string[] = [];
document.addEventListener("focusin", (e) => moves.push((e.target as HTMLElement).outerHTML.slice(0, 80)));

let mine = "";
/** Only letters: they are real key presses, and none is to be a shortcut. */
const WORDS = "how does somebody who forgot the password come back ";
/** A chat of the person's own in front, and they write in it from now on. */
async function writing() {
  await until("ready", () => app.snapshot !== null && schedules.ready);
  const ws = await createWorkspace("로그인 수정", "채팅");
  await until("my tab", () => app.snapshot!.active_workspace === ws && app.snapshot!.panes.length > 0);
  mine = app.snapshot!.panes.find((p) => p.workspace === ws)!.id;
  await sleep(800);
  await writePane(mine, `cd ${WORK}\r`);
  await until("my folder", () => paneInfo(mine)?.meta.cwd === WORK);
  await openChat(mine);
  await ask("keyboard");
  await types();
}
async function types() {
  await until("my composer", () => document.hasFocus() && document.activeElement?.tagName === "TEXTAREA" && document.activeElement.closest(".chat"));
  chats.byPane[mine]!.draft = "";
  moves.length = 0;
  await ask("type", WORDS);
}
/** Every key they pressed is in their message, and nothing moved. */
async function undisturbed(when: string) {
  const keys = Number(await ask("typed"));
  await sleep(250); // the last ones are on their way
  const { draft } = chats.byPane[mine]!;
  const whole = draft === WORDS.repeat(Math.ceil(draft.length / WORDS.length)).slice(0, draft.length);
  const all = keys > 0 && draft.length >= keys;
  await expect(`undisturbed ${when}`, [onScreen(), all || [draft.length, keys], whole, moves], ["로그인 수정/채팅", true, true, []]);
}
/** What a pane is shown as, each change of it. */
function watching(pane: string): string[] {
  const statuses: string[] = [];
  setInterval(() => {
    const now = paneInfo(pane)?.status ?? "gone";
    if (statuses.at(-1) !== now) statuses.push(now);
  }, 40);
  return statuses;
}

// ---- the phases ----

async function first() {
  await writing();
  // What the login shell itself prints is another thing each time.
  await ask("put", { file: "home/.bash_profile", text: "echo Agent pid $$\n" });
  await ask("put", { file: "changes.txt", text: "a1 로그인 화면\n" });
  const id = await saveJob(null, plan({ command: `cat ${LAB}/changes.txt`, prompt: "SLOW 지난번과 달라진 것을 요약해 줘" }));
  await sleep(2500);
  await expect("nothing runs before its time", [schedules.runs.length, app.snapshot!.panes.length], [0, 1]);

  // Its time comes.
  await comes(id);
  await expect("it runs", [last(id).outcome, last(id).planned! % 3_600_000], ["running", 30 * 60_000]);
  await until("its tab", () => last(id).pane && paneInfo(last(id).pane!));
  const P = last(id).pane!;
  const shown = watching(P);
  await until("its message", () => chats.byPane[P]?.model.userSeq === 1);
  await sleep(1000);
  shown.length = 0; // the first Claude's end can still be heard until here
  await expect("its conversation is known while it runs", [chats.byPane[P]!.model.sessionId !== null, chats.byPane[P]!.wrote], [true, false]);
  await undisturbed("while it runs");
  await shot("1-running");
  await over(id);
  await sleep(1500); // the hook
  const run = last(id);
  await expect("it is done", [run.outcome, run.why, run.count, run.denied, run.typed, run.seen], ["done", "", 1, 0, false, false]);
  await expect("its tab waits to be looked at", [shown, tabOfPane(P)!.name], [["processing", "processed"], tabName(run)]);
  await expect("also among what needs a look", attentionItems().map((a) => [a.workspace, a.name, a.status]), [["예약", tabName(run), "processed"]]);
  await expect("one notification, in its name", await told(), [[NAME, "작업이 끝났습니다"]]);
  await undisturbed("by its end");
  await shot("2-done");

  // What Claude was started with, and got.
  const init = (await said(P, "out")).findLast((l) => l.subtype === "init");
  await expect("the last Claude refuses by itself", [init.permissionMode, init.model.includes("sonnet"), chats.byPane[P]!.model.effort], ["dontAsk", true, "medium"]);
  const [text] = await messages(P);
  await expect("the task comes first, then the output", [text.startsWith("SLOW 지난번과"), text.includes("<amux-now>\na1 로그인 화면\n</amux-now>"), text.includes("출력은 없습니다")], [true, true, true]);
  await expect("the output is what the next is compared with", jobOf(id).base, "a1 로그인 화면\n");

  // The same again: nothing at all.
  const before = await used();
  const same = await next(id);
  await expect("the same output starts nothing", [same.outcome, same.pane, await used(), (await told()).length], ["same", null, before, 1]);
  await next(id);
  await expect("and is counted in one entry", [last(id).count, schedules.runs.length], [2, 2]);

  // By hand, though nothing changed.
  runNow(id);
  await until("it runs", () => runningOf(id));
  await over(id);
  await expect("by hand it runs all the same", [last(id).outcome, last(id).planned], ["done", null]);
  await expect("and gets both outputs", (await messages(last(id).pane!))[0].split("a1 로그인 화면").length, 3);

  // Something new.
  await ask("put", { file: "changes.txt", text: "a1 로그인 화면\nb2 비밀번호 찾기\n" });
  const other = await next(id);
  const [news] = await messages(other.pane!);
  await expect(
    "other output does, with the one before",
    [other.outcome, news.includes("<amux-now>\na1 로그인 화면\nb2 비밀번호 찾기\n</amux-now>"), news.includes("<amux-before>\na1 로그인 화면\n</amux-before>")],
    ["done", true, true],
  );
  await sleep(1500);
  await expect("each told of once", (await told()).length, 3);
  const [mode, file] = JSON.parse(await ask("saved"));
  await expect("the file", [mode, file.version, file.jobs.length, file.runs.map((r: Run) => r.outcome)], ["0o600", 1, 1, ["done", "done", "same", "done"]]);

  // Another command, or another folder, that prints the same: nobody has looked
  // at that yet.
  const another = { command: `cat < ${LAB}/changes.txt`, prompt: "요약해 줘" };
  for (const change of [another, { ...another, folder: `${WORK}/.` }]) {
    await saveJob(id, plan(change));
    const run = await next(id);
    const [first] = run.pane ? await messages(run.pane) : [""];
    await expect("what another printed is nothing to compare with", [run.outcome, first.includes("출력은 없습니다")], ["done", true]);
  }
  await deleteJob(id);

  // The clock was 9 hours ahead, as after Windows ran on this computer.
  const soon = new Date(Date.now() + 5 * 3_600_000);
  const daily = await saveJob(null, plan({ name: "시계가 앞섰던 예약", when: { every: "day", hour: soon.getHours(), minute: soon.getMinutes() } }));
  ahead += 9 * 3_600_000;
  await until("it runs", () => runningOf(daily), 5000);
  await over(daily);
  await expect("too early, but the clock says late", [last(daily).outcome, last(daily).why], ["done", "제때 시작하지 못함"]);
  ahead -= 9 * 3_600_000;
  await sleep(2500);
  await expect("set right, it waits for its time", counted(daily), 1);
  const onTime = await next(daily);
  await expect("and runs then", [onTime.outcome, onTime.why, counted(daily)], ["done", "", 2]);
  await expect("one a day has no time in its tab's name", tabOfPane(onTime.pane!)!.name, `시계가 앞섰던 예약 ${dateOf(onTime.started!)}`);
  ahead -= Date.now() - onTime.planned! + 2000;
  await sleep(4500);
  await expect("once, though a small correction brings that time around again", [Date.now() > onTime.planned!, counted(daily)], [true, 2]);

  // The computer slept through three of them.
  const hourly = await saveJob(null, plan({ name: "잠든 사이의 예약" }));
  ahead += nextAt(jobOf(hourly).when, Date.now()) - Date.now() + 160 * 60_000;
  await until("they are skipped", () => counted(hourly), 5000);
  await expect("amux was not closed, and that is not what it says", [last(hourly).outcome, last(hourly).why, last(hourly).count], ["missed", "30분 안에 시작하지 못함", 3]);
  await undisturbed("after all of them");
}

/** A message that makes Claude write a file, which it may not by itself. */
const WRITE = `TOOL:${JSON.stringify({ name: "Write", input: { file_path: `${WORK}/made.txt`, content: "x" } })}`;

async function second() {
  await writing();

  // 사람을 기다리기: the card, the next one skipped, the answer.
  const asks = await saveJob(null, plan({ name: "묻는 예약", onAsk: "wait", prompt: WRITE }));
  await comes(asks);
  await until("its tab", () => last(asks).pane && paneInfo(last(asks).pane!));
  const A = last(asks).pane!;
  const shown = watching(A);
  await until("the card", () => chats.byPane[A]?.model.status === "waiting");
  await sleep(1500);
  await expect("it waits for the person", [last(asks).outcome, shown.at(-1), attentionItems()[0]?.status], ["running", "waiting", "waiting"]);
  await ask("shown as", shown);
  await undisturbed("while it waits");
  // A look at the card, and back. Claude Code's own notice of it, the
  // `Notification` hook, comes 6 s after it.
  await ask("type", "");
  await focusPane(A);
  await until("they have looked", () => paneInfo(A)?.status === "idle", 5000);
  await focusPane(mine);
  await types();
  await until("the hook", () => paneInfo(A)?.status === "waiting", 10_000);
  await comes(asks);
  await expect("the next one is skipped meanwhile", [last(asks).outcome, last(asks).pane, runningOf(asks)?.pane], ["overlap", null, A]);
  await undisturbed("while it goes on waiting");
  await shot("3-waiting");
  await expect("it asked once, in its name", (await told()).map((n) => [n[0], n[1].split(":")[0]]), [["묻는 예약", "Write 승인 요청"]]);
  await answerPermission(A, chats.byPane[A]!.model.items.find((i) => i.kind === "permission")!.id, "allow");
  await over(asks);
  await sleep(1500);
  const answered = schedules.runs.find((r) => r.pane === A)!;
  await expect("answered, it goes on to its end", [answered.outcome, answered.denied, shown.at(-1), (await told()).length], ["done", 0, "processed", 2]);
  await deleteJob(asks);

  // 거부하고 계속.
  const denies = await saveJob(null, plan({ name: "거부하는 예약", prompt: WRITE }));
  const refused = await next(denies);
  const items = chats.byPane[refused.pane!]!.model.items;
  await expect(
    "what may not be done is refused, and it goes on",
    [refused.outcome, refused.denied, items.some((i) => i.kind === "permission"), items.flatMap((i) => (i.kind === "turn" ? i.denied : [])).map((d) => d.name)],
    ["done", 1, false, ["Write"]],
  );
  await sleep(1000);
  await expect("and says so", (await told()).at(-1), ["거부하는 예약", "작업이 끝났습니다. 거부한 일 1개"]);
  await deleteJob(denies);

  // On another account than the own login.
  const B = "b0b0b0b0";
  const theirs = await saveJob(null, plan({ name: "회사 계정 예약", account: B }));
  const onB = await next(theirs);
  await expect("it runs on the account it was given", [onB.outcome, paneInfo(onB.pane!)?.claude_account], ["done", B]);
  await sleep(500);
  await closeTab(tabOfPane(onB.pane!)!.id); // the account is removed further on
  await deleteJob(theirs);

  // What cannot run says why, once for each reason in a row, and starts no Claude.
  let calls = (await told()).length;
  const fails = async (outcome: Outcome, why: string, heard: string | null, over: Partial<Plan>) => {
    const before = [await used(), app.snapshot!.panes.length];
    const id = await saveJob(null, plan({ name: "안 되는 예약", ...over }));
    await next(id);
    const { outcome: is, why: said, count, pane } = await next(id);
    await expect(why, [is, said, count, pane, [await used(), app.snapshot!.panes.length]], [outcome, why, 2, null, before]);
    await sleep(300);
    await expect("told of once, or not at all", (await told()).slice(calls), heard ? [["안 되는 예약", heard]] : []);
    calls = (await told()).length;
    await deleteJob(id);
  };
  await fails("check", "원격에 연결하지 못함", "확인 실패: 원격에 연결하지 못함", { command: "echo 시작; echo '원격에 연결하지 못함' >&2; exit 1" });
  await fails("check", "출력이 1MB를 넘음", "확인 실패: 출력이 1MB를 넘음", { command: "yes" });
  await fails("unable", "폴더가 없음", "실행 안 함: 폴더가 없음", { folder: "/no/such" });
  await ask("sign B out");
  takeAccounts(await accountsCheck(B));
  const signedOut = "'회사' 계정의 로그인이 풀림(설정 > Claude 계정에서 로그인)";
  await fails("unable", signedOut, `실행 안 함: ${signedOut}`, { account: B });
  takeAccounts((await accountsRemove(B))[0]);
  await fails("unable", "계정이 지워짐", "실행 안 함: 계정이 지워짐", { account: B });
  // Both planned times that `fails` goes through are within its numbers.
  const at = nextAt(plan().when, Date.now()) / 1000 + 3600;
  const free = new Date((at + 3600) * 1000);
  await ask("usage", { fetched_at: at, five_hour: { used_percentage: 100, resets_at: at + 3600 }, seven_day: { used_percentage: 61, resets_at: at + 86400 } });
  await expect("the time to say", free.getMinutes(), 30);
  const day = free.toDateString() === new Date((at - 3600) * 1000).toDateString() ? "" : `${String(free.getMonth() + 1).padStart(2, "0")}-${String(free.getDate()).padStart(2, "0")} `;
  await fails("unable", `5시간 한도가 이미 참, ${day}${String(free.getHours()).padStart(2, "0")}:30에 풀림`, null, {});
  await ask("usage", { fetched_at: at, five_hour: { used_percentage: 12, resets_at: at + 3600 }, seven_day: null });
  await undisturbed("by what could not run");

  await limits();
}

/** Out of quota, and an error, in the middle of a run. A StopFailure hook tells
 *  of it too, some 10 ms before or after us, in a word like `rate_limit`. */
async function limits() {
  const name = "한도에 걸린 예약";
  const from = (await told()).length;
  const since = async () => (await told()).slice(from);
  await ask("put", { file: "changes.txt", text: "a1\n" });
  const id = await saveJob(null, plan({ name, command: `cat ${LAB}/changes.txt` }));
  await expect("it goes well once", (await next(id)).outcome, "done");
  await ask("put", { file: "changes.txt", text: "a1\nb2\n" });
  await ask("mode", "limit:AAAA");
  const hit = await next(id);
  await expect("a limit stops it", [hit.outcome, hit.why.replace(/(\d\d-)?(\d\d )?\d\d:\d\d/, "TIME")], ["limit", "5시간 한도, TIME에 풀림"]);
  await sleep(1500); // the hook
  const first = [[name, "작업이 끝났습니다"], [name, `멈춤: ${hit.why}`]];
  await expect("told of once", await since(), first);
  await expect("it asks to be looked at", [paneInfo(hit.pane!)?.status, attentionItems().some((a) => a.pane === hit.pane)], ["waiting", true]);
  await undisturbed("by the limit");
  await shot("4-limit");
  await ask("mode", "error:AAAA");
  const wrong = await next(id);
  await expect("an error is told apart", [wrong.outcome, wrong.why.includes("the stand-in refuses this one")], ["error", true]);
  await sleep(1500);
  await expect("and told of once", await since(), [...first, [name, `오류로 끝남: ${wrong.why}`]]);

  // On screen there is nothing to tell. The person goes there as it starts.
  await ask("type", "");
  await ask("mode", "limit:AAAA");
  runNow(id);
  await until("its tab", () => runningOf(id)?.pane && paneInfo(runningOf(id)!.pane!));
  await focusPane(runningOf(id)!.pane!);
  await over(id);
  await sleep(1500);
  const watched = last(id);
  await expect("on screen nothing is said", [watched.outcome, watched.seen, paneInfo(watched.pane!)?.status, (await since()).length], ["limit", true, "idle", 3]);
  await shot("5-limit-on-screen");
  await focusPane(mine);

  // The change nobody has dealt with is still news.
  await ask("mode", "ok");
  const again = await next(id);
  const [text] = await messages(again.pane!);
  await expect("the next looks at the same change", [again.outcome, text.includes("<amux-now>\na1\nb2\n</amux-now>"), text.includes("<amux-before>\na1\n</amux-before>")], ["done", true, true]);
}

const turns = (pane: string) => chats.byPane[pane]!.model.items.filter((i) => i.kind === "turn").length;
/** All of these come due together; until each has its message, their panes. */
async function atWork(ids: string[]): Promise<string[]> {
  await comes(ids[0]);
  await until("all at work", () => ids.every((id) => chats.byPane[runningOf(id)?.pane ?? ""]?.model.userSeq === 1));
  return ids.map((id) => runningOf(id)!.pane!);
}

async function third() {
  await writing();
  const slow = "SLOW 오래 걸리는 일";

  // Ended before it was done, each in another way.
  const ways: [string, (pane: string) => unknown][] = [
    ["직접 멈춤", interrupt],
    ["채팅을 닫음", closeChat],
    ["새 대화를 시작함", newConversation],
    ["탭을 닫음", (pane) => closeTab(tabOfPane(pane)!.id)],
    ["Claude 세션이 끝났습니다.", (pane) => ask("signal claude", [pane, "SIGKILL"])],
  ];
  const ids: string[] = [];
  for (const [why] of ways) ids.push(await saveJob(null, plan({ name: why, prompt: slow })));
  const panes = await atWork(ids);
  await sleep(1000);
  await Promise.all(ways.map(([, end], i) => end(panes[i])));
  for (const id of ids) await over(id);
  await sleep(1000);
  await expect("each says how it ended", ids.map((id) => [last(id).outcome, last(id).why]), ways.map(([why], i) => [i < 4 ? "stopped" : "error", why]));
  await expect("what the person did themselves they are not told", await told(), [["Claude 세션이 끝났습니다.", "오류로 끝남: Claude 세션이 끝났습니다."]]);
  await expect("that one asks to be looked at", attentionItems().map((a) => [bare(a.name), a.status]), [["Claude 세션이 끝났습니다.", "waiting"]]);
  await undisturbed("by all of that");
  for (const id of ids) await deleteJob(id);

  // The same while its conversation is still being named, which the task waits
  // for: then it does not go out any more. What the person writes then, or as
  // soon as its Claude is up, comes after.
  const early: [string, (pane: string) => unknown, unknown[]][] = [
    ["닫았다 다시 연 예약", (pane) => closeChat(pane).then(() => openChat(pane)), ["stopped", "채팅을 닫음", []]],
    ["Claude가 죽은 예약", (pane) => ask("signal claude", [pane, "SIGKILL"]), ["error", "Claude 세션이 끝났습니다.", []]],
    ["글을 쓴 예약", (pane) => sendMessage(pane, "사람이 쓴 말"), ["done", "", [slow, "사람이 쓴 말"]]],
    ["켜지자마자 글을 쓴 예약", (pane) => sendMessage(pane, "사람이 쓴 말"), ["done", "", [slow, "사람이 쓴 말"]]],
  ];
  const named: string[] = [];
  for (const [name] of early) named.push(await saveJob(null, plan({ name, prompt: slow })));
  await comes(named[0]);
  await Promise.all(
    named.map(async (id, i) => {
      const chat = () => chats.byPane[runningOf(id)?.pane ?? ""];
      await until("it is being named", () => chat()?.gen && (i === 3 || !chat()!.nameFirst), 40_000, 1);
      await early[i][1](runningOf(id)!.pane!);
      await over(id);
    }),
  );
  await sleep(1000);
  const sent = await Promise.all(named.map(async (id) => [last(id).outcome, last(id).why, await messages(last(id).pane!)]));
  await expect("what comes before the task", sent, early.map((e) => e[2]));
  for (const id of named) await deleteJob(id);

  // Changed, and deleted, while it runs.
  await ask("put", { file: "changes.txt", text: "a1\n" });
  const edited = await saveJob(null, plan({ name: "고치는 예약", command: `cat ${LAB}/changes.txt`, prompt: slow }));
  const dropped = await saveJob(null, plan({ name: "지우는 예약", prompt: slow }));
  await atWork([edited, dropped]);
  await saveJob(edited, plan({ name: "새 이름", command: "echo 다른 명령", when: { every: "hour", minute: 25 } }));
  await deleteJob(dropped);
  await over(edited);
  await over(dropped);
  await expect("changed meanwhile, it ends as what it was", [last(edited).outcome, last(edited).name, jobOf(edited).name, jobOf(edited).base], ["done", "고치는 예약", "새 이름", null]);
  await expect("deleted meanwhile, it still ends", [last(dropped).outcome, schedules.jobs.length], ["done", 1]);
  // It is due at 25 after. At 22 after, it is changed to 20 after.
  ahead += nextAt({ every: "hour", minute: 22 }, Date.now()) - Date.now();
  await saveJob(edited, plan({ name: "새 이름", command: "echo 다른 명령", when: { every: "hour", minute: 20 } }));
  await sleep(2500);
  await expect("a new time that is past already is not made up for", [new Date(Date.now()).getMinutes(), counted(edited)], [22, 1]);
  await deleteJob(edited);

  // The home folder, which nobody told Claude Code to trust: it cannot name
  // the conversation there, and how long does it try?
  const home = await saveJob(null, plan({ name: "홈 폴더 예약", folder: "~" }));
  const [H] = await atWork([home]);
  const took = Date.now() - last(home).started!;
  await over(home);
  await expect("it runs in the home folder", [last(home).outcome, chats.byPane[H]!.model.cwd], ["done", `${LAB}/home`]);
  await ask("the message went off after (ms)", took);

  // As if another amux ran them, which is gone some time later: this one looks
  // every 30 s.
  const theirs = await saveJob(null, plan({ name: "다른 amux의 예약" }));
  schedules.owner = false;
  ahead += nextAt(jobOf(theirs).when, Date.now()) - Date.now();
  let meanwhile = 0;
  await until("it takes over", () => schedules.owner || void (meanwhile = counted(theirs)), 35_000);
  await until("it runs", () => runningOf(theirs), 5000);
  await over(theirs);
  await expect("two of them do not both run it, and the one that is left does", [meanwhile, last(theirs).outcome], [0, "done"]);
  await undisturbed("to the end");

  // The page is loaded again as soon as one has its tab: on in `reloaded`.
  await ask("type", "");
  const cut = await saveJob(null, plan({ name: "화면을 다시 불러온 예약" }));
  await comes(cut);
  await until("its tab", () => runningOf(cut)?.pane);
  sessionStorage.setItem("reloaded", cut);
  location.reload();
  await new Promise(() => {});
}

async function reloaded(id: string) {
  await until("ready", () => app.snapshot !== null && schedules.ready);
  const { outcome, pane } = last(id);
  await until("its chat is back", () => chats.byPane[pane!]?.gen);
  await sendMessage(pane!, "이어서 해 줘");
  await until("it answers", () => paneInfo(pane!)?.status === "processed");
  await sleep(1000);
  await expect("loaded again, its tab is a chat like any other", [outcome, (await told()).at(-1)], ["cut", ["Claude Code", "작업이 끝났습니다"]]);

  // Once more, with a file that a later amux has written: on in `later`.
  await ask("put", { file: "home/.config/amux/schedules.json", text: JSON.stringify(LATER) });
  sessionStorage.setItem("reloaded", "later");
  location.reload();
  await new Promise(() => {});
}

const LATER = { version: 2, jobs: { a: "예약" }, runs: {} };
async function later() {
  await until("ready", () => app.snapshot !== null && schedules.ready);
  await saveJob(null, plan());
  await sleep(1000);
  await expect("what a later amux has written is left as it is", [schedules.owner, schedules.note.includes("새 형식"), JSON.parse(await ask("saved"))[1]], [false, true, LATER]);
}

/** The tabs of `예약`, by the schedules' names. */
const results = () => app.snapshot!.workspaces.find((w) => w.name === "예약")!.tabs.map((t) => bare(t.name));

/** What becomes of the tabs, by the run in them. */
async function fourth() {
  await writing();
  // One tab of each kind, a few at a time, then all of them taken for earlier
  // runs of one schedule.
  const kinds = ["먼저 안 본 것", "글 보냄", "고정", "나눔", "쓰다 맒", "이름 바꿈", "파일을 따로 띄움", "터미널로", "터미널에 다녀옴", "일하는 중", "본 것", "화면에 있음", "안 본 것"];
  const ids: string[] = [];
  for (const name of kinds) ids.push(await saveJob(null, plan({ name, prompt: name === "일하는 중" ? "SLOW 일" : "일" })));
  const tabs = await saveJob(null, plan({ name: "모이는 예약" }));
  const paneIn = (name: string) => schedules.runs.find((r) => r.name === name)!.pane!;
  for (let i = 0; i < ids.length; i += 4) {
    ids.slice(i, i + 4).forEach(runNow);
    for (const id of ids.slice(i, i + 4)) await over(id);
  }
  const all = results();
  await expect("each in a tab", [...all].sort(), [...kinds].sort());
  await undisturbed("by all of them");
  await ask("type", "");

  await sendMessage(paneIn("글 보냄"), "조금 더 자세히");
  await setPaneDone(paneIn("고정"), true);
  await splitPane(paneIn("나눔"), "horizontal");
  chats.byPane[paneIn("쓰다 맒")]!.draft = "그런데 말이야";
  await renameTab(tabOfPane(paneIn("이름 바꿈"))!.id, "이름 바꿈");
  popout.panes = [paneIn("파일을 따로 띄움")];
  await closeChat(paneIn("터미널로"));
  // On with it in the terminal, and back into the chat.
  const T = paneIn("터미널에 다녀옴");
  await closeChat(T);
  await writePane(T, `claude --resume ${chats.byPane[T]!.model.sessionId}\r`);
  await until("Claude in the terminal", async () => (await termClaudeLink(T))?.status === "idle");
  await openChat(T);
  await until("back in the chat", () => chats.byPane[T]!.open && chats.byPane[T]!.model.status === "idle");
  // The person looks at two, and stays with the second.
  await focusPane(paneIn("본 것"));
  await sleep(2200);
  await focusPane(paneIn("화면에 있음"));
  await sleep(2200);
  // Splitting put that one on screen as well, for less than a second.
  const seen = schedules.runs.filter((r) => r.seen && r.name !== "나눔").map((r) => r.name);
  await expect("those are seen", seen.sort(), ["본 것", "화면에 있음"]);
  await expect("what was written to, or may have been, is the person's", schedules.runs.filter((r) => r.typed).map((r) => r.name), ["터미널에 다녀옴", "터미널로", "글 보냄"]);
  // The rest would go as well, were they not in use.
  for (const r of schedules.runs) {
    r.job = tabs;
    if (!["먼저 안 본 것", "안 본 것"].includes(r.name)) r.seen = true;
  }
  void sendMessage(paneIn("일하는 중"), "SLOW 하나 더");
  chats.byPane[paneIn("일하는 중")]!.wrote = false;
  runNow(tabs);
  await over(tabs);
  await expect("only the seen one closes", results(), [...all.filter((n) => n !== "본 것"), "모이는 예약"]);
  await expect("the one at work counts as nothing else", schedules.runs.find((r) => r.name === "일하는 중")!.typed, false);

  // Elsewhere again: that one is seen, and of four nobody looked at one goes.
  await focusPane(mine);
  await until("back", () => onScreen() === "로그인 수정/채팅");
  await until("no more at work", () => chats.byPane[paneIn("일하는 중")]!.model.status === "idle");
  runNow(tabs);
  await over(tabs);
  const gone = ["본 것", "화면에 있음", "먼저 안 본 것", "일하는 중"];
  await expect("three nobody looked at are kept", results(), [...all.filter((n) => !gone.includes(n)), "모이는 예약", "모이는 예약"]);
  await expect("and the screen stays", onScreen(), "로그인 수정/채팅");
  await shot("6-tabs");

  // 열기, through the list: a tab that is there, and one that is gone.
  const open = async (name: string) => {
    dialogs.open = "schedules";
    await sleep(400);
    const row = [...document.querySelectorAll("tr")].find((tr) => tr.children[1].textContent!.trim() === name)!;
    row.querySelector("button")!.click();
  };
  await open("안 본 것");
  await until("its tab", () => onScreen() === "예약/안 본 것");
  await sleep(600);
  await expect("열기 goes to its tab, the keyboard too", [dialogs.open, document.activeElement?.closest(".chat") !== null, chats.byPane[paneIn("안 본 것")]!.draft], [null, true, ""]);
  await open("본 것");
  await until("the viewer", () => find(".hv-body"), 10_000);
  await expect("or to the conversation of one that is gone", [dialogs.open, find(".hv-body")?.textContent?.includes("mock answer")], [null, true]);
  await shot("7-viewer");
  historySearch.open = false;
  await focusPane(mine);

  // For the next phase: amux closed in the middle of one, and for a while.
  for (const name of ["날마다", "시간마다"]) await saveJob(null, plan({ name }));
  runNow(await saveJob(null, plan({ name: "끊기는 예약", prompt: "SLOW 일" })));
  await until("at work", () => chats.byPane[schedules.runs[0].pane ?? ""]?.model.userSeq === 1);
  await sleep(2500); // the automatic save
}

/** amux again, after the one that `fourth` ran in. */
async function fifth() {
  await until("ready", () => app.snapshot !== null && schedules.ready);
  await until("the restore card", () => find(".restore-go"));
  const before = JSON.parse(await ask("arrangement")) as [string, string[]][];
  const cut = schedules.runs.find((r) => r.name === "끊기는 예약")!;
  await expect("a run that amux was closed in", [cut.outcome, whyText(cut)], ["cut", "실행 중에 amux가 꺼짐"]);
  const [day, hour, tabs] = ["날마다", "시간마다", "모이는 예약"].map((name) => schedules.jobs.find((j) => j.name === name)!.id);
  // Nothing runs before the person has a workspace, "나중에" or not: it would be
  // saved over the arrangement.
  const nothing = async () => {
    runNow(tabs);
    await sleep(3000);
    return [schedules.held, app.snapshot!.workspaces.length, counted(day), counted(hour), runningOf(tabs), JSON.parse(await ask("arrangement"))];
  };
  await expect("nothing runs behind the restore card", await nothing(), [true, 0, 0, 0, undefined, before]);
  await click(".restore-later");
  await expect("nor when it was put off", await nothing(), [true, 0, 0, 0, undefined, before]);
  dialogs.open = "schedules";
  await shot("8-restore-first");
  dialogs.open = null;
  await restorePreviousSession();
  await until("restored", () => app.snapshot!.workspaces.length === before.length);
  await until("the late one", () => runningOf(day), 5000);
  await over(day);
  const of = (id: string) => schedules.runs.filter((r) => r.job === id).map((r) => [r.outcome, r.why, r.count]);
  await expect("the latest one of a day is made up for", of(day), [["done", "amux가 꺼져 있었음", 1], ["missed", "12시간 넘게 꺼져 있었음", 2]]);
  await expect("not the one of an hour", of(hour), [["missed", "30분 넘게 꺼져 있었음", 5]]);
  const now = app.snapshot!.workspaces.map((w) => [w.name, w.tabs.map((t) => t.name)]);
  const made = tabOfPane(last(day).pane!)!.name;
  await expect("everything came back as it was, and the new tab with it", now, before.map(([name, tabs]) => [name, name === "예약" ? [...tabs, made] : tabs]));

  // The restored tabs are still those of its runs. What somebody had begun to
  // write in one went with amux.
  await until("the chats are back", () => app.snapshot!.panes.every((p) => !p.chat || chats.byPane[p.id]?.model.status === "idle"), 60_000);
  runNow(tabs);
  await over(tabs);
  const seen = ["안 본 것", "쓰다 맒", "파일을 따로 띄움"];
  await expect("those seen before close", results(), [...before.find(([name]) => name === "예약")![1].map(bare).filter((n) => !seen.includes(n)), "날마다", "모이는 예약"]);
  dialogs.open = "schedules";
  await shot("9-list");
  dialogs.open = null;

  // Once there was a workspace, runs go on without any, though there may still
  // be something to bring back.
  restoreOffer.summary = { workspaces: 1, tabs: 1, panes: 1, saved_at_ms: 0 };
  for (const w of app.snapshot!.workspaces) await closeWorkspace(w.id);
  await until("all are closed", () => !app.snapshot!.workspaces.length);
  await sleep(1500);
  runNow(day);
  await until("it runs", () => runningOf(day)?.pane && app.snapshot!.workspaces.length, 10_000);
  await expect("all closed, it opens one itself", app.snapshot!.workspaces.map((w) => w.name), ["예약"]);
}

/** With fewer hooks: how a run ended, and that it asks, is told all the same. */
async function sixth() {
  await writing();
  // An ordinary chat does not stay at work for good, in its first turn or later.
  const { pane: O } = await openTab({ workspace: "로그인 수정", name: "평범한 채팅", folder: WORK, account: null, show: false });
  await openChat(O);
  const shown: [boolean, string][] = [];
  for (const mode of ["limit:AAAA", "limit:AAAA", "ok"]) {
    await ask("mode", mode);
    // The answer may be there before the message is said to be sent.
    const seen: string[] = [];
    const enough = await listen<Snapshot>("state:snapshot", (e) => void seen.push(e.payload.panes.find((p) => p.id === O)!.status));
    await sendMessage(O, "안녕");
    await until("its answer", () => turns(O) > shown.length);
    await sleep(1500);
    enough();
    shown.push([seen.includes("processing"), paneInfo(O)!.status]);
  }
  const hook = (await told()).length > 0; // `Stop`
  await expect("an ordinary chat is at work until its turn is over", shown, [[true, "idle"], [true, "idle"], [true, hook ? "processed" : "idle"]]);
  // What is sent arrives in that order, however long its Claude takes to read it.
  const modes = ["plan", "acceptEdits", "default", "plan", "acceptEdits", "default", "plan", "default"];
  await ask("signal claude", [O, "SIGSTOP"]);
  void sendMessage(O, "가".repeat(30_000));
  await sleep(200);
  for (const mode of modes) setPermissionMode(O, mode);
  await sleep(500);
  const answers = await Promise.race([getSnapshot().then(() => true), sleep(1000)]);
  await expect("amux does not wait along with it", answers, true);
  await ask("signal claude", [O, "SIGCONT"]);
  await until("its answer", () => turns(O) > shown.length);
  await sleep(1500);
  await expect("first come, first served", (await said(O, "in")).slice(-1 - modes.length).map((l) => l.request?.mode ?? l.type), ["user", ...modes]);
  // A first message has the chat's Claude started once more, under its name. The
  // end of the one before is heard of half a second later.
  const { pane: Q } = await openTab({ workspace: "로그인 수정", name: "이름 짓는 채팅", folder: WORK, account: null, show: false });
  await openChat(Q);
  await sendMessage(Q, "SLOW 안녕");
  await sleep(2000);
  await expect("a Claude that is gone does not end the turn of the next", [chats.byPane[Q]!.model.status, paneInfo(Q)!.status], ["working", "processing"]);
  await until("its answer", () => turns(Q) === 1);
  await sleep(1500);
  await limits();
  const from = (await told()).length;
  const since = async () => (await told()).slice(from).map(([title, body]) => [title, body.split(":")[0]]);
  const asks = await saveJob(null, plan({ name: "묻는 예약", onAsk: "wait", prompt: WRITE }));
  const [A] = await atWork([asks]);
  const asked = () => until("the card", () => chats.byPane[A]!.model.status === "waiting");
  await asked();
  await sleep(1500);
  const first = ["묻는 예약", "Write 승인 요청"];
  await expect("it asks for the person", [paneInfo(A)?.status, await since()], ["waiting", [first]]);
  await answerPermission(A, chats.byPane[A]!.model.items.find((i) => i.kind === "permission")!.id, "allow");
  await over(asks);
  await sleep(2500);
  const end = ["묻는 예약", "작업이 끝났습니다"];
  await expect("and says when it is done", [paneInfo(A)?.status, await since()], ["processed", [first, end]]);
  // The stand-in calls no tool right after another.
  await sendMessage(A, "고마워");
  await until("it answers", () => turns(A) === 2);
  await sleep(2500);
  await sendMessage(A, WRITE.replace("made.txt", "more.txt"));
  await asked();
  await sleep(1500);
  await expect("from then on it asks like any other chat", [paneInfo(A)?.status, (await since()).at(-1)], ["waiting", ["Claude 채팅", "Write 승인 요청"]]);
}

/** What Claude leaves at work in the background brings on another turn. */
async function eighth() {
  await writing();
  const tool = (name: string, input: object) => `TOOL:${JSON.stringify({ name, input })}`;
  const DONE = "작업이 끝났습니다";
  /** As if its Claude had said so. */
  const says = (pane: string, line: object) => emit("chat:event", { pane, gen: chats.byPane[pane]!.gen, kind: "line", data: JSON.stringify(line) });
  const atWorkBehind = (pane: string, ...tasks: object[]) => says(pane, { type: "system", subtype: "background_tasks_changed", tasks });

  // A subagent, which reports; and one that is stopped while Claude only waits
  // for it.
  const agent = tool("Agent", { description: "찾아보기", prompt: "SLOW 파일 찾기", subagent_type: "general-purpose" });
  const sends = await saveJob(null, plan({ name: "맡기는 예약", prompt: agent }));
  const stops = await saveJob(null, plan({ name: "맡긴 것을 멈춤", prompt: agent }));
  const [S, T] = await atWork([sends, stops]);
  await until("the first answers", () => turns(S) === 1 && turns(T) === 1);
  await sleep(1500);
  await expect("a subagent is out, it is not over", [last(sends).outcome, Object.values(chats.byPane[S]!.model.subs).map((s) => s.finished)], ["running", [false]]);
  interrupt(T);
  await over(sends);
  await over(stops);
  await expect("with its report it is", [last(sends).outcome, turns(S)], ["done", 2]);
  await expect("or when it was stopped", [last(stops).outcome, last(stops).why, turns(T)], ["stopped", "직접 멈춤", 1]);
  await sleep(1500);
  await expect("told of once", await told(), [["맡기는 예약", DONE]]);
  // What the person asks for in its tab from then on, the hook tells of.
  await sendMessage(S, "하나 더");
  await until("it answers", () => turns(S) === 3);
  await sleep(1500);
  await expect("from then on it is a chat like any other", [await told(), last(sends).typed], [[["맡기는 예약", DONE], ["Claude Code", DONE]], true]);
  await deleteJob(sends);
  await deleteJob(stops);

  // A command, which ends, and three that do not; a subagent that asks; several
  // that share the work; a watcher, which Claude Code calls no work; and two
  // Claudes that want to be woken in half an hour, of which one may not.
  const command = (line: string) => tool("Bash", { command: line, description: "기다림", run_in_background: true });
  const daily = (name: string, over: Partial<Plan>) => saveJob(null, plan({ name, when: { every: "day", hour: 9, minute: 0 }, ...over }));
  const builds = await daily("빌드하는 예약", { prompt: command("sleep 8; echo done") });
  const serves = await daily("서버를 띄우는 예약", { prompt: command("sleep 60") });
  const fails = await daily("서버를 띄우고 오류가 난 예약", { prompt: command("sleep 60"), command: "echo a1" });
  const restarts = await daily("서버를 띄우고 다시 시작한 예약", { prompt: command("sleep 60"), command: "echo a1" });
  const asks = await daily("맡긴 일이 묻는 예약", { onAsk: "wait", prompt: tool("Agent", { description: "적어 두기", prompt: WRITE, subagent_type: "general-purpose" }) });
  const shares = await daily("나눠서 하는 예약", { prompt: "SLOW 나눠서 하기", command: "echo a1" });
  const watches = await daily("지켜보기만 하는 예약", { prompt: "SLOW 지켜보기" });
  const sleeps = await daily("다시 깨어나는 예약", { prompt: "SLOW 나중에 다시 보기" });
  const refused = await daily("깨워 주지 않는 예약", { prompt: "SLOW 나중에 다시 보기" });
  const [B, V, F, R, A, W, M, Z, N] = await atWork([builds, serves, fails, restarts, asks, shares, watches, sleeps, refused]);
  await atWorkBehind(W, { task_id: "w1", task_type: "local_workflow" });
  await atWorkBehind(M, { task_id: "m1", task_type: "monitor_mcp", ambient: true });
  for (const pane of [Z, N]) {
    const wakeup = { type: "tool_use", id: "z1", name: "ScheduleWakeup", input: { delaySeconds: 1800, reason: "배포 확인", prompt: "다시 보기" } };
    await says(pane, { type: "assistant", message: { id: "z0", role: "assistant", content: [wakeup] } });
    await says(pane, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "z1", content: "", is_error: pane === N }] } });
  }
  /** How it stands, and what was told of it. */
  const now = async (id: string, pane: string) => [last(id).outcome, last(id).why, turns(pane), (await told()).filter((n) => n[0] === last(id).name).map((n) => n[1])];
  await until("the first answers", () => [B, V, F, R].every((p) => turns(p) === 1));
  await sleep(4500);
  await expect("a command runs, it is not over", [await now(builds, B), await now(serves, V)], [["running", "", 1, []], ["running", "", 1, []]]);
  await expect("and looks like that", [B, V, Z].map((p) => paneInfo(p)?.status), ["processing", "processing", "processing"]);
  // Unless the last turn went wrong, or the person starts its Claude again.
  await says(F, { type: "result", subtype: "error_during_execution", is_error: true });
  void setEffort(R, "max");
  await over(fails);
  await over(restarts);
  const bad = [["error", "error_during_execution", null], ["stopped", "Claude를 다시 시작함", null]];
  await expect("a command that is left makes no good end of it", [fails, restarts].map((id) => [last(id).outcome, last(id).why, jobOf(id).base]), bad);
  await over(builds);
  await over(watches);
  await sleep(1500);
  await expect("after the turn it brought on it is, and told of then", await now(builds, B), ["done", "", 2, [DONE]]);
  await expect("nothing but a watcher left, it is too", await now(watches, M), ["done", "", 1, [DONE]]);
  await over(refused);
  await sleep(500);
  await expect("or a wakeup nobody lets it have", await now(refused, N), ["done", "", 1, [DONE]]);
  // The person writes there before its time.
  await until("its first answer", () => turns(Z) === 1);
  await says(Z, { type: "system", subtype: "init" });
  await says(Z, { type: "result", subtype: "success", is_error: false });
  ahead += 120 * 60_000;
  await sleep(3500);
  await expect("two hours that the computer slept are no silence", [serves, shares, sleeps].map((id) => last(id).outcome), ["running", "running", "running"]);
  passes(31);
  await over(serves);
  await sleep(1500);
  await expect("or half an hour after the last turn", await now(serves, V), ["done", "뒤에서 도는 명령을 남기고 끝남", 1, [DONE]]);
  await expect("not when more than commands are at work", await now(shares, W), ["running", "", 1, []]);
  await expect("nor before it is woken", await now(sleeps, Z), ["running", "", 2, []]);
  await says(Z, { type: "system", subtype: "init" });
  await sleep(4000);
  await expect("then it is at work again", await now(sleeps, Z), ["running", "", 2, []]);
  await says(Z, { type: "result", subtype: "success", is_error: false });
  await over(sleeps);
  await sleep(500);
  await expect("and over with that turn", await now(sleeps, Z), ["done", "", 3, [DONE]]);
  passes(30);
  await over(shares);
  await sleep(1500);
  const silent = "뒤에서 도는 일이 1시간 동안 응답이 없음";
  await expect("then after an hour of silence", [await now(shares, W), jobOf(shares).base], [["error", silent, 1, [`오류로 끝남: ${silent}`]], null]);
  const { items } = chats.byPane[A]!.model;
  const card = items.find((i) => i.kind === "permission")!;
  const request = "Write 승인 요청: made.txt";
  await expect("it is the person who is waited for here", [paneInfo(A)?.status, await now(asks, A)], ["waiting", ["running", "", 1, [request]]]);
  await expect("asked after the turn", items.indexOf(card) > items.findIndex((i) => i.kind === "turn"), true);
  await answerPermission(A, card.id, "allow");
  await over(asks);
  await sleep(1500);
  await expect("answered, it goes on", await now(asks, A), ["done", "", 2, [request, DONE]]);
  await undisturbed("to the end");

  // The same in what is now a chat like any other. The hook repeats it 6 s later.
  const before = (await told()).length;
  await sendMessage(A, tool("Agent", { description: "적어 두기", prompt: WRITE, subagent_type: "general-purpose" }));
  await until("it asks again", () => items.filter((i) => i.kind === "permission").length === 2);
  await sleep(8000);
  await expect("asked in a chat, told of once", [paneInfo(A)?.status, (await told()).slice(before)], ["waiting", [["Claude Code", DONE], ["Claude 채팅", request]]]);
  interrupt(A);
  await sleep(1500);
  await expect("stopped at the card, nobody is waited for", [paneInfo(A)?.status, chats.byPane[A]!.model.status], ["idle", "idle"]);

  // Two subagents ask when their turns are over. One may, and goes on for a
  // while; at the other's card the person stops them. There is no turn to end.
  const pending = () => items.filter((i) => i.kind === "permission" && i.state === "pending");
  for (const [n, file] of ["one.txt", "two.txt"].entries()) {
    // The stand-in calls no tool right after another.
    const answers = turns(A);
    await sendMessage(A, "고마워");
    if (n === 0) await expect("after that the next message can be stopped", chats.byPane[A]!.model.interrupting, false);
    await until("it answers", () => turns(A) === answers + 1);
    await sendMessage(A, tool("Agent", { description: "적어 두기", prompt: `${WRITE.replace("made.txt", file)} SLOW`, subagent_type: "general-purpose" }));
    await until("its card", () => pending().length === n + 1);
  }
  await answerPermission(A, pending()[0].id, "allow");
  await sleep(1500); // the hook tells of what is done then
  await expect("the other one still asks", pending().length, 1);
  interrupt(A);
  await sleep(1500);
  await expect("stopped there, it is not at work", [paneInfo(A)?.status, chats.byPane[A]!.model.status], ["idle", "idle"]);
  dialogs.open = "schedules";
  await shot("10-background");
}

const again = sessionStorage.getItem("reloaded");
start({ sched: first, sched2: second, sched3: again === "later" ? later : again ? () => reloaded(again) : third, sched4: fourth, sched5: fifth, sched6: sixth, sched7: sixth, sched8: eighth });
