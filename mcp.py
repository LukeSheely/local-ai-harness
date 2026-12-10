"""Minimal MCP (Model Context Protocol) client. Supports tools from stdio and streamable-HTTP servers.

Servers are configured in mcp.json, in the same format Claude Desktop and Cursor use:
    {"mcpServers": {"files": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/data"]},
                    "remote": {"url": "https://example.com/mcp", "headers": {"Authorization": "Bearer ..."}}}}
"""
import atexit
import collections
import itertools
import json
import os
import re
import shutil
import subprocess
import threading
import urllib.request

PROTOCOL_VERSION = "2025-06-18"
CLIENT_INFO = {"name": "local-ai-harness", "version": "1.0"}
DEFAULT_CONFIG = '{\n  "mcpServers": {}\n}\n'


class McpError(Exception):
    pass


def check_response(msg, method):
    if "error" in msg:
        err = msg["error"]
        raise McpError(f"{method}: {err.get('message', err) if isinstance(err, dict) else err}")
    return msg.get("result", {})


class StdioConnection:
    """Talks newline-delimited JSON-RPC to a server process over stdin/stdout."""

    def __init__(self, cfg, cwd):
        command = shutil.which(cfg["command"]) or cfg["command"]  # finds npx.cmd etc. on Windows
        env = {**os.environ, **{k: str(v) for k, v in cfg.get("env", {}).items()}}
        self.proc = subprocess.Popen([command, *map(str, cfg.get("args", []))], cwd=cwd, env=env,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.pending = {}
        self.ids = itertools.count(1)
        self.write_lock = threading.Lock()
        self.stderr = collections.deque(maxlen=15)
        threading.Thread(target=self._read_stdout, daemon=True).start()
        threading.Thread(target=self._read_stderr, daemon=True).start()

    def _read_stdout(self):
        for line in self.proc.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if "method" in msg and "id" in msg:  # request from the server
                reply = {"result": {}} if msg["method"] == "ping" else \
                    {"error": {"code": -32601, "message": "Method not supported"}}
                self._send({"jsonrpc": "2.0", "id": msg["id"], **reply})
            elif "id" in msg and msg["id"] in self.pending:
                event, slot = self.pending.pop(msg["id"])
                slot.append(msg)
                event.set()
        exited = {"error": {"message": "server process exited. " + " | ".join(self.stderr)}}
        for event, slot in list(self.pending.values()):
            slot.append(exited)
            event.set()

    def _read_stderr(self):
        for line in self.proc.stderr:
            self.stderr.append(line.decode(errors="replace").strip())

    def _send(self, obj):
        with self.write_lock:
            self.proc.stdin.write((json.dumps(obj) + "\n").encode())
            self.proc.stdin.flush()

    def request(self, method, params, timeout=60):
        msg_id = next(self.ids)
        event, slot = threading.Event(), []
        self.pending[msg_id] = (event, slot)
        self._send({"jsonrpc": "2.0", "id": msg_id, "method": method, "params": params})
        if not event.wait(timeout):
            self.pending.pop(msg_id, None)
            raise McpError(f"{method} timed out after {timeout}s")
        return check_response(slot[0], method)

    def notify(self, method):
        self._send({"jsonrpc": "2.0", "method": method})

    def close(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(3)
            except subprocess.TimeoutExpired:
                self.proc.kill()


class HttpConnection:
    """Streamable HTTP transport: each request is a POST answered with JSON or an event stream."""

    def __init__(self, cfg):
        self.url = cfg["url"]
        self.headers = cfg.get("headers", {})
        self.session = None
        self.ids = itertools.count(1)

    def _post(self, payload, msg_id=None, timeout=60):
        headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                   "MCP-Protocol-Version": PROTOCOL_VERSION, **self.headers}
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        req = urllib.request.Request(self.url, data=json.dumps(payload).encode(), headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            self.session = resp.headers.get("Mcp-Session-Id") or self.session
            if msg_id is None:
                return None
            if "text/event-stream" not in resp.headers.get("Content-Type", ""):
                return json.loads(resp.read())
            data = []
            for raw in resp:
                line = raw.decode().rstrip("\r\n")
                if line.startswith("data:"):
                    data.append(line[5:].lstrip())
                elif not line and data:
                    msg = json.loads("\n".join(data))
                    data = []
                    if msg.get("id") == msg_id:
                        return msg
        raise McpError("the server closed the stream without answering")

    def request(self, method, params, timeout=60):
        msg_id = next(self.ids)
        msg = self._post({"jsonrpc": "2.0", "id": msg_id, "method": method, "params": params}, msg_id, timeout)
        return check_response(msg, method)

    def notify(self, method):
        self._post({"jsonrpc": "2.0", "method": method})

    def close(self):
        pass


def tool_name(server, tool):
    # Tool names sent to the model may only use letters, digits, _ and -, up to 64 characters.
    return re.sub(r"[^A-Za-z0-9_-]", "_", f"mcp__{server}__{tool}")[:64]


class Manager:
    def __init__(self, config_path, cwd):
        self.config_path = config_path
        self.cwd = cwd
        self.servers = {}   # name -> {"status", "error", "tools", "conn"}
        self.names = {}     # model-facing tool name -> (server, tool)
        atexit.register(self.close_all)

    def config_text(self):
        return self.config_path.read_text(encoding="utf-8") if self.config_path.exists() else DEFAULT_CONFIG

    def save_config(self, text):
        servers = json.loads(text).get("mcpServers")
        if not isinstance(servers, dict):
            raise ValueError('The config needs an "mcpServers" object.')
        for name, cfg in servers.items():
            if not isinstance(cfg, dict) or not ("command" in cfg or "url" in cfg):
                raise ValueError(f'Server "{name}" needs a "command" or a "url".')
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        self.config_path.write_text(text, encoding="utf-8")
        self.reload()

    def reload(self):
        self.close_all()
        self.servers, self.names = {}, {}
        try:
            servers = json.loads(self.config_text()).get("mcpServers", {})
        except ValueError as e:
            self.servers["mcp.json"] = {"status": "error", "error": f"Invalid JSON: {e}", "tools": [], "conn": None}
            return
        for name, cfg in servers.items():
            entry = {"status": "starting", "error": "", "tools": [], "conn": None}
            self.servers[name] = entry
            threading.Thread(target=self._start, args=(name, cfg, entry), daemon=True).start()

    def _start(self, name, cfg, entry):
        try:
            if "url" in cfg:
                conn = HttpConnection(cfg)
            else:
                self.cwd.mkdir(parents=True, exist_ok=True)
                conn = StdioConnection(cfg, self.cwd)
            entry["conn"] = conn
            # The first start of an npx/uvx server may download packages, so allow plenty of time.
            conn.request("initialize", {"protocolVersion": PROTOCOL_VERSION, "capabilities": {},
                                        "clientInfo": CLIENT_INFO}, timeout=180)
            conn.notify("notifications/initialized")
            tools, cursor = [], None
            while True:
                result = conn.request("tools/list", {"cursor": cursor} if cursor else {})
                tools += result.get("tools", [])
                cursor = result.get("nextCursor")
                if not cursor:
                    break
            for t in tools:
                self.names[tool_name(name, t["name"])] = (name, t["name"])
            entry.update(status="ready", tools=tools)
        except Exception as e:
            entry.update(status="error", error=f"{type(e).__name__}: {e}")
            if entry["conn"]:
                entry["conn"].close()

    def status(self):
        return [{"name": n, "status": e["status"], "error": e["error"], "tools": [t["name"] for t in e["tools"]]}
                for n, e in self.servers.items()]

    def tool_defs(self):
        defs = []
        for server, entry in self.servers.items():
            if entry["status"] != "ready":
                continue
            for t in entry["tools"]:
                defs.append({"type": "function", "function": {
                    "name": tool_name(server, t["name"]),
                    "description": f"[{server}] " + (t.get("description") or "")[:1000],
                    "parameters": t.get("inputSchema") or {"type": "object", "properties": {}},
                }})
        return defs

    def call(self, name, args):
        if name not in self.names:
            return f"Error: unknown MCP tool {name!r}."
        server, tool = self.names[name]
        entry = self.servers.get(server)
        if not entry or entry["status"] != "ready":
            return f"Error: MCP server {server!r} isn't running."
        result = entry["conn"].request("tools/call", {"name": tool, "arguments": args}, timeout=300)
        parts = []
        for item in result.get("content", []):
            if item.get("type") == "text":
                parts.append(item["text"])
            elif item.get("type") == "resource":
                res = item.get("resource", {})
                parts.append(res.get("text") or f"[resource {res.get('uri', '')}]")
            else:
                parts.append(f"[{item.get('type', 'unknown')} content omitted]")
        if not parts and "structuredContent" in result:
            parts.append(json.dumps(result["structuredContent"]))
        text = "\n".join(parts) or "(no output)"
        return f"Error: {text}" if result.get("isError") else text

    def close_all(self):
        for entry in self.servers.values():
            if entry.get("conn"):
                entry["conn"].close()
