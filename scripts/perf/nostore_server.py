# A static server for the WebKitGTK harnesses that tells the browser not to
# keep anything: `python3 -m http.server` sends Last-Modified and no
# Cache-Control, so WebKit's disk cache may hand a harness the page of an
# earlier build for minutes after a rebuild.
# Usage: python3 nostore_server.py <port> <directory>
import functools
import http.server
import sys

port = int(sys.argv[1])
root = sys.argv[2]


class NoStore(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *args):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(NoStore, directory=root)).serve_forever()
