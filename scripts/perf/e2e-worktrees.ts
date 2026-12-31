// The work folder list through the real UI, see worktrees_run.py.
//   trees   every look of it, dark and light, on made-up folders
//   trees2  the keyboard alone (real key presses) and answers that come late,
//           on made-up folders
//   trees3  real repositories, one folder of every kind: what the list says,
//           removing, keeping, opening, and what git and the disk say after
//   trees4  an amux without git
import { chats } from "/src/lib/chat/chat.svelte.ts";
import {
  closeTab,
  createWorkspace,
  focusTab,
  getSnapshot,
  openTab,
  worktreeKeep,
  worktreeRemove,
  type LooseFile,
  type WorkRepo,
  type WorkTree,
  type WorkTreeContents,
  type WorkTreeWhy,
} from "/src/lib/ipc.ts";
import { setTheme, settings, setWorkRoots, toggleChatByDefault } from "/src/lib/settings.svelte.ts";
import { activePane, activeTab, app, askClose, closeConfirm, dialogs, paneInfo, tabCreate } from "/src/lib/state.svelte.ts";
import { THEMES } from "/src/lib/themes.ts";
import { dayText, sizeText } from "/src/lib/worktrees.ts";
import { ask, click, expect, fill, find, shot, sleep, start, until } from "/scripts/perf/e2e-lib.ts";

// ---- commands answered from here instead of by the app ----

/** By command: what it answers, or throws. The bridge itself is read-only, the `fetch` under it is not. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fakes: Record<string, (args: any) => unknown> = {};
const calls: [string, unknown][] = [];
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const cmd = /^ipc:\/\/localhost\/(\w+)/.exec(String(input))?.[1] ?? "";
  if (!fakes[cmd]) return realFetch(input, init);
  const args = JSON.parse(String(init?.body));
  calls.push([cmd, args]);
  const answer = (status: string, body: unknown) =>
    new Response(JSON.stringify(body ?? null), { headers: { "Tauri-Response": status, "content-type": "application/json" } });
  try {
    return answer("ok", await fakes[cmd](args));
  } catch (e) {
    return answer("error", e);
  }
};

/** An answer that is held back until `go`. */
function held<T>(answer: () => T) {
  let go!: () => void;
  const gone = new Promise<void>((r) => (go = r));
  return { go, get: () => gone.then(answer) };
}

const KB = 1024, MB = 1024 * KB, GB = 1024 * MB;
const at = (day: string, time = "10:00") => new Date(`2026-${day}T${time}:00`).getTime();
const repo = (name: string, base: string | null, branches: string[] = []): WorkRepo => ({ path: `/home/lab/IdeaProjects/${name}`, name, base, branches });
function tree(name: string, of: string, verdict: WorkTree["verdict"], why: WorkTreeWhy, changed_ms: number, more: Partial<WorkTree> = {}): WorkTree {
  const repo = `/home/lab/IdeaProjects/${of}`;
  return { path: `${repo}/.worktrees/${name}`, name, repo, branch: `feat/${name}`, verdict, why, changes: 0, commits: 0, changed_ms, ...more };
}
const loose = (...all: [path: string, bytes: number, files?: number, changed_ms?: number][]): LooseFile[] =>
  all.map(([path, bytes, files = 1, changed_ms = at("12-29")]) => ({ path, bytes, files, changed_ms }));
const inside = (freed: number, lost: LooseFile[] = [], rebuilt: LooseFile[] = []): WorkTreeContents => ({ freed, rebuilt, lost });
const caches = (n: number, bytes: number) => loose(...Array.from({ length: n }, (_, i): [string, number] => [`tests/connector/part${i}/__pycache__/`, bytes / n]));

const REPOS = [
  repo("shop-frontend", "origin/develop", ["origin/develop", "origin/main", "manual"]),
  repo("shop-backend", "origin/release/1.0", ["origin/release/1.0", "origin/main"]),
  repo("amux-ubuntu", "origin/main", ["origin/main", ...Array.from({ length: 39 }, (_, i) => `origin/feat/a-branch-with-a-rather-long-name-${i + 1}`)]),
  repo("shop-api-connector", "origin/release/2.1", ["origin/release/2.1", "origin/develop", "origin/main"]),
];
const LOCKED: WorkTreeWhy = { kind: "locked", ours: true, reason: "늘 남겨 둠" };
/** Seven, as in the picture that was agreed on, and their sizes. */
const SEVEN: [WorkTree, WorkTreeContents][] = [
  [tree("shop-2.0.2", "shop-frontend", "free", { kind: "content", base: "origin/develop" }, at("10-26"), { commits: 1 }), inside(4 * MB)],
  [tree("login-cert-tab", "shop-backend", "free", { kind: "merged", base: "origin/release/1.0" }, at("11-30")), inside(71 * MB, [], caches(90, 6 * MB))],
  [
    tree("amux-ubuntu-chat", "amux-ubuntu", "check", { kind: "merged", base: "origin/main" }, at("12-29", "20:50"), { branch: "feat/structured-chat" }),
    inside(
      27.6 * GB,
      loose(["src-tauri/gen/", 340 * KB, 3, at("12-04")], ["target/perf/", 2.9 * GB, 9007]),
      loose(["node_modules/", 39 * MB], ["target/debug/", 22.6 * GB], ["target/release/", 1.8 * GB], ["target/x86_64-pc-windows-gnu/", 148 * MB], ["dist/", 7 * MB], [".svelte-kit/", 4 * KB], ["target/tmp/", 0]),
    ),
  ],
  [tree("shop-manual-develop", "shop-frontend", "keep", { kind: "changes" }, at("10-15"), { changes: 41, commits: 1 }), inside(248 * MB)],
  [tree("shop-2.0.2", "shop-backend", "keep", { kind: "commits" }, at("10-26"), { commits: 3 }), inside(79 * MB)],
  [tree("agent2", "shop-api-connector", "keep", { kind: "recent", minutes: 19 }, at("12-30", "12:35"), { changes: 5, commits: 2 }), inside(23 * MB)],
  [tree("agent5", "shop-api-connector", "keep", LOCKED, at("12-29", "18:20"), { commits: 1 }), inside(22 * MB)],
];
/** As many as there are on the computer this was made on, with names as long. */
const EIGHTEEN: [WorkTree, WorkTreeContents][] = [
  ...SEVEN,
  [tree("login-cert-tab", "shop-frontend", "free", { kind: "pushed" }, at("11-30")), inside(7 * MB)],
  [tree("shop-2.0.1", "shop-backend", "check", { kind: "pushed" }, at("09-22")), inside(71 * MB, loose(["data/database/", 136 * KB, 2, at("09-22")]), caches(91, 6 * MB))],
  [tree("shop-2.0.1", "shop-frontend", "check", { kind: "content", base: "origin/develop" }, at("10-26")), inside(4 * MB, loose([".env", 4 * KB], ["docs/notes/", 24 * KB, 6]))],
  [tree("qa_version", "shop-backend", "keep", { kind: "commits" }, at("10-08"), { commits: 2 }), inside(75 * MB)],
  [tree("qa_version", "shop-frontend", "keep", { kind: "changes" }, at("10-08"), { changes: 8, commits: 1 }), inside(283 * MB)],
  [tree("pay-help", "shop-frontend", "keep", { kind: "commits" }, at("12-07"), { commits: 1 }), inside(15 * MB)],
  [tree("shop-help", "shop-frontend", "keep", { kind: "commits" }, at("12-07"), { commits: 2 }), inside(62 * MB)],
  [tree("shop-manual", "shop-frontend", "keep", { kind: "changes" }, at("09-22"), { changes: 39, commits: 2 }), inside(59 * MB)],
  [tree("agent1", "shop-api-connector", "keep", LOCKED, at("12-30", "11:55"), { changes: 3, commits: 1 }), inside(23 * MB)],
  [tree("agent3", "shop-api-connector", "keep", { kind: "open" }, at("12-30", "10:35"), { commits: 1 }), inside(24 * MB)],
  [tree("agent4", "shop-api-connector", "keep", LOCKED, at("12-30", "10:24")), inside(21 * MB)],
];
const WHYS: [WorkTreeWhy, Partial<WorkTree>?][] = [
  [{ kind: "locked", ours: false, reason: "이동식 디스크에 있는 폴더라 연결이 끊겨 있을 수 있음" }],
  [{ kind: "locked", ours: false, reason: "" }, { changes: 1204, commits: 112 }],
  [{ kind: "busy", what: "rebase" }, { changes: 1 }],
  [{ kind: "nested" }],
  [{ kind: "open" }],
  [{ kind: "recent", minutes: 0 }],
  [{ kind: "unknown", error: `fatal: ${"unable to read tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904 ".repeat(6)}` }],
  [{ kind: "changes" }, { changes: 1204, commits: 112 }],
  [{ kind: "left", count: 2, tip: "1a2b3c4d" }, { commits: 1 }],
];
/** Forty, with every reason, long names, and a year that is over. */
const FORTY: [WorkTree, WorkTreeContents][] = [
  [
    tree(`${"아주-긴-이름의-작업-폴더-".repeat(6)}끝`, "amux-ubuntu", "free", { kind: "merged", base: `origin/${"feat/a-long-branch-name-".repeat(5)}end` }, at("09-01")),
    inside(512 * KB),
  ],
  [tree("a".repeat(120), "shop-api-connector", "check", { kind: "pushed" }, new Date("2025-03-02T10:00").getTime(), { branch: null }), inside(1023.7 * MB, loose([".env", 4 * KB]))],
  ...EIGHTEEN,
  ...Array.from({ length: 20 }, (_, i): [WorkTree, WorkTreeContents] => [
    tree(`it's 폴더 ${i + 1}`, "shop-backend", "keep", WHYS[i % WHYS.length][0], at("08-01") + i * 86_400_000, WHYS[i % WHYS.length][1]),
    inside(i * 700 * KB),
  ]),
];
const SIXTY = inside(
  900 * MB,
  loose(
    [".env", 4 * KB],
    [`data/${"아주 긴 이름의 자료 파일 ".repeat(8)}.sqlite`, 80 * MB],
    ...Array.from({ length: 58 }, (_, i): [string, number] => [`data/export/${i + 1}번째 결과.csv`, (i % 9) * 300 * KB]),
  ),
  loose(...["node_modules", "dist", ".venv", "target/debug", "coverage", "build", "__pycache__", ".turbo"].map((n, i): [string, number] => [`${n}/`, (i + 1) * 9 * MB])),
);

/** Answer the list with these folders, each measured at once. */
function serve(rows: [WorkTree, WorkTreeContents][]) {
  fakes.worktrees_list = ({ bases }) => ({ repos: REPOS.map((r) => ({ ...r, base: bases[r.path] ?? r.base })), trees: rows.map(([t]) => t) });
  fakes.worktree_contents = ({ path }) => rows.find(([t]) => t.path === path)![1];
}

// ---- what is on screen ----

const text = (e: Element | undefined | null) => (e as HTMLElement | null)?.innerText.replace(/\s+/g, " ").trim() ?? "";
/** Each line of the list, its cells apart. */
const lines = () => [...document.querySelectorAll(".card tr")].slice(1).map((r) => [...r.children].map(text).join(" | "));
const row = (name: string) => [...document.querySelectorAll<HTMLElement>(".card tr")].find((r) => text(r.querySelector("td")).startsWith(name))!;
/** The button of that label in a folder's row; without a label its first. */
const button = (name: string, label = "") => [...row(name).querySelectorAll("button")].find((b) => text(b).startsWith(label))!;
const press = (name: string, label?: string) => button(name, label).click();
const confirmation = () => find(".ask");
const inAsk = (label: string) => [...confirmation()!.querySelectorAll("button")].find((b) => b.textContent!.startsWith(label))!;

async function open() {
  dialogs.open = "worktrees";
  await until("the list", () => document.querySelector(".card table"));
  await until("the sizes", () => !text(find(".card")).includes("재는 중"));
}
async function shut() {
  dialogs.open = null;
  await sleep(50);
}

/** A picture, on which no number or name is missing. */
async function picture(name: string) {
  await shot(name);
  const all = [...document.querySelectorAll(".card")].map(text).join(" ");
  if (/undefined|null|NaN/.test(all)) await expect(`${name} has it all`, all, "");
}

/** Every look, in the theme that is set. */
async function looks(name: (n: string) => string) {
  serve(EIGHTEEN);
  const [list, sizes] = [held(() => ({ repos: REPOS, trees: EIGHTEEN.map(([t]) => t) })), held(() => 0)];
  const measured = fakes.worktree_contents;
  fakes.worktrees_list = list.get;
  fakes.worktree_contents = (a) => sizes.get().then(() => measured(a));
  dialogs.open = "worktrees";
  await picture(name("01-finding"));
  list.go();
  await picture(name("02-measuring"));
  sizes.go();
  await until("the sizes", () => !text(find(".card")).includes("재는 중"));
  await picture(name("03-list"));
  find(".card .body")!.scrollTop = 1000;
  await picture(name("03-list-end"));

  const [look, removal] = [held(() => SEVEN[2][1]), held(() => Promise.reject("지우지 않았습니다. 이 폴더에서 연 탭이 있습니다. 탭을 닫고 다시 지우세요."))];
  fakes.worktree_contents = look.get;
  press("amux-ubuntu-chat");
  await picture(name("04-ask-looking"));
  look.go();
  await until("what is in it", () => confirmation()?.querySelector("li"));
  serve(EIGHTEEN.map(([t, c]) => [t.name === "amux-ubuntu-chat" ? { ...t, verdict: "keep", why: { kind: "open" } } : t, c]));
  await picture(name("05-ask-two"));
  confirmation()!.querySelector<HTMLInputElement>("input")!.click();
  await sleep(50);
  await picture(name("06-ask-agreed"));
  fakes.worktree_remove = removal.get;
  inAsk("지우기").click();
  await picture(name("07-removing"));
  removal.go();
  await until("the refusal", () => confirmation()?.querySelector(".error"));
  await picture(name("08-refused"));
  inAsk("취소").click();
  await sleep(50);

  serve(EIGHTEEN);
  press("shop-2.0.2");
  await picture(name("09-ask-nothing-to-lose"));
  inAsk("취소").click();
  await sleep(50);
  press("login-cert-tab");
  await picture(name("10-ask-only-rebuilt"));
  inAsk("취소").click();
  await sleep(50);
  fakes.worktree_contents = () => SIXTY;
  press("login-cert-tab");
  await picture(name("11-ask-sixty"));
  fakes.worktree_remove = () => null;
  serve(EIGHTEEN.filter((_, i) => i !== 1));
  confirmation()!.querySelector<HTMLInputElement>("input")!.click();
  await sleep(50);
  inAsk("지우기").click();
  await until("removed", () => !confirmation());
  await picture(name("12-removed"));
  await shut();

  serve(FORTY);
  await open();
  await picture(name("13-forty"));
  find(".card .body")!.scrollTop = 1100;
  await picture(name("14-forty-scrolled"));
  await click(".card header button", "찾아볼 곳");
  await picture(name("15-setup"));
  document.querySelectorAll<HTMLElement>(".card .dd-btn")[2].click();
  await picture(name("16-setup-branches"));
  await shut();

  fakes.worktrees_list = () => ({ repos: [], trees: [] });
  dialogs.open = "worktrees";
  await picture(name("17-none"));
  await shut();
  fakes.worktrees_list = () => Promise.reject("git을 실행하지 못했습니다: No such file or directory (os error 2)");
  dialogs.open = "worktrees";
  await picture(name("18-failed"));
  await shut();
}

/** A workspace with one terminal, the window in front and the keyboard in it. */
async function begin() {
  await until("snapshot", () => app.snapshot !== null);
  await createWorkspace("업무", "터미널");
  await shot("00-start");
  await keys("shift");
}

async function first() {
  // The day of the picture, whenever this is run.
  const [now, off] = [Date.now, at("12-30", "12:54") - Date.now()];
  Date.now = () => now() + off;
  await begin();
  await looks((n) => n);
  setTheme("tokyo-night-day");
  await looks((n) => `${n}-light`);

  // Every theme, and windows with less room.
  serve(EIGHTEEN);
  await open();
  const [under, faint]: [string[], string[]] = [[], []];
  for (const { id } of THEMES) {
    setTheme(id);
    await sleep(50);
    const title = contrast(find(".card h2")!);
    for (const what of [".good", ".warn"]) {
      const ratio = contrast(find(`.card ${what}`)!);
      const said = `${id} ${what} ${ratio.toFixed(1)}`;
      if (ratio < 4.5) under.push(said);
      if (ratio < Math.min(4.5, 0.6 * title)) faint.push(said);
    }
  }
  await ask("green and yellow words under 4.5", under);
  await expect("none is under 4.5 and under 0.6 of the title's as well", faint, []);
  for (const theme of ["atom-one-light", "solarized-light", "rose-pine-dawn", "nord"]) {
    setTheme(theme);
    await picture(`20-${theme}`);
  }
  setTheme("tokyo-night");
  await ask("size", [1000, 800]);
  await sleep(300);
  const high = [...document.querySelectorAll<HTMLElement>(".card .why")].filter((e) => e.offsetHeight > 24).map(text);
  await expect("1000 px wide, every reason is one line", [high, row("agent2").children[1].clientWidth > 300], [[], true]);
  await picture("21-1000-wide");
  await shut();
  await ask("size", [760, 520]);
  serve(FORTY);
  await open();
  await picture("22-small");
  const list = find(".card .body")!;
  list.scrollTop = 900;
  await click(".card header button", "찾아볼 곳");
  await expect("the settings come into sight, however far down the list was", list.scrollTop, 0);
  document.querySelectorAll<HTMLElement>(".card .dd-btn")[2].click();
  await picture("23-small-setup");
  press("aaaa");
  await picture("24-small-ask-long-name");
  inAsk("취소").click();
  await click(".card header button", "찾아볼 곳");
  fakes.worktree_contents = () => SIXTY;
  press("amux-ubuntu-chat");
  await picture("25-small-ask");
  // All that can stand under the list, at once.
  fakes.worktree_remove = () => null;
  fakes.worktrees_list = () => Promise.reject("git이 멈췄습니다");
  confirmation()!.querySelector<HTMLInputElement>("input")!.click();
  await sleep(50);
  inAsk("지우기").click();
  await until("told", () => !confirmation() && find(".card > .error"));
  await picture("26-small-all-notes");
  await shut();
  await ask("size", [1480, 940]);

  serve(SEVEN);
  await open();
  await expect("the lines of the picture", lines(), [
    "지워도 됨 2커밋이 다른 곳에 남아 있고, 1시간 안에 바뀌지 않았습니다",
    "shop-2.0.2 shop-frontend | 커밋 내용이 모두 develop에 있음 | 10-26 | 4MB | 지우기",
    "login-cert-tab shop-backend | 커밋이 모두 release/1.0에 있음 | 11-30 | 71MB | 지우기",
    "확인하고 지우기 1커밋은 남지만, git에 없는 파일이 함께 지워집니다",
    "amux-ubuntu-chat amux-ubuntu | 커밋이 모두 main에 있음 git에 없는 파일 2.9GB | 12-29 | 27.6GB | 확인",
    "남겨 둠 4쓰는 중이거나 남은 일이 있습니다. 1시간 안에 바뀐 폴더도 여기에 둡니다",
    "shop-manual-develop shop-frontend | 커밋하지 않은 변경 41개 이 컴퓨터에만 있는 커밋 1개 | 10-15 | 248MB | 열기 늘 남겨 두기",
    "shop-2.0.2 shop-backend | 이 컴퓨터에만 있는 커밋 3개 | 10-26 | 79MB | 열기 늘 남겨 두기",
    "agent5 shop-api-connector | 늘 남겨 둠 이 컴퓨터에만 있는 커밋 1개 | 12-29 | 22MB | 열기 풀기",
    "agent2 shop-api-connector | 19분 전에 바뀜 커밋하지 않은 변경 5개, 이 컴퓨터에만 있는 커밋 2개 | 12-30 12:35 | 23MB | 열기 늘 남겨 두기",
  ]);
  const titles = (name: string) => row(name).querySelector<HTMLElement>(".why")!.title;
  await expect("what the reasons mean", [titles("shop-2.0.2"), titles("login-cert-tab"), titles("agent5")], [
    "커밋은 다르지만 바꾼 내용은 모두 develop에 들어 있습니다. 여러 커밋을 하나로 묶어 합치면 이렇게 됩니다.",
    "이 폴더의 커밋이 그대로 release/1.0에 들어 있습니다.",
    "늘 남겨 둠",
  ]);
  await expect("over and under the list", [text(find(".card header")), text(find(".notes"))], [
    "작업 폴더 7개 git worktree로 만든 폴더 찾아볼 곳과 기준 브랜치 ▾ 새로 고침",
    "기준 브랜치 4개는 짐작한 것입니다. 위의 '찾아볼 곳과 기준 브랜치'에서 골라 주세요. 기준 브랜치와 서버에 있는지는 마지막으로 git fetch 한 때의 기록으로 봅니다.",
  ]);
}

const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
/** How well a word stands out from the card; from 4.5 on it can be read (WCAG). */
function contrast(e: Element): number {
  const [a, b] = [getComputedStyle(e).color, getComputedStyle(find(".card")!).backgroundColor].map((color) => {
    paint.fillStyle = color;
    paint.fillRect(0, 0, 1, 1);
    const [red, green, blue] = [...paint.getImageData(0, 0, 1, 1).data].map((v) => (v > 10 ? ((v / 255 + 0.055) / 1.055) ** 2.4 : v / 255 / 12.92));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05;
  });
  return Math.max(a, b) / Math.min(a, b);
}

// ---- the keyboard, and answers that come late ----

/** Real key presses, see `keys` in worktrees_run.py. */
async function keys(what: string) {
  await ask("keys", what);
  await sleep(120);
}
/** What has the keyboard: a button by its folder and label, a card, a terminal. */
function focus(): string {
  const e = document.activeElement as HTMLElement | null;
  if (!e || e === document.body) return "nothing";
  if (e.matches(".ask")) return "the question";
  if (e.matches(".card")) return "the list";
  if (e.matches(".xterm-helper-textarea")) return "the terminal";
  if (e.matches("input[type=checkbox]")) return "[ ]";
  const of = e.closest(".card tr")?.querySelector("b")?.textContent;
  return [of, e.getAttribute("aria-label") ?? text(e)].filter(Boolean).join(" ");
}
/** Where the keyboard goes with each of `n` Tabs. */
async function tabs(n: number, key = "Tab") {
  const seen: string[] = [];
  for (let i = 0; i < n; i++) {
    await keys(key);
    seen.push(focus());
  }
  return seen;
}
const count = (cmd: string) => calls.filter(([c]) => c === cmd).length;
const FOLD = "찾아볼 곳과 기준 브랜치 ▾";
const STOPS = [
  FOLD, "새로 고침", "shop-2.0.2 지우기", "login-cert-tab 지우기", "amux-ubuntu-chat 확인",
  "shop-manual-develop 열기", "shop-manual-develop 늘 남겨 두기", "shop-2.0.2 열기", "shop-2.0.2 늘 남겨 두기",
  "agent5 열기", "agent5 풀기", "agent2 열기", "agent2 늘 남겨 두기", "닫기",
];

async function second() {
  await begin();
  const T = app.snapshot!.panes[0].id;
  serve(SEVEN);
  // As people come: from the palette, which hands the keyboard to the terminal
  // on its way out.
  await keys("ctrl+shift+p");
  await fill(".pal-input", "작업 폴더");
  await keys("Return");
  await expect("the palette opens it", dialogs.open, "worktrees");
  await open();
  await expect("the list has the keyboard", focus(), "the list");
  await expect("Tab goes to every button, and round", await tabs(15), [...STOPS, FOLD]);
  await expect("and back", await tabs(2, "shift+Tab"), ["닫기", "agent2 늘 남겨 두기"]);

  // Up to the question and out of it again, on Enter alone.
  await tabs(8, "shift+Tab");
  await expect("on the big one", focus(), "amux-ubuntu-chat 확인");
  await keys("Return");
  await until("the question", () => confirmation()?.querySelector("li"));
  await expect("the question starts on 취소", focus(), "취소");
  await shot("k1-question");
  await keys("Return Return Return Return Return Return Return");
  await expect("Enter over and over removes nothing", [count("worktree_remove"), count("worktree_keep"), !!confirmation(), focus()], [0, 0, false, "amux-ubuntu-chat 확인"]);
  const looked = count("worktree_contents");
  await keys("Return:1500");
  await expect("held down it asks once", [!!confirmation(), focus(), count("worktree_contents") - looked, count("worktree_remove")], [true, "취소", 1, 0]);

  // Inside the question.
  await expect("which folder, and what happens to all that is in it", [find("#wt-ask")!, ...confirmation()!.querySelectorAll("#wt-ask + p, section")].map(text), [
    "amux-ubuntu의 amux-ubuntu-chat 폴더를 지울까요?",
    SEVEN[2][0].path,
    "그대로 남는 것 커밋, 브랜치 feat/structured-chat, Claude 대화 기록",
    "다시 만들면 되는 것 target/debug 22.6GB, target/release 1.8GB, target/x86_64-pc-windows-gnu 148MB, node_modules 39MB, dist 7MB, 그 밖에 2개 4KB",
    "git에 없어 확인이 필요한 것 target/perf, 파일 9,007개, 12-29 수정 2.9GB src-tauri/gen, 파일 3개, 12-04 수정 340KB",
    "지우면 되살릴 수 없습니다. 이 파일들을 지워도 됩니다",
  ]);
  await expect("Tab stays in the question, past 지우기 while it is off", await tabs(5), ["[ ]", "열기", "늘 남겨 두기", "취소", "[ ]"]);
  await keys("Return");
  await expect("Enter on the box is not an answer", [!!confirmation(), inAsk("지우기").disabled], [true, true]);
  await keys("space");
  await expect("Space ticks it, and 지우기 is on", inAsk("지우기").disabled, false);
  await expect("Tab reaches 지우기", await tabs(4), ["열기", "늘 남겨 두기", "취소", "지우기"]);
  await keys("Escape");
  await expect("Esc closes the question only", [!!confirmation(), focus()], [false, "amux-ubuntu-chat 확인"]);
  await keys("Return");
  await expect("asked again, it is not ticked", [confirmation()!.querySelector("input")!.checked, inAsk("지우기").disabled], [false, true]);

  // Removing, by the keyboard alone.
  const removal = held(() => null);
  fakes.worktree_remove = removal.get;
  await keys("Tab space Tab Tab Tab Tab Return");
  await expect("it is being removed", [count("worktree_remove"), text(confirmation()!.querySelector(".danger"))], [1, "지우는 중…"]);
  await expect("with what was agreed to", calls.find(([c]) => c === "worktree_remove")![1], {
    path: SEVEN[2][0].path, base: "origin/main", agreed: SEVEN[2][1].lost,
  });
  await keys("Escape Return Tab Return Escape");
  await expect("nothing stops or repeats it", [count("worktree_remove"), !!confirmation(), !!find(".card table")], [1, true, true]);
  // The list still has it for a moment: the app reads slowly.
  const slow = held(() => ({ repos: REPOS, trees: SEVEN.filter((_, i) => i !== 2).map(([t]) => t) }));
  fakes.worktrees_list = slow.get;
  removal.go();
  await until("answered", () => !confirmation());
  await sleep(100);
  await expect("gone at once, the rest still there", [lines().length, lines().some((l) => l.includes("amux-ubuntu-chat")), text(find(".card")).includes("재는 중"), text(find(".again"))], [8, false, false, "찾는 중…"]);
  await expect("the list has the keyboard again", focus(), "the list");
  slow.go();
  await until("read again", () => text(find(".again")) === "새로 고침");
  await expect("and the list agrees", [text(find(".card h2")), lines().length], ["작업 폴더 6개", 8]);
  const gone = () => text(find(".notes")).startsWith("amux-ubuntu의 amux-ubuntu-chat 폴더를 지웠습니다. 27.6GB가 비었습니다.");
  await expect("it says what is gone", gone(), true);
  await keys("Tab Tab");
  await expect("still after a Tab", gone(), true);
  await keys("Return");
  await expect("but not after the next thing done", [focus(), gone()], ["새로 고침", false]);

  // Nothing gets out to the terminal or the shortcuts behind.
  await keys("z q ctrl+t ctrl+w ctrl+Tab");
  await expect("no key gets out", [closeConfirm.open, tabCreate.workspace, (await ask("screen", T)).includes("z")], [false, null, false]);
  (document.activeElement as HTMLElement).blur();
  await expect("(the keyboard is nowhere)", focus(), "nothing");
  await keys("z ctrl+w");
  await expect("not even then", [closeConfirm.open, (await ask("screen", T)).includes("z")], [false, false]);
  await expect("and Tab finds its way back", await tabs(1), [FOLD]);

  // The window's own question on top of this one.
  void askClose("amux 를 종료할까요?", "시험");
  await sleep(200);
  await keys("Escape");
  await expect("its Esc is its own", [closeConfirm.open, dialogs.open], [false, "worktrees"]);

  // 풀기: the row goes to another group, the keyboard with it.
  const keeping = () => calls.filter(([c]) => c === "worktree_keep").at(-1)![1];
  serve(SEVEN.map(([t, c]) => [t.name === "agent5" ? { ...t, verdict: "free", why: { kind: "merged", base: "origin/develop" } } : t, c]));
  fakes.worktree_keep = () => null;
  button("agent5", "풀기").focus();
  await keys("Return");
  await until("unlocked", () => text(row("agent5")).includes("지우기"));
  await sleep(100);
  await expect("the keyboard went along", [focus(), keeping()], ["agent5 지우기", { path: SEVEN[6][0].path, keep: false }]);
  // 늘 남겨 두기, answered at once though the list is slow to follow.
  const later = held(() => ({ repos: REPOS, trees: SEVEN.map(([t]) => t) }));
  fakes.worktrees_list = later.get;
  await keys("Return shift+Tab Return");
  await until("kept", () => text(row("agent5")).includes("늘 남겨 둠"));
  await sleep(100);
  await expect("kept at once", [!!confirmation(), focus(), keeping()], [false, "agent5 풀기", { path: SEVEN[6][0].path, keep: true }]);
  later.go();
  await sleep(200);
  // And from a row that stays anyway, there and back.
  let kept = false;
  fakes.worktree_keep = ({ keep }) => ((kept = keep), null);
  fakes.worktrees_list = () => ({ repos: REPOS, trees: SEVEN.map(([t]) => (kept && t.name === "agent2" ? { ...t, why: LOCKED } : t)) });
  button("agent2", "늘 남겨 두기").focus();
  await keys("Return");
  await until("kept", () => text(row("agent2")).includes("늘 남겨 둠"));
  await sleep(100);
  await expect("kept from its row", [focus(), keeping()], ["agent2 풀기", { path: SEVEN[5][0].path, keep: true }]);
  await keys("Return");
  await until("not kept", () => !text(row("agent2")).includes("늘 남겨 둠"));
  await sleep(100);
  await expect("and back", [focus(), keeping()], ["agent2 늘 남겨 두기", { path: SEVEN[5][0].path, keep: false }]);

  // Refused: why, what is in it by now, and the tick and the keyboard off 지우기.
  serve(SEVEN);
  const more = held(() => inside(28 * GB, loose(["src-tauri/gen/", MB, 3], ["target/perf/", 2.9 * GB, 9008], ["src/.env.local", 4 * KB])));
  press("amux-ubuntu-chat");
  await until("the question", () => confirmation()?.querySelector("li"));
  fakes.worktree_remove = () => Promise.reject("그사이 git에 없는 파일이 바뀌었습니다. 다시 확인해 주세요.");
  fakes.worktree_contents = ({ path }) => (path === SEVEN[2][0].path ? more.get() : inside(MB));
  await keys("Tab space Tab Tab Tab Tab Return");
  await until("the refusal", () => confirmation()?.querySelector(".error"));
  const box = () => confirmation()!.querySelector<HTMLInputElement>("input")!;
  await expect("refused, and looking again", [text(confirmation()!.querySelector(".error")), box().checked, box().disabled, inAsk("지우기").disabled, focus()], [
    "그사이 git에 없는 파일이 바뀌었습니다. 다시 확인해 주세요.", false, true, true, "취소",
  ]);
  more.go();
  await until("the new file", () => text(confirmation()).includes(".env.local"));
  await expect("to be agreed to again", [box().checked, box().disabled, inAsk("지우기").disabled, confirmation()!.querySelectorAll("li").length, !!confirmation()!.querySelector(".error")], [
    false, false, true, 3, true,
  ]);
  // Refused because it has to stay now: there is nothing more to agree to.
  fakes.worktree_remove = () => Promise.reject("지우지 않았습니다. 이 폴더에서 연 탭이 있습니다. 탭을 닫고 다시 지우세요.");
  serve(SEVEN.map(([t, c], i) => [i === 2 ? { ...t, verdict: "keep", why: { kind: "open" } } : t, c]));
  await keys("Tab space Tab Tab Tab Tab Return");
  await until("judged again", () => text(row("amux-ubuntu-chat")).includes("열린 탭이 있음"));
  await sleep(100);
  await expect("it stays: the box and 지우기 are off", [box().checked, box().disabled, inAsk("지우기").disabled, await tabs(4)], [false, true, true, ["열기", "늘 남겨 두기", "취소", "열기"]]);
  await shot("k6-stays-now");
  await keys("Escape");

  // Two that git tells apart and the screen cannot (their names are no UTF-8).
  const twins = loose(["data/\ufffd.db", 3 * MB], ["data/\ufffd.db", 5 * MB]);
  serve(SEVEN.map(([t, c], i) => [t, i === 2 ? inside(9 * MB, twins, loose(["target/tmp/", 0], ["dist/", MB])) : c]));
  find(".again")!.click();
  await until("free to go again", () => text(row("amux-ubuntu-chat")).includes("확인"));
  press("amux-ubuntu-chat");
  await until("the question", () => confirmation()?.querySelector("li"));
  await expect("two of one name are two lines", [...confirmation()!.querySelectorAll("li")].map(text), ["data/\ufffd.db, 12-29 수정 5MB", "data/\ufffd.db, 12-29 수정 3MB"]);
  await expect("no size where there is none", text(confirmation()!.querySelectorAll("section")[1]), "다시 만들면 되는 것 dist 1MB, target/tmp");
  await keys("Escape");

  // What fails says so, and what was on screen stays.
  const others = "지울 수 없습니다. 안에 다른 git 저장소가 있습니다: ign/theirs. 먼저 옮기거나 지워 주세요.";
  fakes.worktree_contents = () => Promise.reject(others);
  fakes.worktrees_list = () => Promise.reject("git이 멈췄습니다");
  find(".again")!.click();
  await until("told", () => find(".card > .error"));
  await expect("the list stays", [text(find(".card > .error")), lines().length, text(find(".again"))], ["작업 폴더를 찾지 못했습니다: git이 멈췄습니다", 10, "새로 고침"]);
  await shot("k3-reading-failed");
  press("amux-ubuntu-chat");
  await until("told", () => confirmation()?.querySelector(".error"));
  await expect("another repository inside: not removed, and as the app puts it", [text(confirmation()!.querySelector(".error")), inAsk("지우기").disabled], [others, true]);
  await shot("k4-looking-failed");
  fakes.open_tab = () => Promise.reject("폴더가 없습니다");
  inAsk("열기").click();
  await sleep(100);
  await expect("nor opened, if that fails", [text(confirmation()!.querySelector(".error")), dialogs.open], ["폴더가 없습니다", "worktrees"]);
  delete fakes.open_tab;
  await keys("Escape");
  fakes.worktrees_list = () => ({ repos: REPOS, trees: SEVEN.map(([t]) => t) });
  find(".again")!.click();
  await until("not measured", () => row("agent2").children[3].textContent!.trim() === "");
  await expect("the error is over, and instead of a size there is why it cannot go", [!!find(".card > .error"), text(row("amux-ubuntu-chat")), text(row("shop-2.0.2"))], [
    false, `amux-ubuntu-chat amux-ubuntu 커밋이 모두 main에 있음 ${others} 12-29 확인`, `shop-2.0.2 shop-frontend 커밋 내용이 모두 develop에 있음 ${others} 10-26 확인`,
  ]);

  // Half gone, and no work folder any more: where the rest is stays to be read.
  serve(SEVEN);
  press("amux-ubuntu-chat");
  await until("the question", () => confirmation()?.querySelector("li"));
  const half = "일부만 지워졌습니다. 남은 것은 /home/lab/amux-ubuntu-chat 에 있습니다. error: failed to delete";
  fakes.worktree_remove = () => Promise.reject(half);
  fakes.worktree_contents = ({ path }) => Promise.reject(`작업 폴더가 아닙니다: ${path}`);
  fakes.worktrees_list = () => ({ repos: REPOS, trees: SEVEN.filter((_, i) => i !== 2).map(([t]) => t) });
  await keys("Tab space Tab Tab Tab Tab Return");
  await until("off the list", () => confirmation()?.querySelector(".error") && !text(find(".card")).includes("amux-ubuntu-chat"));
  await sleep(100);
  await expect("it says where the rest is", [text(confirmation()!.querySelector(".error")), inAsk("지우기").disabled, focus()], [half, true, "취소"]);
  await shot("k5-half-gone");
  await keys("Escape");

  // Nothing to lose when it was measured, and something now.
  serve(SEVEN);
  find(".again")!.click();
  await until("measured", () => text(row("shop-2.0.2")).includes("4MB"));
  serve(SEVEN.map(([t, c], i) => [i ? t : { ...t, verdict: "check" }, c]));
  const slowly = held(() => inside(4 * MB, loose([".env", 4 * KB])));
  fakes.worktree_contents = slowly.get;
  find(".again")!.click();
  await until("judged again", () => text(row("shop-2.0.2")).includes("확인"));
  await expect("not a size from before", text(row("shop-2.0.2")), "shop-2.0.2 shop-frontend 커밋 내용이 모두 develop에 있음 git에 없는 파일이 있음 10-26 4MB 확인");
  slowly.go();
  await until("measured again", () => text(row("shop-2.0.2")).includes("git에 없는 파일 4KB"));

  // An answer about one folder must not turn up in the question about another.
  serve(SEVEN);
  const [late, soon] = [held(() => SEVEN[2][1]), held(() => SEVEN[1][1])];
  fakes.worktree_contents = ({ path }) => (path === SEVEN[2][0].path ? late.get() : soon.get());
  press("amux-ubuntu-chat");
  await sleep(100);
  await keys("Escape");
  press("login-cert-tab");
  await sleep(100);
  late.go();
  await sleep(200);
  await expect("a late answer is not shown", [text(find("#wt-ask")), inAsk("지우기").disabled, !!confirmation()!.querySelector("li"), text(confirmation()).includes("살펴보는 중")], ["shop-backend의 login-cert-tab 폴더를 지울까요?", true, false, true]);
  soon.go();
  await sleep(200);
  await expect("its own is, and there is nothing to agree to", [inAsk("지우기").disabled, [...confirmation()!.querySelectorAll("section")].slice(1).map(text)], [
    false, ["다시 만들면 되는 것 __pycache__ 90개 6MB", "그 밖에 git에 없는 파일은 없습니다."],
  ]);
  await keys("Escape");

  // Two readings on their way: the later one counts, whichever comes first.
  const [old, fresh] = [held(() => ({ repos: REPOS, trees: [] })), held(() => ({ repos: REPOS, trees: SEVEN.map(([t]) => t) }))];
  serve(SEVEN);
  fakes.worktrees_list = old.get;
  find(".again")!.click();
  await sleep(50);
  fakes.worktrees_list = fresh.get;
  await click(".card header button", "찾아볼 곳");
  await fill("input[aria-label='찾아볼 곳']", "~/.config");
  await keys("Return");
  await until("another root", () => settings.workRoots.length === 2);
  fresh.go();
  await sleep(150);
  old.go();
  await sleep(200);
  await expect("the later reading counts", text(find(".card h2")), "작업 폴더 7개");

  // The settings.
  serve(SEVEN);
  await expect("read with both folders", calls.filter(([c]) => c === "worktrees_list").at(-1)![1], { roots: ["~", "~/.config"], bases: {} });
  await fill("input[aria-label='찾아볼 곳']", "~/no/such");
  await keys("Return");
  await until("told", () => find(".body .error"));
  await expect("no such folder", [text(find(".body .error")), settings.workRoots], ["폴더가 없습니다: ~/no/such", ["~", "~/.config"]]);
  await shot("k2-no-such-folder");
  await fill("input[aria-label='찾아볼 곳']", "~/.config");
  await keys("Return");
  await sleep(100);
  await expect("nor twice", settings.workRoots, ["~", "~/.config"]);
  const line = (name: string) => [...document.querySelectorAll<HTMLElement>(".line")].find((l) => text(l).startsWith(name))!;
  await fill("input[aria-label='찾아볼 곳']", "~/.claude");
  await keys("Tab Return");
  await expect("더하기 by the keyboard goes off under it, and Tab goes on", [settings.workRoots.length, await tabs(1)], [3, [FOLD.replace("▾", "▴")]]);
  line("~/.claude").querySelector("button")!.focus();
  await keys("Return");
  await expect("빼기 goes with its line, and Tab goes on", [settings.workRoots.length, await tabs(1)], [2, [FOLD.replace("▾", "▴")]]);
  line("~/.config").querySelector("button")!.click();
  line("~").querySelector("button")!.click();
  await sleep(100);
  await expect("without any it is the home folder", [settings.workRoots, line("~").querySelector("button")!.disabled], [["~"], true]);
  const base = () => line("shop-frontend").querySelector<HTMLElement>(".dd-btn")!;
  const guesses = () => text(find(".notes")).split(".")[0];
  await expect("the base branches are guesses", [text(line("shop-frontend")), guesses(), text(find(".body p")).split(". ").at(-1)], [
    "shop-frontend develop (짐작) ▾", "기준 브랜치 4개는 짐작한 것입니다", "고르기 전에는 본체 폴더가 지금 쓰는 브랜치로 짐작합니다.",
  ]);
  base().focus();
  await keys("Return Return");
  await expect("the guess can be picked, and is none any more", [text(line("shop-frontend")), guesses(), settings.workBases], [
    "shop-frontend develop ▾", "기준 브랜치 3개는 짐작한 것입니다", { [REPOS[0].path]: "origin/develop" },
  ]);
  base().focus();
  await keys("Return Down");
  await expect("into the menu", focus(), "main");
  await keys("Escape");
  await expect("Esc closes the menu only", [!!find(".dd-menu"), dialogs.open, focus()], [false, "worktrees", "develop ▾"]);
  await keys("Return Down Return");
  await expect("picked", [text(line("shop-frontend")), focus(), settings.workBases], ["shop-frontend main ▾", "main ▾", { [REPOS[0].path]: "origin/main" }]);
  await expect("and judged by it", calls.filter(([c]) => c === "worktrees_list").at(-1)![1], { roots: ["~"], bases: { [REPOS[0].path]: "origin/main" } });
  await expect("both are kept", JSON.parse(localStorage.getItem("amux.settings")!).workBases, { [REPOS[0].path]: "origin/main" });

  // After a click with the mouse, Tab still shows where it goes.
  const { x, y, width, height } = find(".again")!.getBoundingClientRect();
  await ask("click", [x + width / 2, y + height / 2, innerHeight]);
  const ring = () => [focus(), document.activeElement!.matches(":focus-visible")];
  await expect("the mouse shows no ring", ring(), ["새로 고침", false]);
  await keys("shift+Tab");
  await expect("Tab does, after the mouse too", ring(), [FOLD.replace("▾", "▴"), true]);

  // Closed, with a 풀기 on its way: nobody measures on, and the terminal has the
  // keyboard.
  const [sizes, unlocked] = [held(() => inside(MB)), held(() => null)];
  fakes.worktree_contents = sizes.get;
  fakes.worktree_keep = unlocked.get;
  find(".again")!.click();
  await sleep(200);
  press("agent5", "풀기");
  const before = count("worktree_contents");
  await keys("Escape");
  await expect("Esc closes it", [dialogs.open, !!find(".card"), focus()], [null, false, "the terminal"]);
  sizes.go();
  unlocked.go();
  await sleep(300);
  await expect("and nothing more is measured", count("worktree_contents"), before);
}

// ---- real repositories ----

async function third() {
  await begin();
  const lab = JSON.parse(await ask("repositories")) as Record<"home" | "shop" | "alone" | "named", string>;
  const git = (where: string, ...args: string[]) => ask("git", [where, ...args]);
  const of = (name: string) => `${lab.shop}/.worktrees/${name}`;
  const there = async (path: string) => (await ask("is there", path)) === "true";
  const listed = async (path: string, main = lab.shop) =>
    (await git(main, "-c", "core.quotePath=false", "worktree", "list", "--porcelain")).split("\n\n").find((w) => w.split("\n")[0] === `worktree ${path}`);
  const size = async (path: string) => sizeText(Number(await ask("disk", path)));

  await openTab({ name: "열어 둔 탭", folder: of("terminal"), account: null, show: false });
  const opened = performance.now();
  dialogs.open = "worktrees";
  await until("the list", () => find(".card table"), 60_000);
  await ask("the list took", `${Math.round(performance.now() - opened)} ms`);
  await until("the sizes", () => !text(find(".card")).includes("재는 중"), 60_000);
  await ask("the sizes took", `${Math.round(performance.now() - opened)} ms`);
  await shot("r1-list");
  setTheme("github-light");
  await shot("r1-list-light");
  setTheme("tokyo-night");
  await expect("how many", text(find(".card h2")), "작업 폴더 19개");
  const today = dayText(Date.now()).slice(0, 5);
  const tip = (await git(of("left"), "rev-parse", "HEAD@{1}")).slice(0, 8);
  await expect("every folder, why, since when, and what to do about it", lines().map((l) => l.replace(/(\d{4}-)?(\d\d-\d\d)( \d\d:\d\d)?/, "$2")), [
    "지워도 됨 8커밋이 다른 곳에 남아 있고, 1시간 안에 바뀌지 않았습니다",
    `login shop | 커밋이 모두 develop에 있음 | 11-01 | ${await size(of("login"))} | 지우기`,
    `squash shop | 커밋 내용이 모두 develop에 있음 | 11-02 | ${await size(of("squash"))} | 지우기`,
    `it's 새 화면 shop | 커밋이 모두 develop에 있음 | 11-03 | ${await size(lab.named)} | 지우기`,
    `pushed shop | 커밋이 모두 서버에 올라가 있음 | 11-04 | ${await size(of("pushed"))} | 지우기`,
    `detached shop | 커밋이 모두 develop에 있음 | 11-05 | ${await size(of("detached"))} | 지우기`,
    `inner shop | 커밋이 모두 develop에 있음 | 11-11 | ${await size(of("outer/.worktrees/inner"))} | 지우기`,
    `done it's 혼자 | 커밋이 모두 main에 있음 | 11-15 | ${await size(`${lab.alone}/.worktrees/done`)} | 지우기`,
    "theirs shop | 커밋이 모두 develop에 있음 지울 수 없습니다. 안에 다른 git 저장소가 있습니다: node_modules/theirs. 먼저 옮기거나 지워 주세요. | 11-17 |  | 확인",
    "확인하고 지우기 1커밋은 남지만, git에 없는 파일이 함께 지워집니다",
    `perf shop | 커밋이 모두 develop에 있음 git에 없는 파일 2MB | 11-06 | ${await size(of("perf"))} | 확인`,
    "남겨 둠 10쓰는 중이거나 남은 일이 있습니다. 1시간 안에 바뀐 폴더도 여기에 둡니다",
    `dirty shop | 커밋하지 않은 변경 2개 이 컴퓨터에만 있는 커밋 1개 | 11-07 | ${await size(of("dirty"))} | 열기 늘 남겨 두기`,
    `ahead shop | 이 컴퓨터에만 있는 커밋 3개 | 11-08 | ${await size(of("ahead"))} | 열기 늘 남겨 두기`,
    `usb shop | 잠겨 있음: 외장 디스크에 있음 | 11-09 | ${await size(of("usb"))} | 열기`,
    `agent shop | 늘 남겨 둠 커밋하지 않은 변경 1개, 이 컴퓨터에만 있는 커밋 1개 | 11-10 | ${await size(of("agent"))} | 열기 풀기`,
    "outer shop | 안에 다른 작업 폴더가 있음 | 11-12 |  | 열기 늘 남겨 두기",
    `terminal shop | 열린 탭이 있음 이 컴퓨터에만 있는 커밋 1개 | 11-13 | ${await size(of("terminal"))} | 열기 늘 남겨 두기`,
    `rebasing shop | rebase 하는 중 커밋하지 않은 변경 1개 | 11-14 | ${await size(of("rebasing"))} | 열기 늘 남겨 두기`,
    `wip it's 혼자 | 이 컴퓨터에만 있는 커밋 2개 | 11-16 | ${await size(`${lab.alone}/.worktrees/wip`)} | 열기 늘 남겨 두기`,
    `left shop | 어느 브랜치에도 없는 커밋 2개(${tip}) | 11-18 | ${await size(of("left"))} | 열기 늘 남겨 두기`,
    `fresh shop | 방금 바뀜 | ${today} | ${await size(of("fresh"))} | 열기 늘 남겨 두기`,
  ]);
  const meaning = (name: string) => row(name).querySelector<HTMLElement>(".why")!.title;
  await expect("where it is, on its name, and what the reason means, on that", [row("it's").querySelector("td")!.title, meaning("pushed"), meaning("left")], [
    `${lab.named}\n브랜치 feat/새-화면`,
    "기준 브랜치에는 합쳐지지 않았지만, 커밋이 서버의 다른 브랜치에 모두 있습니다.",
    `브랜치 없이 커밋하고 다른 곳으로 옮겨 가서, 이 폴더의 기록에만 남은 커밋입니다. 남기려면 이 폴더에서 git branch 새이름 ${tip} 로 브랜치를 만드세요. 필요 없으면 터미널에서 git worktree remove 로 지울 수 있습니다.`,
  ]);

  // The question about `perf`, and what happens in the folder while it stands there.
  const perf = of("perf");
  const why = () => text(confirmation()?.querySelector(".error"));
  const looked = () => until("looked", () => confirmation() && !text(confirmation()).includes("살펴보는 중"));
  const refreshed = () => until("the list is read again", () => text(find(".again")) === "새로 고침");
  async function agreeAndRemove() {
    confirmation()!.querySelector<HTMLInputElement>("input")!.click();
    await sleep(50);
    inAsk("지우기").click();
    await sleep(50);
  }
  /** Ask, let something happen meanwhile, and see it refused: the folder is
   *  there, and to be agreed to again, unless it `stays` now anyway. */
  async function refused(after: string, happen: () => Promise<unknown>, reason: string, stays: boolean) {
    await ask("quiet", [perf, "11-06"]);
    find(".again")!.click();
    await sleep(50);
    await refreshed();
    press("perf");
    await looked();
    await happen();
    await agreeAndRemove();
    await until("the refusal", why);
    await refreshed();
    const box = confirmation()!.querySelector("input")!;
    await until("looked again", () => box.disabled === stays);
    await expect(`refused after ${after}`, [why(), box.checked, box.disabled, inAsk("지우기").disabled, await there(perf)], [reason, false, stays, true, true]);
  }
  press("perf");
  await looked();
  await shot("r2-question");
  await expect("what stays, what comes back, what does not", [find("#wt-ask")!, ...confirmation()!.querySelectorAll("#wt-ask + p, section")].map(text), [
    "shop의 perf 폴더를 지울까요?",
    perf,
    "그대로 남는 것 커밋, 브랜치 feat/perf, Claude 대화 기록",
    `다시 만들면 되는 것 target/debug ${await size(`${perf}/target/debug`)}, node_modules ${await size(`${perf}/node_modules`)}`,
    `git에 없어 확인이 필요한 것 target/perf, 파일 2개, 11-06 수정 ${await size(`${perf}/target/perf`)} .env, 11-06 수정 4KB`,
    "지우면 되살릴 수 없습니다. 이 파일들을 지워도 됩니다",
  ]);
  inAsk("취소").click();
  const changed = "그사이 git에 없는 파일이 바뀌었습니다. 다시 확인해 주세요.";
  const late = async (file: string, body?: string) => {
    await ask("put", [`${perf}/${file}`, body ?? "x\n"]);
    await ask("quiet", [perf, "11-06"]);
  };
  await refused("a new file git does not track", () => late("src/.env.local"), changed, false);
  await expect("and it is listed now", [...confirmation()!.querySelectorAll("li .name")].map(text), ["target/perf, 파일 2개, 11-06 수정", ".env, 11-06 수정", "src/.env.local, 11-06 수정"]);
  await shot("r3-refused");
  inAsk("취소").click();
  await refused("one more file in a folder on the list", () => late("target/perf/late.log"), changed, false);
  await expect("and it is counted now", text(confirmation()!.querySelector("li")), `target/perf, 파일 3개, 11-06 수정 ${await size(`${perf}/target/perf`)}`);
  inAsk("취소").click();
  await refused("a file that was just written", () => ask("put", [`${perf}/target/perf/late.log`]), "지우지 않았습니다. 방금 바뀐 폴더입니다. 1시간 동안 바뀌지 않으면 지울 수 있습니다.", true);
  inAsk("취소").click();
  await refused("a change", () => late("src/perf.ts", "changed\n"), "지우지 않았습니다. 커밋하지 않은 변경이 1개 있습니다. 커밋하거나 되돌린 뒤 다시 지우세요.", true);
  await shot("r3-refused-for-good");
  inAsk("취소").click();
  await git(perf, "checkout", "--", ".");
  await refused("a lock", () => git(lab.shop, "worktree", "lock", "--reason", "다른 데서 씀", perf), "지우지 않았습니다. 잠겨 있습니다: 다른 데서 씀", true);
  inAsk("취소").click();
  await git(lab.shop, "worktree", "unlock", perf);
  let tab = "";
  const visit = async () => ({ tab } = await openTab({ name: "그사이 연 탭", folder: perf, account: null, show: false }));
  await refused("a tab", visit, "지우지 않았습니다. 이 폴더에서 연 탭이 있습니다. 탭을 닫고 다시 지우세요.", true);
  inAsk("취소").click();
  await closeTab(tab);

  // Now nothing is in the way.
  find(".again")!.click();
  await sleep(50);
  await refreshed();
  const freed = await size(perf);
  press("perf");
  await looked();
  await agreeAndRemove();
  await until("removed", () => !confirmation(), 20_000);
  await expect("it says so", text(find(".notes")).startsWith(`shop의 perf 폴더를 지웠습니다. ${freed}가 비었습니다.`), true);
  await expect("the folder is gone, from git's list too", [await there(perf), await listed(perf), lines().some((l) => l.startsWith("perf"))], [false, undefined, false]);
  await expect("its branch and commits are not", (await git(lab.shop, "log", "-1", "--format=%s", "feat/perf")), "src/perf.ts");
  await expect("and it can be made again", [await git(lab.shop, "worktree", "add", perf, "feat/perf").then((o) => o.startsWith("FAILED")), await there(`${perf}/src/perf.ts`)], [false, true]);

  // A quote, a space and Hangul in the folder's name, then in the repository's.
  for (const [name, whose, path, main] of [["it's 새 화면", "shop", lab.named, lab.shop], ["done", "it's 혼자", `${lab.alone}/.worktrees/done`, lab.alone]]) {
    press(name);
    await looked();
    await expect("asked by its name, with nothing to agree to", [text(find("#wt-ask")), !!confirmation()!.querySelector("input"), text(confirmation()!.querySelector("section:last-of-type")), inAsk("지우기").disabled], [
      `${whose}의 ${name} 폴더를 지울까요?`, false, "git에 없는 파일은 없습니다.", false,
    ]);
    await expect("git has it", !!(await listed(path, main)), true);
    inAsk("지우기").click();
    await until("removed", () => !confirmation(), 20_000);
    await expect("and then not", [await there(path), await listed(path, main)], [false, undefined]);
  }
  press("detached");
  await looked();
  await expect("no branch to speak of", text(confirmation()!.querySelector("section")), "그대로 남는 것 커밋, Claude 대화 기록");
  inAsk("취소").click();
  await sleep(50);
  press("theirs");
  await looked();
  await expect("another repository inside: it cannot go", [why(), inAsk("지우기").disabled], ["지울 수 없습니다. 안에 다른 git 저장소가 있습니다: node_modules/theirs. 먼저 옮기거나 지워 주세요.", true]);
  await shot("r7-another-inside");
  inAsk("취소").click();
  await sleep(50);

  // 늘 남겨 두기 and 풀기 are git's own lock.
  press("squash");
  await looked();
  inAsk("늘 남겨 두기").click();
  await until("kept", () => text(row("squash")).includes("늘 남겨 둠"));
  await expect("git has it locked", (await listed(of("squash")))?.split("\n").at(-1), "locked 늘 남겨 둠");
  await refreshed();
  await expect("and the list agrees", text(row("squash")).includes("늘 남겨 둠"), true);
  press("squash", "풀기");
  await until("free again", () => text(row("squash")).includes("지우기"));
  await expect("git has let go", (await listed(of("squash")))?.includes("locked"), false);
  press("ahead", "늘 남겨 두기");
  await until("kept", () => text(row("ahead")).includes("늘 남겨 둠"));
  await expect("the same from its row, with what is left to do there", [(await listed(of("ahead")))?.split("\n").at(-1), text(row("ahead").children[1])], ["locked 늘 남겨 둠", "늘 남겨 둠 이 컴퓨터에만 있는 커밋 3개"]);
  press("ahead", "풀기");
  await until("not kept", () => !text(row("ahead")).includes("늘 남겨 둠"));
  await expect("and back", [(await listed(of("ahead")))?.includes("locked"), text(row("ahead").children[1])], [false, "이 컴퓨터에만 있는 커밋 3개"]);

  // Forty thousand files, and a git that takes its time: nothing gives up, and
  // the window goes on.
  await ask("put", [`${lab.home}/slow`]);
  press("pushed");
  await looked();
  let [last, longest] = [performance.now(), 0];
  const beat = setInterval(() => ([longest, last] = [Math.max(longest, performance.now() - last), performance.now()]), 10);
  const began = performance.now();
  inAsk("지우기").click();
  await sleep(3000);
  await shot("r4-removing");
  const asked = performance.now();
  await getSnapshot();
  const answered = performance.now() - asked;
  await until("removed", () => !confirmation(), 40_000);
  clearInterval(beat);
  const took = performance.now() - began;
  await ask("the big one took", { took: Math.round(took), longestPause: Math.round(longest), snapshot: Math.round(answered) });
  await expect("more than ten seconds, and it is all gone", [took > 10_000, longest < 300, answered < 300, await there(of("pushed")), await listed(of("pushed"))], [true, true, true, false, undefined]);
  await ask("drop", `${lab.home}/slow`);

  // Not even asked directly does anything else go, or somebody else's lock.
  const others = [lab.shop, `${lab.shop}/`, `${lab.shop}/.worktrees`, `${of("login")}/src`, `${of("login")}/..`, lab.home, `${lab.home}/way to login`];
  const answers = await Promise.all(others.map((path) => worktreeRemove(path, "origin/develop", []).then(() => "REMOVED", String)));
  await expect("only a work folder can be removed", answers, others.map((path) => `작업 폴더가 아닙니다: ${path}`));
  await expect("all still there", await Promise.all([lab.shop, of("login"), `${of("login")}/src/login.ts`].map(there)), [true, true, true]);
  const answer = await worktreeKeep(of("usb"), false).then(() => "UNLOCKED", String);
  await expect("the other lock is still on", [answer, (await listed(of("usb")))?.split("\n").at(-1)], ["amux에서 건 잠금이 아니어서 풀지 않았습니다", "locked 외장 디스크에 있음"]);

  // Another base branch, chosen in the settings.
  await click(".card header button", "찾아볼 곳");
  const line = () => [...document.querySelectorAll<HTMLElement>(".line")].find((l) => text(l).startsWith("shop"))!;
  await expect("the base is guessed from the main folder's branch", text(line()), "shop develop (짐작) ▾");
  line().querySelector<HTMLElement>(".dd-btn")!.click();
  await sleep(100);
  await shot("r5-settings");
  [...line().querySelectorAll<HTMLElement>("[role=option]")].find((o) => text(o) === "main")!.click();
  await until("judged again", () => !text(row("login")).includes("develop"));
  await expect("login is not in main, but on the server", text(row("login")).includes("커밋이 모두 서버에 올라가 있음"), true);
  await expect("chosen, not guessed", text(line()), "shop main ▾");
  await click(".card header button", "찾아볼 곳");

  // 열기: a tab of its own, from the list or the question, then back to that one.
  const panes = () => app.snapshot!.panes.length;
  const before = panes();
  press("dirty");
  await until("a tab", () => panes() === before + 1 && !dialogs.open);
  await until("in front", () => activeTab()?.name === "dirty shop");
  await sleep(300);
  await expect("the tab is in the folder and has the keyboard", [paneInfo(activePane()!)?.meta.cwd, focus()], [of("dirty"), "the terminal"]);
  dialogs.open = "worktrees";
  await until("the list", () => find(".card table"), 60_000);
  press("login");
  await looked();
  inAsk("열기").click();
  await until("a tab", () => panes() === before + 2 && !dialogs.open);
  await until("in front", () => activeTab()?.name === "login shop");
  await sleep(300);
  await expect("so is the one opened from the question", [paneInfo(activePane()!)?.meta.cwd, !!confirmation(), focus()], [of("login"), false, "the terminal"]);
  await focusTab(app.snapshot!.workspaces[0].tabs[0].id);
  dialogs.open = "worktrees";
  await until("the list", () => find(".card table"), 60_000);
  await expect("it says so, and what else there is", text(row("dirty").children[1]), "열린 탭이 있음 커밋하지 않은 변경 2개, 이 컴퓨터에만 있는 커밋 1개");
  press("dirty");
  await until("closed", () => !dialogs.open);
  await until("in front", () => activeTab()?.name === "dirty shop");
  await sleep(300);
  await expect("no second tab", [panes(), focus()], [before + 2, "the terminal"]);
  toggleChatByDefault();
  dialogs.open = "worktrees";
  await until("the list", () => find(".card table"), 60_000);
  press("ahead");
  await until("a chat", () => activeTab()?.name === "ahead shop" && chats.byPane[activePane()!]?.model.status === "idle", 40_000);
  await expect("with chats by default it is one, in the folder", paneInfo(activePane()!)?.meta.cwd, of("ahead"));
  await shot("r6-chat");
  toggleChatByDefault();

  // A repository without any, a folder without a repository, and no folder.
  setWorkRoots(["~/projects/plain", "~/store", "~/no/such"]);
  dialogs.open = "worktrees";
  await until("none", () => find(".card .empty") && !text(find(".card .empty")).includes("찾는 중"));
  await expect("none, and where it looked", [text(find(".card .empty")), text(find(".notes"))], [
    "git worktree로 만든 폴더가 없습니다. 찾아본 곳: ~/projects/plain, ~/store, ~/no/such (다섯 단계 아래까지). 다른 곳에 있으면 위에서 더해 주세요.", "",
  ]);
}

/** An amux that has no git (worktrees_run.py takes it out of the PATH). */
async function fourth() {
  await begin();
  dialogs.open = "worktrees";
  await until("an answer", () => find(".card .again") && text(find(".again")) === "새로 고침");
  await expect("it says that git is what is missing", [text(find(".card > .error")).split(": ").slice(0, 2), text(find(".notes"))], [["작업 폴더를 찾지 못했습니다", "git을 실행하지 못했습니다"], ""]);
  await shot("g1-no-git");
}

start({ trees: first, trees2: second, trees3: third, trees4: fourth });
