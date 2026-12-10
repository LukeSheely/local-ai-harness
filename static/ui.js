// Small DOM and API helpers shared by the other modules.

export const $ = id => document.getElementById(id);

export function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

export function button(text, onclick, title) {
  const b = el("button", "", text);
  b.onclick = onclick;
  if (title) b.title = title;
  return b;
}

// The X-Harness header makes cross-site requests need a CORS preflight, which the server never grants.
export async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { "Content-Type": "application/json", "X-Harness": "1", ...opts.headers } });
  if (res.status === 401) location.href = "/login.html";
  return res;
}

export async function apiJson(path, opts) {
  const res = await api(path, opts);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error?.message || j.error || `HTTP ${res.status}`);
  return j;
}

let noticeTimer;
export function notice(text) {
  $("notice").textContent = text;
  $("notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => $("notice").hidden = true, 8000);
}

export async function copy(text, btn) {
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

export function download(name, text, type = "text/plain") {
  const a = el("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// A dialog over the page. Closes with Escape, the × button or a click outside it.
export function modal(title, onClose) {
  const overlay = el("div", "overlay");
  const box = el("div", "modal");
  const head = el("div", "modal-head");
  const body = el("div", "modal-body");
  const close = () => {
    overlay.remove();
    removeEventListener("keydown", onKey);
    onClose?.();
  };
  const onKey = e => e.key === "Escape" && close();
  head.append(el("h2", "", title), button("×", close, "Close"));
  box.append(head, body);
  overlay.append(box);
  overlay.onclick = e => { if (e.target === overlay) close(); };
  addEventListener("keydown", onKey);
  document.body.append(overlay);
  return { body, close };
}

// A small dropdown menu under `anchor`. items: [label, onclick] pairs.
export function menu(anchor, items) {
  document.querySelector(".menu")?.remove();
  const m = el("div", "menu");
  for (const [label, fn] of items) {
    m.append(button(label, e => { e.stopPropagation(); m.remove(); fn(); }));
  }
  const r = anchor.getBoundingClientRect();
  m.style.left = `${Math.min(r.left, innerWidth - 180)}px`;
  m.style.top = `${r.bottom + 4}px`;
  document.body.append(m);
  setTimeout(() => addEventListener("click", () => m.remove(), { once: true }));
}
