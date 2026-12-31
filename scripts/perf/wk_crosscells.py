# Two chat sessions in the files pop-out on the same folder: one session's
# edit of a file the other has open is not played in the other's cell (its tab
# takes it quietly); a change no session made still plays.
import json, sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib
URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5391/"

MOCK = r"""
(() => {
  const P = "11111111-1111-4111-8111-111111111111", Q = "44444444-4444-4444-8444-444444444444";
  const WS = "22222222-2222-4222-8222-222222222222", TAB = "33333333-3333-4333-8333-333333333333";
  const callbacks = new Map(); let nextCb = 1;
  const listeners = new Map(); let nextEv = 1;
  const pane = (id) => ({ id, workspace: WS, tab: TAB, meta: { cwd: "/w", git_branch: "main", listening_ports: [], title: null, kitty_keyboard: false }, notification: null, status: "processing", exited: false, claude_session: null, chat: true });
  const snapshot = {
    workspaces: [{ id: WS, name: "w", tabs: [{ id: TAB, name: "chat", layout: { type: "split", axis: "horizontal", ratio: 0.5, first: { type: "leaf", pane: P }, second: { type: "leaf", pane: Q } }, active_pane: P }], active_tab: TAB }],
    panes: [pane(P), pane(Q)],
    active_workspace: WS, notifications: [],
  };
  window.__P = P; window.__Q = Q;
  window.__emits = [];
  window.__fs = { "/w/shared.txt": "one\ntwo\nthree\n" };
  window.__head = { "/w/shared.txt": "one\ntwo\nthree\n" };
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
        case "files_state": return { panes: [P, Q], look: null };
        case "work_root": return { root: "/w", git: true, branch: "main" };
        case "work_status": {
          const all = new Set([...Object.keys(window.__fs), ...Object.keys(window.__head)]);
          const out = [];
          for (const p of all) { if (window.__fs[p] === window.__head[p]) continue; out.push({ path: p.slice(3), status: window.__head[p] === undefined ? "new" : "modified", from: null, added: null, removed: null }); }
          return out;
        }
        case "work_read": return file(window.__fs, args.root + "/" + args.rel);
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
  const P = window.__P, Q = window.__Q;
  const line = (pane, obj) => window.__deliver("chat:event", { pane, gen: 1, kind: "line", data: JSON.stringify(obj) });
  const cell = (k) => document.querySelector(`.cell[data-key="${k}"]`);
  const docOf = (k) => (cell(k)?.querySelector(".cm-content")?.innerText ?? "").replace(/\n+$/, "");
  const activeTab = (k) => cell(k)?.querySelector(".tab.active, .tab.on, .tab[aria-selected=true]")?.textContent?.trim() ?? null;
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
  if (!(await until(() => window.__emits.includes("files:subs-ask"), 15000))) { document.title = "RESULT:" + JSON.stringify(["FAIL no pop-out"]); return; }
  for (const pn of [P, Q]) line(pn, { type: "system", subtype: "init", session_id: "s" + pn.slice(0, 2), model: "m", cwd: "/w" });
  await until(() => cell(P) && cell(Q), 8000);
  await sleep(800);
  const edit = async (pn, id, oldS, newS) => {
    const input = { file_path: "/w/shared.txt", old_string: oldS, new_string: newS };
    line(pn, { type: "assistant", message: { id: "m" + id, content: [{ type: "tool_use", id, name: "Edit", input }] } });
    await sleep(40);
    window.__fs["/w/shared.txt"] = window.__fs["/w/shared.txt"].replace(oldS, newS);
    line(pn, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
  };
  // Q's own edit: typed in Q's cell, shared.txt open there
  await edit(Q, "q1", "two", "two-Q");
  await until(() => saw(Q, "shared.txt:고쳤습니다"), 6000);
  check("Q's own edit is typed in Q's cell", saw(Q, "shared.txt:고치는 중") && docOf(Q) === "one\ntwo-Q\nthree", { log: log[Q], doc: docOf(Q) });
  await sleep(1500); // Q's look after its playback
  // P's edit of the same file
  log = {}; delete live[Q];
  await edit(P, "p1", "three", "three-P");
  await until(() => saw(P, "shared.txt:고쳤습니다"), 6000);
  // Q looks at the disk (one of its own tool results)
  line(Q, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "q_bash1", content: "ok" }] } });
  await sleep(2000);
  check("P's edit is typed in P's cell", saw(P, "shared.txt:고치는 중"), log[P]);
  check("Q's cell does not play P's edit", !saw(Q, "다시 보여 주는 중") && !saw(Q, "고치는 중"), { log: log[Q] });
  check("but Q's tab takes P's change", docOf(Q) === "one\ntwo-Q\nthree-P", docOf(Q));
  // a change no conversation made (a hand edit): Q's cell plays it as before
  log = {};
  window.__fs["/w/shared.txt"] = "zero\none\ntwo-Q\nthree-P\n";
  line(Q, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "q_bash2", content: "ok" }] } });
  await until(() => saw(Q, "다시 보여 주는 중"), 6000);
  check("a change nobody's agent made still plays in Q's cell", saw(Q, "shared.txt:파일에 생긴 변경을 다시 보여 주는 중"), log[Q]);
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
