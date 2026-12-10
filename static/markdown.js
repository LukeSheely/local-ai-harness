// Small markdown renderer. All text is HTML-escaped before formatting, so model output can't inject HTML.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = s => s.replace(/[&<>"']/g, c => ESC[c]);

function formatInline(s) {  // s is already escaped
  return s
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*(?=\S)(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/__(?=\S)(.+?)__/g, "<strong>$1</strong>")
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(.+?)~~/g, "<del>$1</del>");
}

function inline(s) {
  // Odd-indexed parts are `code spans`, which get no further formatting.
  return s.split(/(`[^`\n]+`)/).map((p, i) =>
    i % 2 ? `<code>${escapeHtml(p.slice(1, -1))}</code>` : formatInline(escapeHtml(p))).join("");
}

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)/;
const HEADING = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*>/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?\s*$/;

const isTable = (lines, i) => TABLE_ROW.test(lines[i]) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]);
const isBlockStart = (lines, i) =>
  FENCE.test(lines[i]) || HEADING.test(lines[i]) || RULE.test(lines[i]) ||
  QUOTE.test(lines[i]) || ITEM.test(lines[i]) || isTable(lines, i);

const cells = row => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim());

function renderList(block) {
  const base = block[0].match(ITEM)[1].length;
  const ordered = /\d/.test(block[0].match(ITEM)[2]);
  const items = [];
  for (const line of block) {
    const m = line.match(ITEM);
    if (m && m[1].length <= base) items.push([m[3]]);
    else items[items.length - 1].push(line);  // nested list or continuation line
  }
  const tag = ordered ? "ol" : "ul";
  const start = ordered ? parseInt(block[0].match(ITEM)[2]) : 1;
  const body = items.map(([first, ...rest]) => {
    const nested = rest.filter(l => l.trim());
    return `<li>${inline(first)}${nested.length ? renderMarkdown(nested.join("\n")) : ""}</li>`;
  }).join("");
  return `<${tag}${start !== 1 ? ` start="${start}"` : ""}>${body}</${tag}>`;
}

export function renderMarkdown(src) {
  const lines = src.replace(/\r/g, "").split("\n");
  const out = [];
  let i = 0, m;
  while (i < lines.length) {
    const line = lines[i];
    if ((m = line.match(FENCE))) {
      const close = new RegExp(`^\\s*${m[1]}\\s*$`), buf = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) buf.push(lines[i]);
      i++;
      const lang = m[2] ? `<span class="lang">${escapeHtml(m[2])}</span>` : "";
      out.push(`<div class="code">${lang}<button class="copy-code">Copy</button><pre><code>${escapeHtml(buf.join("\n"))}</code></pre></div>`);
    } else if ((m = line.match(HEADING))) {
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
      i++;
    } else if (RULE.test(line)) {
      out.push("<hr>");
      i++;
    } else if (QUOTE.test(line)) {
      const buf = [];
      while (i < lines.length && QUOTE.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${renderMarkdown(buf.join("\n"))}</blockquote>`);
    } else if (isTable(lines, i)) {
      const head = cells(lines[i]), align = cells(lines[i + 1]).map(c =>
        c.endsWith(":") ? (c.startsWith(":") ? "center" : "right") : "");
      const td = (tag, c, j) => `<${tag}${align[j] ? ` style="text-align:${align[j]}"` : ""}>${inline(c)}</${tag}>`;
      let html = `<table><thead><tr>${head.map((c, j) => td("th", c, j)).join("")}</tr></thead><tbody>`;
      for (i += 2; i < lines.length && TABLE_ROW.test(lines[i]); i++) {
        html += `<tr>${cells(lines[i]).map((c, j) => td("td", c, j)).join("")}</tr>`;
      }
      out.push(`<div class="table-wrap">${html}</tbody></table></div>`);
    } else if ((m = line.match(ITEM))) {
      // A top-level item of the other kind (bullet vs numbered) starts a new list.
      const base = m[1].length, ordered = /\d/.test(m[2]);
      const otherKind = l => { const n = l.match(ITEM); return n && n[1].length <= base && /\d/.test(n[2]) !== ordered; };
      const buf = [];
      while (i < lines.length) {
        const l = lines[i];
        if (buf.length && otherKind(l)) break;
        if (ITEM.test(l) || (l.trim() && /^\s/.test(l))) buf.push(lines[i++]);
        else if (!l.trim() && i + 1 < lines.length && (ITEM.test(lines[i + 1]) || /^\s+\S/.test(lines[i + 1]))) i++;
        else break;
      }
      out.push(renderList(buf));
    } else if (!line.trim()) {
      i++;
    } else {
      const buf = [];
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) buf.push(lines[i++]);
      out.push(`<p>${buf.map(inline).join("<br>")}</p>`);
    }
  }
  return out.join("");
}
