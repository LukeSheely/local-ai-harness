"""Chat harness for a local OpenAI-compatible AI server.

Serves the UI from static/, proxies /api/chat and /api/models to the local AI
(avoids browser CORS issues), stores chats as JSON files, and runs tools.
Stdlib only. Run:  python server.py
"""
import html
import json
import os
import re
import subprocess
import threading
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).parent
STATIC = HERE / "static"

# Ollama default. LM Studio: http://localhost:1234/v1  llama.cpp: http://localhost:8080/v1
BASE_URL = os.environ.get("AI_BASE_URL", "http://localhost:11434/v1").rstrip("/")
API_KEY = os.environ.get("AI_API_KEY", "")
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
DATA_DIR = Path(os.environ.get("DATA_DIR", HERE / "data"))
CHATS_DIR = DATA_DIR / "chats"
CHATS_LOCK = threading.Lock()  # Windows can't replace a file another thread is reading
WORKSPACE = DATA_DIR / "workspace"
ALLOW_COMMANDS = os.environ.get("ALLOW_COMMANDS", "0").lower() in ("1", "true", "yes")
# Host names the UI may be reached by. Blocks DNS-rebinding attacks from web pages.
ALLOWED_HOSTS = {"localhost", "127.0.0.1", "[::1]"} | {
    h.strip().lower() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()
}

MAX_BODY = 64 * 1024 * 1024
MAX_TOOL_OUTPUT = 20_000
CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                 ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2"}

TOOLS = [
    {"type": "function", "function": {
        "name": "get_current_time",
        "description": "Get the current local date and time.",
        "parameters": {"type": "object", "properties": {}},
    }},
    {"type": "function", "function": {
        "name": "fetch_url",
        "description": "Download a web page and return its text content (HTML tags removed).",
        "parameters": {"type": "object", "properties": {
            "url": {"type": "string", "description": "http or https URL"},
        }, "required": ["url"]},
    }},
]
COMMAND_TOOL = {"type": "function", "function": {
    "name": "run_command",
    "description": "Run a shell command in the workspace directory and return its exit code and output. "
                   "The user must approve each command before it runs.",
    "parameters": {"type": "object", "properties": {
        "command": {"type": "string", "description": "Shell command to run"},
    }, "required": ["command"]},
}}


def truncate(text):
    if len(text) <= MAX_TOOL_OUTPUT:
        return text
    return text[:MAX_TOOL_OUTPUT] + f"\n[truncated, {len(text) - MAX_TOOL_OUTPUT} more characters]"


def tool_fetch_url(url):
    if not url.startswith(("http://", "https://")):
        return "Error: only http and https URLs are supported."
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 local-ai-harness"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read(5_000_000)
        charset = resp.headers.get_content_charset() or "utf-8"
        content_type = resp.headers.get("Content-Type", "")
    text = raw.decode(charset, errors="replace")
    if "html" in content_type:
        text = re.sub(r"(?is)<(script|style|noscript|svg)\b.*?</\1>", " ", text)
        text = re.sub(r"(?s)<[^>]+>", " ", text)
        text = html.unescape(text)
        text = re.sub(r"[ \t\r\f\v]+", " ", text)
        text = re.sub(r"\s*\n\s*", "\n", text).strip()
    return truncate(text)


def tool_run_command(command):
    if not ALLOW_COMMANDS:
        return "Error: running commands is disabled on this server (set ALLOW_COMMANDS=1)."
    WORKSPACE.mkdir(parents=True, exist_ok=True)
    try:
        proc = subprocess.run(command, shell=True, cwd=WORKSPACE, capture_output=True,
                              timeout=120, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return "Error: command timed out after 120 seconds."
    out = proc.stdout.decode(errors="replace")
    err = proc.stderr.decode(errors="replace")
    result = f"exit code: {proc.returncode}\n"
    if out:
        result += f"stdout:\n{out}\n"
    if err:
        result += f"stderr:\n{err}\n"
    return truncate(result)


def run_tool(name, args):
    if name == "get_current_time":
        return datetime.now().astimezone().strftime("%A, %Y-%m-%d %H:%M:%S %Z")
    if name == "fetch_url":
        return tool_fetch_url(str(args.get("url", "")))
    if name == "run_command":
        return tool_run_command(str(args.get("command", "")))
    return f"Error: unknown tool {name!r}."


def chat_path(chat_id):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", chat_id):
        return None
    return CHATS_DIR / f"{chat_id}.json"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def host_allowed(self):
        if "*" in ALLOWED_HOSTS:
            return True
        host = self.headers.get("Host", "").lower()
        host = host[:host.index("]") + 1] if host.startswith("[") and "]" in host else host.split(":")[0]
        return host in ALLOWED_HOSTS

    def check(self, write=False):
        """Reject requests from other hosts, and cross-site writes (custom header forces a CORS preflight)."""
        if not self.host_allowed():
            self.send_json(403, {"error": "Host not allowed. Add it to ALLOWED_HOSTS."})
            return False
        if write and self.headers.get("X-Harness") != "1":
            self.send_json(403, {"error": "Missing X-Harness header."})
            return False
        return True

    def read_body(self):
        length = int(self.headers.get("Content-Length", 0))
        if length > MAX_BODY:
            raise ValueError("Request too large")
        return self.rfile.read(length)

    def do_GET(self):
        if not self.check():
            return
        path = self.path.split("?")[0]
        if path == "/api/models":
            self.proxy("GET", "/models", None)
        elif path == "/api/tools":
            self.send_json(200, {"tools": TOOLS + ([COMMAND_TOOL] if ALLOW_COMMANDS else [])})
        elif path == "/api/chats":
            chats = []
            with CHATS_LOCK:
                for f in CHATS_DIR.glob("*.json"):
                    try:
                        c = json.loads(f.read_text(encoding="utf-8"))
                        chats.append({"id": c["id"], "title": c.get("title", ""), "updated": c.get("updated", 0)})
                    except (OSError, ValueError, KeyError):
                        pass
            chats.sort(key=lambda c: c["updated"], reverse=True)
            self.send_json(200, {"chats": chats})
        elif path.startswith("/api/chats/"):
            p = chat_path(path[len("/api/chats/"):])
            with CHATS_LOCK:
                data = p.read_bytes() if p and p.exists() else None
            if data:
                self.send_bytes(200, data, "application/json")
            else:
                self.send_json(404, {"error": "chat not found"})
        else:
            self.serve_static(path)

    def do_POST(self):
        if not self.check(write=True):
            return
        if self.path == "/api/chat":
            self.proxy("POST", "/chat/completions", self.read_body())
        elif self.path == "/api/tool":
            try:
                req = json.loads(self.read_body())
                args = req.get("arguments") or {}
                if isinstance(args, str):
                    args = json.loads(args) if args.strip() else {}
                result = run_tool(req.get("name", ""), args)
            except Exception as e:  # report every tool failure back to the model
                result = f"Error: {type(e).__name__}: {e}"
            self.send_json(200, {"result": result})
        else:
            self.send_json(404, {"error": "not found"})

    def do_PUT(self):
        if not self.check(write=True):
            return
        p = chat_path(self.path[len("/api/chats/"):]) if self.path.startswith("/api/chats/") else None
        if not p:
            self.send_json(404, {"error": "not found"})
            return
        chat = json.loads(self.read_body())
        CHATS_DIR.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(f".{uuid.uuid4().hex}.tmp")
        tmp.write_text(json.dumps(chat), encoding="utf-8")
        with CHATS_LOCK:
            os.replace(tmp, p)
        self.send_json(200, {"ok": True})

    def do_DELETE(self):
        if not self.check(write=True):
            return
        p = chat_path(self.path[len("/api/chats/"):]) if self.path.startswith("/api/chats/") else None
        with CHATS_LOCK:
            if p and p.exists():
                p.unlink()
        self.send_json(200, {"ok": True})

    def serve_static(self, path):
        if path == "/":
            path = "/index.html"
        f = (STATIC / path.lstrip("/")).resolve()
        if STATIC.resolve() not in f.parents or not f.is_file():
            self.send_bytes(404, b"not found", "text/plain")
            return
        self.send_bytes(200, f.read_bytes(), CONTENT_TYPES.get(f.suffix, "application/octet-stream"))

    def send_json(self, status, obj):
        self.send_bytes(status, json.dumps(obj).encode(), "application/json")

    def send_bytes(self, status, data, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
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
            self.send_json(502, {"error": f"Can't reach AI server at {BASE_URL}: {e}"})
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
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass  # browser hit Stop

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    CHATS_DIR.mkdir(parents=True, exist_ok=True)
    print(f"AI server: {BASE_URL}")
    print(f"Chats saved in: {CHATS_DIR}")
    print(f"Commands: {'enabled (each needs approval)' if ALLOW_COMMANDS else 'disabled'}")
    print(f"Open http://localhost:{PORT}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
