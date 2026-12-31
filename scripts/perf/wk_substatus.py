# Real WebKitGTK + fake backend: a tab whose Claude finished its turn while a
# subagent it sent off still works shows "processing" (sidebar chip, attention
# list), through the real subagent-column look loop; waiting and DONE stay.
import json, sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5391/"

MOCK = r"""
(() => {
  const WS = "22222222-2222-4222-8222-222222222222";
  const P = { A: "a1111111-1111-4111-8111-111111111111", B: "b1111111-1111-4111-8111-111111111111", C: "c1111111-1111-4111-8111-111111111111", D: "d1111111-1111-4111-8111-111111111111" };
  const T = { A: "a3333333-3333-4333-8333-333333333333", B: "b3333333-3333-4333-8333-333333333333", C: "c3333333-3333-4333-8333-333333333333", D: "d3333333-3333-4333-8333-333333333333" };
  const status = { A: "idle", B: "processed", C: "waiting", D: "done" };
  const callbacks = new Map(); let nextCb = 1;
  const listeners = new Map(); let nextEv = 1;
  const snapshot = {
    workspaces: [{ id: WS, name: "w", tabs: ["A", "B", "C", "D"].map((k) => ({ id: T[k], name: "탭" + k, layout: { type: "leaf", pane: P[k] }, active_pane: P[k] })), active_tab: T.A }],
    panes: ["A", "B", "C", "D"].map((k) => ({ id: P[k], workspace: WS, tab: T[k], meta: { cwd: "/tmp", git_branch: null, listening_ports: [], title: null, kitty_keyboard: false }, notification: null, status: status[k], exited: false, claude_session: "s" + k, chat: false })),
    active_workspace: WS, notifications: [],
  };
  const started = Date.now() - 5000;
  const agent = (id, finished = false) => ({ id, agent_type: "Explore", description: "찾기 " + id, tool_use_id: null, finished, stopped: false, has_meta: true, size: 10, created_ms: Date.now(), modified_ms: Date.now() });
  // every pane's Claude has one subagent working
  window.__agents = { sA: [agent("a1")], sB: [agent("b1")], sC: [agent("c1")], sD: [agent("d1")] };
  window.__agent = agent;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb) { const id = nextCb++; callbacks.set(id, cb); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(p) { return p; },
    async invoke(cmd, args) {
      switch (cmd) {
        case "plugin:event|listen": { const id = nextEv++; const arr = listeners.get(args.event) ?? []; arr.push({ id, handler: args.handler }); listeners.set(args.event, arr); return id; }
        case "get_snapshot": return JSON.parse(JSON.stringify(snapshot));
        case "claude_links": return Object.fromEntries(["A", "B", "C", "D"].map((k) => [P[k], { session: "s" + k, pid: 100, busy: false, status: "idle", started_ms: started }]));
        case "session_prompts": return { count: 0, next: 100 };
        case "subagents_list": return JSON.parse(JSON.stringify(window.__agents[args.session] ?? []));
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
  const until = async (f, ms = 4000) => { const t = performance.now(); while (performance.now() - t < ms) { if (f()) return true; await sleep(100); } return false; };
  const chip = (k) => {
    const row = [...document.querySelectorAll(".pane-name")].find((e) => e.textContent.trim().startsWith("탭" + k));
    const s = row?.querySelector(".status");
    return s ? [...s.classList].find((c) => c !== "status") : null;
  };
  const attn = () => [...document.querySelectorAll(".attn-entry")].map((e) => e.textContent.replace(/\s+/g, " ").trim());
  const inAttn = (k) => attn().some((t) => t.includes("탭" + k));
  if (!(await until(() => chip("A") && chip("B"), 15000))) { document.title = "RESULT:" + JSON.stringify(["FAIL no sidebar chips " + document.querySelectorAll(".pane-name").length]); return; }
  check("before any look: the engine's own status (A idle)", chip("A") === "idle", chip("A"));
  await until(() => chip("A") === "processing" && chip("B") === "processing", 9000);
  check("A: turn ended (idle) but its subagent works: processing", chip("A") === "processing", chip("A"));
  check("B in a hidden tab: processed but its subagent works: processing", chip("B") === "processing", chip("B"));
  check("C waiting stays waiting", chip("C") === "waiting", chip("C"));
  check("D pinned DONE stays DONE", chip("D") === "done", chip("D"));
  check("B is not in the attention list while its subagent works", !inAttn("B"), attn());
  check("C (waiting) is in the attention list", inAttn("C"), attn());

  // B's subagent finishes: B is processed again, and asks for attention
  window.__agents.sB[0].finished = true;
  const t0 = performance.now();
  await until(() => chip("B") === "processed", 9000);
  check("B's subagent done: processed again", chip("B") === "processed", { chip: chip("B"), afterMs: Math.round(performance.now() - t0) });
  check("and B is in the attention list again", inAttn("B"), attn());

  // A's subagent finishes: idle
  window.__agents.sA[0].finished = true;
  await until(() => chip("A") === "idle", 6000);
  check("A's subagent done: idle again", chip("A") === "idle", chip("A"));

  // a new subagent in A, then silent for over an hour: no longer counted
  window.__agents.sA.push(window.__agent("a2"));
  await until(() => chip("A") === "processing", 6000);
  check("a new subagent in A: processing", chip("A") === "processing", chip("A"));
  window.__agents.sA[1].modified_ms = Date.now() - 61 * 60_000;
  await until(() => chip("A") === "idle", 6000);
  check("silent for over an hour: idle (guard)", chip("A") === "idle", chip("A"));
  for (const l of out) { document.title = "LINE:" + l.slice(0, 600); await sleep(60); }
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
            GLib.timeout_add(300, lambda: (v.evaluate_javascript(TEST, -1, None, None, None, None, None), False)[1])

    view.connect("notify::title", on_title)
    view.connect("load-changed", on_load)
    view.load_uri(URL)
    GLib.timeout_add_seconds(120, lambda: (print("TIMEOUT", flush=True), Gtk.main_quit()))
    Gtk.main()

main()
