// A chat is a tree of messages, so edits and retries keep the old versions as branches.
// chat.nodes maps id -> message (each with a `parent` id); chat.leaf is the last message of the branch on screen.
// Each node remembers its last-viewed child in `last` (chat.rootLast for top-level messages), so switching
// between versions of one message returns to where you were in that branch.

export function newChat() {
  return { id: null, title: "", nodes: {}, leaf: null, rootLast: null, docs: [] };
}

let counter = 0;
export const newId = () => Date.now().toString(36) + (counter++).toString(36) + Math.random().toString(36).slice(2, 6);

// Older chats stored a flat list of messages; turn that into a single branch.
export function upgrade(chat) {
  if (chat.nodes) return { docs: [], ...chat };
  const c = { ...newChat(), id: chat.id, title: chat.title, created: chat.created, updated: chat.updated, pinned: chat.pinned };
  for (const m of chat.messages || []) addNode(c, { ...m });
  return c;
}

function setLast(chat, parent, id) {
  if (parent) chat.nodes[parent].last = id;
  else chat.rootLast = id;
}

export function addNode(chat, msg, parent = chat.leaf) {
  msg.id = newId();
  msg.parent = parent ?? null;
  msg.created = Date.now();
  chat.nodes[msg.id] = msg;
  setLast(chat, msg.parent, msg.id);
  chat.leaf = msg.id;
  return msg;
}

export function children(chat, parent) {
  return Object.values(chat.nodes)
    .filter(n => (n.parent ?? null) === (parent ?? null))
    .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
}

export function pathTo(chat, id) {
  const out = [];
  for (let n = chat.nodes[id]; n; n = chat.nodes[n.parent]) out.unshift(n);
  return out;
}

export const activePath = chat => pathTo(chat, chat.leaf);

// Makes `id` the end of the visible branch (used before adding a new version after it).
export function setLeaf(chat, id) {
  chat.leaf = id ?? null;
  for (let n = chat.nodes[id]; n; n = chat.nodes[n.parent]) setLast(chat, n.parent, n.id);
}

// Shows version `id` of a message, continuing down the branch that was last viewed under it.
export function switchTo(chat, id) {
  let n = chat.nodes[id];
  setLeaf(chat, id);
  for (;;) {
    const kids = children(chat, n.id);
    if (!kids.length) break;
    n = kids.find(k => k.id === n.last) || kids.at(-1);
  }
  chat.leaf = n.id;
}

// The alternative versions of a message. Side-by-side comparison replies count as one version.
export function versions(chat, node) {
  const seen = new Set();
  return children(chat, node.parent).filter(s => {
    if (!s.group) return true;
    if (seen.has(s.group)) return false;
    seen.add(s.group);
    return true;
  });
}
