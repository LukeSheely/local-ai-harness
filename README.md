# Local AI harness

Barebones chat UI for any local AI server with an OpenAI-compatible API
(Ollama, LM Studio, llama.cpp, vLLM, ...). Needs only Python 3.8+.

```
python server.py
```

Then open http://localhost:8000.

Defaults to Ollama (`http://localhost:11434/v1`). For something else, set `AI_BASE_URL`:

| Server     | AI_BASE_URL                  |
|------------|------------------------------|
| Ollama     | http://localhost:11434/v1    |
| LM Studio  | http://localhost:1234/v1     |
| llama.cpp  | http://localhost:8080/v1     |

```
# Windows PowerShell
$env:AI_BASE_URL="http://localhost:1234/v1"; python server.py
# macOS/Linux
AI_BASE_URL=http://localhost:1234/v1 python server.py
```

Optional: `AI_API_KEY` (sent as a Bearer token), `PORT` (default 8000).
