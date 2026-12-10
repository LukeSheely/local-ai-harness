// Chat list: search, pin, rename, export, import and delete.
import { $, el, button, api, apiJson, notice, download, menu } from "./ui.js";
import { state, emit } from "./state.js";
import * as tree from "./tree.js";

let query = "";

export function initSidebar() {
  $("newChat").onclick = () => emit("open-chat", null);
  let timer;
  $("chatSearch").oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { query = $("chatSearch").value.trim(); load(); }, 250);
  };
  $("importChat").onclick = () => $("importInput").click();
  $("importInput").onchange = async e => {
    for (const f of e.target.files) await importChat(f);
    e.target.value = "";
  };
  addEventListener("chats-changed", load);
  load();
}

async function load() {
  let chats = [];
  try {
    chats = (await apiJson(`/api/chats${query ? `?q=${encodeURIComponent(query)}` : ""}`)).chats || [];
  } catch (e) {
    notice(`Couldn't load saved chats: ${e.message}`);
  }
  const list = $("chatList");
  list.innerHTML = "";
  if (query && !chats.length) list.append(el("li", "empty", "No matching chats"));
  const anyPinned = chats.some(c => c.pinned);
  let section = null;
  for (const c of chats) {
    const name = c.pinned ? "Pinned" : "Chats";
    if (anyPinned && name !== section) list.append(el("li", "section", section = name));
    const li = el("li", c.id === state.chat.id ? "active" : "");
    li.append(el("span", "title", c.title || "Untitled"));
    const more = button("⋯", e => {
      e.stopPropagation();
      menu(more, [
        ["Rename", () => rename(c)],
        [c.pinned ? "Unpin" : "Pin", () => update(c.id, { pinned: !c.pinned })],
        ["Export as Markdown", () => exportChat(c.id, "md")],
        ["Export as JSON", () => exportChat(c.id, "json")],
        ["Delete", () => remove(c)],
      ]);
    }, "Chat options");
    li.append(more);
    li.onclick = () => emit("open-chat", c.id);
    list.append(li);
  }
}

async function update(id, changes) {
  if (id === state.chat.id) Object.assign(state.chat, changes);  // so the next save doesn't undo it
  await apiJson(`/api/chats/${id}`, { method: "PATCH", body: JSON.stringify(changes) }).catch(e => notice(e.message));
  load();
}

function rename(c) {
  const title = prompt("Rename chat", c.title || "");
  if (title?.trim()) update(c.id, { title: title.trim() });
}

async function remove(c) {
  if (!confirm(`Delete "${c.title || "Untitled"}"?`)) return;
  await api(`/api/chats/${c.id}`, { method: "DELETE" });
  if (c.id === state.chat.id) emit("open-chat", null);
  load();
}

function toMarkdown(chat) {
  const lines = [`# ${chat.title || "Chat"}`, ""];
  for (const n of tree.activePath(chat)) {
    if (n.role === "user") {
      lines.push("**You:**", "", n.text);
      for (const f of n.files || []) lines.push(`*Attached: ${f.name}*`);
      if (n.images?.length) lines.push(`*Attached ${n.images.length} image(s)*`);
      lines.push("");
    } else if (n.role === "assistant") {
      if (n.content) lines.push(`**${n.model || "Assistant"}:**`, "", n.content, "");
      for (const c of n.tool_calls || []) lines.push(`> Used tool \`${c.function.name}\` with \`${c.function.arguments}\``, "");
    } else if (n.role === "tool") {
      const short = n.content.length > 500 ? `${n.content.slice(0, 500)}…` : n.content;
      lines.push(`> Tool result: ${short.replace(/\n/g, "\n> ")}`, "");
    }
  }
  return lines.join("\n");
}

async function exportChat(id, kind) {
  const chat = id === state.chat.id ? state.chat : tree.upgrade(await apiJson(`/api/chats/${id}`));
  const name = (chat.title || "chat").replace(/[^\w -]+/g, "").trim().slice(0, 50) || "chat";
  if (kind === "md") download(`${name}.md`, toMarkdown(chat), "text/markdown");
  else download(`${name}.json`, JSON.stringify(chat, null, 2), "application/json");
}

async function importChat(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
    if (!data.nodes && !Array.isArray(data.messages)) throw new Error("not a chat export");
  } catch (e) {
    return notice(`${file.name} isn't a chat exported from this app (${e.message}).`);
  }
  const chat = tree.upgrade(data);
  chat.id = tree.newId();
  chat.title ||= file.name.replace(/\.json$/i, "");
  chat.updated = Date.now();
  delete chat.pinned;
  await apiJson(`/api/chats/${chat.id}`, { method: "PUT", body: JSON.stringify(chat) });
  emit("open-chat", chat.id);
}
