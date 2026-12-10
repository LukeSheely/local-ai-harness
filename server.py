"""Chat harness for a local OpenAI-compatible AI server.

Serves the UI from static/, proxies chat requests to the local AI (avoids browser CORS issues),
stores chats, presets and documents as JSON files, runs tools and MCP servers, and manages Ollama models.
Stdlib only (pypdf is optional, for PDFs). Run:  python server.py
"""
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import socket
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import docs
import mcp
import tools

HERE = Path(__file__).parent
STATIC = HERE / "static"

# Ollama default. LM Studio: http://localhost:1234/v1  llama.cpp: http://localhost:8080/v1
BASE_URL = os.environ.get("AI_BASE_URL", "http://localhost:11434/v1").rstrip("/")
AI_ROOT = re.sub(r"/v1$", "", BASE_URL)  # where server-specific APIs (Ollama, LM Studio, llama.cpp) live
OLLAMA_URL = os.environ.get("OLLAMA_URL", AI_ROOT).rstrip("/")
API_KEY = os.environ.get("AI_API_KEY", "")
PORT = int(os.environ.get("PORT", "8000"))
DATA_DIR = Path(os.environ.get("DATA_DIR", HERE / "data"))
CHATS_DIR = DATA_DIR / "chats"
KV_DIR = DATA_DIR / "kv"
WORKSPACE = DATA_DIR / "workspace"
ALLOW_COMMANDS = os.environ.get("ALLOW_COMMANDS", "0").lower() in ("1", "true", "yes")
AUTH_PASSWORD = os.environ.get("AUTH_PASSWORD", "")
# LAN mode: listen on every network and accept any device with a private address (home/office network, Tailscale).
LAN = os.environ.get("LAN", "0").lower() in ("1", "true", "yes")
HOST = os.environ.get("HOST", "0.0.0.0" if LAN else "127.0.0.1")
# Without a password, anyone on the network could call the command tool directly, so it's turned off.
COMMANDS_OFF_FOR_LAN = LAN and not AUTH_PASSWORD and ALLOW_COMMANDS
if COMMANDS_OFF_FOR_LAN:
    ALLOW_COMMANDS = False
TAILSCALE = ipaddress.ip_network("100.64.0.0/10")
LAN_SUFFIXES = (".local", ".lan", ".home", ".internal", ".home.arpa")
# Host names the UI may be reached by. Blocks DNS-rebinding attacks from web pages.
# Not needed when a password is set, since requests then need the login cookie.
ALLOWED_HOSTS = {"localhost", "127.0.0.1", "[::1]"} | {
    h.strip().lower() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()
}

MAX_BODY = 64 * 1024 * 1024
FILE_LOCK = threading.Lock()  # Windows can't replace a file another thread is reading
CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
                 ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2",
                 ".json": "application/json", ".png": "image/png"}

MCP = mcp.Manager(DATA_DIR / "mcp.json", WORKSPACE)
LIBRARY = docs.Library(DATA_DIR / "docs", BASE_URL, API_KEY)


def session_token():
    """Login cookie value. Derived from the password, so changing the password logs everyone out."""
    key_file = DATA_DIR / "secret.key"
    if not key_file.exists():
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        key_file.write_text(secrets.token_hex(32))
    return hmac.new(key_file.read_text().encode(), AUTH_PASSWORD.encode(), hashlib.sha256).hexdigest()


def http_json(url, body=None, method=None, timeout=5):
    headers = {"Content-Type": "application/json"}
    if API_KEY:
        headers["Authorization"] = f"Bearer {API_KEY}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read() or b"{}")


def model_info(model):
    """Context window size for a model, asking whichever kind of AI server is running."""
    quoted = urllib.parse.quote(model, safe="")
    try:  # LM Studio
        j = http_json(f"{AI_ROOT}/api/v0/models/{quoted}")
        if j.get("loaded_context_length") or j.get("max_context_length"):
            return {"context": j.get("loaded_context_length"), "max": j.get("max_context_length"), "server": "LM Studio"}
    except Exception:
        pass
    try:  # Ollama: a loaded model reports the context size it's really using
        for m in http_json(f"{OLLAMA_URL}/api/ps").get("models", []):
            if model in (m.get("name"), m.get("model")) and m.get("context_length"):
                return {"context": m["context_length"], "server": "Ollama"}
        show = http_json(f"{OLLAMA_URL}/api/show", {"model": model})
        num_ctx = re.search(r"num_ctx\s+(\d+)", show.get("parameters", ""))
        longest = next((v for k, v in show.get("model_info", {}).items() if k.endswith(".context_length")), None)
        return {"context": int(num_ctx.group(1)) if num_ctx else None, "max": longest, "server": "Ollama"}
    except Exception:
        pass
    try:  # llama.cpp
        j = http_json(f"{AI_ROOT}/props")
        n = j.get("default_generation_settings", {}).get("n_ctx") or j.get("n_ctx")
        if n:
            return {"context": n, "server": "llama.cpp"}
    except Exception:
        pass
    return {"context": None}


def is_lan_ip(text):
    try:
        ip = ipaddress.ip_address(text.strip("[]").split("%")[0])
    except ValueError:
        return False
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return ip.is_private or ip.is_loopback or ip.is_link_local or (ip.version == 4 and ip in TAILSCALE)


def is_lan_host(host):
    """Host names a browser only uses for devices on the local network. Public domains are refused,
    which blocks DNS-rebinding attacks (a website whose domain points at a private IP)."""
    if is_lan_ip(host):
        return True
    return "." not in host or host.endswith(LAN_SUFFIXES) or host == socket.gethostname().lower()


def lan_addresses():
    try:
        infos = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
    except OSError:
        return []
    return sorted({i[4][0] for i in infos if is_lan_ip(i[4][0]) and not i[4][0].startswith("127.")})


def chat_path(chat_id):
    return CHATS_DIR / f"{chat_id}.json" if re.fullmatch(r"[A-Za-z0-9_-]{1,64}", chat_id) else None


def chat_text(chat):
    nodes = chat.get("nodes", {}).values() if isinstance(chat.get("nodes"), dict) else chat.get("messages", [])
    return " ".join(str(n.get("text") or n.get("content") or "") for n in nodes)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    responded = False

    # ---------- plumbing ----------

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_PATCH(self):
        self.dispatch("PATCH")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method):
        if LAN and not is_lan_ip(self.client_address[0]):
            return self.send_json(403, {"error": "Only devices on the local network can use this server."})
        url = urllib.parse.urlsplit(self.path)
        path, self.query = url.path, {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        if not path.startswith("/api/"):
            return self.serve_static(path) if method == "GET" else self.send_json(405, {"error": "method not allowed"})
        if not AUTH_PASSWORD and not self.host_allowed():
            return self.send_json(403, {"error": "Host not allowed. Add it to ALLOWED_HOSTS."})
        # The custom header forces a CORS preflight, which is never granted, so other sites can't make writes.
        if method != "GET" and self.headers.get("X-Harness") != "1":
            return self.send_json(403, {"error": "Missing X-Harness header."})
        if path == "/api/login" and method == "POST":
            return self.login()
        if AUTH_PASSWORD and not self.logged_in():
            return self.send_json(401, {"error": "Log in first."})
        for route_method, pattern, handler in ROUTES:
            match = re.fullmatch(pattern, path)
            if route_method == method and match:
                try:
                    return handler(self, *match.groups())
                except ConnectionError:
                    return None  # the browser went away (closed tab, reload, Stop)
                except Exception as e:
                    traceback.print_exc()
                    if not self.responded:
                        return self.send_json(500, {"error": f"{type(e).__name__}: {e}"})
                    return None
        self.send_json(404, {"error": "not found"})

    def host_allowed(self):
        if "*" in ALLOWED_HOSTS:
            return True
        host = self.headers.get("Host", "").lower()
        host = host[:host.index("]") + 1] if host.startswith("[") and "]" in host else host.split(":")[0]
        return host in ALLOWED_HOSTS or (LAN and is_lan_host(host))

    def logged_in(self):
        cookies = dict(c.strip().split("=", 1) for c in self.headers.get("Cookie", "").split(";") if "=" in c)
        return hmac.compare_digest(cookies.get("harness_session", ""), session_token())

    def read_body(self):
        length = int(self.headers.get("Content-Length", 0))
        if length > MAX_BODY:
            raise ValueError("Request too large")
        return self.rfile.read(length)

    def read_json(self):
        return json.loads(self.read_body() or b"{}")

    def send_json(self, status, obj, headers=None):
        self.send_bytes(status, json.dumps(obj).encode(), "application/json", headers)

    def send_bytes(self, status, data, content_type, headers=None):
        self.responded = True
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def proxy(self, method, url, body):
        headers = {"Content-Type": "application/json"}
        if API_KEY:
            headers["Authorization"] = f"Bearer {API_KEY}"
        req = urllib.request.Request(url, data=body, method=method, headers=headers)
        try:
            resp = urllib.request.urlopen(req, timeout=600)
        except urllib.error.HTTPError as e:
            return self.send_bytes(e.code, e.read(), e.headers.get("Content-Type", "text/plain"))
        except (urllib.error.URLError, OSError) as e:
            return self.send_json(502, {"error": f"Can't reach AI server at {url}: {e}"})
        # Stream the response through as it arrives (no Content-Length; connection close ends it).
        with resp:
            self.responded = True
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

    def serve_static(self, path):
        if path == "/":
            path = "/index.html"
        f = (STATIC / urllib.parse.unquote(path).lstrip("/")).resolve()
        if STATIC.resolve() not in f.parents or not f.is_file():
            return self.send_bytes(404, b"not found", "text/plain")
        self.send_bytes(200, f.read_bytes(), CONTENT_TYPES.get(f.suffix, "application/octet-stream"))

    def log_message(self, fmt, *args):
        pass

    # ---------- login ----------

    def login(self):
        password = self.read_json().get("password", "")
        if not AUTH_PASSWORD:
            return self.send_json(200, {"ok": True})
        if not hmac.compare_digest(password.encode(), AUTH_PASSWORD.encode()):
            time.sleep(1)  # slows down password guessing
            return self.send_json(401, {"error": "Wrong password."})
        cookie = f"harness_session={session_token()}; Path=/; HttpOnly; SameSite=Strict; Max-Age={60 * 60 * 24 * 90}"
        self.send_json(200, {"ok": True}, {"Set-Cookie": cookie})

    def logout(self):
        self.send_json(200, {"ok": True}, {"Set-Cookie": "harness_session=; Path=/; Max-Age=0"})

    def config(self):
        self.send_json(200, {"auth": bool(AUTH_PASSWORD), "allow_commands": ALLOW_COMMANDS})

    # ---------- model ----------

    def models(self):
        self.proxy("GET", f"{BASE_URL}/models", None)

    def chat(self):
        self.proxy("POST", f"{BASE_URL}/chat/completions", self.read_body())

    def model_info(self):
        self.send_json(200, model_info(self.query.get("model", "")))

    def ollama(self, action):
        """Model management, only available when the AI server is Ollama."""
        if action in ("tags", "ps"):
            return self.proxy("GET", f"{OLLAMA_URL}/api/{action}", None)
        body = self.read_json()
        name = str(body.get("model", ""))
        if action == "pull":
            return self.proxy("POST", f"{OLLAMA_URL}/api/pull", json.dumps({"model": name, "stream": True}).encode())
        if action == "delete":
            return self.proxy("DELETE", f"{OLLAMA_URL}/api/delete", json.dumps({"model": name}).encode())
        if action == "unload":
            return self.proxy("POST", f"{OLLAMA_URL}/api/generate", json.dumps({"model": name, "keep_alive": 0}).encode())
        self.send_json(404, {"error": "unknown action"})

    # ---------- tools ----------

    def tool_list(self):
        self.send_json(200, {"tools": tools.tool_defs(ALLOW_COMMANDS) + MCP.tool_defs()})

    def tool_run(self):
        req = self.read_json()
        name = req.get("name", "")
        try:
            args = req.get("arguments") or {}
            if isinstance(args, str):
                args = json.loads(args) if args.strip() else {}
            if name.startswith("mcp__"):
                result = MCP.call(name, args)
            else:
                result = tools.run(name, args, WORKSPACE, ALLOW_COMMANDS)
                if result is None:
                    result = f"Error: unknown tool {name!r}."
        except Exception as e:  # report every tool failure back to the model
            result = f"Error: {type(e).__name__}: {e}"
        self.send_json(200, {"result": result})

    def mcp_get(self):
        self.send_json(200, {"config": MCP.config_text(), "servers": MCP.status(), "editable": ALLOW_COMMANDS})

    def mcp_put(self):
        if not ALLOW_COMMANDS:
            return self.send_json(403, {"error": "MCP servers run commands, so editing them needs ALLOW_COMMANDS=1."})
        try:
            MCP.save_config(self.read_json().get("config", ""))
        except ValueError as e:
            return self.send_json(400, {"error": str(e)})
        self.send_json(200, {"ok": True})

    # ---------- chats ----------

    def chat_list(self):
        q = self.query.get("q", "").lower().strip()
        chats = []
        with FILE_LOCK:
            for f in CHATS_DIR.glob("*.json"):
                try:
                    c = json.loads(f.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                if q and q not in c.get("title", "").lower() and q not in chat_text(c).lower():
                    continue
                chats.append({"id": c["id"], "title": c.get("title", ""), "updated": c.get("updated", 0),
                              "pinned": bool(c.get("pinned"))})
        chats.sort(key=lambda c: (c["pinned"], c["updated"]), reverse=True)
        self.send_json(200, {"chats": chats})

    def chat_get(self, chat_id):
        p = chat_path(chat_id)
        with FILE_LOCK:
            data = p.read_bytes() if p and p.exists() else None
        if data is None:
            return self.send_json(404, {"error": "chat not found"})
        self.send_bytes(200, data, "application/json")

    def chat_put(self, chat_id):
        p = chat_path(chat_id)
        if not p:
            return self.send_json(400, {"error": "bad chat id"})
        chat = self.read_json()
        CHATS_DIR.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(f".{uuid.uuid4().hex}.tmp")
        tmp.write_text(json.dumps(chat), encoding="utf-8")
        with FILE_LOCK:
            os.replace(tmp, p)
        self.send_json(200, {"ok": True})

    def chat_patch(self, chat_id):
        """Rename or pin without sending the whole chat."""
        p = chat_path(chat_id)
        changes = {k: v for k, v in self.read_json().items() if k in ("title", "pinned")}
        with FILE_LOCK:
            if not p or not p.exists():
                return self.send_json(404, {"error": "chat not found"})
            chat = json.loads(p.read_text(encoding="utf-8"))
            chat.update(changes)
            p.write_text(json.dumps(chat), encoding="utf-8")
        self.send_json(200, {"ok": True})

    def chat_delete(self, chat_id):
        p = chat_path(chat_id)
        with FILE_LOCK:
            if p and p.exists():
                p.unlink()
        self.send_json(200, {"ok": True})

    # ---------- presets and other small stores ----------

    def kv_get(self, name):
        f = KV_DIR / f"{name}.json"
        with FILE_LOCK:
            data = f.read_bytes() if f.exists() else b"null"
        self.send_bytes(200, data, "application/json")

    def kv_put(self, name):
        data = json.dumps(self.read_json()).encode()
        KV_DIR.mkdir(parents=True, exist_ok=True)
        with FILE_LOCK:
            (KV_DIR / f"{name}.json").write_bytes(data)
        self.send_json(200, {"ok": True})

    # ---------- documents ----------

    def doc_list(self):
        self.send_json(200, {"docs": LIBRARY.list()})

    def doc_upload(self):
        name = urllib.parse.unquote(self.headers.get("X-Filename", "document.txt"))
        try:
            doc = LIBRARY.add(name, self.read_body(), self.query.get("embed_model", ""))
        except ValueError as e:
            return self.send_json(400, {"error": str(e)})
        self.send_json(200, doc)

    def doc_delete(self, doc_id):
        LIBRARY.delete(doc_id)
        self.send_json(200, {"ok": True})

    def doc_search(self):
        req = self.read_json()
        self.send_json(200, {"results": LIBRARY.search(req.get("query", ""), req.get("ids", []), int(req.get("k", 6)))})


ROUTES = [
    ("POST", r"/api/logout", Handler.logout),
    ("GET", r"/api/config", Handler.config),
    ("GET", r"/api/models", Handler.models),
    ("POST", r"/api/chat", Handler.chat),
    ("GET", r"/api/model-info", Handler.model_info),
    ("GET", r"/api/ollama/(tags|ps)", Handler.ollama),
    ("POST", r"/api/ollama/(pull|delete|unload)", Handler.ollama),
    ("GET", r"/api/tools", Handler.tool_list),
    ("POST", r"/api/tool", Handler.tool_run),
    ("GET", r"/api/mcp", Handler.mcp_get),
    ("PUT", r"/api/mcp", Handler.mcp_put),
    ("GET", r"/api/chats", Handler.chat_list),
    ("GET", r"/api/chats/([^/]+)", Handler.chat_get),
    ("PUT", r"/api/chats/([^/]+)", Handler.chat_put),
    ("PATCH", r"/api/chats/([^/]+)", Handler.chat_patch),
    ("DELETE", r"/api/chats/([^/]+)", Handler.chat_delete),
    ("GET", r"/api/kv/([a-z]+)", Handler.kv_get),
    ("PUT", r"/api/kv/([a-z]+)", Handler.kv_put),
    ("GET", r"/api/docs", Handler.doc_list),
    ("POST", r"/api/docs", Handler.doc_upload),
    ("DELETE", r"/api/docs/([a-f0-9]{32})", Handler.doc_delete),
    ("POST", r"/api/docs/search", Handler.doc_search),
]


if __name__ == "__main__":
    CHATS_DIR.mkdir(parents=True, exist_ok=True)
    MCP.reload()
    print(f"AI server: {BASE_URL}")
    print(f"Data saved in: {DATA_DIR}")
    print(f"Commands: {'enabled (each needs approval)' if ALLOW_COMMANDS else 'disabled'}")
    print(f"Login: {'password required' if AUTH_PASSWORD else 'off'}")
    if COMMANDS_OFF_FOR_LAN:
        print("Commands turned off: LAN mode without AUTH_PASSWORD would let anyone on the network run them.")
    print(f"Open http://localhost:{PORT}")
    if LAN and not Path("/.dockerenv").exists():  # inside Docker these would be the container's addresses
        for ip in lan_addresses():
            print(f"  or from another device: http://{ip}:{PORT}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
