"""Barebones chat harness for a local OpenAI-compatible AI server.

Serves index.html and proxies /api/* to the local AI (avoids browser CORS issues).
Stdlib only. Run:  python server.py
"""
import json
import os
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# Ollama default. LM Studio: http://localhost:1234/v1  llama.cpp: http://localhost:8080/v1
BASE_URL = os.environ.get("AI_BASE_URL", "http://localhost:11434/v1").rstrip("/")
API_KEY = os.environ.get("AI_API_KEY", "")
PORT = int(os.environ.get("PORT", "8000"))
HERE = Path(__file__).parent


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path in ("/", "/index.html"):
            self.send_bytes(200, (HERE / "index.html").read_bytes(), "text/html; charset=utf-8")
        elif self.path == "/api/models":
            self.proxy("GET", "/models", None)
        else:
            self.send_bytes(404, b"not found", "text/plain")

    def do_POST(self):
        if self.path == "/api/chat":
            body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
            self.proxy("POST", "/chat/completions", body)
        else:
            self.send_bytes(404, b"not found", "text/plain")

    def send_bytes(self, status, data, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def proxy(self, method, path, body):
        headers = {"Content-Type": "application/json"}
        if API_KEY:
            headers["Authorization"] = f"Bearer {API_KEY}"
        req = urllib.request.Request(BASE_URL + path, data=body, method=method, headers=headers)
        try:
            resp = urllib.request.urlopen(req, timeout=600)
        except urllib.error.HTTPError as e:
            self.send_bytes(e.code, e.read(), e.headers.get("Content-Type", "text/plain"))
            return
        except (urllib.error.URLError, OSError) as e:
            msg = json.dumps({"error": f"Can't reach AI server at {BASE_URL}: {e}"})
            self.send_bytes(502, msg.encode(), "application/json")
            return
        # Stream the response through as it arrives (no Content-Length; connection close ends it).
        with resp:
            self.send_response(resp.status)
            self.send_header("Content-Type", resp.headers.get("Content-Type", "application/json"))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            try:
                while chunk := resp.read1(8192):
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass  # browser hit Stop

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    print(f"AI server: {BASE_URL}")
    print(f"Open http://localhost:{PORT}")
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
