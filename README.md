# Local AI harness

Simple chat UI for any local AI server with an OpenAI-compatible API
(Ollama, LM Studio, llama.cpp, vLLM, ...). No dependencies beyond Python 3.8+, or run it in Docker.

- Streaming replies with markdown, tables and code blocks
- Saved chat history with a sidebar to switch between chats
- Edit, retry and copy messages
- System prompt, temperature, top P and max tokens
- Shows the model's thinking for reasoning models
- Attach images (for vision models) and text files, by button, paste or drag and drop
- PSP XMB-style look: animated waves and a background color that changes each month, like the PSP
- "Portable Display", an original font in the style of the PS Vita logo (`fonts/`; rebuild with `python fonts/build_font.py`)
- Tools: current time, fetching web pages, and running shell commands (each command needs your approval)

## Run with Python

```
python server.py
```

Then open http://localhost:8000. Chats are saved in `data/`.

## Run with Docker

```
docker compose up -d
```

Then open http://localhost:8000. Chats are kept in a Docker volume, so they survive restarts and rebuilds.

The container reaches the AI on your computer through `host.docker.internal`. On Linux, the AI server must
listen on all interfaces rather than only localhost (for Ollama, set `OLLAMA_HOST=0.0.0.0`).

## Settings

Set these as environment variables, or under `environment:` in `docker-compose.yml`.

| Variable         | Default                                                    | What it does |
|------------------|------------------------------------------------------------|--------------|
| `AI_BASE_URL`    | `http://localhost:11434/v1` (Docker: `host.docker.internal`) | Where the AI server is |
| `AI_API_KEY`     | none                                                       | Sent as a Bearer token |
| `ALLOW_COMMANDS` | `0` (Docker: `1`)                                          | Lets the model run shell commands, with approval |
| `PORT`           | `8000`                                                     | Port for the UI |
| `DATA_DIR`       | `./data` (Docker: `/data`)                                 | Where chats and the command workspace live |
| `HOST`           | `127.0.0.1` (Docker: `0.0.0.0`)                            | Interface the server listens on |
| `ALLOWED_HOSTS`  | none                                                       | Extra host names allowed to open the UI, comma separated |

AI server addresses:

| Server     | AI_BASE_URL                  |
|------------|------------------------------|
| Ollama     | http://localhost:11434/v1    |
| LM Studio  | http://localhost:1234/v1     |
| llama.cpp  | http://localhost:8080/v1     |

In Docker, replace `localhost` with `host.docker.internal`.

```
# Windows PowerShell
$env:AI_BASE_URL="http://localhost:1234/v1"; python server.py
# macOS/Linux
AI_BASE_URL=http://localhost:1234/v1 python server.py
```

## Tools

Tick "Let the model use tools" in Settings. The model needs tool-calling support (for example Qwen 3,
Llama 3.1+ or Mistral in Ollama; llama.cpp needs the `--jinja` flag).

Commands run in `DATA_DIR/workspace`. They're off by default when running with Python because they'd run
directly on your computer. In Docker they're on, since they run inside the container.

## Security

The UI only accepts connections from this computer and has no login. To use it from another device,
change `HOST` (or the Docker port mapping) and add that address to `ALLOWED_HOSTS`. Anyone who can reach
it can then use your AI, read your chats and ask to run commands.
