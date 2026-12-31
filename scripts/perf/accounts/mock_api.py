"""Local stand-in for the Claude API, for trying account switching with fake
logins. Nothing leaves this machine: Claude Code is pointed here with
ANTHROPIC_BASE_URL, and HTTPS_PROXY points here too, so every other outgoing
connection is logged and refused.

usage: mock_api.py PORT DIR
  DIR/mode      "ok" (default), "limit:<token suffix>" (that login is out of
                quota: 429 with the unified rate-limit headers) or
                "error:<token suffix>" (400, nothing to do with limits)
  DIR/answer    what it says; without it, whose login asked
  DIR/log.jsonl one line per request
A message that begins with TOOL:{"name": ..., "input": ...} makes it call that
tool once. One that begins or ends with SLOW takes it 5 s to answer, after the
tool when there is one.
"""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT, DIR = int(sys.argv[1]), Path(sys.argv[2])


def log(**kw):
    with open(DIR / "log.jsonl", "a") as f:
        f.write(json.dumps({"t": round(time.time(), 2), **kw}, ensure_ascii=False) + "\n")


def mode():
    try:
        return (DIR / "mode").read_text().strip()
    except OSError:
        return "ok"


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def who(self):
        a = self.headers.get("authorization") or self.headers.get("x-api-key") or ""
        return a[-12:] if "FAKE" in a else ("<other>" if a else "<none>")

    def do_CONNECT(self):
        log(connect=self.path)
        self.send_response(502)
        self.send_header("content-length", "0")
        self.end_headers()

    def reply(self, code, obj, headers=()):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        log(get=self.path, who=self.who())
        self.reply(404, {"type": "error", "error": {"type": "not_found_error", "message": "mock"}})

    @staticmethod
    def full_texts(req):
        out = []
        for m in req.get("messages", []):
            c = m.get("content")
            if isinstance(c, str):
                out.append((m["role"], c))
            else:
                out += [(m["role"], b["text"]) for b in c or [] if b.get("type") == "text" and not b["text"].startswith("<system-reminder>")]
        return out

    def stream_tool(self, req, tool):
        usage = {"input_tokens": 5, "output_tokens": 5, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}
        msg = {"id": f"msg_{int(time.time()*1000)}", "type": "message", "role": "assistant", "model": req.get("model"), "content": [], "stop_reason": None, "stop_sequence": None, "usage": usage}
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.end_headers()
        tid = f"toolu_{int(time.time()*1000)}"
        for name, data in [
            ("message_start", {"type": "message_start", "message": msg}),
            ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": tid, "name": tool["name"], "input": {}}}),
            ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": json.dumps(tool["input"])}}),
            ("content_block_stop", {"type": "content_block_stop", "index": 0}),
            ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "tool_use", "stop_sequence": None}, "usage": {"output_tokens": 5}}),
            ("message_stop", {"type": "message_stop"}),
        ]:
            self.wfile.write(f"event: {name}\ndata: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()
        self.close_connection = True

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("content-length") or 0))
        try:
            req = json.loads(raw)
        except ValueError:
            req = {}
        who = self.who()
        texts = []
        for m in req.get("messages", []):
            c = m.get("content")
            if isinstance(c, str):
                texts.append((m["role"], c[:60]))
            else:
                for b in c or []:
                    if b.get("type") == "text" and not b["text"].startswith("<system-reminder>"):
                        texts.append((m["role"], b["text"][:60]))
        log(post=self.path, who=who, model=req.get("model"), stream=req.get("stream"), n=len(req.get("messages", [])), texts=texts[-6:])
        if not self.path.startswith("/v1/messages"):
            return self.reply(404, {"type": "error", "error": {"type": "not_found_error", "message": "mock"}})
        if "count_tokens" in self.path:
            return self.reply(200, {"input_tokens": 10})
        reset = str(int(time.time()) + 3600)
        m = mode()
        if m.startswith("limit:") and who.endswith(m[6:]):
            return self.reply(
                429,
                {"type": "error", "error": {"type": "rate_limit_error", "message": "This request would exceed your account's rate limit. Please try again later."}},
                [
                    ("anthropic-ratelimit-unified-status", "rejected"),
                    ("anthropic-ratelimit-unified-reset", reset),
                    ("anthropic-ratelimit-unified-representative-claim", "five_hour"),
                    ("anthropic-ratelimit-unified-5h-status", "rejected"),
                    ("anthropic-ratelimit-unified-5h-utilization", "1.0"),
                    ("anthropic-ratelimit-unified-5h-reset", reset),
                    ("anthropic-ratelimit-unified-7d-status", "allowed"),
                    ("anthropic-ratelimit-unified-7d-utilization", "0.4"),
                    ("anthropic-ratelimit-unified-7d-reset", reset),
                    ("retry-after", "3600"),
                    ("x-should-retry", "false"),
                ],
            )
        if m.startswith("error:") and who.endswith(m[6:]):
            return self.reply(400, {"type": "error", "error": {"type": "invalid_request_error", "message": "the stand-in refuses this one"}})
        # What the request carries, to see that the shared folder was loaded.
        blob = raw.decode("utf-8", "replace")
        log(seen={k: (k in blob) for k in ("lab memory", "LABSTYLE-MARK", "lab-skill", "karpathy-guidelines")}, who=who)
        # "TOOL:{...}" as the person's message: call that tool once.
        last = req.get("messages", [])[-1:] or [{}]
        tool = None
        flat = [t for r, t in self.full_texts(req) if r == "user"]
        done = any(isinstance(m.get("content"), list) and any(b.get("type") == "tool_result" for b in m["content"]) for m in req.get("messages", [])[-3:])
        if flat and flat[-1].startswith("TOOL:") and not done and req.get("tools"):
            tool, _ = json.JSONDecoder().raw_decode(flat[-1][5:])
        if tool:
            return self.stream_tool(req, tool)
        if flat and "SLOW" in (flat[-1][:4], flat[-1][-4:]):  # a long piece of work
            time.sleep(5)
        try:
            answer = (DIR / "answer").read_text()
        except OSError:
            answer = f"mock answer for {who}"
        usage = {"input_tokens": 5, "output_tokens": 5, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}
        msg = {"id": f"msg_{int(time.time()*1000)}", "type": "message", "role": "assistant", "model": req.get("model"), "content": [], "stop_reason": None, "stop_sequence": None, "usage": usage}
        if not req.get("stream"):
            return self.reply(200, {**msg, "content": [{"type": "text", "text": answer}], "stop_reason": "end_turn"})
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.send_header("anthropic-ratelimit-unified-status", "allowed")
        self.send_header("anthropic-ratelimit-unified-reset", reset)
        self.end_headers()
        for name, data in [
            ("message_start", {"type": "message_start", "message": msg}),
            ("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}),
            ("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": answer}}),
            ("content_block_stop", {"type": "content_block_stop", "index": 0}),
            ("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 5}}),
            ("message_stop", {"type": "message_stop"}),
        ]:
            self.wfile.write(f"event: {name}\ndata: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()
        self.close_connection = True


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
