# Real WebKitGTK (same engine as amux): how much one streamed piece and one
# keystroke cost in the chat view as the conversation grows.
# Loads the app from the dev server with a fake Tauri backend in an offscreen
# window; never touches the running amux.
import json, os, sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5299/"
SIZES = [int(x) for x in (sys.argv[2] if len(sys.argv) > 2 else "50,400,1200").split(",")]
# Optional CSS laid over the app's own, to try a layout change before making it.
EXTRA_CSS = sys.argv[3] if len(sys.argv) > 3 else ""
TRIM = 0
if EXTRA_CSS.startswith("trim:"):
    head, _, rest = EXTRA_CSS.partition("|")
    TRIM = int(head[5:]); EXTRA_CSS = rest

MOCK = r"""
(() => {
  const prof = (window.__prof = { raf: 0, rafMs: 0, timer: 0, timerMs: 0, ro: 0, roMs: 0, mo: 0, moMs: 0, sites: {} });
  const site = (fn) => { const s = (new Error().stack || "").split("\n").slice(2, 4).map((l) => l.replace(/^.*\//, "").replace(/\?[^:]*/, "")).join(" < "); return s; };
  const wrap = (kind, cb, where) => function (...a) { const t = performance.now(); try { return cb.apply(this, a); } finally { const d = performance.now() - t; prof[kind]++; prof[kind + "Ms"] += d; if (d > 0.5) prof.sites[kind + " " + where] = (prof.sites[kind + " " + where] || 0) + d; } };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf(wrap("raf", cb, site()));
  const st = window.setTimeout.bind(window), si = window.setInterval.bind(window);
  window.setTimeout = (cb, ms, ...r) => typeof cb === "function" ? st(wrap("timer", cb, site()), ms, ...r) : st(cb, ms, ...r);
  window.setInterval = (cb, ms, ...r) => typeof cb === "function" ? si(wrap("timer", cb, site()), ms, ...r) : si(cb, ms, ...r);
  const RO = window.ResizeObserver;
  window.ResizeObserver = class extends RO { constructor(cb) { super(wrap("ro", cb, site())); } };
  const MO = window.MutationObserver;
  window.MutationObserver = class extends MO { constructor(cb) { super(wrap("mo", cb, site())); } };
})();
(() => {
  const PANE = "11111111-1111-4111-8111-111111111111", WS = "22222222-2222-4222-8222-222222222222", TAB = "33333333-3333-4333-8333-333333333333";
  const callbacks = new Map(); let nextCb = 1;
  const listeners = new Map(); let nextEv = 1;
  const snapshot = {
    workspaces: [{ id: WS, name: "bench", tabs: [{ id: TAB, name: "chat", layout: { type: "leaf", pane: PANE }, active_pane: PANE }], active_tab: TAB }],
    panes: [{ id: PANE, workspace: WS, tab: TAB, meta: { cwd: "/tmp", git_branch: null, listening_ports: [], title: null, kitty_keyboard: false }, notification: null, status: "idle", exited: false, claude_session: null, chat: true }],
    active_workspace: WS, notifications: [],
  };
  window.__PANE = PANE;
  window.__TRIM = __TRIM__;
  window.__ONE_USER = __ONE_USER__;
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
        case "chat_running": return null;
        case "chat_write": return null;
        default: return null;
      }
    },
  };
})();
"""

BENCH = r"""
(async () => {
  const SIZES = %s;
  const PANE = window.__PANE;
  const out = { rows: [] };
  const macro = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  const emit = (obj) => window.__amuxEmit("chat:event", { pane: PANE, gen: 1, kind: "line", data: JSON.stringify(obj) });
  const wait = async (sel, ms) => { const t = performance.now(); while (!document.querySelector(sel)) { if (performance.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 50)); } return true; };
  if (!(await wait(".chat textarea", 15000))) { document.title = "RESULT:" + JSON.stringify({ error: "no chat view" }); return; }
  const para = "이 단락은 **굵은 글씨**와 `코드` 를 섞은 설명입니다. 대화가 길어질수록 화면 비용이 어떻게 변하는지 보려고 넣었습니다. ";
  const body = para.repeat(3) + "\n\n- 첫째 항목\n- 둘째 항목\n- 셋째 항목\n\n```ts\nconst x = compute(a, b);\nreturn x * 2;\n```\n";
  const result = ("     1\tconst line = 'some file content here';\n").repeat(60);
  let msg = 0, tool = 0, turns = 0;
  const turn = () => {
    // the person's message, sent through the composer like a real one
    // (ONE_USER: only once, then one endless turn of tool calls)
    if (!window.__ONE_USER || turns === 0) {
      const box = document.querySelector(".chat textarea");
      box.value = "질문 " + turns; box.dispatchEvent(new Event("input", { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }
    emit({ type: "system", subtype: "init", session_id: "s1", model: "bench", cwd: "/tmp" });
    for (let k = 0; k < 2; k++) {
      const id = "msg_" + (++msg);
      emit({ type: "stream_event", api_message_id: id, event: { type: "message_start", message: { id } } });
      emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
      emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: body } } });
      emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_stop", index: 0 } });
      const tid = "toolu_" + (++tool);
      const input = { file_path: "/tmp/f" + tool + ".ts" };
      emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: tid, name: "Read" } } });
      emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } } });
      emit({ type: "assistant", message: { id, content: [{ type: "text", text: body }, { type: "tool_use", id: tid, name: "Read", input }] } });
      emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_stop", index: 1 } });
      emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: tid, content: result }] } });
    }
    emit({ type: "result", subtype: "success", duration_ms: 1000 });
    turns++;
  };
  const scroller = () => document.querySelector(".chat .scroller");
  const ta = () => document.querySelector(".chat textarea");
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length / 2)].toFixed(2); };
  const p90 = (a) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length * 0.9)].toFixed(2); };
  for (const N of SIZES) {
    while (turns < N) { turn(); if (turns %% 20 === 0) await macro(); }
    await new Promise((r) => setTimeout(r, 500));
    if (window.__TRIM) { const l = document.querySelector(".chat .list"); while (l.children.length > window.__TRIM) l.children[0].remove(); }
    void scroller().scrollHeight;
    // a new answer being streamed in, piece by piece
    const id = "msg_" + (++msg);
    emit({ type: "system", subtype: "init", session_id: "s1", model: "bench", cwd: "/tmp" });
    emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } });
    await macro();
    const deltaMs = [];
    for (let i = 0; i < 120; i++) {
      const t0 = performance.now();
      emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: (i %% 15 === 14 ? "\n\n" : "") + "조각 " + i + " 의 글자들, " } } });
      await macro();
      void scroller().scrollHeight; void ta().getBoundingClientRect();
      deltaMs.push(performance.now() - t0);
    }
    emit({ type: "stream_event", api_message_id: id, event: { type: "content_block_stop", index: 0 } });
    emit({ type: "assistant", message: { id, content: [{ type: "text", text: "끝" }] } });
    emit({ type: "result", subtype: "success", duration_ms: 1000 });
    await macro();
    // typing into the composer
    const t = ta(); t.focus(); t.value = ""; t.dispatchEvent(new Event("input", { bubbles: true }));
    await macro();
    {
      const muts = {};
      const mo = new MutationObserver((ms) => { for (const m of ms) { const el = m.target.nodeType === 1 ? m.target : m.target.parentElement; const k = m.type + ":" + (m.attributeName || "") + " on " + (el?.tagName || "?") + "." + String(el?.className || "").split(" ")[0]; muts[k] = (muts[k] || 0) + 1; } });
      mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      for (let i = 0; i < 5; i++) { t.value += "마"; t.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "마" })); await macro(); }
      await macro(); mo.disconnect();
      out.mutsPer5Keys = muts;
    }
    const P = window.__prof; for (const k of ["raf","rafMs","timer","timerMs","ro","roMs","mo","moMs"]) P[k] = 0; P.sites = {};
    const keyMs = [], keyJs = [], keyLayout = [], rawMs = [];
    for (let i = 0; i < 60; i++) {
      const t0 = performance.now();
      t.value += i %% 25 === 24 ? "\n" : "가";
      t.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "가" }));
      await macro();
      const t1 = performance.now();
      void scroller().scrollHeight; void t.getBoundingClientRect();
      const t2 = performance.now();
      keyMs.push(t2 - t0); keyJs.push(t1 - t0); keyLayout.push(t2 - t1);
    }
    out.prof = { raf: P.raf, rafMs: Math.round(P.rafMs), timer: P.timer, timerMs: Math.round(P.timerMs), ro: P.ro, roMs: Math.round(P.roMs), mo: P.mo, moMs: Math.round(P.moMs),
      top: Object.entries(P.sites).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => k + " = " + Math.round(v) + "ms") };
    // the same keystroke with no app code listening (value only)
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      t.value += "나";
      void scroller().scrollHeight; void t.getBoundingClientRect();
      rawMs.push(performance.now() - t0);
    }
    // the same, but letting the engine run its rendering update (paint) like a real key
    const rawPaint = [], inputOnly = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      t.value += "다";
      await macro();
      void scroller().scrollHeight;
      rawPaint.push(performance.now() - t0);
    }
    // app reaction alone: input event, then only microtasks (no task boundary, so no paint)
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      t.value += "라";
      t.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "라" }));
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
      inputOnly.push(performance.now() - t0);
    }
    out.split = { keyJs: median(keyJs), keyLayout: median(keyLayout), raw: median(rawMs), rawWithPaint: median(rawPaint), appScriptOnly: median(inputOnly) };
    t.value = ""; t.dispatchEvent(new Event("input", { bubbles: true }));
    out.rows.push({ turns: N, items: document.querySelectorAll(".chat .list > *").length, nodes: document.querySelectorAll("*").length,
      deltaMedian: median(deltaMs), deltaP90: p90(deltaMs), keyMedian: median(keyMs), keyP90: p90(keyMs), ...out.split, prof: out.prof, muts: out.mutsPer5Keys });
    document.title = "PROGRESS:" + JSON.stringify(out.rows.at(-1));
    await new Promise((r) => setTimeout(r, 300));
  }
  document.title = "RESULT:" + JSON.stringify(out);
})();
"""

def main():
    ucm = WebKit2.UserContentManager()
    ucm.add_script(WebKit2.UserScript.new(MOCK.replace("__TRIM__", str(TRIM)).replace("__ONE_USER__", "true" if os.environ.get("ONE_USER") else "false"), WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                          WebKit2.UserScriptInjectionTime.START, None, None))
    if EXTRA_CSS:
        ucm.add_style_sheet(WebKit2.UserStyleSheet.new(EXTRA_CSS, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                                       WebKit2.UserStyleLevel.AUTHOR, None, None))
    view = WebKit2.WebView.new_with_user_content_manager(ucm)
    win = Gtk.OffscreenWindow()
    win.set_default_size(1400, 900)
    win.add(view)
    win.show_all()
    state = {"started": False}

    def on_title(v, _p):
        t = v.get_title() or ""
        if t.startswith("PROGRESS:"):
            print(t[9:], flush=True)
        elif t.startswith("RESULT:"):
            print("RESULT", t[7:], flush=True)
            Gtk.main_quit()

    def on_load(v, ev):
        if ev == WebKit2.LoadEvent.FINISHED and not state["started"]:
            state["started"] = True
            GLib.timeout_add(2500, lambda: (v.run_javascript(BENCH % json.dumps(SIZES), None, None, None), False)[1])

    view.connect("notify::title", on_title)
    view.connect("load-changed", on_load)
    view.load_uri(URL)
    GLib.timeout_add_seconds(900, lambda: (print("TIMEOUT", flush=True), Gtk.main_quit()))
    Gtk.main()

main()
