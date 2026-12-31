# Real WebKitGTK + fake backend, as the files pop-out window ("files" label):
# a subagent's own cell after its chat's cell, typing its edits (also one that
# landed before the window opened), the chat's cell leaving the subagent's
# changes alone but still playing other ones, zoom by cell, and the cell going
# when the main window says its card closed.
import json, sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5391/"

MOCK = r"""
(() => {
  const PANE = "11111111-1111-4111-8111-111111111111", WS = "22222222-2222-4222-8222-222222222222", TAB = "33333333-3333-4333-8333-333333333333";
  const callbacks = new Map(); let nextCb = 1;
  const listeners = new Map(); let nextEv = 1;
  const snapshot = {
    workspaces: [{ id: WS, name: "w", tabs: [{ id: TAB, name: "chat", layout: { type: "leaf", pane: PANE }, active_pane: PANE }], active_tab: TAB }],
    panes: [{ id: PANE, workspace: WS, tab: TAB, meta: { cwd: "/w", git_branch: "main", listening_ports: [], title: null, kitty_keyboard: false }, notification: null, status: "processing", exited: false, claude_session: null, chat: true }],
    active_workspace: WS, notifications: [],
  };
  window.__PANE = PANE;
  window.__emits = [];
  window.__fs = { "/w/notes.txt": "alpha\nBETA\ngamma\n", "/w/other.txt": "one\n" };
  window.__head = { "/w/notes.txt": "alpha\nbeta\ngamma\n", "/w/other.txt": "one\n" };
  // other changed files of the folder, there from the start (both cells take
  // them in at their first look, nobody plays them)
  for (let i = 0; i < 20; i++) window.__fs[`/w/d${i}.txt`] = "x\n";
  const file = (m, p) => (m[p] === undefined ? { kind: "missing", text: "", truncated: false, size: 0 } : { kind: "text", text: m[p], truncated: false, size: m[p].length });
  window.__deliver = (event, payload) => { for (const l of listeners.get(event) ?? []) { const cb = callbacks.get(l.handler); if (cb) cb({ event, id: l.id, payload }); } };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "files" }, currentWebview: { windowLabel: "files", label: "files" } },
    transformCallback(cb) { const id = nextCb++; callbacks.set(id, cb); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(p) { return p; },
    async invoke(cmd, args) {
      switch (cmd) {
        case "plugin:event|listen": { const id = nextEv++; const arr = listeners.get(args.event) ?? []; arr.push({ id, handler: args.handler }); listeners.set(args.event, arr); return id; }
        case "plugin:event|emit": window.__emits.push(args.event); return null;
        case "get_snapshot": return JSON.parse(JSON.stringify(snapshot));
        case "files_state": return { panes: [PANE], look: null };
        case "work_root": return { root: "/w", git: true, branch: "main" };
        case "work_status": {
          window.__statusN = (window.__statusN ?? 0) + 1;
          const all = new Set([...Object.keys(window.__fs), ...Object.keys(window.__head)]);
          const out = [];
          for (const p of all) {
            if (window.__fs[p] === window.__head[p]) continue;
            out.push({ path: p.slice(3), status: window.__head[p] === undefined ? "new" : window.__fs[p] === undefined ? "deleted" : "modified", from: null, added: null, removed: null });
          }
          return out;
        }
        case "work_read": (window.__reads ??= []).push(args.rel); return file(window.__fs, args.root + "/" + args.rel);
        case "work_head": return file(window.__head, args.root + "/" + args.rel);
        case "work_list": return [];
        default: return null;
      }
    },
  };
})();
"""

TEST = r"""
(async () => {
  const out = [];
  const check = (name, ok, info) => out.push((ok ? "PASS " : "FAIL ") + name + (info === undefined ? "" : " " + JSON.stringify(info)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 5000) => { const t = performance.now(); while (performance.now() - t < ms) { if (f()) return true; await sleep(20); } return false; };
  const P = window.__PANE, A = "toolu_A", SUBKEY = P + ":" + A;
  const chat = (obj) => window.__deliver("chat:event", { pane: P, gen: 1, kind: "line", data: JSON.stringify(obj) });
  const subs = (msg) => window.__deliver("files:subs", { pane: P, ...msg });
  const cell = (k) => document.querySelector(`.cell[data-key="${k}"]`);
  const docOf = (k) => (cell(k)?.querySelector(".cm-content")?.innerText ?? "").replace(/\n+$/, "");
  // what each cell's activity line said, and whether live marks showed
  let log = {}; const live = {};
  setInterval(() => {
    for (const c of document.querySelectorAll(".cell")) {
      const k = c.dataset.key;
      const what = c.querySelector(".activity .what")?.textContent?.trim();
      const ph = c.querySelector(".activity .phase")?.textContent?.trim();
      if (ph) { const e = what + ":" + ph; const arr = (log[k] ??= []); if (arr[arr.length - 1] !== e) arr.push(e); }
      if (c.querySelector(".cm-live-del, .cm-live-add, .cm-live-caret")) live[k] = true;
    }
  }, 10);
  const saw = (k, s) => (log[k] ?? []).some((e) => e.includes(s));

  if (!(await until(() => window.__emits.includes("files:subs-ask"), 15000))) { document.title = "RESULT:" + JSON.stringify(["FAIL the window never asked for the subagents' cells " + JSON.stringify(window.__emits)]); return; }
  check("the window asks the main window for the subagents' cells once it listens", true);
  chat({ type: "system", subtype: "init", session_id: "s1", model: "m", cwd: "/w" });
  await until(() => cell(P), 8000);
  await sleep(600); // the chat's panel takes its first look (baseline)

  // 1) the window opened just after the subagent's first edit landed
  subs({ kind: "state", cells: [{ id: A, label: "서브에이전트 #1 노트 고치기", finished: false }], rows: { [A]: [
    { toolUseId: "tu1", name: "Edit", path: "/w/notes.txt", input: { file_path: "/w/notes.txt", old_string: "beta", new_string: "BETA" }, done: true, isError: false, awaiting: false, arrivedMs: Date.now() - 800 } ] } });
  await until(() => cell(SUBKEY));
  const order = [...document.querySelectorAll(".cell")].map((c) => c.dataset.key);
  check("the subagent's cell comes right after its chat's cell", JSON.stringify(order) === JSON.stringify([P, SUBKEY]), order);
  check("its title names the chat and the subagent's card", (cell(SUBKEY)?.textContent ?? "").includes("▸ 서브에이전트 #1 노트 고치기"));
  await until(() => saw(SUBKEY, "고쳤습니다"), 6000);
  check("an edit that landed before the window opened is still typed", saw(SUBKEY, "notes.txt:고치는 중") && live[SUBKEY] === true, log[SUBKEY]);
  check("and ends as the file is", docOf(SUBKEY) === "alpha\nBETA\ngamma", docOf(SUBKEY));
  check("only the chat's cell can be put back", document.querySelectorAll('button[title="이 파일 창을 원래 세션 화면으로 되돌리기"]').length === 1);

  // 2) the next edit, as it really comes: the call, the file changes, the result
  const subEdit = async (id, name, path, input, after, extra = {}) => {
    const t0 = performance.now();
    subs({ kind: "row", sub: A, row: { toolUseId: id, name, path, input, done: false, isError: false, awaiting: false, arrivedMs: Date.now(), ...extra } });
    chat({ type: "assistant", parent_tool_use_id: A, message: { id: "m_" + id, content: [{ type: "tool_use", id, name, input }] } });
    await sleep(40);
    window.__fs[path] = after;
    chat({ type: "user", parent_tool_use_id: A, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
    subs({ kind: "row", sub: A, row: { toolUseId: id, name, path, done: true, isError: false, awaiting: false, ...extra } });
    return t0;
  };
  log = {};
  const t0 = await subEdit("tu2", "Edit", "/w/notes.txt", { file_path: "/w/notes.txt", old_string: "gamma", new_string: "GAMMA" }, "alpha\nBETA\nGAMMA\n");
  await until(() => saw(SUBKEY, "고쳤습니다"), 6000);
  const took = Math.round(performance.now() - t0);
  check("a new edit is typed in the subagent's cell", saw(SUBKEY, "notes.txt:고치는 중"), log[SUBKEY]);
  check("quickly (three times the first speed)", took < 1500, { ms: took });
  check("the cell shows the result", docOf(SUBKEY) === "alpha\nBETA\nGAMMA", docOf(SUBKEY));
  await sleep(1500);
  check("the chat's own cell does not play the subagent's change", !saw(P, "notes.txt"), log[P]);

  // 3) a Write of a new file, its "before" read by the main window
  log = {};
  await subEdit("tu3", "Write", "/w/new.txt", { file_path: "/w/new.txt", content: "hello\nworld\n" }, "hello\nworld\n", { before: "" });
  await until(() => saw(SUBKEY, "다 썼습니다"), 6000);
  check("a subagent's Write is typed as a new file", saw(SUBKEY, "new.txt:새 파일을 쓰는 중"), log[SUBKEY]);
  check("and shows its content", docOf(SUBKEY) === "hello\nworld", docOf(SUBKEY));

  // 4) a change nobody's subagent made: the chat's cell plays it, the subagent's does not
  log = {};
  window.__fs["/w/other.txt"] = "one\ntwo\n";
  chat({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_main_bash", content: "ok" }] } });
  await until(() => saw(P, "other.txt"), 6000);
  check("the chat's cell still plays other changes", saw(P, "other.txt"), log[P]);
  check("the subagent's cell does not", !saw(SUBKEY, "other.txt") && ![...cell(SUBKEY).querySelectorAll(".tab")].some((t) => t.textContent.includes("other.txt")), log[SUBKEY]);

  // 5) zoom works per cell
  cell(SUBKEY).querySelector(".cm-content").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await sleep(150);
  check("double-click zooms the subagent's cell alone", cell(P).classList.contains("gone") && !cell(SUBKEY).classList.contains("gone"));

  // the subagent's cell alone shows: after its own change it reads its open
  // tabs, not every changed file of the folder. Only the main window's word
  // here (no chat line), so the chat's hidden cell takes no look meanwhile.
  // the chat's cell (hidden now) takes a look of its own once its playback of
  // other.txt is over: let that end first
  await until(() => (log[P] ?? []).some((e) => e.startsWith("other.txt:") && /보여 줬습니다|반영합니다/.test(e)), 8000);
  window.__reads = [];
  for (let n = -1, t0 = performance.now(), still = t0; performance.now() - t0 < 20000; await sleep(100)) {
    if (window.__reads.length !== n) { n = window.__reads.length; still = performance.now(); }
    else if (performance.now() - still > 1500) break;
  }
  window.__reads = [];
  const status0 = window.__statusN ?? 0;
  log = {};
  const tu4 = { file_path: "/w/notes.txt", old_string: "alpha", new_string: "ALPHA" };
  subs({ kind: "row", sub: A, row: { toolUseId: "tu4", name: "Edit", path: "/w/notes.txt", input: tu4, done: false, isError: false, awaiting: false, arrivedMs: Date.now() } });
  await sleep(40);
  window.__fs["/w/notes.txt"] = "ALPHA\nBETA\nGAMMA\n";
  subs({ kind: "row", sub: A, row: { toolUseId: "tu4", name: "Edit", path: "/w/notes.txt", done: true, isError: false, awaiting: false } });
  await until(() => saw(SUBKEY, "고쳤습니다"), 6000);
  await sleep(800);
  const decoys = window.__reads.filter((r) => /^d\d+\.txt$/.test(r)).length;
  check("after its own change the subagent's cell reads only its open tabs", decoys === 0 && window.__reads.includes("notes.txt"), { decoys, reads: window.__reads });
  check("and asks git nothing (its chat's cell does that)", (window.__statusN ?? 0) === status0, { gitRuns: (window.__statusN ?? 0) - status0 });

  cell(SUBKEY).querySelector(".cm-content").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await sleep(150);
  check("and again splits back", !cell(P).classList.contains("gone"));

  // 6) its card closed in the main window
  subs({ kind: "cells", cells: [] });
  await sleep(200);
  check("the cell goes with its card", !cell(SUBKEY) && !!cell(P));

  // 7) a subagent that only looks (Read, Grep): its results give the chat's
  // cell no new look at the disk; one that may change files (Bash) does
  chat({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_main2", content: "ok" }] } });
  await sleep(700); // that look is over, the next timed one is seconds away
  const n0 = window.__statusN;
  for (let i = 0; i < 5; i++) {
    chat({ type: "assistant", parent_tool_use_id: A, message: { id: "mr" + i, content: [{ type: "tool_use", id: "tr" + i, name: i % 2 ? "Grep" : "Read", input: { file_path: "/w/notes.txt", pattern: "x" } }] } });
    chat({ type: "user", parent_tool_use_id: A, message: { content: [{ type: "tool_result", tool_use_id: "tr" + i, content: "..." }] } });
    await sleep(60);
  }
  await sleep(500);
  const looked = window.__statusN - n0;
  chat({ type: "assistant", parent_tool_use_id: A, message: { id: "mb1", content: [{ type: "tool_use", id: "tb1", name: "Bash", input: { command: "touch x" } }] } });
  chat({ type: "user", parent_tool_use_id: A, message: { content: [{ type: "tool_result", tool_use_id: "tb1", content: "" }] } });
  await until(() => window.__statusN > n0 + looked, 3000);
  check("a subagent's Read and Grep results give the chat's cell no new look, its Bash result does", looked === 0 && window.__statusN > n0 + looked, { looked, bash: window.__statusN - n0 - looked });

  // 8) subagent B's cell opens after its edit landed, an edit that keeps the
  // old text and adds a line after it: typed once, not on top of the result
  const B = "toolu_B", BKEY = P + ":" + B;
  const bCall = (id, name, input) => chat({ type: "assistant", parent_tool_use_id: B, message: { id: "m_" + id, content: [{ type: "tool_use", id, name, input }] } });
  const bResult = (id) => chat({ type: "user", parent_tool_use_id: B, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
  const watchDoc = (k, part) => { let most = 0, seen = false; const id = setInterval(() => { const d = docOf(k); most = Math.max(most, d.split(part).length - 1); }, 5); return () => { clearInterval(id); return most; }; };
  window.__head["/w/ins.txt"] = "a();\nb();\n";
  const ins = { file_path: "/w/ins.txt", old_string: "a();", new_string: "a();\nx();" };
  bCall("tuI", "Edit", ins);
  window.__fs["/w/ins.txt"] = "a();\nx();\nb();\n";
  bResult("tuI");
  log = {};
  subs({ kind: "cells", cells: [{ id: B, label: "서브에이전트 #2 줄 넣기", finished: false }] });
  subs({ kind: "row", sub: B, row: { toolUseId: "tuI", name: "Edit", path: "/w/ins.txt", input: ins, done: true, isError: false, awaiting: false, arrivedMs: Date.now() - 500 } });
  await until(() => cell(BKEY), 4000);
  const stopI = watchDoc(BKEY, "x();");
  await until(() => saw(BKEY, "ins.txt:고쳤습니다"), 6000);
  await sleep(400);
  const mostX = stopI();
  check("a late cell types an edit that keeps the old text once (never on top of the result)", saw(BKEY, "ins.txt:고치는 중") && mostX === 1 && docOf(BKEY) === "a();\nx();\nb();", { mostX, doc: docOf(BKEY), log: log[BKEY] });

  // 9) the same small edit: the subagent's cell types it clearly faster than the chat's
  const timeEdit = async (k, file, run) => { log = {}; const t0 = performance.now(); await run(); await until(() => saw(k, file + ":고쳤습니다"), 6000); return performance.now() - t0; };
  const mainTook = await timeEdit(P, "notes.txt", async () => {
    const e = { file_path: "/w/notes.txt", old_string: "BETA", new_string: "BETA2" };
    chat({ type: "assistant", message: { id: "m_tm1", content: [{ type: "tool_use", id: "tm1", name: "Edit", input: e }] } });
    await sleep(40);
    window.__fs["/w/notes.txt"] = window.__fs["/w/notes.txt"].replace("BETA", "BETA2");
    chat({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tm1", content: "ok" }] } });
  });
  const subTook = await timeEdit(BKEY, "ins.txt", async () => {
    const e = { file_path: "/w/ins.txt", old_string: "b();", new_string: "b2();" };
    subs({ kind: "row", sub: B, row: { toolUseId: "tuS", name: "Edit", path: "/w/ins.txt", input: e, done: false, isError: false, awaiting: false, arrivedMs: Date.now() } });
    bCall("tuS", "Edit", e);
    await sleep(40);
    window.__fs["/w/ins.txt"] = "a();\nx();\nb2();\n";
    bResult("tuS");
    subs({ kind: "row", sub: B, row: { toolUseId: "tuS", name: "Edit", path: "/w/ins.txt", done: true, isError: false, awaiting: false } });
  });
  check("the subagent's cell types the same edit at least a quarter faster than the chat's", subTook < mainTook * 0.75, { mainMs: Math.round(mainTook), subMs: Math.round(subTook) });

  // 10) a Write over a file that already landed, its "before" read coming a
  // moment after the call: typed from that before, not from the result
  window.__fs["/w/over.txt"] = window.__head["/w/over.txt"] = "old1\nold2\n";
  const w = { file_path: "/w/over.txt", content: "new1\nnew2\n" };
  bCall("tuW", "Write", w);
  window.__fs["/w/over.txt"] = "new1\nnew2\n";
  bResult("tuW");
  log = {};
  const stopW = watchDoc(BKEY, "old1");
  subs({ kind: "row", sub: B, row: { toolUseId: "tuW", name: "Write", path: "/w/over.txt", input: w, done: false, isError: false, awaiting: false, arrivedMs: Date.now() } });
  await sleep(100);
  subs({ kind: "row", sub: B, row: { toolUseId: "tuW", name: "Write", path: "/w/over.txt", done: false, isError: false, awaiting: false, before: "old1\nold2\n" } });
  subs({ kind: "row", sub: B, row: { toolUseId: "tuW", name: "Write", path: "/w/over.txt", done: true, isError: false, awaiting: false } });
  await until(() => saw(BKEY, "over.txt:다 썼습니다"), 6000);
  const sawOld = stopW() > 0;
  check("a Write whose before comes late is typed over the file as it was", saw(BKEY, "over.txt:파일을 다시 쓰는 중") && sawOld && docOf(BKEY) === "new1\nnew2", { sawOld, doc: docOf(BKEY), log: log[BKEY] });

  // 11) an edit the cell takes back (the file already shows its new text)
  // that then fails: the cell ends showing the file as it is
  window.__fs["/w/err.txt"] = window.__head["/w/err.txt"] = "k2();\n";
  const eIn = { file_path: "/w/err.txt", old_string: "k1();", new_string: "k2();" };
  log = {};
  subs({ kind: "row", sub: B, row: { toolUseId: "tuE", name: "Edit", path: "/w/err.txt", input: eIn, done: false, isError: false, awaiting: false, arrivedMs: Date.now() } });
  bCall("tuE", "Edit", eIn);
  await until(() => saw(BKEY, "err.txt:고치는 중"), 4000);
  chat({ type: "user", parent_tool_use_id: B, message: { content: [{ type: "tool_result", tool_use_id: "tuE", content: "String to replace not found", is_error: true }] } });
  subs({ kind: "row", sub: B, row: { toolUseId: "tuE", name: "Edit", path: "/w/err.txt", done: true, isError: true, awaiting: false } });
  await until(() => saw(BKEY, "err.txt:적용되지 않았습니다"), 6000);
  await sleep(300);
  check("an edit taken back that then fails leaves the file as it is", saw(BKEY, "err.txt:적용되지 않았습니다") && docOf(BKEY) === "k2();", { doc: docOf(BKEY), log: log[BKEY] });

  // 12) a new run of the conversation (a new process): its subagents' edits
  // are counted anew, so a subagent's first edit of a file a subagent edited
  // once before still stays out of the chat's cell
  const chat2 = (obj) => window.__deliver("chat:event", { pane: P, gen: 2, kind: "line", data: JSON.stringify(obj) });
  chat2({ type: "system", subtype: "init", session_id: "s2", model: "m", cwd: "/w" });
  await sleep(800);
  log = {};
  chat2({ type: "assistant", parent_tool_use_id: "toolu_C", message: { id: "m_tuC", content: [{ type: "tool_use", id: "tuC", name: "Write", input: { file_path: "/w/over.txt", content: "new3\n" } }] } });
  window.__fs["/w/over.txt"] = "new3\n";
  chat2({ type: "user", parent_tool_use_id: "toolu_C", message: { content: [{ type: "tool_result", tool_use_id: "tuC", content: "ok" }] } });
  await sleep(1500);
  check("after a new run, a subagent's first edit of a file edited before stays out of the chat's cell", !saw(P, "over.txt"), log[P]);

  // 13) the chat's cell comes out anew (put back, out again) after that: a
  // later change of that file no subagent made is still played there
  window.__deliver("files:state", { panes: [], look: null });
  await until(() => !cell(P), 4000);
  window.__deliver("files:state", { panes: [P], look: null });
  await until(() => cell(P), 4000);
  await sleep(1200); // its first look
  log = {};
  window.__fs["/w/over.txt"] = "new4\n";
  chat2({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_main3", content: "ok" }] } });
  await until(() => saw(P, "over.txt"), 5000);
  check("a cell that comes out anew still plays a later change no subagent made", saw(P, "over.txt"), log[P]);
  for (const l of out) { document.title = "LINE:" + l.slice(0, 700); await sleep(60); }
  document.title = "RESULT:[]";
})();
"""

def main():
    ucm = WebKit2.UserContentManager()
    ucm.add_script(WebKit2.UserScript.new(MOCK, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                          WebKit2.UserScriptInjectionTime.START, None, None))
    view = WebKit2.WebView.new_with_user_content_manager(ucm)
    win = Gtk.OffscreenWindow()
    win.set_default_size(1400, 900)
    win.add(view)
    win.show_all()
    state = {"started": False}

    def on_title(v, _p):
        t = v.get_title() or ""
        if t.startswith("LINE:"):
            print(t[5:], flush=True)
        elif t.startswith("RESULT:"):
            for line in json.loads(t[7:]):
                print(line, flush=True)
            Gtk.main_quit()

    def on_load(v, ev):
        if ev == WebKit2.LoadEvent.FINISHED and not state["started"]:
            state["started"] = True
            GLib.timeout_add(100, lambda: (v.evaluate_javascript(TEST, -1, None, None, None, None, None), False)[1])

    view.connect("notify::title", on_title)
    view.connect("load-changed", on_load)
    view.load_uri(URL)
    GLib.timeout_add_seconds(190, lambda: (print("TIMEOUT", flush=True), Gtk.main_quit()))
    Gtk.main()

main()
