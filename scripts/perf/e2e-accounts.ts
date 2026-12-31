// Several Claude accounts, driven through the real UI in a separate amux whose
// HOME is a throw-away one with fake logins and a local stand-in for the API.
// Run by scripts/perf/accounts/run.py, which answers each report on :5398: it
// takes the screenshots, switches the stand-in between "ok" and "out of
// quota", and reads terminal screens.
import { ACCOUNT_COLORS, accountOf, accounts, agreedToMove, loadAccounts } from "/src/lib/accounts.svelte.ts";
import { setTheme } from "/src/lib/settings.svelte.ts";
import { adoptChat, chats, closeChat, openChat, paneNotes, restartChat, sendMessage, setPermissionMode, switchAccount } from "/src/lib/chat/chat.svelte.ts";
import { applyLine, createModel } from "/src/lib/chat/reducer.ts";
import { accountsRemove, accountsSetDefault, accountsState, chatStop, closePane, createWorkspace, focusTab, newTab, splitPane, termAccount, termClaudeLink, writePane } from "/src/lib/ipc.ts";
import { app, closeConfirm, paneInfo, paneOfTab, restorePreviousSession } from "/src/lib/state.svelte.ts";
import { LAB, WORK as W, ask, click, expect, find, shot, sleep, start, until } from "/scripts/perf/e2e-lib.ts";

const model = (P: string) => chats.byPane[P]!.model;
const turns = (P: string) => model(P).items.filter((i) => i.kind === "turn").length;
const answers = (P: string) =>
  model(P).items.filter((i) => i.kind === "assistant").map((i) => (i as { text: string }).text);
const kinds = (P: string) => model(P).items.map((i) => i.kind);

async function say(P: string, text: string) {
  const before = turns(P);
  const sent = await sendMessage(P, text);
  await until(`turn for ${text}`, () => turns(P) > before && model(P).status === "idle", 60_000);
  return sent;
}
async function goTo(P: string, dir: string) {
  await sleep(1200);
  await writePane(P, `cd ${dir}\r`);
  await until("cd", () => paneInfo(P)?.meta.cwd === dir, 15_000);
}
const state = () =>
  accounts.accounts.map((a) => ({ id: a.id, name: a.name, color: a.color, login: a.login, same: a.same_as, used: a.usage?.five_hour?.used_percentage ?? null }));

/** The colours of the dots in `el`, as they are painted. */
function dotColors(el: Element) {
  return [...el.querySelectorAll<HTMLElement>(".dot")].map((dot) => {
    const [r, g, b] = getComputedStyle(dot).backgroundColor.match(/\d+/g)!.map(Number);
    const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    return ACCOUNT_COLORS.find((c) => c.css === hex)?.key ?? hex;
  });
}
/** Each tab in the sidebar: its name, the dots before it, their tooltip. */
const sidebarTabs = () =>
  [...document.querySelectorAll<HTMLElement>(".sidebar .pane-entry")].map((row) => {
    const dots = row.querySelector<HTMLElement>(".tab-accounts");
    const name = [...row.querySelector(".pane-name")!.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE);
    return { name: name.map((n) => n.textContent).join("").trim(), dots: dots ? dotColors(dots) : [], title: dots?.title ?? "" };
  });
const sidebarText = () => document.querySelector<HTMLElement>(".sidebar")!.innerText;

async function first() {
  await until("snapshot", () => app.snapshot !== null && accounts.supported);
  await ask("start", state());

  const ws = await createWorkspace("업무", "채팅");
  await until("pane", () => (app.snapshot?.panes.length ?? 0) === 1);
  const P = app.snapshot!.panes[0].id;
  await goTo(P, W);
  await expect("nothing about accounts before there is a second one", [!!find(".dd-btn"), sidebarTabs()], [false, [{ name: "채팅", dots: [], title: "" }]]);

  // Registering one through the settings.
  await click(".settings-btn");
  await shot("1-settings");
  await click(".accounts-btn");
  await until("own login known", () => accountOf(null)?.login);
  await shot("2-dialog-one");
  const field = find("form input") as HTMLInputElement;
  // As it was done the first time for real: the email for a name.
  field.value = "me@corp.example";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await expect("the first free colour is offered", dotColors(find("form")!), ["orange"]);
  await click("form .ac-colors button[aria-label='초록']");
  await expect("another one can be picked, without sending the form", [dotColors(find("form")!), accounts.accounts.length], [["green"], 1]);
  // The browser is still signed in as the person's first account.
  await ask("next-login", "a");
  await click("form button", "추가하고 로그인");
  await until("account added", () => accounts.accounts.length === 2);
  await until("signed in as the same one", () => accounts.accounts[1]?.same_as, 30_000);
  const B = accounts.accounts[1].id!;
  const L = app.snapshot!.panes.find((p) => p.claude_account === B)!.id;
  await until("told so", () => paneNotes.byPane[L], 5000);
  await expect("the same login twice is told", paneNotes.byPane[L]?.text.includes("'기본' 와 같은 계정(fake-a@example.com)"), true);
  await shot("3-same-login");
  // The person signs in as another one in the browser, then does what the note says.
  await ask("next-login", "b");
  await writePane(L, "\x1b[A");
  await sleep(300);
  await ask("the line that comes back", (await ask("screen", L)).trim().split("\n").slice(-3));
  await writePane(L, "\r");
  await until("signed in", () => accounts.accounts[1]?.login && !accounts.accounts[1].same_as, 30_000);
  await expect("a second login in the same tab is noticed", accounts.accounts[1].login?.email, "fake-b@example.com");
  await expect("the tabs show colours, not the account's name", sidebarTabs(), [
    { name: "채팅", dots: ["aqua"], title: "Claude 계정: 기본" },
    { name: "Claude 로그인", dots: ["green"], title: "Claude 계정: me@corp.example" },
  ]);
  await expect("no email in the sidebar", sidebarText().includes("@"), false);
  await shot("3-signed-in");
  const loginPane = app.snapshot!.panes.find((p) => p.claude_account === B)!;
  await ask("login pane", { note: paneNotes.byPane[loginPane.id]?.text, screen: await ask("screen", loginPane.id) });
  await until("usage", () => accounts.accounts[1].usage, 15_000);
  await ask("accounts", state());
  await click(".settings-btn");
  await click(".accounts-btn");
  await shot("4-dialog-email");
  const nickname = document.querySelectorAll<HTMLInputElement>(".ac-card li input")[1];
  nickname.value = "회사";
  nickname.dispatchEvent(new FocusEvent("blur"));
  await until("renamed", () => accounts.accounts[1].name === "회사");
  await click(".ac-card li:nth-child(2) .ac-colors button[aria-label='보라']");
  await until("recoloured", () => accounts.accounts[1].color === "violet", 5000);
  await expect("a new nickname and colour show at once", sidebarTabs()[1], { name: "Claude 로그인", dots: ["violet"], title: "Claude 계정: 회사" });
  await expect("and are kept", (await accountsState()).accounts.map((a) => [a.name, a.color]), [["기본", "aqua"], ["회사", "violet"]]);
  await shot("4-dialog-two");
  setTheme("tokyo-night-day");
  await shot("4-dialog-two-light");
  setTheme("tokyo-night");
  await click(".ac-foot button");

  // A conversation on the person's own login, then on the other account.
  await focusTab(app.snapshot!.workspaces[0].tabs[0].id);
  await openChat(P);
  await until("chat up", () => model(P).status === "idle");
  let t0 = Date.now();
  await say(P, "첫 메시지");
  const session = model(P).sessionId;
  await ask("first turn", { ms: Date.now() - t0, session, answers: answers(P), account: paneInfo(P)?.claude_account });

  // It goes to work while the question stands there: stays where it is, and
  // the work is not cut off.
  await click(".chat header .dd-btn", "기본");
  await click(".chat header .dd-menu button", "회사");
  await until("asked", () => closeConfirm.open);
  const had = turns(P);
  const work = sendMessage(P, "SLOW 묻는 사이에 시작한 일");
  await until("at work", () => model(P).status !== "idle");
  const gen = chats.byPane[P]!.gen;
  await click(".cc-ok");
  await until("refused", () => paneNotes.byPane[P]?.text, 8000);
  await ask("at work when answered", { note: paneNotes.byPane[P]?.text, account: paneInfo(P)?.claude_account, status: model(P).status });
  await work;
  await until("work finished", () => turns(P) > had && model(P).status === "idle", 20_000);
  await ask("its work went on", { answers: answers(P), sameProcess: chats.byPane[P]!.gen === gen, account: paneInfo(P)?.claude_account });

  await click(".chat header .dd-btn", "기본");
  await shot("5-menu");
  t0 = Date.now();
  await click(".chat header .dd-menu button", "회사");
  await until("asked", () => closeConfirm.open);
  await shot("6-confirm");
  await click(".cc-ok");
  await until("on B", () => paneInfo(P)?.claude_account === B && model(P).status === "idle");
  await ask("switched", { ms: Date.now() - t0, note: paneNotes.byPane[P]?.text, session: model(P).sessionId, items: kinds(P), shell: (await ask("screen", P)).trim().split("\n").slice(-3) });
  await expect("the tab's dot and the header's follow the switch", [sidebarTabs()[0].dots, dotColors(find(".chat header .dd-btn", "회사")!)], [["violet"], ["violet"]]);
  await shot("7-switched");
  await say(P, "둘째 메시지");
  await ask("second turn", { answers: answers(P), same: model(P).sessionId === session });

  // Claude's memory folder, seen from B: no permission card may come up.
  setPermissionMode(P, "default");
  await until("mode", () => model(P).permissionMode === "default");
  const memory = `${LAB}/home/.claude/projects/${W.replace(/[^A-Za-z0-9]/g, "-")}/memory/from-b.md`;
  const before = turns(P);
  await sendMessage(P, `TOOL:${JSON.stringify({ name: "Write", input: { file_path: memory, content: "written from B\n" } })}`);
  await until("memory turn", () => turns(P) > before || kinds(P).includes("permission"), 30_000);
  await ask("memory", { cards: kinds(P).filter((k) => k === "permission").length, tool: model(P).items.filter((i) => i.kind === "tool").map((i: any) => [i.name, i.isError, i.result?.slice(0, 80)]) });

  // Out of quota on B: the card, and going on with the first account.
  await ask("mode", "limit:BBBB");
  await say(P, "셋째 메시지");
  await until("card", () => find(".card.account button"));
  await sleep(1500);
  await shot("8-limit");
  await ask("limit card", { text: find(".card.account")?.textContent?.replace(/\s+/g, " ").trim(), kinds: kinds(P).slice(-4) });
  const n = turns(P);
  await expect("the card's button has the other account's dot", dotColors(find(".card.account button", "기본")!), ["aqua"]);
  await click(".card.account button", "기본");
  await until("asked back", () => closeConfirm.open);
  await click(".cc-ok");
  await until("went on", () => turns(P) > n && model(P).status === "idle", 60_000);
  await ask("mode", "ok");
  await shot("9-went-on");
  await ask("after limit", { account: paneInfo(P)?.claude_account, last: answers(P).slice(-1), user: model(P).items.filter((i) => i.kind === "user").slice(-1), open: !!find(".card.account button"), same: model(P).sessionId === session });

  // A Claude typed by hand in a terminal, moved over.
  const T = await tabWithShell(ws, "터미널");
  await writePane(T, "claude\r");
  await until("terminal claude", async () => (await termClaudeLink(T))?.status === "idle", 30_000);
  await sleep(1500);
  await writePane(T, "from the terminal");
  await sleep(500);
  await writePane(T, "\r");
  await until("terminal answered", async () => (await ask("screen", T)).includes("mock answer"), 30_000);
  await sleep(1500);
  const was = await termClaudeLink(T);
  t0 = Date.now();
  await switchAccount(T, B);
  await ask("terminal switched", { ms: Date.now() - t0, note: paneNotes.byPane[T]?.text, account: paneInfo(T)?.claude_account, was: was?.session });
  await sleep(4000);
  await ask("terminal screen", await ask("screen", T));
  await shot("10-terminal-switched");
  // The toolbar over a terminal, as on hover.
  const css = document.createElement("style");
  css.textContent = ".pane .toolbar { display: flex !important; }";
  document.head.append(css);
  await click(".term-wrap .toolbar .dd-btn");
  await shot("11-terminal-menu");
  await click(".term-wrap .toolbar .dd-btn");
  css.remove();

  // A new tab takes after the one on screen: a conversation born on B.
  await ask("answer the terminal's question", T);
  await sleep(3000);
  await ask("terminal screen", await ask("screen", T));
  const C = await tabWithShell(ws, "회사 채팅");
  await openChat(C);
  await until("chat up on B", () => model(C).status === "idle");
  t0 = Date.now();
  await say(C, "B 에서 시작한 대화");
  await ask("born on B", { ms: Date.now() - t0, account: paneInfo(C)?.claude_account, answers: answers(C), session: model(C).sessionId });
  await shot("12-born-on-b");
  // The header in a third of the window, and the card there.
  const X = await splitPane(C, "horizontal");
  const Y = await splitPane(C, "horizontal");
  await until("split", () => paneInfo(X) && paneInfo(Y));
  await sleep(1500); // their shells
  await expect("panes on one account make one dot", sidebarTabs().at(-1)!.dots, ["violet"]);
  await termAccount(X, null, null);
  await until("X on main", () => !paneInfo(X)?.claude_account);
  await expect("panes on two make two", sidebarTabs().at(-1), { name: "회사 채팅", dots: ["violet", "aqua"], title: "Claude 계정: 회사, 기본" });
  await ask("mode", "limit:BBBB");
  await say(C, "한도에 걸리는 메시지");
  await until("card", () => find(".card.account button"));
  await sleep(1000);
  await shot("12-narrow");
  setTheme("tokyo-night-day");
  await shot("12-narrow-light");
  setTheme("tokyo-night");
  await expect("still no email in the sidebar", sidebarText().includes("@"), false);
  await ask("mode", "ok");
  await closePane(X);
  await closePane(Y);
  await ask("remove in use", await accountsRemove(B).then(() => "removed!", String));
  await sleep(1500); // the session file is written once a second
  await ask("panes", app.snapshot!.panes.map((p) => [p.id, p.claude_account, p.chat, p.claude_session]));
}

async function tabWithShell(ws: string, name: string) {
  const tab = await newTab(ws, name);
  await until("tab", () => paneOfTab(tab));
  const pane = paneOfTab(tab)!;
  await goTo(pane, W);
  return pane;
}

async function second() {
  await until("snapshot", () => app.snapshot !== null && accounts.supported);
  await ask("start", state());
  await restorePreviousSession();
  await until("restored", () => app.snapshot!.panes.length === 4);
  await sleep(9000);
  const panes = app.snapshot!.panes;
  await ask("restored", panes.map((p) => [p.claude_account, p.chat, p.claude_session, chats.byPane[p.id]?.model.status ?? null]));
  const B = accounts.accounts[1].id!;
  await expect("the colours are back after a restart", sidebarTabs().map((t) => [t.name, t.dots]), [["채팅", ["aqua"]], ["Claude 로그인", ["violet"]], ["터미널", ["violet"]], ["회사 채팅", ["violet"]]]);
  const onB = panes.find((p) => p.chat && p.claude_account === B)!;
  const moved = panes.find((p) => p.chat && !p.claude_account)!;
  for (const p of [onB, moved]) {
    await focusTab(p.tab);
    await until("chat back", () => chats.byPane[p.id]?.model.status === "idle", 30_000);
    await say(p.id, "다시 켠 뒤");
    await ask("after restart", { account: p.claude_account, answers: answers(p.id), items: kinds(p.id) });
  }
  const term = panes.find((p) => !p.chat && p.claude_session)!;
  await ask("terminal after restart", { account: term.claude_account, screen: await ask("screen", term.id) });

  // The pane changes accounts while its chat is closed, then the chat opens
  // again: B started that conversation, so a card asks. Both answers.
  for (const [pick, token] of [["회사", "BBBB"], ["기본", "AAAA"]]) {
    await focusTab(onB.tab);
    await chatStop(onB.id);
    await until("stopped", () => model(onB.id).status === "exited");
    await termAccount(onB.id, null, null);
    await until("on main", () => !paneInfo(onB.id)?.claude_account);
    const n = turns(onB.id);
    const sent = await sendMessage(onB.id, "먼저 묻고 보내야 하는 글");
    await until("card", () => find(".card.account button", "이어 가기"), 15_000);
    await shot(`13-other-card-${token}`);
    const text = find(".card.account:not(.settled)")?.textContent?.replace(/\s+/g, " ").trim();
    await restartChat(onB.id); // no answer yet: the same card, not another
    const cards = document.querySelectorAll(".card.account:not(.settled)").length;
    await click(".card.account button", `'${pick}'`);
    await until("carried on", () => model(onB.id).status === "idle", 30_000);
    const quiet = turns(onB.id) === n;
    await say(onB.id, `${pick} 계정으로`);
    await ask("other card", { pick, right: answers(onB.id).at(-1)?.includes(token), sent, quiet, cards, text, account: paneInfo(onB.id)?.claude_account, open: !!find(".card.account button") });
  }

  // Everything off B, then remove it in the dialog.
  for (const p of app.snapshot!.panes) if (p.claude_account) {
    await closeConfirmIfAsked(switchAccount(p.id, null));
    await sleep(2500);
  }
  await ask("before remove", app.snapshot!.panes.map((p) => p.claude_account));
  await click(".settings-btn");
  await click(".accounts-btn");
  await until("checked", () => find(".ac-info", "5시간"), 15_000);
  await click(".ac-card li button", "지우기");
  await until("asked", () => closeConfirm.open);
  await shot("14-remove");
  await click(".cc-ok");
  await until("removed", () => accounts.accounts.length === 1, 30_000);
  await expect("no dots with one account left", sidebarTabs().flatMap((t) => t.dots), []);
  await shot("15-removed");
  await ask("removed", { state: state(), error: find(".ac-error")?.textContent ?? null });
  // Nothing here reaches Anthropic, so the sign-out cannot be confirmed.
  await expect("an unconfirmed sign-out is told", !!find(".ac-error", "claude.ai/settings/claude-code"), true);
}
/** The other way round: conversations born on the added account go to the
 *  person's own login, whose folder has never heard of the added one. */
async function third() {
  await until("snapshot", () => app.snapshot !== null && accounts.supported && accounts.accounts.length === 2);
  const B = accounts.accounts[1].id!;
  // setup.py writes the list as amux did before accounts had colours.
  await expect("a list without colours gets them", accounts.accounts.map((a) => [a.name, a.color]), [["기본", "aqua"], ["회사", "orange"]]);
  await accountsSetDefault(B);
  const ws = await createWorkspace("반대로", "터미널에서");
  await until("pane", () => app.snapshot!.panes.length === 1);
  const T = app.snapshot!.panes[0].id;
  await goTo(T, W);
  await terminalTalk(T, "born on B in a terminal");
  const was = (await termClaudeLink(T))?.session;
  await closeConfirmIfAsked(switchAccount(T, null));
  await sleep(3000);
  await ask("terminal screen", await ask("screen", T));
  await shot("20-terminal-to-main");
  await ask("answer with a copy", T);
  await sleep(2500);
  await ask("terminal screen", await ask("screen", T));
  const now = await termClaudeLink(T);
  await ask("after the copy, nothing said yet", { was, link: now?.session, pane: paneInfo(T)?.claude_session });
  await terminalSay(T, "after the copy");
  await ask("after the copy, one message", { was, link: (await termClaudeLink(T))?.session, pane: paneInfo(T)?.claude_session, screen: (await ask("screen", T)).includes("AAAA") });

  // A chat that took a terminal's conversation over, moved, and given back.
  await focusTab(app.snapshot!.workspaces[0].tabs[0].id);
  const [tab, C] = await (async () => {
    const tab = await newTab(ws, "채팅에서");
    await until("tab", () => paneOfTab(tab));
    return [tab, paneOfTab(tab)!] as const;
  })();
  if (paneInfo(C)?.claude_account !== B) await termAccount(C, B, null);
  await goTo(C, W);
  await terminalTalk(C, "born on B, for the chat");
  await focusTab(tab);
  await openChat(C);
  await until("chat up", () => model(C).status === "idle");
  await closeConfirmIfAsked(switchAccount(C, null));
  await until("on main", () => !paneInfo(C)?.claude_account && model(C).status === "idle");
  await say(C, "now on the own login");
  await ask("chat moved to main", { answers: answers(C), session: model(C).sessionId, card: kinds(C).includes("account") });
  await closeChat(C);
  await sleep(4000);
  await ask("terminal screen", await ask("screen", C));
  await shot("21-handed-back");
  await sleep(1500);
  await ask("panes", app.snapshot!.panes.map((p) => [p.id, p.claude_account, p.chat, p.claude_session]));
}
async function terminalTalk(P: string, text: string) {
  await writePane(P, "claude\r");
  await until("terminal claude", async () => (await termClaudeLink(P))?.status === "idle", 30_000);
  await sleep(1500);
  await terminalSay(P, text);
}
async function terminalSay(P: string, text: string) {
  const count = async () => (await ask("screen", P)).split("mock answer").length;
  const before = await count();
  await writePane(P, text);
  await sleep(500);
  await writePane(P, "\r");
  await until("terminal answered", async () => (await count()) > before, 30_000);
  await until("terminal idle", async () => (await termClaudeLink(P))?.status === "idle", 10_000);
  await sleep(800);
}

/** What a restart makes of the copied conversation: which one comes back, and
 *  does Claude Code ask again? */
async function fourth() {
  await until("snapshot", () => app.snapshot !== null && accounts.supported);
  await restorePreviousSession();
  await until("restored", () => app.snapshot!.panes.length === 2);
  await sleep(8000);
  for (const p of app.snapshot!.panes) {
    await ask("restored", { account: p.claude_account, chat: p.chat, session: p.claude_session });
    await ask("terminal screen", await ask("screen", p.id));
  }
}

/** The bugs found on 2026-12-29, once each. */
async function fifth() {
  await until("snapshot", () => app.snapshot !== null && accounts.supported && accounts.accounts.length === 2);
  const B = accounts.accounts[1].id!;
  const ws = await createWorkspace("버그", "셸 안의 셸");
  await until("pane", () => app.snapshot!.panes.length === 1);
  const T = app.snapshot!.panes[0].id;
  await goTo(T, W);

  // A Claude under a second shell. It used to be ended first and refused then.
  await writePane(T, "bash\r");
  await sleep(1000);
  await writePane(T, "claude\r");
  await until("claude in a second shell", async () => (await termClaudeLink(T))?.status === "idle", 30_000);
  await sleep(1000);
  const was = await termClaudeLink(T);
  await closeConfirmIfAsked(switchAccount(T, B));
  await expect("a claude under another program is left alone", [paneNotes.byPane[T]?.text.includes("그 안에서 연 다른 프로그램"), paneInfo(T)?.claude_account], [true, null]);
  await sleep(1500);
  await expect("and goes on", (await termClaudeLink(T))?.pid, was?.pid);
  await shot("30-refused");

  // What failed for another reason must not look like a limit.
  const C = await tabWithShell(ws, "채팅");
  await openChat(C);
  await until("chat up", () => model(C).status === "idle");
  await say(C, "첫 메시지");
  await ask("mode", "error:AAAA");
  await say(C, "오류가 나는 메시지");
  await ask("mode", "ok");
  const last = model(C).items.at(-1);
  await expect("another error shows as itself", [last?.kind, last?.kind === "notice" && last.text.includes("the stand-in refuses this one")], ["notice", true]);
  const endsWith = (...results: object[]) => {
    const m = createModel();
    applyLine(m, { type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1 } });
    for (const r of results) applyLine(m, { type: "result", subtype: "success", is_error: true, result: "Overloaded", ...r });
    return m.items.map((i) => (i.kind === "notice" ? i.text : i.kind));
  };
  const limit = "사용 한도에 걸렸습니다 (five_hour).";
  await expect("a limit met on the way hides no other error", endsWith({ api_error_status: 529 }), ["turn", "이번 차례가 오류로 끝났습니다: Overloaded", limit]);
  await expect("a turn that went well after all", endsWith({ is_error: false }), ["turn", limit]);
  await expect("the limit itself", [endsWith({ api_error_status: 429, api_error: "usage_limit_reached" }), endsWith({}), endsWith({}, { is_error: true })], [["turn", "account"], ["turn", "account"], ["turn", "account", "turn", "이번 차례가 오류로 끝났습니다: Overloaded"]]);

  // After a reload of the page the chat is found again by its process.
  await closeConfirmIfAsked(switchAccount(C, B));
  await until("on B", () => paneInfo(C)?.claude_account === B && model(C).status === "idle");
  await say(C, "B 로 이어서");
  await expect("carried on with B", [answers(C).at(-1)?.includes("BBBB"), agreedToMove(null, B)], [true, true]);
  delete chats.byPane[C];
  await adoptChat(C);
  await expect("the chat found again knows its account", model(C).account, B);

  // Whoever signs in there next was not agreed to.
  await ask("somebody else signs in on B");
  await loadAccounts();
  await expect("the consent was for somebody else", agreedToMove(null, B), false);
  const session = paneInfo(C)?.claude_session;
  await chatStop(C);
  await until("stopped", () => model(C).status === "exited");
  model(C).sessionId = session ?? null;
  await restartChat(C);
  await expect("so the conversation is not sent there unasked", model(C).items.at(-1)?.kind, "account");
  await shot("31-asks-again");

  // The accounts window: a nickname typed and not confirmed.
  const nickname = async () => {
    await click(".settings-btn");
    await click(".accounts-btn");
    const field = document.querySelectorAll<HTMLInputElement>(".ac-card li input")[1];
    field.focus();
    return field;
  };
  let field = await nickname();
  field.value = "바깥 누르기";
  document.querySelector(".ac-backdrop")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  await until("kept", () => accounts.accounts[1].name === "바깥 누르기", 5000);
  field = await nickname();
  field.value = "버릴 이름";
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await sleep(1000);
  await expect("a click beside the window keeps it, Esc does not", [accounts.accounts[1].name, accounts.dialog], ["바깥 누르기", false]);

  // Signing in again, with the tab closed as soon as it is done.
  await ask("next-login", "a");
  await click(".settings-btn");
  await click(".accounts-btn");
  // Opening the window asked who it is: the one who signed in from outside.
  await until("the new one is known", () => accounts.accounts[1].login?.email === "fake-c@example.com", 10_000);
  const before = app.snapshot!.panes.map((p) => p.id);
  const fresh = () => app.snapshot!.panes.find((p) => !before.includes(p.id))?.id;
  await click(".ac-card li button", "다시 로그인");
  await until("login tab", fresh);
  const L = fresh()!;
  await until("signed in", async () => (await ask("screen", L)).includes("Login successful."), 20_000, 50);
  await closePane(L);
  await expect("not known yet as the tab goes", accounts.accounts[1].login?.email, "fake-c@example.com");
  await until("the last look", () => accounts.accounts[1].login?.email === "fake-a@example.com", 8000);
  await expect("another login on a known account is noticed", accounts.accounts[1].same_as, "기본");
  await sleep(500);
  const looks = await ask("looks");
  await sleep(5000);
  await expect("and nobody goes on looking once the tab is gone", [Number(looks) > 3, await ask("looks")], [true, looks]);

  // A list that will not open, from the start.
  await ask("break the list");
  Object.assign(accounts, { supported: false, accounts: [] });
  await loadAccounts();
  await click(".settings-btn");
  await click(".accounts-btn");
  await until("says what is wrong", () => find(".ac-error", "accounts.json"), 5000);
  await shot("32-broken-list");
  await ask("mend the list");
  await click(".ac-foot button");
  await loadAccounts();
  await expect("and is back when it opens again", accounts.accounts.map((a) => a.name), ["기본", "바깥 누르기"]);
}

async function closeConfirmIfAsked(p: Promise<unknown>) {
  let settled = false;
  void p.finally(() => (settled = true));
  await until("asked, or done", () => closeConfirm.open || settled, 20_000);
  if (closeConfirm.open) await click(".cc-ok");
  await p;
}

start({ accounts: first, accounts2: second, accounts3: third, accounts4: fourth, accounts5: fifth });
