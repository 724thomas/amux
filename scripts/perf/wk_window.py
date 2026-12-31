# Real WebKitGTK + fake backend: the chat draws only the last few exchanges,
# brings earlier ones in by itself when scrolled to the top, uses the whole
# pane width, and ↑ / ↓ in the composer walk the earlier prompts.
import json, sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5391/"
LONG = len(sys.argv) > 2 and sys.argv[2] == "long"

MOCK = ("window.__LONG = %s;\n" % ("true" if LONG else "false")) + r"""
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
  window.__sent = [];
  window.__amuxEmit = (event, payload) => {
    for (const l of listeners.get(event) ?? []) { const cb = callbacks.get(l.handler); if (cb) cb({ event, id: l.id, payload }); }
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb) { const id = nextCb++; callbacks.set(id, cb); return id; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(p) { return p; },
    async invoke(cmd, args) {
      switch (cmd) {
        case "plugin:event|listen": { const id = nextEv++; const arr = listeners.get(args.event) ?? []; arr.push({ id, handler: args.handler }); listeners.set(args.event, arr); return id; }
        case "get_snapshot": return JSON.parse(JSON.stringify(snapshot));
        case "chat_start": return 1;
        case "chat_write": { try { const o = JSON.parse(args.line); if (o.type === "user") window.__sent.push(o); } catch {} return null; }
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
  const PANE = window.__PANE;
  if (!(await until(() => document.querySelector(".chat textarea"), 15000))) { document.title = "RESULT:" + JSON.stringify(["FAIL no chat view"]); return; }
  const box = () => document.querySelector(".chat textarea");
  const scroller = () => document.querySelector(".chat .scroller");
  const users = () => [...document.querySelectorAll(".chat .list .user")].map((e) => e.textContent.trim());
  const emit = (obj) => window.__amuxEmit("chat:event", { pane: PANE, gen: 1, kind: "line", data: JSON.stringify(obj) });
  const type = (text) => { const b = box(); b.value = text; b.dispatchEvent(new Event("input", { bubbles: true })); };
  const key = (k) => box().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  // LONG=0: short answers, three exchanges do not fill the screen
  const para = "이 단락은 대화 창이 길어질 때 위로 올려 보는 동작을 시험하려고 넣은 긴 설명입니다. ".repeat(window.__LONG ? 20 : 3);
  let msg = 0;
  const send = async (text) => {
    type(text); key("Enter"); await sleep(20);
    emit({ type: "system", subtype: "init", session_id: "s1", model: "bench", cwd: "/tmp" });
    for (let k = 0; k < 2; k++) {
      const id = "msg_" + (++msg);
      emit({ type: "assistant", message: { id, content: [{ type: "text", text: para + "\n\n" + para }] } });
    }
    emit({ type: "result", subtype: "success", duration_ms: 1 });
    await sleep(20);
  };
  for (let i = 1; i <= 10; i++) await send("질문 " + i);
  await sleep(400);

  const sc = scroller();
  // the window: the last three exchanges, with a note that more is above
  if (window.__LONG) check("draws only the last 3 exchanges", JSON.stringify(users()) === JSON.stringify(["질문 8", "질문 9", "질문 10"]), users());
  else check("short answers: more than 3 come in, just enough to fill the screen", users().length > 3 && users().length < 10 && users().at(-1) === "질문 10" && sc.scrollHeight > sc.clientHeight, { users: users(), scrollH: sc.scrollHeight, viewH: sc.clientHeight });
  check("says earlier ones come in when scrolled up", !!document.querySelector(".chat .more-above"));

  // scrolling to the top brings the exchange before in, keeping the view still
  const n0 = users().length, first0 = users()[0];
  const anchor = () => [...document.querySelectorAll(".chat .list .user")].find((e) => e.textContent.trim() === first0);
  sc.scrollTop = 0; sc.dispatchEvent(new Event("scroll"));
  const before = anchor().getBoundingClientRect().top;
  await until(() => users().length === n0 + 1);
  await sleep(100);
  check("scrolled to the top: one more exchange comes in", users().length === n0 + 1 && users()[1] === first0, users());
  const after = anchor().getBoundingClientRect().top;
  check("what was on screen stays where it was", Math.abs(after - before) < 4, { before, after });

  // the wheel at the top keeps bringing more, to the very start
  for (let n = 0; n < 20 && document.querySelector(".chat .more-above"); n++) {
    sc.scrollTop = 0;
    sc.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
    await sleep(120);
  }
  check("the wheel at the top brings the rest in", users().length === 10 && users()[0] === "질문 1", users().length);
  check("the note goes away at the start", !document.querySelector(".chat .more-above"));

  // sending goes back to the last few exchanges
  await send("질문 11");
  await sleep(300);
  if (window.__LONG) check("after sending: the last 3 exchanges again", JSON.stringify(users()) === JSON.stringify(["질문 9", "질문 10", "질문 11"]), users());
  else check("after sending: back to a screenful", users().length < 11 && users().at(-1) === "질문 11", users());

  // the whole pane width
  const list = document.querySelector(".chat .list");
  check("the conversation uses the whole pane width", list.getBoundingClientRect().width >= sc.clientWidth - 2, { list: list.getBoundingClientRect().width, pane: sc.clientWidth });

  // ↑ / ↓ walk the earlier prompts
  box().focus();
  type("쓰던 글");
  key("ArrowUp"); await sleep(50);
  check("↑ brings the last prompt", box().value === "질문 11", box().value);
  key("ArrowUp"); await sleep(50);
  key("ArrowUp"); await sleep(50);
  check("↑ again goes further back", box().value === "질문 9", box().value);
  check("the caret sits at the end to edit", box().selectionStart === box().value.length, box().selectionStart);
  key("ArrowDown"); await sleep(50);
  check("↓ comes forward", box().value === "질문 10", box().value);
  key("ArrowDown"); await sleep(50);
  key("ArrowDown"); await sleep(50);
  check("↓ past the newest gives back what was being typed", box().value === "쓰던 글", box().value);
  key("ArrowDown"); await sleep(50);
  check("↓ with no walk going does nothing", box().value === "쓰던 글", box().value);
  for (let n = 0; n < 15; n++) { key("ArrowUp"); await sleep(10); }
  check("↑ stops at the oldest", box().value === "질문 1", box().value);
  type("첫 줄\n둘째 줄");
  box().setSelectionRange(8, 8);
  key("ArrowUp"); await sleep(50);
  check("↑ on a later line moves the caret, not the prompt", box().value === "첫 줄\n둘째 줄", box().value);
  box().setSelectionRange(1, 1);
  key("ArrowUp"); await sleep(50);
  check("↑ on the first line of several does walk back", box().value === "질문 11", box().value);
  key("ArrowDown"); await sleep(50);
  check("and ↓ gives the several lines back", box().value === "첫 줄\n둘째 줄", box().value);
  key("ArrowUp"); await sleep(50);
  type("질문 11 고침");
  key("ArrowDown"); await sleep(50);
  check("typing ends the walk (↓ leaves the edit alone)", box().value === "질문 11 고침", box().value);
  type("");
  await send("질문 9");
  type("");
  key("ArrowUp"); await sleep(30); key("ArrowUp"); await sleep(30);
  check("a prompt sent twice shows once", box().value === "질문 11", box().value);
  // a page title is cut short: one line per title change
  for (const line of out) { document.title = "LINE:" + line.slice(0, 600); await sleep(60); }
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
