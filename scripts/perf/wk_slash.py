# Real WebKitGTK + fake backend: typing `/` in the chat composer lists the
# slash commands and skills Claude reported in `initialize`, like the CLI.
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
    workspaces: [{ id: WS, name: "t", tabs: [{ id: TAB, name: "chat", layout: { type: "leaf", pane: PANE }, active_pane: PANE }], active_tab: TAB }],
    panes: [{ id: PANE, workspace: WS, tab: TAB, meta: { cwd: "/tmp", git_branch: null, listening_ports: [], title: null, kitty_keyboard: false }, notification: null, status: "idle", exited: false, claude_session: null, chat: true }],
    active_workspace: WS, notifications: [],
  };
  window.__PANE = PANE; window.__sent = []; window.__controls = [];
  const emit = (event, payload) => { for (const l of listeners.get(event) ?? []) { const cb = callbacks.get(l.handler); if (cb) cb({ event, id: l.id, payload }); } };
  window.__amuxEmit = emit;
  const line = (obj) => setTimeout(() => emit("chat:event", { pane: PANE, gen: 1, kind: "line", data: JSON.stringify(obj) }), 5);
  const commands = [
    { name: "jira", description: "Jira 보드의 To Do 티켓을 가져와 고른다", argumentHint: "" },
    { name: "compact", description: "Clear conversation history but keep a summary in context", argumentHint: "<optional custom summarization instructions>" },
    { name: "compact-notes", description: "a made-up command whose name starts with compact", argumentHint: "" },
    { name: "graphify", description: "any input to knowledge graph", argumentHint: "" },
    { name: "andrej-karpathy-skills:karpathy-guidelines", description: "Behavioral guidelines", argumentHint: "" },
    { name: "__remote-workflow", description: "internal", argumentHint: "" },
  ];
  for (let i = 0; i < 30; i++) commands.push({ name: "filler-" + i, description: "filler command " + i, argumentHint: "" });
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
        case "chat_start": return 1;
        case "chat_interrupt": window.__controls.push("interrupt"); return null;
        case "chat_write": {
          const o = JSON.parse(args.line);
          if (o.type === "user") { window.__sent.push(typeof o.message.content === "string" ? o.message.content : JSON.stringify(o.message.content)); return null; }
          if (o.type !== "control_request") return null;
          window.__controls.push(o.request.subtype);
          let response = {};
          if (o.request.subtype === "initialize") response = { models: [], commands };
          line({ type: "control_response", response: { subtype: "success", request_id: o.request_id, response } });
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
  if (!(await until(() => document.querySelector(".chat textarea") && window.__controls.includes("initialize"), 15000))) { document.title = "RESULT:" + JSON.stringify(["FAIL no chat view"]); return; }
  await sleep(300);
  const box = () => document.querySelector(".chat textarea");
  const menu = () => document.querySelector(".chat .slash-menu");
  const names = () => [...document.querySelectorAll(".chat .slash-menu .slash-name")].map((e) => e.textContent.trim());
  const picked = () => document.querySelector(".chat .slash-menu button.picked .slash-name")?.textContent.trim();
  const type = async (text) => { const b = box(); b.focus(); b.value = text; b.setSelectionRange(text.length, text.length); b.dispatchEvent(new Event("input", { bubbles: true })); await sleep(60); };
  const key = async (k, extra = {}) => { const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...extra }); box().dispatchEvent(e); await sleep(60); return e.defaultPrevented; };

  check("no menu before typing", !menu());
  await type("/");
  check("`/` opens the menu with every command", !!menu() && names().length === 35, names().length);
  check("internal __ commands are left out", !names().includes("/__remote-workflow"));
  const mr = menu().getBoundingClientRect(), cr = document.querySelector(".chat .composer").getBoundingClientRect();
  check("the menu opens above the composer", mr.bottom <= cr.top + 1 && mr.height > 40 && mr.height <= 281, { menuBottom: mr.bottom, composerTop: cr.top, h: mr.height });
  await type("/ji");
  check("typing narrows it down", names()[0] === "/jira", names().slice(0, 3));
  await type("/karp");
  check("a name holding the text also matches", names().includes("/andrej-karpathy-skills:karpathy-guidelines"), names());
  await type("/comp");
  check("names starting with it come first", JSON.stringify(names()) === JSON.stringify(["/compact", "/compact-notes"]), names());
  check("the argument hint is shown", document.querySelector(".chat .slash-menu .slash-hint")?.textContent.includes("summarization"));
  check("the first is picked", picked() === "/compact", picked());
  await key("ArrowDown");
  check("↓ moves the pick", picked() === "/compact-notes", picked());
  await key("ArrowDown");
  check("↓ past the last wraps to the top", picked() === "/compact", picked());
  await key("ArrowUp");
  check("↑ from the top wraps to the last", picked() === "/compact-notes", picked());
  const sentBefore = window.__sent.length;
  await key("Enter");
  check("Enter on a partial name fills the picked name in", box().value === "/compact-notes ", box().value);
  check("and does not send", window.__sent.length === sentBefore, window.__sent);
  check("the menu closes once a space follows", !menu());
  await type("/ji");
  await key("Tab");
  check("Tab fills the name in", box().value === "/jira ", box().value);
  await type("/compact");
  check("a name typed in full puts that one on top", picked() === "/compact", picked());
  await key("Enter");
  await until(() => window.__sent.length > sentBefore);
  check("Enter on a name typed in full sends it", window.__sent.at(-1) === "/compact", window.__sent.slice(-1));
  await type("/gr");
  const pre = window.__controls.filter((c) => c === "interrupt").length;
  await key("Escape");
  check("Esc closes the menu", !menu());
  check("and is not taken as stop", window.__controls.filter((c) => c === "interrupt").length === pre);
  await type("/gra");
  check("typing again opens it again", !!menu() && names()[0] === "/graphify", names());
  document.querySelector(".chat .slash-menu button").click(); await sleep(60);
  check("a click fills the name in", box().value === "/graphify ", box().value);
  check("and leaves the caret in the composer", document.activeElement === box());
  await type("이건 /명령 이 아님");
  check("a `/` later in a message opens nothing", !menu());
  await type("");
  await key("ArrowUp");
  check("↑ recalls the sent /compact with no menu over it", box().value === "/compact" && !menu(), { v: box().value, menu: !!menu() });
  // a page title is cut short: one line per title change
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
            GLib.timeout_add(2000, lambda: (v.evaluate_javascript(TEST, -1, None, None, None, None, None), False)[1])

    view.connect("notify::title", on_title)
    view.connect("load-changed", on_load)
    view.load_uri(URL)
    GLib.timeout_add_seconds(120, lambda: (print("TIMEOUT", flush=True), Gtk.main_quit()))
    Gtk.main()

main()
