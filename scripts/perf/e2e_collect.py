# Collects what the e2e driver (e2e-driver.ts) reports from inside a trial
# amux: each POST body is one line, appended to the log file. The page's
# origin is the dev server (http://localhost:5273), so this answers any
# origin; the driver posts text/plain, which needs no preflight.
# Usage: python3 e2e_collect.py <port> <log file>
import http.server
import sys

port = int(sys.argv[1])
log_path = sys.argv[2]


class Collect(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n).decode("utf-8", "replace").replace("\n", " ")
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(body + "\n")
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Allow-Headers", "*")
        self.end_headers()

    def log_message(self, *args):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", port), Collect).serve_forever()
