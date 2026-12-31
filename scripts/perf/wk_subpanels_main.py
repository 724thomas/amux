# Real WebKitGTK + fake backend, as the main window: a chat's subagents in the
# real stream order (Agent call, task_started, its result at once, the turn's
# end, then the subagent's own lines), checking what the main window tells the
# pop-out window (`files:subs`), that the first subagent edit opens it, that a
# reading-only subagent gets no cell, that a done subagent goes with the next
# message while a working one stays, and that its card's ✕ takes the cell.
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
    panes: [{ id: PANE, workspace: WS, tab: TAB, meta: { cwd: "/w", git_branch: "main", listening_ports: [], title: null, kitty_keyboard: false }, notification: null, status: "idle", exited: false, claude_session: null, chat: true }],
    active_workspace: WS, notifications: [],
  };
  window.__PANE = PANE;
  window.__msgs = []; window.__pops = []; window.__agents = [];
  window.__deliver = (event, payload) => { for (const l of listeners.get(event) ?? []) { const cb = callbacks.get(l.handler); if (cb) cb({ event, id: l.id, payload }); } };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb) { const id = nextCb++; callbacks.set(id, cb); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(p) { return p; },
    async invoke(cmd, args) {
      switch (cmd) {
        case "plugin:event|listen": { const id = nextEv++; const arr = listeners.get(args.event) ?? []; arr.push({ id, handler: args.handler }); listeners.set(args.event, arr); return id; }
        case "plugin:event|emit": if (args.event === "files:subs") window.__msgs.push(JSON.parse(JSON.stringify(args.payload))); return null;
        case "get_snapshot": return JSON.parse(JSON.stringify(snapshot));
        case "chat_start": return 1;
        case "chat_running": return null;
        case "chat_write": return null;
        case "files_state": return { panes: [], look: null };
        case "files_pop": window.__pops.push({ pane: args.pane, out: args.out }); return { panes: args.out ? [args.pane] : [], look: null };
        case "work_root": return { root: "/w", git: true, branch: "main" };
        case "work_read": return { kind: "missing", text: "", truncated: false, size: 0 };
        case "work_status": return [];
        case "work_list": return [];
        case "subagents_list": return JSON.parse(JSON.stringify(window.__agents));
        case "subagent_read": return { items: [], next: 10, size: 10, reset: false };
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
  const until = async (f, ms = 5000) => { const t = performance.now(); while (performance.now() - t < ms) { if (f()) return true; await sleep(30); } return false; };
  const P = window.__PANE;
  if (!(await until(() => document.querySelector(".chat textarea"), 15000))) { document.title = "RESULT:" + JSON.stringify(["FAIL no chat view"]); return; }
  await sleep(500);
  const chat = (obj) => window.__amuxEmitLine(obj);
  window.__amuxEmitLine = (obj) => window.__deliver("chat:event", { pane: P, gen: 1, kind: "line", data: JSON.stringify(obj) });
  const say = (text) => { const b = document.querySelector(".chat textarea"); b.value = text; b.dispatchEvent(new Event("input", { bubbles: true })); b.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); };
  const lastCells = () => { for (let i = window.__msgs.length - 1; i >= 0; i--) { const m = window.__msgs[i]; if (m.pane === P && (m.kind === "cells" || m.kind === "state")) return m.cells; } return null; };
  const rows = (id) => window.__msgs.filter((m) => m.kind === "row" && m.row.toolUseId === id).map((m) => m.row);
  const agent = (id, desc, type) => ({ type: "assistant", message: { id: "m_" + id, content: [{ type: "tool_use", id, name: "Agent", input: { description: desc, subagent_type: type, prompt: "x" } }] } });
  const started = (id, desc, type) => ({ type: "system", subtype: "task_started", task_id: "t_" + id, tool_use_id: id, description: desc, subagent_type: type, is_backgrounded: true, task_type: "local_agent" });
  const answered = (id) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "launched" }] } });
  const subCall = (parent, id, name, input) => ({ type: "assistant", parent_tool_use_id: parent, message: { id: "m_" + id, content: [{ type: "tool_use", id, name, input }] } });
  const subResult = (parent, id) => ({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
  const notified = (id) => ({ type: "system", subtype: "task_notification", task_id: "t_" + id, tool_use_id: id, status: "completed" });

  say("서브에이전트 둘 시켜");
  chat({ type: "system", subtype: "init", session_id: "s1", model: "m", cwd: "/w" });
  chat(agent("toolu_A", "노트 고치기", "general-purpose")); chat(started("toolu_A", "노트 고치기", "general-purpose")); chat(answered("toolu_A"));
  chat(agent("toolu_B", "찾아보기", "Explore")); chat(started("toolu_B", "찾아보기", "Explore")); chat(answered("toolu_B"));
  chat({ type: "result", subtype: "success", duration_ms: 1 });
  await sleep(300);
  // B only reads; A edits
  chat(subCall("toolu_B", "tuB1", "Read", { file_path: "/w/notes.txt" })); chat(subResult("toolu_B", "tuB1"));
  await sleep(200);
  check("a subagent that only reads gets no cell", !(lastCells() ?? []).some((c) => c.id === "toolu_B"), lastCells());
  check("and opens nothing", window.__pops.length === 0, window.__pops);
  chat(subCall("toolu_A", "tu1", "Edit", { file_path: "/w/notes.txt", old_string: "beta", new_string: "BETA" }));
  await until(() => (lastCells() ?? []).some((c) => c.id === "toolu_A"));
  check("A's first edit gives it a cell", JSON.stringify((lastCells() ?? []).map((c) => c.id)) === JSON.stringify(["toolu_A"]), lastCells());
  check("titled by its description until its card is up", (lastCells() ?? [])[0]?.label === "서브에이전트 노트 고치기", lastCells());
  await until(() => window.__pops.length > 0);
  check("and opens the pop-out window with its chat", window.__pops.length === 1 && window.__pops[0].out === true && window.__pops[0].pane === P, window.__pops);
  const r1 = rows("tu1");
  check("the edit goes to the pop-out whole (its input)", r1.length >= 1 && r1[0].input?.old_string === "beta" && r1[0].done === false && typeof r1[0].arrivedMs === "number", r1[0]);
  chat(subResult("toolu_A", "tu1"));
  await until(() => rows("tu1").some((r) => r.done));
  check("then that it is done (without the input again)", rows("tu1").some((r) => r.done && r.input === undefined), rows("tu1"));
  chat(subCall("toolu_A", "tu2", "Write", { file_path: "/w/new.txt", content: "hello\n" }));
  await until(() => rows("tu2").some((r) => r.before === ""));
  check("a Write carries the file as it was just before (new file: empty)", rows("tu2").some((r) => r.before === ""), rows("tu2"));
  chat(subResult("toolu_A", "tu2"));
  await until(() => rows("tu2").some((r) => r.done));
  check("the file before goes once (not again with the result)", rows("tu2").filter((r) => r.before !== undefined).length === 1 && rows("tu2").some((r) => r.done), rows("tu2").map((r) => ({ done: r.done, before: r.before })));
  chat(notified("toolu_A")); chat(notified("toolu_B"));
  await until(() => (lastCells() ?? [])[0]?.finished === true);
  check("A's task notice marks its cell done", (lastCells() ?? [])[0]?.finished === true, lastCells());
  check("done, it stays until the next message", (lastCells() ?? []).some((c) => c.id === "toolu_A"));

  // C works on while the person sends the next message
  chat(agent("toolu_C", "C 일", "general-purpose")); chat(started("toolu_C", "C 일", "general-purpose")); chat(answered("toolu_C"));
  chat(subCall("toolu_C", "tuC1", "Edit", { file_path: "/w/c.txt", old_string: "x", new_string: "y" })); chat(subResult("toolu_C", "tuC1"));
  await until(() => (lastCells() ?? []).length === 2);
  check("C gets a cell after A's", JSON.stringify((lastCells() ?? []).map((c) => c.id)) === JSON.stringify(["toolu_A", "toolu_C"]), lastCells());
  check("no second pop-out request (already out)", window.__pops.length === 1, window.__pops);
  say("다음 일");
  await until(() => (lastCells() ?? []).length === 1);
  check("the next message takes the done A, keeps the working C", JSON.stringify((lastCells() ?? []).map((c) => c.id)) === JSON.stringify(["toolu_C"]), lastCells());

  // the pop-out window asks (it just opened): all of it
  const before = window.__msgs.length;
  window.__deliver("files:subs-ask", null);
  await until(() => window.__msgs.slice(before).some((m) => m.kind === "state"));
  const st = window.__msgs.slice(before).find((m) => m.kind === "state" && m.pane === P);
  check("asked, it sends every cell with its calls", !!st && st.cells.length === 1 && st.rows.toolu_C?.[0]?.input?.old_string === "x", st);

  // C's card comes up (the subagent column reads the disk): the cell takes its number
  window.__agents = [{ id: "agC", agent_type: "general-purpose", description: "C 일", tool_use_id: "toolu_C", finished: false, stopped: false, has_meta: true, size: 10, created_ms: Date.now(), modified_ms: Date.now() }];
  await until(() => (lastCells() ?? [])[0]?.label === "서브에이전트 #1 C 일", 8000);
  check("the cell takes its card's number", (lastCells() ?? [])[0]?.label === "서브에이전트 #1 C 일", lastCells());
  chat(notified("toolu_C"));
  window.__agents[0].finished = true;
  await until(() => document.querySelector(".subcol .x"), 8000);
  document.querySelector(".subcol .x")?.click();
  await until(() => (lastCells() ?? []).length === 0);
  check("closing its card (✕) takes the cell", (lastCells() ?? []).length === 0, lastCells());

  // D: its card learns it is done (meta file) before the chat hears the task notice
  chat(agent("toolu_D", "D 일", "general-purpose")); chat(started("toolu_D", "D 일", "general-purpose")); chat(answered("toolu_D"));
  chat(subCall("toolu_D", "tuD1", "Edit", { file_path: "/w/notes.txt", old_string: "y", new_string: "z" })); chat(subResult("toolu_D", "tuD1"));
  window.__agents = [{ id: "agD", agent_type: "general-purpose", description: "D 일", tool_use_id: "toolu_D", finished: false, stopped: false, has_meta: true, size: 10, created_ms: Date.now(), modified_ms: Date.now() }];
  await until(() => (lastCells() ?? [])[0]?.label === "서브에이전트 #1 D 일", 8000);
  check("D gets a cell under its card's number", (lastCells() ?? [])[0]?.label === "서브에이전트 #1 D 일", lastCells());
  const pops = window.__pops.length;
  window.__agents[0].finished = true;
  say("그다음 일");
  await until(() => !document.querySelector('.subcol [data-agent="agD"]') && (lastCells() ?? []).length === 0, 8000);
  check("its card closes at the next message, and its cell with it (no task notice yet)", !document.querySelector('.subcol [data-agent="agD"]') && (lastCells() ?? []).length === 0, lastCells());
  chat(subCall("toolu_D", "tuD2", "Edit", { file_path: "/w/notes.txt", old_string: "z", new_string: "w" })); chat(subResult("toolu_D", "tuD2"));
  chat(notified("toolu_D"));
  await sleep(400);
  check("a late line of D does not bring the cell back", (lastCells() ?? []).length === 0 && window.__pops.length === pops, { cells: lastCells(), pops: window.__pops.length - pops });

  // the person puts the panel back (↩) during this request: a new subagent's
  // first change does not pop the window out again until their next message
  window.__deliver("files:state", { panes: [], look: null });
  await sleep(300);
  const p0 = window.__pops.length;
  chat(agent("toolu_E", "E 일", "general-purpose")); chat(started("toolu_E", "E 일", "general-purpose")); chat(answered("toolu_E"));
  chat(subCall("toolu_E", "tuE1", "Edit", { file_path: "/w/notes.txt", old_string: "w", new_string: "v" }));
  await until(() => (lastCells() ?? []).some((c) => c.id === "toolu_E"));
  await sleep(400);
  check("put back during this request, a new subagent's first change does not pop the window out", (lastCells() ?? []).some((c) => c.id === "toolu_E") && window.__pops.length === p0, window.__pops.slice(p0));
  say("또 다른 일");
  chat(agent("toolu_F", "F 일", "general-purpose")); chat(started("toolu_F", "F 일", "general-purpose")); chat(answered("toolu_F"));
  chat(subCall("toolu_F", "tuF1", "Edit", { file_path: "/w/notes.txt", old_string: "v", new_string: "u" }));
  await until(() => window.__pops.length > p0, 4000);
  check("after the person's next message it does again", window.__pops.length === p0 + 1 && window.__pops[p0].out === true, window.__pops.slice(p0));

  // a subagent's edit still waiting for the person's yes when Claude goes
  // away never ran: it goes to the pop-out as not applied
  const gIn = { file_path: "/w/notes.txt", old_string: "u", new_string: "t" };
  chat(agent("toolu_G", "G 일", "general-purpose")); chat(started("toolu_G", "G 일", "general-purpose")); chat(answered("toolu_G"));
  chat(subCall("toolu_G", "tuG1", "Edit", gIn));
  chat({ type: "control_request", request_id: "rq_g", request: { subtype: "can_use_tool", tool_name: "Edit", input: gIn, tool_use_id: "tuG1" } });
  await until(() => rows("tuG1").some((r) => r.awaiting));
  window.__deliver("chat:event", { pane: P, gen: 1, kind: "exit", data: "0" });
  await until(() => rows("tuG1").some((r) => r.done));
  check("an edit still waiting for a yes when Claude goes away is sent as not applied", rows("tuG1").some((r) => r.awaiting) && rows("tuG1").some((r) => r.done && r.isError), rows("tuG1").map((r) => ({ done: r.done, isError: r.isError, awaiting: r.awaiting })));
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
            GLib.timeout_add(1500, lambda: (v.evaluate_javascript(TEST, -1, None, None, None, None, None), False)[1])

    view.connect("notify::title", on_title)
    view.connect("load-changed", on_load)
    view.load_uri(URL)
    GLib.timeout_add_seconds(150, lambda: (print("TIMEOUT", flush=True), Gtk.main_quit()))
    Gtk.main()

main()
