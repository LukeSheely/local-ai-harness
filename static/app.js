import { renderMarkdown, escapeHtml } from "./markdown.js";
import { THEMES, applyTheme } from "./waves.js";
import { $, el, button, api, apiJson, notice, copy } from "./ui.js";
import * as tree from "./tree.js";
import { settings, saveSettings, state, busy, emit, saveChat } from "./state.js";
import { initSidebar } from "./sidebar.js";
import { initPanels, renderDocChips } from "./panels.js";
import { initVoice, speak } from "./voice.js";

const log = $("log"), input = $("input"), model = $("model"), compareModel = $("compareModel");
const MAX_TOOL_STEPS = 15;
let pending = [];  // attachments for the next message: {kind: "image", name, url} or {kind: "file", name, text}

// ---------- settings ----------

const FIELDS = ["system", "temperature", "top_p", "max_tokens", "context_size"];
const CHECKS = ["tools", "auto_speak"];
function syncSettingsFields() {
  for (const key of FIELDS) $(key).value = settings[key] ?? "";
  for (const key of CHECKS) $(key).checked = !!settings[key];
  $("theme").value = settings.theme || "";
  applyTheme(settings.theme);
  model.value = localStorage.model || "";
  updateMeter();
}
for (const key of FIELDS) $(key).oninput = () => { settings[key] = $(key).value; saveSettings(); updateMeter(); };
for (const key of CHECKS) $(key).onchange = () => { settings[key] = $(key).checked; saveSettings(); };
$("theme").innerHTML = `<option value="">By month (like the PSP)</option>` +
  Object.keys(THEMES).map(m => `<option value="${m}">${m[0].toUpperCase() + m.slice(1)}</option>`).join("");
$("theme").onchange = () => { settings.theme = $("theme").value; saveSettings(); applyTheme(settings.theme); };
model.onchange = () => { localStorage.model = model.value; fetchModelInfo(); };
compareModel.value = localStorage.compareModel || "";
compareModel.hidden = !localStorage.compareModel;
compareModel.onchange = () => localStorage.compareModel = compareModel.value.trim();
$("toggleCompare").onclick = () => {
  compareModel.hidden = !compareModel.hidden;
  $("toggleCompare").classList.toggle("on", !compareModel.hidden);
  if (compareModel.hidden) localStorage.compareModel = compareModel.value = "";
  else compareModel.focus();
};
$("toggleCompare").classList.toggle("on", !compareModel.hidden);
const comparing = () => !compareModel.hidden && compareModel.value.trim();
addEventListener("settings-changed", syncSettingsFields);

$("toggleSettings").onclick = () => $("settings").hidden = !$("settings").hidden;
$("toggleSidebar").onclick = () => {
  const hidden = document.body.classList.toggle("no-sidebar");
  hidden ? localStorage.noSidebar = "1" : localStorage.removeItem("noSidebar");
};
const narrow = () => innerWidth < 760;
if (localStorage.noSidebar || narrow()) document.body.classList.add("no-sidebar");

// PSP-style clock in the corner, e.g. "12/10 1:05 PM".
const tick = () => {
  const d = new Date();
  $("clock").textContent = `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
};
tick();
setInterval(tick, 10_000);

// ---------- helpers ----------

function scrollDown(force) {
  if (force || log.scrollHeight - log.scrollTop - log.clientHeight < 150) log.scrollTop = log.scrollHeight;
}

// Some models put their reasoning inside <think>...</think> at the start of the reply.
function splitThink(m) {
  let reasoning = m.reasoning || "", content = m.content || "";
  const t = content.match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
  if (t) {
    reasoning += t[1];
    content = content.slice(t[0].length);
  }
  return { reasoning: reasoning.trim(), content: content.trim() ? content.replace(/^\s+/, "") : "" };
}

const fmt = n => Math.round(n).toLocaleString();

// ---------- rendering ----------

function assistantHtml(m, thinkOpen) {
  const { reasoning, content } = splitThink(m);
  let h = "";
  if (reasoning) {
    h += `<details class="think"${thinkOpen ? " open" : ""}><summary>Thinking</summary>` +
         `<div class="plain">${escapeHtml(reasoning)}</div></details>`;
  }
  if (content) h += `<div class="body">${renderMarkdown(content)}</div>`;
  for (const c of m.tool_calls || []) {
    h += `<div class="tool-call"><span class="tag">tool</span>${escapeHtml(c.function.name)} ` +
         `<code>${escapeHtml(c.function.arguments || "")}</code></div>`;
  }
  if (m.error) h += `<div class="error">${escapeHtml(m.error)}</div>`;
  if (m.stopped) h += `<div class="role">(stopped)</div>`;
  return h;
}

function statsText(s) {
  if (!s) return "";
  const parts = [`${s.tps} tok/s`, `${fmt(s.completion)} tokens${s.estimated ? " (est.)" : ""}`];
  if (s.firstToken != null) parts.push(`${(s.firstToken / 1000).toFixed(1)}s to first token`);
  return parts.join(" · ");
}

// "‹ 2 / 3 ›" for messages that have other versions (from edits, retries or comparisons).
function versionNav(n) {
  const vs = tree.versions(state.chat, n);
  if (vs.length < 2) return null;
  const i = vs.findIndex(v => v.id === n.id || (n.group && v.group === n.group));
  const go = d => () => {
    if (busy()) return;
    tree.switchTo(state.chat, vs[i + d].id);
    renderChat();
    saveChat();
  };
  const nav = el("span", "versions");
  const prev = button("‹", go(-1), "Previous version");
  const next = button("›", go(1), "Next version");
  prev.disabled = i === 0;
  next.disabled = i === vs.length - 1;
  nav.append(prev, el("span", "", `${i + 1} / ${vs.length}`), next);
  return nav;
}

function footer(n, acts, showNav = true) {
  const foot = el("div", "msg-foot");
  const nav = showNav && versionNav(n);
  if (nav) foot.append(nav);
  const div = el("div", "actions");
  for (const [text, fn] of acts) {
    const b = el("button", "", text);
    b.onclick = () => fn(b);
    div.append(b);
  }
  foot.append(div);
  return foot;
}

function renderNode(n, { showNav = true } = {}) {
  const div = el("div", `msg ${n.role}`);
  if (n.role === "user") {
    div.append(el("div", "role", "you"));
    if (n.images?.length || n.files?.length) {
      const thumbs = el("div", "thumbs");
      for (const url of n.images || []) {
        const img = el("img");
        img.src = url;
        thumbs.append(img);
      }
      for (const f of n.files || []) thumbs.append(el("span", "chip", f.name));
      div.append(thumbs);
    }
    if (n.context?.length) {
      const d = el("details", "sources");
      d.append(el("summary", "", `${n.context.length} excerpts from your documents`));
      for (const c of n.context) d.append(el("div", "source-name", c.doc), el("div", "plain source", c.text));
      div.append(d);
    }
    div.append(el("div", "body", n.text));
    div.append(footer(n, [["Edit", () => startEdit(div, n)], ["Copy", b => copy(n.text, b)]], showNav));
  } else if (n.role === "assistant") {
    div.append(el("div", "role", n.model || "assistant"));
    const inner = el("div", "inner");
    inner.innerHTML = assistantHtml(n, false);
    div.append(inner, el("div", "stats", statsText(n.stats)));
    const acts = [];
    if (n.content) acts.push(["Copy", b => copy(n.content, b)], ["Read aloud", b => speak(n.content, b)]);
    acts.push(["Retry", () => retry(n)]);
    div.append(footer(n, acts, showNav));
  } else if (n.role === "tool") {
    const d = el("details");
    d.append(el("summary", "", `${n.name} result`), el("pre", "", n.content));
    div.append(d);
  }
  return div;
}

// Side-by-side replies from a comparison; the chosen one continues the chat.
function renderCompare(active) {
  const row = el("div", "compare");
  for (const m of tree.children(state.chat, active.parent).filter(c => c.group === active.group)) {
    const col = renderNode(m, { showNav: m.id === active.id });
    if (m.id === active.id) {
      col.classList.add("chosen");
    } else {
      col.append(button("Continue with this", () => {
        if (busy()) return;
        tree.switchTo(state.chat, m.id);
        renderChat();
        saveChat();
      }));
    }
    row.append(col);
  }
  return row;
}

function renderChat() {
  log.innerHTML = "";
  for (const n of tree.activePath(state.chat)) log.append(n.group ? renderCompare(n) : renderNode(n));
  renderDocChips();
  updateMeter();
  scrollDown(true);
}

log.addEventListener("click", e => {
  const b = e.target.closest(".copy-code");
  if (b) copy(b.parentElement.querySelector("code").textContent, b);
});

// ---------- speed and context meter ----------

function estimateTokens(nodes) {
  let chars = (settings.system || "").length;
  for (const n of nodes) {
    chars += (n.text || "").length + (n.content || "").length;
    for (const f of n.files || []) chars += f.text.length;
    for (const c of n.context || []) chars += c.text.length;
    chars += (n.images?.length || 0) * 3000;  // images cost very different amounts per model; rough guess
  }
  return chars / 4;
}

function updateMeter() {
  const nodes = tree.activePath(state.chat);
  const last = [...nodes].reverse().find(n => n.stats);
  const size = Number(settings.context_size) || state.ctx.context || state.ctx.max || 0;
  const exact = last?.stats.prompt != null && last === nodes.at(-1);
  const used = exact ? last.stats.prompt + last.stats.completion : estimateTokens(nodes);
  const meter = $("meter");
  meter.hidden = !nodes.length;
  $("meterText").textContent = (last ? `${last.stats.tps} tok/s · ` : "") +
    `Context ${exact ? "" : "~"}${fmt(used)}${size ? ` / ${fmt(size)}` : ""} tokens`;
  const ratio = size ? Math.min(used / size, 1) : 0;
  $("meterFill").style.width = `${ratio * 100}%`;
  meter.classList.toggle("warn", ratio > 0.8);
  meter.title = size ? "" : "Context size unknown. Set it in Settings to see how full it is.";
  $("meterWarn").hidden = ratio <= 0.8;
}

async function fetchModelInfo() {
  state.ctx = model.value ? await apiJson(`/api/model-info?model=${encodeURIComponent(model.value)}`).catch(() => ({})) : {};
  $("context_size").placeholder = state.ctx.context || state.ctx.max ? `${state.ctx.context || state.ctx.max} (from AI server)` : "unknown";
  updateMeter();
}

// ---------- talking to the model ----------

function userContent(m) {
  let text = m.text;
  if (m.context?.length) {
    const excerpts = m.context.map((c, i) => `[${i + 1}] ${c.doc}:\n${c.text}`).join("\n\n");
    text = "Here are excerpts from the user's documents. Use them if they're relevant, and mention which document " +
           `you used.\n\n${excerpts}\n\nUser's message:\n${text}`;
  }
  for (const f of m.files || []) text += `\n\nFile: ${f.name}\n\`\`\`\n${f.text}\n\`\`\``;
  if (!m.images?.length) return text;
  return [{ type: "text", text }, ...m.images.map(url => ({ type: "image_url", image_url: { url } }))];
}

function buildRequest(nodes, modelName, useTools) {
  const messages = [];
  const sys = (settings.system || "").trim();
  if (sys) messages.push({ role: "system", content: sys });
  for (const n of nodes) {
    if (n.role === "user") {
      messages.push({ role: "user", content: userContent(n) });
    } else if (n.role === "assistant" && (n.content || n.tool_calls?.length)) {
      const a = { role: "assistant", content: n.content || "" };
      if (n.tool_calls?.length) a.tool_calls = n.tool_calls;
      messages.push(a);
    } else if (n.role === "tool") {
      messages.push({ role: "tool", tool_call_id: n.tool_call_id, content: n.content });
    }
  }
  const body = { model: modelName, stream: true, stream_options: { include_usage: true }, messages };
  for (const key of ["temperature", "top_p", "max_tokens"]) {
    if (settings[key] !== undefined && settings[key] !== "") body[key] = Number(settings[key]);
  }
  if (useTools && settings.tools && state.toolDefs.length) body.tools = state.toolDefs;
  return body;
}

function errorText(status, text) {
  try {
    const j = JSON.parse(text);
    text = j.error?.message || j.error || j.message || text;
  } catch {}
  return `Error ${status}: ${text}`;
}

// Streams one assistant reply to `parentId` into `container`. Returns the finished message.
async function streamReply(parentId, modelName, container, { useTools = true, group } = {}) {
  const request = buildRequest(tree.pathTo(state.chat, parentId), modelName, useTools);
  const m = tree.addNode(state.chat, { role: "assistant", content: "", reasoning: "", model: modelName, ...(group && { group }) }, parentId);
  const div = renderNode(m, { showNav: false });
  const inner = div.querySelector(".inner");
  container.append(div);
  scrollDown(true);

  const calls = [];
  const start = performance.now();
  let firstToken = 0, usage = null, timings = null, queued = false;
  const update = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const open = inner.querySelector("details.think")?.open;
      inner.innerHTML = assistantHtml(m, open ?? !m.content);
      scrollDown();
    });
  };

  try {
    const res = await api("/api/chat", { method: "POST", body: JSON.stringify(request), signal: state.controller.signal });
    if (!res.ok) throw new Error(errorText(res.status, await res.text()));

    // Server-sent events: lines of "data: {json}", ending with "data: [DONE]".
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        const chunk = JSON.parse(data);
        if (chunk.error) throw new Error(chunk.error.message || JSON.stringify(chunk.error));
        if (chunk.usage) usage = chunk.usage;
        if (chunk.timings) timings = chunk.timings;  // llama.cpp reports its own speed
        const delta = chunk.choices?.[0]?.delta || {};
        const reasoning = delta.reasoning_content || delta.reasoning;
        if (reasoning || delta.content || delta.tool_calls) firstToken ||= performance.now();
        if (reasoning) m.reasoning += reasoning;
        if (delta.content) m.content += delta.content;
        for (const tc of delta.tool_calls || []) {
          const call = calls[tc.index ?? calls.length] ||= { id: "", type: "function", function: { name: "", arguments: "" } };
          if (tc.id) call.id = tc.id;
          if (tc.function?.name) call.function.name += tc.function.name;
          const args = tc.function?.arguments;
          if (args) call.function.arguments += typeof args === "string" ? args : JSON.stringify(args);
        }
        if (calls.length) m.tool_calls = calls.filter(Boolean);
        update();
      }
    }
  } catch (e) {
    if (e.name === "AbortError") m.stopped = true;
    else m.error = e.message;
  }

  if (firstToken) {
    const toolChars = calls.reduce((n, c) => n + (c?.function.arguments.length || 0), 0);
    const completion = usage?.completion_tokens ?? Math.round((m.content.length + m.reasoning.length + toolChars) / 4);
    const seconds = (performance.now() - firstToken) / 1000;
    const tps = timings?.predicted_per_second ?? (seconds > 0 ? completion / seconds : 0);
    m.stats = { tps: Math.round(tps * 10) / 10, completion, prompt: usage?.prompt_tokens ?? null,
                estimated: !usage, firstToken: Math.round(firstToken - start) };
  }
  const { reasoning, content } = splitThink(m);
  m.content = content;
  if (reasoning) m.reasoning = reasoning;
  else delete m.reasoning;
  if (m.stopped || m.error || !calls.length) delete m.tool_calls;  // half-streamed tool calls can't be run
  else m.tool_calls.forEach((c, i) => c.id ||= `call_${Date.now()}_${i}`);
  inner.innerHTML = assistantHtml(m, false);
  div.querySelector(".stats").textContent = statsText(m.stats);
  return m;
}

const needsApproval = name => name === "run_command" || name.startsWith("mcp__");

function askApproval(name, args) {
  const allowed = JSON.parse(localStorage.approvedTools || "[]");
  if (allowed.includes(name)) return Promise.resolve(true);
  return new Promise(resolve => {
    const box = el("div", "msg approval");
    const isCommand = name === "run_command";
    box.append(el("div", "", isCommand ? "The model wants to run this command:" : `The model wants to use ${name}:`),
               el("pre", "", isCommand ? String(args.command) : JSON.stringify(args, null, 2)));
    const always = el("input");
    always.type = "checkbox";
    const label = el("label", "always");
    label.append(always, ` Always allow ${isCommand ? "commands" : name}`);
    const signal = state.controller.signal;
    const done = ok => {
      if (ok && always.checked) localStorage.approvedTools = JSON.stringify([...allowed, name]);
      box.remove();
      signal.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => done(false);
    box.append(button("Run", () => done(true)), " ", button("Deny", () => done(false)), label);
    signal.addEventListener("abort", onAbort);
    log.append(box);
    scrollDown(true);
  });
}

async function runToolCall(call) {
  const name = call.function.name;
  let args;
  try {
    args = JSON.parse(call.function.arguments || "{}");
  } catch {
    return "Error: the arguments were not valid JSON.";
  }
  if (needsApproval(name) && !(await askApproval(name, args))) {
    return state.controller.signal.aborted ? "Cancelled by the user." : "The user declined this action.";
  }
  try {
    const res = await api("/api/tool", {
      method: "POST", signal: state.controller.signal, body: JSON.stringify({ name, arguments: args }),
    });
    return (await res.json()).result ?? `Error: HTTP ${res.status}`;
  } catch (e) {
    return e.name === "AbortError" ? "Cancelled by the user." : `Error: ${e.message}`;
  }
}

function setBusy(on) {
  document.body.classList.toggle("busy", on);
  $("send").disabled = on;
  $("stop").disabled = !on;
}

// Generates the reply to the message at the end of the branch, running tools until the model is done.
async function runTurn() {
  if (!model.value) return notice("Pick a model first.");
  state.controller = new AbortController();
  setBusy(true);
  try {
    if (comparing()) {
      const row = el("div", "compare");
      log.append(row);
      const user = state.chat.leaf, group = tree.newId();
      const replies = await Promise.all([model.value, compareModel.value.trim()].map(name =>
        streamReply(user, name, row, { useTools: false, group })));
      tree.setLeaf(state.chat, replies[0].id);
      await saveChat();
    } else {
      for (let step = 0; step < MAX_TOOL_STEPS; step++) {
        const m = await streamReply(state.chat.leaf, model.value, log);
        await saveChat();
        if (!m.tool_calls) break;
        // Every tool call needs a result message, even if cancelled, or the next request is invalid.
        for (const call of m.tool_calls) {
          const content = state.controller.signal.aborted ? "Cancelled by the user." : await runToolCall(call);
          const t = tree.addNode(state.chat, { role: "tool", tool_call_id: call.id, name: call.function.name, content });
          log.append(renderNode(t));
          scrollDown();
        }
        await saveChat();
        if (state.controller.signal.aborted) break;
      }
    }
  } finally {
    state.controller = null;
    setBusy(false);
    renderChat();
    input.focus();
    fetchModelInfo();
    const last = state.chat.nodes[state.chat.leaf];
    if (settings.auto_speak && last?.role === "assistant" && last.content) speak(last.content);
  }
}

async function retrieve(query) {
  if (!state.chat.docs?.length) return undefined;
  try {
    const { results } = await apiJson("/api/docs/search", {
      method: "POST", body: JSON.stringify({ query, ids: state.chat.docs }),
    });
    return results.map(r => ({ doc: r.doc, text: r.text }));
  } catch (e) {
    notice(`Document search failed: ${e.message}`);
    return undefined;
  }
}

async function send() {
  const text = input.value.trim();
  if ((!text && !pending.length) || busy()) return;
  if (!model.value) return notice("Pick a model first.");
  const m = { role: "user", text };
  const images = pending.filter(a => a.kind === "image").map(a => a.url);
  const files = pending.filter(a => a.kind === "file").map(({ name, text }) => ({ name, text }));
  if (images.length) m.images = images;
  if (files.length) m.files = files;
  if (!state.chat.title) state.chat.title = (text || files[0]?.name || "Image").slice(0, 60);
  input.value = "";
  pending = [];
  renderAttachments();
  const context = await retrieve(text);
  if (context?.length) m.context = context;
  tree.addNode(state.chat, m);
  log.append(renderNode(m));
  scrollDown(true);
  await runTurn();
}

function retry(n) {
  if (busy()) return;
  let u = state.chat.nodes[n.parent];
  while (u && u.role !== "user") u = state.chat.nodes[u.parent];
  if (!u) return;
  tree.setLeaf(state.chat, u.id);
  renderChat();
  runTurn();
}

function startEdit(div, n) {
  if (busy()) return;
  const box = el("div", "edit-box");
  const ta = el("textarea");
  ta.value = n.text;
  const btns = el("div", "buttons");
  btns.append(
    button("Save & send", async () => {
      const text = ta.value.trim();
      if (!text && !n.images && !n.files) return;
      // The edited message becomes a new version next to the original; the original branch is kept.
      tree.setLeaf(state.chat, n.parent);
      const m = { role: "user", text, ...(n.images && { images: n.images }), ...(n.files && { files: n.files }) };
      const context = await retrieve(text);
      if (context?.length) m.context = context;
      tree.addNode(state.chat, m);
      renderChat();
      runTurn();
    }),
    button("Cancel", renderChat),
  );
  box.append(ta, btns);
  div.querySelector(".body").replaceWith(box);
  div.querySelector(".msg-foot").remove();
  ta.focus();
}

// ---------- attachments ----------

function loadImage(file) {
  // Downscale large images so requests and saved chats stay a reasonable size.
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 1568 / Math.max(img.width, img.height));
      const c = el("canvas");
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", 0.9));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Couldn't read image ${file.name}`)); };
    img.src = url;
  });
}

async function addFiles(files) {
  for (const f of files) {
    try {
      if (f.type.startsWith("image/")) {
        pending.push({ kind: "image", name: f.name, url: await loadImage(f) });
      } else if (f.size > 2_000_000) {
        notice(`${f.name} is too large to attach (2 MB). Add it to Docs instead.`);
      } else {
        const text = await f.text();
        if (text.includes("\0")) notice(`${f.name} isn't a text file. For PDFs and Word files, use Docs.`);
        else pending.push({ kind: "file", name: f.name, text });
      }
    } catch (e) {
      notice(e.message);
    }
  }
  renderAttachments();
}

function renderAttachments() {
  const box = $("attachments");
  box.innerHTML = "";
  pending.forEach((a, i) => {
    const chip = el("span", "chip");
    if (a.kind === "image") {
      const img = el("img");
      img.src = a.url;
      chip.append(img);
    }
    chip.append(el("span", "", a.name));
    chip.append(button("×", () => { pending.splice(i, 1); renderAttachments(); }, "Remove"));
    box.append(chip);
  });
}

$("attach").onclick = () => $("fileInput").click();
$("fileInput").onchange = e => { addFiles([...e.target.files]); e.target.value = ""; };
input.addEventListener("paste", e => {
  const files = [...e.clipboardData.files];
  if (files.length) { e.preventDefault(); addFiles(files); }
});
document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", e => {
  e.preventDefault();
  if (!e.target.closest(".modal")) addFiles([...e.dataTransfer.files]);
});

$("send").onclick = send;
$("stop").onclick = () => state.controller?.abort();
input.onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
};

// ---------- startup ----------

addEventListener("open-chat", async e => {
  if (busy()) return;
  if (e.detail) {
    const res = await api(`/api/chats/${e.detail}`);
    if (!res.ok) return notice("Couldn't open that chat.");
    state.chat = tree.upgrade(await res.json());
  } else {
    state.chat = tree.newChat();
  }
  renderChat();
  emit("chats-changed");
  if (narrow()) document.body.classList.add("no-sidebar");
  input.focus();
});

async function loadModels() {
  try {
    const j = await apiJson("/api/models");
    const ids = (j.data || []).map(m => m.id);
    $("models").innerHTML = ids.map(id => `<option value="${escapeHtml(id)}">`).join("");
    if (!model.value && ids.length) model.value = localStorage.model = ids[0];
  } catch (e) {
    notice(`Couldn't load models: ${e.message}`);
  }
  fetchModelInfo();
}

async function loadTools() {
  state.toolDefs = (await apiJson("/api/tools").catch(() => ({}))).tools || [];
  const names = state.toolDefs.map(t => t.function.name);
  $("toolNames").textContent = names.length ? `(${names.join(", ")})` : "";
}

addEventListener("models-changed", loadModels);
addEventListener("tools-changed", loadTools);
addEventListener("docs-changed", renderDocChips);

syncSettingsFields();
state.config = await apiJson("/api/config").catch(() => ({}));
initSidebar();
initPanels();
initVoice(input, $("mic"));
loadModels();
loadTools();
renderChat();
input.focus();
