# Local AI harness

Chat UI for any local AI server with an OpenAI-compatible API (Ollama, LM Studio, llama.cpp, vLLM, ...).
Runs with plain Python 3.8+ or in Docker.

**Chatting**
- Streaming replies with markdown, tables, highlighted code and math (KaTeX)
- Shows the model's thinking for reasoning models
- Edit, retry and copy messages. Edits and retries keep the old versions: use ‹ › to switch between them
- Compare mode: send each message to two models and see the replies side by side
- Attach images (for vision models) and text files, by button, paste or drag and drop
- Voice input and reading replies aloud (uses the browser's speech features)

**Chats and settings**
- Saved chats with search (titles and contents), rename, pin, delete, and export to Markdown or JSON; import JSON
- System prompt, temperature, top P and max tokens, saved as named presets
- Speed (tokens per second) for each reply and a context meter that warns when the chat is close to the model's limit

**Knowledge and tools**
- Docs: add PDFs, Word files or text files and chat with them. Uses embeddings when you set an embedding model
  (for example `ollama pull nomic-embed-text`), otherwise keyword search
- Tools: current time, web search (DuckDuckGo, or your own SearXNG), fetching web pages, and shell commands
- MCP servers, configured like Claude Desktop. The model asks before using any MCP tool or running a command

**Ollama**
- Download, delete and unload models from the Models button

**Look**
- PSP XMB-style theme with animated waves and a background color that changes each month, like the PSP
- "Portable Display", an original font in the style of the PS Vita logo (`fonts/`; rebuild with `python fonts/build_font.py`)

## Run with Python

```
pip install -r requirements.txt   # optional: needed for PDFs, and avoids certificate errors on Windows
python server.py
```

Then open http://localhost:8000. Chats, documents and settings are saved in `data/`.

## Run with Docker

```
docker compose up -d
```

Then open http://localhost:8000. Data is kept in a Docker volume, so it survives restarts and rebuilds.
The image includes Node and uv, so MCP servers started with `npx` or `uvx` work.

The container reaches the AI on your computer through `host.docker.internal`. On Linux, the AI server must
listen on all interfaces rather than only localhost (for Ollama, set `OLLAMA_HOST=0.0.0.0`).

## Using it from your phone or another device

Turn on LAN mode and set a password. LAN mode accepts any device with a private network address
(192.168.x.x, 10.x.x.x, 172.16–31.x.x, and Tailscale's 100.x addresses), whatever this computer's IP is,
and refuses everything else:

- **Docker:** copy `.env.example` to `.env`, set `BIND_IP=0.0.0.0`, `LAN=1` and `AUTH_PASSWORD`, then run
  `docker compose up -d`. `HOST_PORT` changes the port. `.env` is ignored by git, so the password stays out of the repo.
- **Python:** `LAN=1 AUTH_PASSWORD=your-password python server.py`. It prints the addresses to use from other devices.

Then open `http://<this computer's IP>:8000` on the other device (find the IP with `ipconfig` on Windows or
`ip addr` on Linux). Your firewall may ask to allow it. Without a password, LAN mode still works, but the command
tool is turned off, since anyone on the network could otherwise use it.
Voice input needs https, so the mic button is hidden when you connect by IP address.

## Settings

Set these as environment variables, or under `environment:` in `docker-compose.yml`.

| Variable         | Default                                                    | What it does |
|------------------|------------------------------------------------------------|--------------|
| `AI_BASE_URL`    | `http://localhost:11434/v1` (Docker: `host.docker.internal`) | Where the AI server is |
| `AI_API_KEY`     | none                                                       | Sent as a Bearer token |
| `OLLAMA_URL`     | `AI_BASE_URL` without `/v1`                                | Ollama API for the model manager |
| `ALLOW_COMMANDS` | `0` (Docker: `1`)                                          | Lets the model run shell commands (with approval) and lets you edit MCP servers in the UI |
| `AUTH_PASSWORD`  | none                                                       | Requires a login. Set this before exposing it to your network |
| `LAN`            | `0`                                                        | Accept any device on the local network (listens on all addresses) |
| `SEARXNG_URL`    | none                                                       | Use a SearXNG server for web search instead of DuckDuckGo |
| `PORT`           | `8000`                                                     | Port for the UI |
| `DATA_DIR`       | `./data` (Docker: `/data`)                                 | Where chats, documents, presets and `mcp.json` live |
| `HOST`           | `127.0.0.1` (Docker: `0.0.0.0`)                            | Interface the server listens on |
| `ALLOWED_HOSTS`  | none                                                       | Extra host names allowed without a password, comma separated |

AI server addresses:

| Server     | AI_BASE_URL                  |
|------------|------------------------------|
| Ollama     | http://localhost:11434/v1    |
| LM Studio  | http://localhost:1234/v1     |
| llama.cpp  | http://localhost:8080/v1     |

In Docker, replace `localhost` with `host.docker.internal`.

## Tools and MCP

Tick "Let the model use tools" in Settings. The model needs tool-calling support (for example Qwen 3,
Llama 3.1+ or Mistral in Ollama; llama.cpp needs the `--jinja` flag).

Commands run in `DATA_DIR/workspace`. They're off by default when running with Python because they'd run
directly on your computer. In Docker they're on, since they run inside the container.

Add MCP servers in Settings → MCP servers, using the same JSON format as Claude Desktop:

```json
{"mcpServers": {
  "files": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/data/workspace"]},
  "remote": {"url": "https://example.com/mcp", "headers": {"Authorization": "Bearer ..."}}
}}
```

## Security

Without `AUTH_PASSWORD` the UI only accepts connections from this computer and has no login. With a password,
anyone who knows it can use your AI, read your chats and documents, and ask to run commands.

## Third-party code

`static/vendor/` contains [highlight.js](https://highlightjs.org) (BSD-3-Clause) and [KaTeX](https://katex.org) (MIT).
