// Presets, the Ollama model manager, the document library and MCP server settings.
import { $, el, button, api, apiJson, notice, modal } from "./ui.js";
import { settings, saveSettings, state, emit, saveChat } from "./state.js";

export function initPanels() {
  initPresets();
  $("docsBtn").onclick = openDocs;
  $("mcpBtn").onclick = openMcp;
  $("modelsBtn").onclick = openModels;
  // The model manager only works with Ollama, so only show it when Ollama answers.
  apiJson("/api/ollama/tags").then(() => $("modelsBtn").hidden = false).catch(() => {});
  if (state.config.auth) {
    $("logout").hidden = false;
    $("logout").onclick = async () => {
      await api("/api/logout", { method: "POST" });
      location.href = "/login.html";
    };
  }
  loadDocs();
}

// ---------- presets ----------

const PRESET_KEYS = ["system", "temperature", "top_p", "max_tokens", "tools"];
let presets = [];

async function initPresets() {
  presets = (await apiJson("/api/kv/presets").catch(() => null)) || [];
  renderPresets("");
  $("preset").onchange = () => {
    const p = presets.find(p => p.name === $("preset").value);
    if (!p) return;
    for (const key of PRESET_KEYS) settings[key] = p[key] ?? "";
    saveSettings();
    if (p.model) localStorage.model = p.model;
    emit("settings-changed");
    emit("models-changed");
  };
  $("savePreset").onclick = async () => {
    const name = prompt("Save the current model and settings as a preset named:", $("preset").value)?.trim();
    if (!name) return;
    const p = { name, model: $("model").value, ...Object.fromEntries(PRESET_KEYS.map(k => [k, settings[k] ?? ""])) };
    presets = [...presets.filter(x => x.name !== name), p].sort((a, b) => a.name.localeCompare(b.name));
    await savePresets();
    renderPresets(name);
  };
  $("deletePreset").onclick = async () => {
    const name = $("preset").value;
    if (!name) return notice("Pick a preset to delete first.");
    if (!confirm(`Delete preset "${name}"?`)) return;
    presets = presets.filter(p => p.name !== name);
    await savePresets();
    renderPresets("");
  };
}

const savePresets = () => apiJson("/api/kv/presets", { method: "PUT", body: JSON.stringify(presets) })
  .catch(e => notice(`Couldn't save presets: ${e.message}`));

function renderPresets(selected) {
  const sel = $("preset");
  sel.innerHTML = "";
  sel.append(new Option(presets.length ? "Preset…" : "No presets", ""));
  for (const p of presets) sel.append(new Option(p.name, p.name));
  sel.value = selected;
}

// ---------- Ollama model manager ----------

const gb = bytes => `${(bytes / 1e9).toFixed(1)} GB`;

async function openModels() {
  const { body, close } = modal("Models");
  const name = el("input");
  name.placeholder = "Model to download, e.g. qwen3:8b";
  const status = el("div", "hint");
  const bar = el("div", "progress");
  const fill = el("div");
  bar.append(fill);
  bar.hidden = true;
  const list = el("div", "model-list");
  const pull = button("Download", () => download());
  const row = el("div", "row");
  row.append(name, pull);
  body.append(row, bar, status, list);
  const intro = el("p", "hint");
  intro.innerHTML = 'Model names are listed at <a href="https://ollama.com/library" target="_blank" rel="noopener">ollama.com/library</a>.';
  body.prepend(intro);
  name.onkeydown = e => { if (e.key === "Enter") download(); };
  name.focus();

  async function refresh() {
    const [tags, ps] = await Promise.all([
      apiJson("/api/ollama/tags"),
      apiJson("/api/ollama/ps").catch(() => ({ models: [] })),
    ]);
    const loaded = new Set((ps.models || []).map(m => m.name));
    list.innerHTML = "";
    if (!tags.models?.length) list.append(el("p", "hint", "No models downloaded yet."));
    for (const m of tags.models || []) {
      const item = el("div", "model-item");
      const info = el("div");
      info.append(el("div", "", m.name),
                  el("div", "hint", [gb(m.size), m.details?.parameter_size, m.details?.quantization_level].filter(Boolean).join(" · ")));
      item.append(info);
      if (loaded.has(m.name)) {
        item.append(el("span", "tag", "in memory"), button("Unload", async () => {
          await apiJson("/api/ollama/unload", { method: "POST", body: JSON.stringify({ model: m.name }) }).catch(e => notice(e.message));
          refresh();
        }, "Free the memory this model is using"));
      }
      item.append(button("Delete", async () => {
        if (!confirm(`Delete ${m.name} (${gb(m.size)})?`)) return;
        await apiJson("/api/ollama/delete", { method: "POST", body: JSON.stringify({ model: m.name }) }).catch(e => notice(e.message));
        refresh();
        emit("models-changed");
      }));
      list.append(item);
    }
  }

  async function download() {
    const model = name.value.trim();
    if (!model) return;
    pull.disabled = true;
    bar.hidden = false;
    fill.style.width = "0";
    status.textContent = `Starting download of ${model}…`;
    let error = "", last = "";
    try {
      const res = await api("/api/ollama/pull", { method: "POST", body: JSON.stringify({ model }) });
      const reader = res.body.getReader(), decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const line of lines.filter(Boolean)) {
          const p = JSON.parse(line);
          if (p.error) error = p.error;
          last = p.status || last;
          const pct = p.total ? Math.round((p.completed || 0) / p.total * 100) : null;
          if (pct != null) fill.style.width = `${pct}%`;
          status.textContent = `${p.status || ""}${pct != null ? ` ${pct}% of ${gb(p.total)}` : ""}`;
        }
      }
    } catch (e) {
      error = e.message;
    }
    pull.disabled = false;
    bar.hidden = true;
    status.textContent = error ? `Download failed: ${error}` : last === "success" ? `Downloaded ${model}.` : status.textContent;
    refresh();
    emit("models-changed");
  }

  refresh().catch(e => { close(); notice(`Couldn't load models: ${e.message}`); });
}

// ---------- documents ----------

let docsLoaded = false;

export async function loadDocs() {
  state.docs = (await apiJson("/api/docs").catch(() => ({}))).docs || [];
  docsLoaded = true;
  renderDocChips();
}

// Chips above the message box for the documents the current chat uses.
export function renderDocChips() {
  const box = $("docChips");
  box.innerHTML = "";
  const chat = state.chat;
  chat.docs ||= [];
  if (docsLoaded) chat.docs = chat.docs.filter(id => state.docs.some(d => d.id === id));
  for (const id of chat.docs) {
    const doc = state.docs.find(d => d.id === id);
    if (!doc) continue;
    const chip = el("span", "chip");
    chip.append(el("span", "tag", "doc"), el("span", "", doc.name), button("×", () => setDocActive(id, false), "Stop using in this chat"));
    box.append(chip);
  }
}

function setDocActive(id, on) {
  const chat = state.chat;
  chat.docs = on ? [...new Set([...chat.docs, id])] : chat.docs.filter(d => d !== id);
  renderDocChips();
  if (Object.keys(chat.nodes).length) saveChat();
}

function openDocs() {
  const { body } = modal("Documents");
  body.append(el("p", "hint", "Add PDFs, Word documents or text files, then tick the ones this chat should use. " +
                              "With each message, the most relevant passages are sent to the model."));
  const embed = el("input");
  embed.value = settings.embed_model || "";
  embed.placeholder = "e.g. nomic-embed-text (blank = keyword search)";
  embed.oninput = () => { settings.embed_model = embed.value.trim(); saveSettings(); };
  const embedLabel = el("label", "field", "Embedding model (used for new documents)");
  embedLabel.append(embed);
  const file = el("input");
  file.type = "file";
  file.multiple = true;
  file.hidden = true;
  const status = el("div", "hint");
  const list = el("div", "model-list");
  body.append(embedLabel, button("Add documents", () => file.click()), file, status, list);

  const render = () => {
    list.innerHTML = "";
    if (!state.docs.length) list.append(el("p", "hint", "No documents yet."));
    for (const d of state.docs) {
      const item = el("label", "model-item");
      const check = el("input");
      check.type = "checkbox";
      check.checked = state.chat.docs.includes(d.id);
      check.onchange = () => setDocActive(d.id, check.checked);
      const info = el("div");
      info.append(el("div", "", d.name),
                  el("div", "hint", `${d.chunks} passages · ${d.embed_model ? `embeddings: ${d.embed_model}` : "keyword search"}`));
      item.append(check, info, button("Delete", async e => {
        e.preventDefault();
        if (!confirm(`Delete ${d.name}?`)) return;
        await api(`/api/docs/${d.id}`, { method: "DELETE" });
        await loadDocs();
        render();
      }));
      list.append(item);
    }
  };

  file.onchange = async () => {
    for (const f of file.files) {
      status.textContent = `Adding ${f.name}…${settings.embed_model ? " (creating embeddings can take a while)" : ""}`;
      try {
        const doc = await apiJson(`/api/docs?embed_model=${encodeURIComponent(settings.embed_model || "")}`, {
          method: "POST", body: f, headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(f.name) },
        });
        if (doc.warning) notice(doc.warning);
        await loadDocs();
        setDocActive(doc.id, true);
      } catch (e) {
        notice(`Couldn't add ${f.name}: ${e.message}`);
      }
    }
    status.textContent = "";
    file.value = "";
    render();
  };
  render();
}

// ---------- MCP servers ----------

async function openMcp() {
  let timer;
  const { body } = modal("MCP servers", () => { clearInterval(timer); emit("tools-changed"); });
  const intro = el("p", "hint");
  intro.innerHTML = 'MCP servers give the model extra tools. Use the same format as Claude Desktop, for example:<br>' +
    '<code>{"mcpServers": {"files": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/data/workspace"]}}}</code><br>' +
    'The model asks before using any MCP tool. Find servers at <a href="https://github.com/modelcontextprotocol/servers" target="_blank" rel="noopener">github.com/modelcontextprotocol/servers</a>.';
  const config = el("textarea", "mono");
  config.rows = 10;
  const statusList = el("div", "model-list");
  const save = button("Save and restart servers", async () => {
    try {
      await apiJson("/api/mcp", { method: "PUT", body: JSON.stringify({ config: config.value }) });
      notice("Saved. Servers are starting.");
      refresh();
    } catch (e) {
      notice(`Couldn't save: ${e.message}`);
    }
  });
  body.append(intro, config, save, el("h3", "", "Status"), statusList);

  async function refresh(first) {
    const j = await apiJson("/api/mcp").catch(() => null);
    if (!j) return;
    if (first) {
      config.value = j.config;
      config.readOnly = save.hidden = !j.editable;
      if (!j.editable) body.insertBefore(el("p", "hint", "Editing is turned off because this server doesn't allow commands (ALLOW_COMMANDS=1). You can still edit mcp.json in the data folder."), config);
    }
    statusList.innerHTML = "";
    if (!j.servers.length) statusList.append(el("p", "hint", "No servers configured."));
    for (const s of j.servers) {
      const item = el("div", "model-item");
      const info = el("div");
      info.append(el("div", "", `${s.name}: ${s.status}`),
                  el("div", s.error ? "error" : "hint", s.error || s.tools.join(", ") || "no tools"));
      item.append(info);
      statusList.append(item);
    }
  }
  refresh(true);
  timer = setInterval(refresh, 2000);
}
