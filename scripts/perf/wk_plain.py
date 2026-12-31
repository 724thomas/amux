# Real WebKitGTK, no app code: does one keystroke's screen update grow with
# the number of DOM nodes in the page? (N paragraphs in a scroller + textarea.)
import json, sys
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gtk, WebKit2, GLib

SIZES = [int(x) for x in (sys.argv[1] if len(sys.argv) > 1 else "250,2000,6000").split(",")]
HIDE = len(sys.argv) > 2 and sys.argv[2] == "hide"

HTML = """<!doctype html><html><body style="margin:0;height:100vh;display:flex;flex-direction:column">
<div id=sc style="flex:1 1 auto;min-height:0;overflow-y:auto"><div id=list></div></div>
<div style="padding:8px"><textarea id=ta rows=1 style="width:90%%"></textarea></div>
<script>
(async () => {
  const SIZES = %s, HIDE = %s;
  const macro = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return +s[Math.floor(s.length / 2)].toFixed(2); };
  const list = document.getElementById("list"), ta = document.getElementById("ta"), sc = document.getElementById("sc");
  const rows = [];
  let n = 0;
  for (const N of SIZES) {
    while (n < N) {
      const d = document.createElement("div");
      d.innerHTML = "<p>이 단락은 <b>굵은 글씨</b>와 <code>코드</code> 를 섞은 설명입니다. 화면 비용 실험용.</p><ul><li>하나</li><li>둘</li></ul><pre>const x = 1;</pre>";
      list.appendChild(d); n++;
    }
    if (HIDE) for (let i = 0; i < list.children.length; i++) list.children[i].style.display = i < list.children.length - 200 ? "none" : "";
    sc.scrollTop = sc.scrollHeight;
    await new Promise((r) => setTimeout(r, 300));
    ta.focus();
    const ms = [];
    for (let i = 0; i < 40; i++) { const t0 = performance.now(); ta.value += "가"; await macro(); void sc.scrollHeight; ms.push(performance.now() - t0); }
    ta.value = "";
    rows.push({ items: n, nodes: document.querySelectorAll("*").length, keyWithPaint: median(ms) });
  }
  document.title = "RESULT:" + JSON.stringify(rows);
})();
</script></body></html>"""

def main():
    view = WebKit2.WebView()
    win = Gtk.OffscreenWindow()
    win.set_default_size(1400, 900)
    win.add(view)
    win.show_all()

    def on_title(v, _p):
        t = v.get_title() or ""
        if t.startswith("RESULT:"):
            print(t[7:], flush=True)
            Gtk.main_quit()

    view.connect("notify::title", on_title)
    view.load_html(HTML % (json.dumps(SIZES), "true" if HIDE else "false"), "http://localhost/")
    GLib.timeout_add_seconds(300, lambda: (print("TIMEOUT", flush=True), Gtk.main_quit()))
    Gtk.main()

main()
