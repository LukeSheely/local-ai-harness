// State shared between modules. Modules talk through window events:
//   "open-chat" (detail: chat id, or null for a new chat), "chats-changed", "settings-changed",
//   "models-changed", "tools-changed", "docs-changed".
import { newChat, newId } from "./tree.js";
import { apiJson, notice } from "./ui.js";

export const settings = JSON.parse(localStorage.settings || "{}");
export const saveSettings = () => localStorage.settings = JSON.stringify(settings);

export const state = {
  chat: newChat(),
  controller: null,  // set while a reply is being generated
  toolDefs: [],
  docs: [],          // the document library
  ctx: {},           // context window info for the current model
  config: {},        // server config (login, commands)
};

export const busy = () => !!state.controller;
export const emit = (name, detail) => dispatchEvent(new CustomEvent(name, { detail }));

export async function saveChat() {
  const chat = state.chat;
  if (!Object.keys(chat.nodes).length) return;
  if (!chat.id) {
    chat.id = newId();
    chat.created = Date.now();
  }
  chat.updated = Date.now();
  try {
    await apiJson(`/api/chats/${chat.id}`, { method: "PUT", body: JSON.stringify(chat) });
  } catch (e) {
    notice(`Couldn't save chat: ${e.message}`);
  }
  emit("chats-changed");
}
