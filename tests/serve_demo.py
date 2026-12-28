"""Serve a standalone /CiteGrid/ build for manual checks. No backend or proxy."""

import argparse
import mimetypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import unquote, urlsplit

PREFIX = "/CiteGrid/"
WRAPPER = Path(__file__).parents[1] / "frontend/tests/manual.html"


def serve(root: Path, port: int) -> None:
    root = root.resolve(strict=True)
    if not (root / "index.html").is_file():
        raise ValueError("Pass the Demo build root, with index.html")
    counts = {"assets": 0, "api": 0, "missing": 0}
    lock = Lock()

    class Demo(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def count(self, kind):
            with lock:
                counts[kind] += 1
                print(kind, counts, flush=True)

        def handle_request(self):
            path = unquote(urlsplit(self.path).path)
            if self.command not in ("GET", "HEAD") or "api" in path.lower().split("/"):
                self.count("api")
                self.send_error(405)
                return
            if path == PREFIX + "tests/manual.html":
                file = WRAPPER
            elif path.startswith(PREFIX) and "\x00" not in path:
                file = (root / (path[len(PREFIX) :] or "index.html")).resolve()
                if not file.is_relative_to(root) or not file.is_file():
                    file = None
            else:
                file = None
            if not file:
                if path != "/favicon.ico":
                    print("Missing path", ascii(path[:130]), flush=True)
                    self.count("missing")
                self.send_error(404)
                return
            self.count("assets")
            data = file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(file.name)[0] or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", "connect-src 'self' blob: data:")
            self.end_headers()
            if self.command == "GET":
                self.wfile.write(data)

        do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = handle_request

    with ThreadingHTTPServer(("127.0.0.1", port), Demo) as server:
        print(f"Open http://127.0.0.1:{port}{PREFIX}tests/manual.html", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("Totals:", counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--port", type=int, default=5175)
    args = parser.parse_args()
    serve(args.root, args.port)
