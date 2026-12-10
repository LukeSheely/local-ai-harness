"""Built-in tools the model can call: time, web search, fetching pages and (optionally) shell commands."""
import html
import os
import re
import ssl
import subprocess
import urllib.parse
import urllib.request
from datetime import datetime

MAX_OUTPUT = 20_000
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) local-ai-harness"

try:  # certifi's bundle avoids certificate errors with Python on Windows
    import certifi
    SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())
except ImportError:
    SSL_CONTEXT = ssl.create_default_context()


def function(name, description, properties=None, required=()):
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": properties or {}, "required": list(required)},
    }}


TOOLS = [
    function("get_current_time", "Get the current local date and time."),
    function("web_search", "Search the web. Returns titles, URLs and snippets of the top results. "
             "Use fetch_url to read a result in full.",
             {"query": {"type": "string", "description": "Search query"}}, ["query"]),
    function("fetch_url", "Download a web page and return its text content (HTML tags removed).",
             {"url": {"type": "string", "description": "http or https URL"}}, ["url"]),
]
COMMAND_TOOL = function(
    "run_command", "Run a shell command in the workspace directory and return its exit code and output. "
    "The user must approve each command before it runs.",
    {"command": {"type": "string", "description": "Shell command to run"}}, ["command"])


def truncate(text):
    if len(text) <= MAX_OUTPUT:
        return text
    return text[:MAX_OUTPUT] + f"\n[truncated, {len(text) - MAX_OUTPUT} more characters]"


def open_url(url, data=None, headers=None, timeout=30):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": USER_AGENT, **(headers or {})})
    return urllib.request.urlopen(req, timeout=timeout, context=SSL_CONTEXT)


def html_to_text(text):
    text = re.sub(r"(?is)<(script|style|noscript|svg)\b.*?</\1>", " ", text)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    return re.sub(r"\s*\n\s*", "\n", text).strip()


def fetch_url(url):
    if not url.startswith(("http://", "https://")):
        return "Error: only http and https URLs are supported."
    with open_url(url) as resp:
        raw = resp.read(5_000_000)
        charset = resp.headers.get_content_charset() or "utf-8"
        content_type = resp.headers.get("Content-Type", "")
    text = raw.decode(charset, errors="replace")
    return truncate(html_to_text(text) if "html" in content_type else text)


def web_search(query, count=8):
    """Uses SearXNG when SEARXNG_URL is set, otherwise DuckDuckGo's lite page (no API key needed)."""
    searxng = os.environ.get("SEARXNG_URL", "").rstrip("/")
    results = []
    if searxng:
        import json
        with open_url(f"{searxng}/search?" + urllib.parse.urlencode({"q": query, "format": "json"})) as resp:
            data = json.loads(resp.read())
        results = [(r.get("title", ""), r.get("url", ""), r.get("content", "")) for r in data.get("results", [])]
    else:
        body = urllib.parse.urlencode({"q": query}).encode()
        with open_url("https://lite.duckduckgo.com/lite/", data=body,
                      headers={"Content-Type": "application/x-www-form-urlencoded"}) as resp:
            page = resp.read().decode(resp.headers.get_content_charset() or "utf-8", errors="replace")
        # Each result is a link with class result-link, followed by a cell with class result-snippet.
        for block in re.split(r"(?=<a[^>]*class='result-link')", page)[1:]:
            link = re.match(r"<a[^>]*>(.*?)</a>", block, re.S)
            href = re.search(r'href="([^"]+)"', link.group(0)) if link else None
            if not href:
                continue
            url = html.unescape(href.group(1))
            # Some links go through a DuckDuckGo redirect with the real URL in "uddg".
            url = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).get("uddg", [url])[0]
            if "duckduckgo.com/y.js" in url:
                continue  # ad
            snippet = re.search(r"class='result-snippet'>(.*?)</td>", block, re.S)
            results.append((html_to_text(link.group(1)), url, html_to_text(snippet.group(1)) if snippet else ""))
        if not results and "anomaly" in page.lower():
            return "Error: DuckDuckGo blocked the search. Try again later, or set SEARXNG_URL to a SearXNG server."
    if not results:
        return "No results found."
    return "\n\n".join(f"{i}. {title}\n{url}\n{snippet}" for i, (title, url, snippet) in enumerate(results[:count], 1))


def run_command(command, workspace, timeout=120):
    workspace.mkdir(parents=True, exist_ok=True)
    try:
        proc = subprocess.run(command, shell=True, cwd=workspace, capture_output=True,
                              timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return f"Error: command timed out after {timeout} seconds."
    out = proc.stdout.decode(errors="replace")
    err = proc.stderr.decode(errors="replace")
    result = f"exit code: {proc.returncode}\n"
    if out:
        result += f"stdout:\n{out}\n"
    if err:
        result += f"stderr:\n{err}\n"
    return truncate(result)


def tool_defs(allow_commands):
    return TOOLS + ([COMMAND_TOOL] if allow_commands else [])


def run(name, args, workspace, allow_commands):
    """Runs a built-in tool. Returns None if `name` isn't a built-in tool."""
    if name == "get_current_time":
        return datetime.now().astimezone().strftime("%A, %Y-%m-%d %H:%M:%S %Z")
    if name == "web_search":
        return web_search(str(args.get("query", "")))
    if name == "fetch_url":
        return fetch_url(str(args.get("url", "")))
    if name == "run_command":
        if not allow_commands:
            return "Error: running commands is disabled on this server (set ALLOW_COMMANDS=1)."
        return run_command(str(args.get("command", "")), workspace)
    return None
