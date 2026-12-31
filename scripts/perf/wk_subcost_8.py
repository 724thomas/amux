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
  const N = 8;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (f, ms = 5000) => { const t = performance.now(); while (performance.now() - t < ms) { if (f()) return true; await sleep(20); } return false; };
  const P = window.__PANE;
  const chat = (obj) => window.__deliver("chat:event", { pane: P, gen: 1, kind: "line", data: JSON.stringify(obj) });
  const subs = (msg) => window.__deliver("files:subs", { pane: P, ...msg });
  await until(() => window.__emits.includes("files:subs-ask"), 15000);
  chat({ type: "system", subtype: "init", session_id: "s1", model: "m", cwd: "/w" });
  chat({ type: "system", subtype: "status", status: "requesting" });
  await until(() => document.querySelector(".cell"), 8000);
  for (let i = 0; i < N; i++) window.__fs[`/w/f${i}.txt`] = "a\nb\nc\n";
  subs({ kind: "state", cells: Array.from({ length: N }, (_, i) => ({ id: "A" + i, label: "서브 " + i, finished: false })), rows: {} });
  await until(() => document.querySelectorAll(".cell").length === N + 1, 8000);
  await sleep(2500);
  const lines = [];
  const measure = async (name, act, wait = 3000) => {
    window.__statusN = 0; window.__reads = [];
    await act();
    await sleep(wait);
    lines.push(`${name}: git_status_calls=${window.__statusN} file_reads=${window.__reads.length}`);
  };
  // one subagent edit, as it comes: row, call line, file change, result line, row done
  let k = 0;
  const edit = async (i) => {
    const id = "e" + (k++), path = `/w/f${i}.txt`, cur = window.__fs[path];
    const input = { file_path: path, old_string: cur.split("\n")[0], new_string: cur.split("\n")[0] + "x" };
    subs({ kind: "row", sub: "A" + i, row: { toolUseId: id, name: "Edit", path, input, done: false, isError: false, awaiting: false, arrivedMs: Date.now() } });
    chat({ type: "assistant", parent_tool_use_id: "A" + i, message: { id: "m" + id, content: [{ type: "tool_use", id, name: "Edit", input }] } });
    await sleep(40);
    window.__fs[path] = cur.replace(input.old_string, input.new_string);
    chat({ type: "user", parent_tool_use_id: "A" + i, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
    subs({ kind: "row", sub: "A" + i, row: { toolUseId: id, name: "Edit", path, done: true, isError: false, awaiting: false } });
  };
  await measure("idle 3s (nothing happens)", async () => {});
  await measure("one subagent edit", async () => { await edit(0); });
  await measure(`all ${N} subagents edit at once`, async () => { await Promise.all(Array.from({ length: N }, (_, i) => edit(i))); }, 4000);
  await measure("one subagent: 10 edits, 0.3s apart", async () => { for (let j = 0; j < 10; j++) { await edit(0); await sleep(300); } }, 3000);
  await measure("one subagent: 10 Read/Grep", async () => { for (let j = 0; j < 10; j++) { const id = "r" + j; chat({ type: "assistant", parent_tool_use_id: "A0", message: { id: "mr" + j, content: [{ type: "tool_use", id, name: j % 2 ? "Grep" : "Read", input: { file_path: "/w/f0.txt" } }] } }); chat({ type: "user", parent_tool_use_id: "A0", message: { content: [{ type: "tool_result", tool_use_id: id, content: "x" }] } }); await sleep(100); } });
  await measure("one subagent: 10 Bash", async () => { for (let j = 0; j < 10; j++) { const id = "b" + j; chat({ type: "assistant", parent_tool_use_id: "A0", message: { id: "mb" + j, content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] } }); chat({ type: "user", parent_tool_use_id: "A0", message: { content: [{ type: "tool_result", tool_use_id: id, content: "x" }] } }); await sleep(100); } });
  await measure("idle 20s (timers only)", async () => {}, 20000);
  for (const l of lines) { document.title = "LINE:N=" + N + " " + l; await sleep(60); }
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
