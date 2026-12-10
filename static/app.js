import { renderMarkdown, escapeHtml } from "./markdown.js";
import { THEMES, applyTheme } from "./waves.js";

const $ = id => document.getElementById(id);
const log = $("log"), input = $("input"), model = $("model");
const MAX_TOOL_STEPS = 15;

// The X-Harness header makes cross-site requests need a CORS preflight, which the server never grants.
const api = (path, opts = {}) =>
  fetch(path, { ...opts, headers: { "Content-Type": "application/json", "X-Harness": "1" } });

let chat = { id: null, title: "", messages: [] };
let pending = [];        // attachments for the next message: {kind: "image", name, url} or {kind: "file", name, text}
let controller = null;   // set while a reply is being generated
let toolDefs = [];

// ---------- settings ----------

const settings = JSON.parse(localStorage.settings || "{}");
const saveSettings = () => localStorage.settings = JSON.stringify(settings);
for (const key of ["system", "temperature", "top_p", "max_tokens"]) {
  $(key).value = settings[key] ?? "";
  $(key).oninput = () => { settings[key] = $(key).value; saveSettings(); };
}
$("tools").checked = !!settings.tools;
$("tools").onchange = () => { settings.tools = $("tools").checked; saveSettings(); };
$("theme").innerHTML = `<option value="">By month (like the PSP)</option>` +
  Object.keys(THEMES).map(m => `<option value="${m}">${m[0].toUpperCase() + m.slice(1)}</option>`).join("");
$("theme").value = settings.theme || "";
$("theme").onchange = () => { settings.theme = $("theme").value; saveSettings(); applyTheme(settings.theme); };
applyTheme(settings.theme);

// PSP-style clock in the corner, e.g. "12/10 1:05 PM".
const tick = () => {
  const d = new Date();
  $("clock").textContent = `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
};
tick();
setInterval(tick, 10_000);

model.value = localStorage.model || "";
model.onchange = () => localStorage.model = model.value;
if (localStorage.noSidebar) document.body.classList.add("no-sidebar");

$("toggleSettings").onclick = () => $("settings").hidden = !$("settings").hidden;
$("toggleSidebar").onclick = () => {
  const hidden = document.body.classList.toggle("no-sidebar");
  hidden ? localStorage.noSidebar = "1" : localStorage.removeItem("noSidebar");
};

// ---------- helpers ----------

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function button(text, onclick, title) {
  const b = el("button", "", text);
  b.onclick = onclick;
  if (title) b.title = title;
  return b;
}

let noticeTimer;
function notice(text) {
  $("notice").textContent = text;
  $("notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => $("notice").hidden = true, 8000);
}

async function copy(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {  // clipboard API needs https or localhost
    const ta = el("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  if (btn) {
    const old = btn.textContent;
    btn.textContent = "Copied";
    setTimeout(() => btn.textContent = old, 1000);
  }
}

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

function renderMessage(m, i) {
  const div = el("div", `msg ${m.role}`);
  if (m.role === "user") {
    div.append(el("div", "role", "you"));
    if (m.images?.length || m.files?.length) {
      const thumbs = el("div", "thumbs");
      for (const url of m.images || []) {
        const img = el("img");
        img.src = url;
        thumbs.append(img);
      }
      for (const f of m.files || []) thumbs.append(el("span", "chip", f.name));
      div.append(thumbs);
    }
    div.append(el("div", "body", m.text));
    div.append(actions([["Edit", () => startEdit(div, i)], ["Copy", b => copy(m.text, b)]]));
  } else if (m.role === "assistant") {
    div.append(el("div", "role", m.model || "assistant"));
    const inner = el("div", "inner");
    inner.innerHTML = assistantHtml(m, false);
    div.append(inner);
    const acts = [];
    if (m.content) acts.push(["Copy", b => copy(m.content, b)]);
    acts.push(["Retry", () => retry(i)]);
    div.append(actions(acts));
  } else if (m.role === "tool") {
    const d = el("details");
    d.append(el("summary", "", `${m.name} result`), el("pre", "", m.content));
    div.append(d);
  }
  return div;
}

function actions(list) {
  const div = el("div", "actions");
  for (const [text, fn] of list) {
    const b = el("button", "", text);
    b.onclick = () => fn(b);
    div.append(b);
  }
  return div;
}

function renderChat() {
  log.innerHTML = "";
  chat.messages.forEach((m, i) => log.append(renderMessage(m, i)));
  scrollDown(true);
}

log.addEventListener("click", e => {
  const b = e.target.closest(".copy-code");
  if (b) copy(b.parentElement.querySelector("code").textContent, b);
});

// ---------- chats ----------

async function loadChatList() {
  let chats = [];
  try {
    chats = (await (await api("/api/chats")).json()).chats || [];
  } catch (e) {
    notice(`Couldn't load saved chats: ${e.message}`);
  }
  const list = $("chatList");
  list.innerHTML = "";
  for (const c of chats) {
    const li = el("li", c.id === chat.id ? "active" : "");
    li.append(el("span", "title", c.title || "Untitled"));
    li.append(button("×", async e => {
      e.stopPropagation();
      if (!confirm(`Delete "${c.title || "Untitled"}"?`)) return;
      await api(`/api/chats/${c.id}`, { method: "DELETE" });
      if (c.id === chat.id) newChat();
      loadChatList();
    }, "Delete chat"));
    li.onclick = () => openChat(c.id);
    list.append(li);
  }
}

async function openChat(id) {
  if (controller) return;
  const res = await api(`/api/chats/${id}`);
  if (!res.ok) return notice("Couldn't open that chat.");
  chat = await res.json();
  renderChat();
  loadChatList();
}

function newChat() {
  if (controller) return;
  chat = { id: null, title: "", messages: [] };
  renderChat();
  loadChatList();
  input.focus();
}

async function saveChat() {
  if (!chat.messages.length) return;
  if (!chat.id) {
    chat.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    chat.created = Date.now();
  }
  chat.updated = Date.now();
  try {
    const res = await api(`/api/chats/${chat.id}`, { method: "PUT", body: JSON.stringify(chat) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    notice(`Couldn't save chat: ${e.message}`);
  }
  loadChatList();
}

$("newChat").onclick = newChat;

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
        notice(`${f.name} is too large (2 MB limit for text files).`);
      } else {
        const text = await f.text();
        if (text.includes("\0")) notice(`${f.name} looks like a binary file. Only images and text files are supported.`);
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
document.addEventListener("drop", e => { e.preventDefault(); addFiles([...e.dataTransfer.files]); });

// ---------- talking to the model ----------

function userContent(m) {
  let text = m.text;
  for (const f of m.files || []) text += `\n\nFile: ${f.name}\n\`\`\`\n${f.text}\n\`\`\``;
  if (!m.images?.length) return text;
  return [{ type: "text", text }, ...m.images.map(url => ({ type: "image_url", image_url: { url } }))];
}

function buildRequest() {
  const messages = [];
  const sys = (settings.system || "").trim();
  if (sys) messages.push({ role: "system", content: sys });
  for (const m of chat.messages) {
    if (m.role === "user") {
      messages.push({ role: "user", content: userContent(m) });
    } else if (m.role === "assistant" && (m.content || m.tool_calls?.length)) {
      const a = { role: "assistant", content: m.content || "" };
      if (m.tool_calls?.length) a.tool_calls = m.tool_calls;
      messages.push(a);
    } else if (m.role === "tool") {
      messages.push({ role: "tool", tool_call_id: m.tool_call_id, content: m.content });
    }
  }
  const body = { model: model.value, stream: true, messages };
  for (const key of ["temperature", "top_p", "max_tokens"]) {
    if (settings[key] !== undefined && settings[key] !== "") body[key] = Number(settings[key]);
  }
  if (settings.tools && toolDefs.length) body.tools = toolDefs;
  return body;
}

function errorText(status, text) {
  try {
    const j = JSON.parse(text);
    text = j.error?.message || j.error || j.message || text;
  } catch {}
  return `Error ${status}: ${text}`;
}

// Streams one assistant message into the chat. Returns the finished message.
async function streamReply() {
  const request = buildRequest();
  const m = { role: "assistant", content: "", reasoning: "", model: model.value };
  chat.messages.push(m);
  const div = renderMessage(m, chat.messages.length - 1);
  const inner = div.querySelector(".inner");
  log.append(div);
  scrollDown(true);

  const calls = [];
  let queued = false;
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
    const res = await api("/api/chat", { method: "POST", body: JSON.stringify(request), signal: controller.signal });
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
        const delta = chunk.choices?.[0]?.delta || {};
        const reasoning = delta.reasoning_content || delta.reasoning;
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

  const { reasoning, content } = splitThink(m);
  m.content = content;
  if (reasoning) m.reasoning = reasoning;
  else delete m.reasoning;
  if (m.stopped || m.error || !calls.length) delete m.tool_calls;  // half-streamed tool calls can't be run
  else m.tool_calls.forEach((c, i) => c.id ||= `call_${Date.now()}_${i}`);
  inner.innerHTML = assistantHtml(m, false);
  return m;
}

function askApproval(command) {
  return new Promise(resolve => {
    const box = el("div", "msg approval");
    box.append(el("div", "", "The model wants to run this command:"), el("pre", "", command));
    const done = ok => { box.remove(); controller?.signal.removeEventListener("abort", onAbort); resolve(ok); };
    const onAbort = () => done(false);
    box.append(button("Run", () => done(true)), " ", button("Deny", () => done(false)));
    controller.signal.addEventListener("abort", onAbort);
    log.append(box);
    scrollDown(true);
  });
}

async function runToolCall(call) {
  const name = call.function.name;
  if (name === "run_command") {
    let command;
    try {
      command = JSON.parse(call.function.arguments || "{}").command;
    } catch {
      return "Error: the arguments were not valid JSON.";
    }
    if (!(await askApproval(String(command)))) {
      return controller.signal.aborted ? "Cancelled by the user." : "The user declined to run this command.";
    }
  }
  try {
    const res = await api("/api/tool", {
      method: "POST", signal: controller.signal,
      body: JSON.stringify({ name, arguments: call.function.arguments }),
    });
    return (await res.json()).result ?? `Error: HTTP ${res.status}`;
  } catch (e) {
    return e.name === "AbortError" ? "Cancelled by the user." : `Error: ${e.message}`;
  }
}

function setBusy(busy) {
  document.body.classList.toggle("busy", busy);
  $("send").disabled = busy;
  $("stop").disabled = !busy;
}

// Generates replies until the model stops asking for tools.
async function runTurn() {
  if (!model.value) {
    notice("Pick a model first.");
    return;
  }
  controller = new AbortController();
  setBusy(true);
  try {
    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      const m = await streamReply();
      await saveChat();
      if (!m.tool_calls) break;
      // Every tool call needs a result message, even if cancelled, or the next request is invalid.
      for (const call of m.tool_calls) {
        const content = controller.signal.aborted ? "Cancelled by the user." : await runToolCall(call);
        const t = { role: "tool", tool_call_id: call.id, name: call.function.name, content };
        chat.messages.push(t);
        log.append(renderMessage(t, chat.messages.length - 1));
        scrollDown();
      }
      await saveChat();
      if (controller.signal.aborted) break;
    }
  } finally {
    controller = null;
    setBusy(false);
    renderChat();
    input.focus();
  }
}

async function send() {
  const text = input.value.trim();
  if ((!text && !pending.length) || controller) return;
  if (!model.value) return notice("Pick a model first.");
  const m = { role: "user", text };
  const images = pending.filter(a => a.kind === "image").map(a => a.url);
  const files = pending.filter(a => a.kind === "file").map(({ name, text }) => ({ name, text }));
  if (images.length) m.images = images;
  if (files.length) m.files = files;
  if (!chat.title) chat.title = (text || files[0]?.name || "Image").slice(0, 60);
  input.value = "";
  pending = [];
  renderAttachments();
  chat.messages.push(m);
  log.append(renderMessage(m, chat.messages.length - 1));
  await runTurn();
}

function retry(i) {
  if (controller) return;
  let u = i;
  while (u >= 0 && chat.messages[u].role !== "user") u--;
  chat.messages = chat.messages.slice(0, u + 1);
  renderChat();
  runTurn();
}

function startEdit(div, i) {
  if (controller) return;
  const m = chat.messages[i];
  const box = el("div", "edit-box");
  const ta = el("textarea");
  ta.value = m.text;
  const btns = el("div", "buttons");
  btns.append(
    button("Save & send", () => {
      const text = ta.value.trim();
      if (!text && !m.images && !m.files) return;
      chat.messages = chat.messages.slice(0, i);
      chat.messages.push({ ...m, text });
      if (i === 0) chat.title = (text || chat.title).slice(0, 60);
      renderChat();
      runTurn();
    }),
    button("Cancel", renderChat),
  );
  box.append(ta, btns);
  div.querySelector(".body").replaceWith(box);
  div.querySelector(".actions").remove();
  ta.focus();
}

$("send").onclick = send;
$("stop").onclick = () => controller?.abort();
input.onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
};

// ---------- startup ----------

api("/api/models").then(r => r.json()).then(j => {
  if (j.error) return notice(j.error.message || j.error);
  const ids = (j.data || []).map(m => m.id);
  $("models").innerHTML = ids.map(id => `<option value="${escapeHtml(id)}">`).join("");
  if (!model.value && ids.length) model.value = localStorage.model = ids[0];
}).catch(e => notice(`Couldn't load models: ${e.message}`));

api("/api/tools").then(r => r.json()).then(j => {
  toolDefs = j.tools || [];
  $("toolNames").textContent = `(${toolDefs.map(t => t.function.name).join(", ")})`;
});

loadChatList();
input.focus();
