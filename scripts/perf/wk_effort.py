# Real WebKitGTK + fake backend: the chat header's effort picker.
# Checks: placed left of the model picker, shows the effort Claude reports,
# a live pick sends apply_flag_settings and shows the answer, max restarts the
# chat on the same conversation with --effort max (only between turns).
import json, sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5299/"

MOCK = r"""
(() => {
  const PANE = "11111111-1111-4111-8111-111111111111", WS = "22222222-2222-4222-8222-222222222222", TAB = "33333333-3333-4333-8333-333333333333";
  const callbacks = new Map(); let nextCb = 1;
  const listeners = new Map(); let nextEv = 1;
  const snapshot = {
    workspaces: [{ id: WS, name: "t", tabs: [{ id: TAB, name: "chat", layout: { type: "leaf", pane: PANE }, active_pane: PANE }], active_tab: TAB }],
    panes: [{ id: PANE, workspace: WS, tab: TAB, meta: { cwd: "/tmp", git_branch: null, listening_ports: [], title: null, kitty_keyboard: false }, notification: null, status: "idle", exited: false, claude_session: null, chat: true }],
    active_workspace: WS, notifications: [],
  };
  window.__PANE = PANE;
  window.__starts = []; window.__controls = [];
  let gen = 0;
  const emit = (event, payload) => { for (const l of listeners.get(event) ?? []) { const cb = callbacks.get(l.handler); if (cb) cb({ event, id: l.id, payload }); } };
  window.__amuxEmit = emit;
  const line = (obj) => setTimeout(() => emit("chat:event", { pane: PANE, gen, kind: "line", data: JSON.stringify(obj) }), 5);
  window.__applied = "xhigh";
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb) { const id = nextCb++; callbacks.set(id, cb); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(p) { return p; },
    async invoke(cmd, args) {
      switch (cmd) {
        case "plugin:event|listen": { const id = nextEv++; const arr = listeners.get(args.event) ?? []; arr.push({ id, handler: args.handler }); listeners.set(args.event, arr); return id; }
        case "get_snapshot": return JSON.parse(JSON.stringify(snapshot));
        case "chat_running": return null;
        case "chat_start": {
          gen++; window.__starts.push({ effort: args.effort, resume: args.resume });
          if (args.effort) window.__applied = args.effort;
          line({ type: "system", subtype: "init", session_id: "sess-1", model: "claude-opus-5-5", cwd: "/tmp" });
          line({ type: "result", subtype: "success", duration_ms: 1 });
          return gen;
        }
        case "chat_write": {
          const o = JSON.parse(args.line);
          if (o.type !== "control_request") return null;
          const r = o.request; window.__controls.push(r.subtype + (r.settings ? " " + JSON.stringify(r.settings) : ""));
          let response = {};
          if (r.subtype === "initialize") response = { models: [
            { value: "default", displayName: "Default (recommended)", resolvedModel: "claude-opus-5-5", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
            { value: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5", supportsEffort: false } ] };
          if (r.subtype === "get_settings") response = { applied: { effort: window.__applied }, effective: { effortLevel: "xhigh" } };
          if (r.subtype === "apply_flag_settings") { window.__applied = r.settings.effortLevel; response = undefined; }
          line({ type: "control_response", response: { subtype: "success", request_id: o.request_id, ...(response ? { response } : {}) } });
          return null;
        }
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
  const until = async (f, ms = 4000) => { const t = performance.now(); while (performance.now() - t < ms) { if (f()) return true; await sleep(30); } return false; };
  await until(() => document.querySelectorAll(".chat header .dd-label").length >= 3, 15000);
  const labels = () => [...document.querySelectorAll(".chat header .dd-label")].map((e) => e.textContent.trim());
  await until(() => labels()[0] === "effort xhigh");
  check("effort picker is first, left of the model picker", labels()[0].startsWith("effort") && labels()[1].startsWith("Default"), labels());
  check("shows the effort Claude reports (xhigh)", labels()[0] === "effort xhigh", labels()[0]);
  check("first start passes no --effort", window.__starts.length === 1 && window.__starts[0].effort == null, window.__starts);
  const pick = async (label) => {
    const btn = document.querySelectorAll(".chat header .dd-label")[0].closest("button");
    btn.click(); await sleep(80);
    const item = [...document.querySelectorAll(".dd-menu button")].find((b) => b.textContent.trim() === label);
    if (!item) return [...document.querySelectorAll(".dd-menu button")].map((b) => b.textContent.trim());
    item.click(); return true;
  };
  const menu = await pick("effort high");
  check("menu lists low..max", menu === true, menu);
  await until(() => labels()[0] === "effort high");
  check("a live pick sends apply_flag_settings high", window.__controls.some((c) => c === 'apply_flag_settings {"effortLevel":"high"}'), window.__controls);
  check("the header then shows effort high", labels()[0] === "effort high", labels()[0]);
  check("no restart for a live level", window.__starts.length === 1);
  // max while busy: refused with a note
  window.__amuxEmit("chat:event", { pane: window.__PANE, gen: window.__starts.length, kind: "line", data: JSON.stringify({ type: "system", subtype: "init", session_id: "sess-1", model: "claude-opus-5-5", cwd: "/tmp" }) });
  await sleep(100);
  await pick("effort max (다시 시작)");
  await sleep(200);
  check("max while working does not restart", window.__starts.length === 1, window.__starts);
  check("and says why", [...document.querySelectorAll(".chat .notice")].some((n) => n.textContent.includes("max")), [...document.querySelectorAll(".chat .notice")].map((n) => n.textContent).slice(-1));
  window.__amuxEmit("chat:event", { pane: window.__PANE, gen: window.__starts.length, kind: "line", data: JSON.stringify({ type: "result", subtype: "success", duration_ms: 1 }) });
  await sleep(150);
  await pick("effort max (다시 시작)");
  await until(() => window.__starts.length === 2);
  check("max between turns restarts on the same conversation with --effort max", window.__starts.length === 2 && window.__starts[1].effort === "max" && window.__starts[1].resume === "sess-1", window.__starts);
  await until(() => labels()[0] === "effort max (다시 시작)");
  check("then shows effort max", labels()[0] === "effort max (다시 시작)", labels()[0]);
  document.title = "RESULT:" + JSON.stringify(out);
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
        if t.startswith("RESULT:"):
            for line in json.loads(t[7:]):
                print(line, flush=True)
            Gtk.main_quit()

    def on_load(v, ev):
        if ev == WebKit2.LoadEvent.FINISHED and not state["started"]:
            state["started"] = True
            GLib.timeout_add(2000, lambda: (v.evaluate_javascript(TEST, -1, None, None, None, None, None), False)[1])

    view.connect("notify::title", on_title)
    view.connect("load-changed", on_load)
    view.load_uri(URL)
    GLib.timeout_add_seconds(120, lambda: (print("TIMEOUT", flush=True), Gtk.main_quit()))
    Gtk.main()

main()
