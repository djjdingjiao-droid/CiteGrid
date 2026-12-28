"""Explicit opt-in native UI fixture. Loopback-only, no upstream dependencies or body logging."""

from __future__ import annotations

import argparse
import json
from email.parser import BytesParser
from email.policy import default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO

from PIL import Image
from smart_stub import answer, envelope, reply


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def respond(self, obj, status=200):
        data = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        if length <= 0 or length > 24 * 1024**2:
            return self.respond({}, 400)
        body = self.rfile.read(length)
        if self.path == "/v1/chat/completions":
            if self.headers.get("Authorization") not in ("Bearer ollama", None):
                return self.respond({}, 401)
            query = json.loads(body)
            if query.get("model") != "citegrid-test":
                return self.respond({}, 422)
            try:
                data = json.loads(query["messages"][-1]["content"])
            except (KeyError, ValueError):
                return self.respond(envelope("OK"))
            if not isinstance(data, dict) or data.get("task") not in ("design", "extract"):
                return self.respond(envelope("OK"))
            print(
                json.dumps(
                    dict(
                        kind="model",
                        task=data["task"],
                        rows=len(data.get("rows", [])),
                        blocks=len(data.get("blocks", [])),
                        unknown=len(data.get("ungrouped", [])),
                    )
                ),
                flush=True,
            )
            result = reply(data)
            if data["task"] == "extract" and data.get("blocks"):
                for item in data["schema"]:
                    if item["type"] != "String":
                        continue
                    source = data["blocks"][0]
                    result["fields"][item["key"]] = answer(source["text"], source["id"])
            return self.respond(envelope(result))
        if self.path == "/ocr":
            msg = BytesParser(policy=default).parsebytes(
                b"Content-Type: " + self.headers["content-type"].encode() + b"\r\n\r\n" + body
            )
            fields = {
                p.get_param("name", header="Content-Disposition"): p.get_payload(decode=True)
                for p in msg.iter_parts()
            }
            if set(fields) != {"image", "language", "request_id"}:
                return self.respond({}, 400)
            image = Image.open(BytesIO(fields["image"]))
            w, h = image.size
            print(
                json.dumps(
                    dict(
                        kind="OCR",
                        width=w,
                        height=h,
                        auth=bool(self.headers.get("Authorization")),
                        metadata=bool(image.info),
                    )
                ),
                flush=True,
            )
            if self.headers.get("Authorization"):
                return self.respond({}, 401)
            box = [[w * 0.10, h * 0.10], [w * 0.87, h * 0.10], [w * 0.87, h * 0.92], [w * 0.10, h * 0.92]]
            return self.respond(dict(width=w, height=h, lines=[dict(text="0007", quad=box, score=0.98)]))
        return self.respond({}, 404)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=9578)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        print("Local native test fixture", server.server_port, flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
