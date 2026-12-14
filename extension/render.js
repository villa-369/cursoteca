// HTML de los apuntes, compartido por el panel de la extensión y la web de la nube (cloud/).
// Funciones puras: reciben ts(segundos, texto) para decidir cómo se dibuja cada minuto
// (en el panel salta en el video; en la web abre el video en ese minuto si se puede).
import { fmt, parseTs } from "./core.js";

export const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Minuto por defecto: enlace del panel que salta en el video.
export const panelTs = (t, label = fmt(t)) => `<a class="ts" data-t="${t}">${label}</a>`;

// Convierte los [mm:ss] de un texto ya escapado en minutos.
export const linkTimes = (html, ts = panelTs) =>
  html.replace(/\[((?:\d{1,2}:)?\d{1,2}:\d{2})\]/g, (_, t) => ts(parseTs(t), t));

// Markdown sencillo de los resúmenes: subtítulos, listas, negritas y código.
export function mdToHtml(text = "", ts = panelTs) {
  const out = [];
  let list = null;
  const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  for (const raw of esc(text).split("\n")) {
    const line = raw.trim();
    const ul = line.match(/^[-*•]\s+(.*)/), ol = line.match(/^\d+[.)]\s+(.*)/);
    if (ul || ol) {
      const tag = ul ? "ul" : "ol";
      if (list !== tag) { if (list) out.push(`</${list}>`); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${inline((ul || ol)[1])}</li>`);
      continue;
    }
    if (list) { out.push(`</${list}>`); list = null; }
    if (!line) continue;
    const h = line.match(/^#{1,6}\s+(.*)/);
    out.push(h ? `<h4>${inline(h[1])}</h4>` : `<p>${inline(line)}</p>`);
  }
  if (list) out.push(`</${list}>`);
  return linkTimes(out.join(""), ts);
}

// Resumen completo de una clase (s = resumen normalizado). done: tareas marcadas por índice.
export function summaryHtml(s, { ts = panelTs, done = {} } = {}) {
  const lt = (text) => linkTimes(esc(text), ts);
  const at = (t) => (t == null ? "" : ` ${ts(t, fmt(t))}`);
  const list = (title, items) => (items?.length ? `<h3>${title}</h3><ul>${items.map((i) => `<li>${lt(i)}</li>`).join("")}</ul>` : "");
  return `
    ${s.tldr ? `<div class="tldr">${lt(s.tldr)}</div>` : ""}
    ${s.summary ? `<h3>Resumen</h3><div class="md">${mdToHtml(s.summary, ts)}</div>` : ""}
    ${s.key_concepts?.length ? `<h3>Conceptos clave</h3>${s.key_concepts.map((c) => `<div class="concept"><b>${esc(c.concept)}</b>${lt(c.explanation || "")}</div>`).join("")}` : ""}
    ${s.steps?.length ? `<h3>Paso a paso</h3><ol>${s.steps.map((x) => `<li>${lt(x)}</li>`).join("")}</ol>` : ""}
    ${s.action_items?.length ? `<h3>Tareas para ti</h3><ul class="tasks">${s.action_items.map((a, i) => `
      <li class="${done[i] ? "done" : ""}"><input type="checkbox" data-i="${i}" ${done[i] ? "checked" : ""}/>
      <span><span class="txt">${esc(a.task)}</span>${at(a.timestamp)}</span></li>`).join("")}</ul>` : ""}
    ${list("Recursos mencionados", s.resources)}
    ${s.quotes?.length ? `<h3>Frases destacadas</h3>${s.quotes.map((q) => `<div class="quote">“${esc(q.text)}”${at(q.timestamp)}</div>`).join("")}` : ""}
    ${s.chapters?.length ? `<h3>Capítulos</h3>${s.chapters.map((c) => `<div class="chap">${ts(c.start, fmt(c.start))}<div><b>${esc(c.title)}</b><div class="muted">${esc(c.summary || "")}</div></div></div>`).join("")}` : ""}
    ${s.review_questions?.length ? `<h3>Preguntas de repaso</h3>${s.review_questions.map((q) => `<details class="qa"><summary>${esc(q.q)}</summary><p>${lt(q.a)}</p></details>`).join("")}` : ""}
    ${s.screen_notes ? `<h3>En pantalla</h3><div class="md">${mdToHtml(s.screen_notes, ts)}</div>` : ""}`;
}
