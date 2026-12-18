// Páginas HTML para el celular (se generan en el Worker, sin compilar nada).
import { fmt, groupLibrary, moduleLabel, displayTitle, lessonKey, UNCLASSIFIED } from "../../extension/core.js";
import { esc, linkTimes, summaryHtml } from "../../extension/render.js";
import { speechText, speechChunks, speechLang } from "../../extension/speech.js";

const STATUS = { partial: "Incompleta", capturing: "Escuchando", finishing: "Terminando", summarizing: "Resumiendo", error: "Error" };

function layout(title, body, { back = false, script = "" } = {}) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#4f46e5"><meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icon-192.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes">
<link rel="stylesheet" href="/panel.css"><link rel="stylesheet" href="/app.css">
</head><body>
<header class="top">${back ? `<a class="icon-btn back" href="/">← Mis clases</a>` : ""}
  <a class="brand" href="/"><img src="/icon-192.png" alt=""> Cursoteca</a></header>
<main class="view">${body}</main>${script ? `<script>${script}</script>` : ""}</body></html>`;
}

export function loginPage(error = "") {
  return layout("Cursoteca", `
  <form class="card login" method="post" action="/entrar">
    <h1>Entrar</h1>
    <p class="muted">Escribe la clave de tu Cursoteca. Solo hace falta una vez en este dispositivo.</p>
    ${error ? `<div class="banner error">${esc(error)}</div>` : ""}
    <input class="input" type="password" name="clave" autocomplete="current-password" required autofocus>
    <button class="btn primary block" type="submit">Entrar</button>
  </form>`);
}

function lessonItem(x) {
  const date = x.updatedAt ? new Date(x.updatedAt).toLocaleDateString("es", { dateStyle: "medium", timeZone: "UTC" }) : "";
  return `<li><a href="/c/${esc(x.key)}" data-text="${esc(`${x.title} ${x.tldr} ${x.course} ${x.module}`.toLowerCase())}">
    <div class="t">${x.order && x.course ? `<span class="num">${x.order}.</span>` : ""}${esc(x.title)}</div>
    <div class="m">${esc(x.host || "")}${date ? ` · ${date}` : ""}${x.duration ? ` · ${fmt(x.duration)}` : ""}
      ${STATUS[x.status] ? `<span class="badge ${x.status}">${STATUS[x.status]}</span>` : ""}</div>
    ${x.tldr ? `<div class="d">${esc(x.tldr.replace(/\s*\[(?:\d{1,2}:)?\d{1,2}:\d{2}\]/g, ""))}</div>` : ""}</a></li>`;
}

export function libraryPage(entries) {
  const groups = groupLibrary(entries);
  const courses = groups.filter((g) => g.course !== UNCLASSIFIED).length;
  const body = !entries.length
    ? `<div class="empty-state"><p><b>Todavía no hay clases.</b></p>
       <p class="muted">En la extensión, ve a Ajustes → Nube y pulsa «Subir todas mis clases».</p></div>`
    : `<input class="input" id="q" placeholder="Buscar en mis clases…" type="search">
    <div class="row lib-tools"><select id="course" class="grow"><option value="">Todos los cursos (${courses})</option>
      ${groups.map((g) => `<option value="${esc(g.course)}">${esc(g.course)} (${g.count})</option>`).join("")}</select>
      <button class="mini" id="fold" type="button">▸ Plegar todo</button></div>
    <div id="library">${groups.map((g) => `
      <details class="course" open data-course="${esc(g.course)}"><summary class="course-h">
        <span class="cname">${esc(g.course)}</span><span class="count">${g.count} ${g.count === 1 ? "clase" : "clases"}</span></summary>
        ${g.modules.map((m) => `${g.course !== UNCLASSIFIED && m.module ? `<div class="module-h">${esc(moduleLabel(m.module, m.moduleOrder))}</div>` : ""}
          <ul class="library">${m.lessons.map(lessonItem).join("")}</ul>`).join("")}
      </details>`).join("")}</div>
    <p class="muted small foot">Las clases se suben desde la extensión de Chrome. <a href="/salir">Salir</a></p>`;
  return layout("Mis clases · Cursoteca", body, { script: LIBRARY_JS });
}

// Filtro por curso, búsqueda y plegado (se recuerda en este dispositivo).
const LIBRARY_JS = `
const $ = (s) => document.querySelector(s), all = (s) => [...document.querySelectorAll(s)];
const saved = JSON.parse(localStorage.getItem("cursoteca") || "{}");
const closed = new Set(saved.closed || []);
const save = () => localStorage.setItem("cursoteca", JSON.stringify({ closed: [...closed], course: $("#course")?.value || "" }));
function apply() {
  const q = ($("#q")?.value || "").trim().toLowerCase(), c = $("#course")?.value || "";
  for (const d of all("details.course")) {
    const lis = [...d.querySelectorAll("li")];
    lis.forEach((li) => { li.hidden = !!q && !li.firstElementChild.dataset.text.includes(q); });
    d.hidden = (c && d.dataset.course !== c) || lis.every((li) => li.hidden);
    d.querySelectorAll(".module-h").forEach((h) => {
      const ul = h.nextElementSibling; h.hidden = [...ul.children].every((li) => li.hidden);
    });
    if (q) d.open = true;
  }
  const shown = all("details.course").filter((d) => !d.hidden);
  if ($("#fold")) $("#fold").textContent = shown.length && shown.every((d) => !d.open) ? "▾ Desplegar todo" : "▸ Plegar todo";
}
if ($("#course")) {
  $("#course").value = saved.course || "";
  if ($("#course").value !== (saved.course || "")) $("#course").value = "";
  all("details.course").forEach((d) => { d.open = !closed.has(d.dataset.course);
    d.addEventListener("toggle", () => { d.open ? closed.delete(d.dataset.course) : closed.add(d.dataset.course); save(); apply(); }); });
  $("#q").addEventListener("input", apply);
  $("#course").addEventListener("change", () => { save(); apply(); });
  $("#fold").addEventListener("click", () => {
    const shown = all("details.course").filter((d) => !d.hidden), open = shown.some((d) => d.open);
    shown.forEach((d) => { d.open = !open; });
  });
  apply();
}`;

// Minutos: en YouTube abren el video en ese segundo; en otras plataformas solo se muestran.
function tsFor(lesson) {
  const key = lessonKey(lesson.url || "");
  const yt = key.match(/^https:\/\/youtube\.com\/watch\?v=([\w-]+)$/);
  return yt
    ? (t, label) => `<a class="ts" target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=${yt[1]}&t=${Math.floor(t)}s">${label}</a>`
    : (t, label) => `<span class="ts">${label}</span>`;
}

// Mensajes del chat «Pregúntale»; en las respuestas, los minutos se vuelven enlaces.
export function chatHtml(lesson, msgs) {
  const ts = tsFor(lesson);
  return msgs.map((m) =>
    `<div class="msg ${m.role === "user" ? "user" : "assistant"}">${m.role === "user" ? esc(m.text) : linkTimes(esc(m.text), ts)}</div>`).join("");
}

// JSON dentro de <script>: sin «<» para que el texto no pueda cerrar la etiqueta.
const scriptJson = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

// «▶ Escuchar» (voz del teléfono) y, si la extensión lo subió, el audio de Gemini para oír o descargar.
function audioBar(id, lesson, audio, notesLang) {
  const chunks = speechChunks(speechText(lesson.summary, displayTitle(lesson)));
  if (!chunks.length) return "";
  const src = audio ? `/a/${esc(id)}?v=${Number(audio.created_at) || 0}` : "";
  return `<div class="card audio-bar">
    <div class="row">
      <button class="btn" id="speakBtn" type="button">▶ Escuchar</button>
      <button class="btn ghost" id="speakStop" type="button" title="Dejar de leer" hidden>■</button>
    </div>
    ${audio ? `<audio controls preload="metadata" src="${src}"></audio>
    <div class="row small"><a href="${src}&amp;dl=1" download>⬇ Descargar audio (.wav)</a></div>` : ""}
    <script type="application/json" id="speech">${scriptJson({ lang: speechLang(notesLang), chunks })}</script>
  </div>`;
}

export function lessonPage(id, lesson, frameTimes, { audio = null, notesLang = "español" } = {}) {
  const ts = tsFor(lesson);
  const place = lesson.course
    ? [lesson.course, lesson.module && moduleLabel(lesson.module, lesson.moduleOrder), lesson.order ? `Clase ${lesson.order}` : ""].filter(Boolean).join(" › ")
    : "";
  const summary = lesson.summary
    ? summaryHtml(lesson.summary, { ts, done: lesson.done || {} }).replace(/<input type="checkbox"/g, '<input type="checkbox" disabled')
    : `<p class="muted">Esta clase todavía no tiene resumen.</p>`;
  const shots = frameTimes.length
    ? `<h3>Capturas</h3><div class="shots">${frameTimes.map((f) => `<figure><a href="/f/${id}/${f.n}" target="_blank"><img loading="lazy" src="/f/${id}/${f.n}" alt="Captura en ${fmt(f.t)}"></a><figcaption>${ts(f.t, fmt(f.t))}</figcaption></figure>`).join("")}</div>`
    : "";
  const transcript = (lesson.transcript || []).map((s) =>
    `<div class="seg" data-text="${esc(s.text.toLowerCase())}">${ts(s.start, fmt(s.start))}<span>${esc(s.text)}</span></div>`).join("");
  const chat = chatHtml(lesson, lesson.chat || []);
  const canAsk = !!lesson.transcript?.length;
  const body = `
  <div class="lesson-head">
    <div class="host">${esc(lesson.host || "")}${lesson.duration ? ` · ${fmt(lesson.duration)}` : ""}</div>
    <h1>${esc(displayTitle(lesson))}</h1>
    ${place ? `<div class="placement">📚 ${esc(place)}</div>` : ""}
    ${lesson.url ? `<a class="link small" href="${esc(lesson.url)}" target="_blank" rel="noopener">Abrir la clase original ↗</a>` : ""}
  </div>
  <nav class="tabs"><a class="tab active" href="#resumen" data-tab="resumen">Resumen</a>
    <a class="tab" href="#transcripcion" data-tab="transcripcion">Transcripción</a>
    ${canAsk || chat ? `<a class="tab" href="#preguntas" data-tab="preguntas">Pregúntale</a>` : ""}</nav>
  <section class="tab-body" id="resumen">${lesson.summary ? audioBar(id, lesson, audio, notesLang) : ""}${summary}${shots}</section>
  <section class="tab-body" id="transcripcion" hidden>
    ${transcript ? `<input class="input" id="tq" type="search" placeholder="Buscar en la transcripción…"><div class="segs">${transcript}</div>`
      : `<p class="muted">Sin transcripción.</p>`}</section>
  ${canAsk || chat ? `<section class="tab-body" id="preguntas" hidden>
    <div class="chat-log" id="chatLog">${chat || `<p class="muted">Pregunta lo que no te quedó claro: “Explícame de nuevo el paso 3”, “¿En qué minuto habla de precios?”</p>`}</div>
    ${canAsk ? `<form class="ask-form" id="askForm" data-id="${esc(id)}">
      <textarea class="input" id="askInput" rows="2" maxlength="1000" placeholder="Pregúntale a la clase…" required></textarea>
      <button class="btn primary" type="submit">Preguntar</button></form>` : ""}
  </section>` : ""}`;
  return layout(`${displayTitle(lesson)} · Cursoteca`, body, { back: true, script: LESSON_JS });
}

const LESSON_JS = `
const tabs = [...document.querySelectorAll(".tab")];
function show(name) {
  tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll("section.tab-body").forEach((s) => { s.hidden = s.id !== name; });
}
tabs.forEach((t) => t.addEventListener("click", (e) => { e.preventDefault(); show(t.dataset.tab); history.replaceState(null, "", "#" + t.dataset.tab); }));
if (location.hash && document.getElementById(location.hash.slice(1))) show(location.hash.slice(1));
const askForm = document.getElementById("askForm");
if (askForm) askForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("askInput"), log = document.getElementById("chatLog");
  const question = input.value.trim();
  if (!question) return;
  const btn = askForm.querySelector("button");
  btn.disabled = true; input.value = "";
  log.querySelector("p.muted")?.remove();
  const mine = document.createElement("div"); mine.className = "msg user"; mine.textContent = question;
  const wait = document.createElement("div"); wait.className = "msg assistant pending"; wait.textContent = "Pensando…";
  log.append(mine, wait); wait.scrollIntoView({ block: "end", behavior: "smooth" });
  try {
    const r = await fetch("/api/lessons/" + askForm.dataset.id + "/ask", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { location.href = "/entrar"; return; }
    if (!j.ok) throw new Error(j.error || "No se pudo preguntar.");
    mine.remove(); wait.outerHTML = j.html;
  } catch (err) {
    wait.classList.remove("pending"); wait.textContent = "⚠️ " + err.message;
    if (!input.value) input.value = question;
  } finally {
    btn.disabled = false;
    log.lastElementChild?.scrollIntoView({ block: "end", behavior: "smooth" });
  }
});
const speech = document.getElementById("speech");
if (speech) {
  // Lee el resumen con la voz del teléfono, en trozos cortos (Chrome deja de hablar con textos largos).
  const { lang, chunks } = JSON.parse(speech.textContent);
  const synth = window.speechSynthesis, btn = document.getElementById("speakBtn"), stopBtn = document.getElementById("speakStop");
  let state = "idle", gen = 0;
  const setState = (s) => {
    state = s;
    btn.textContent = s === "playing" ? "⏸ Pausar" : s === "paused" ? "▶ Seguir" : "▶ Escuchar";
    stopBtn.hidden = s === "idle";
  };
  const stop = () => { gen++; synth.cancel(); synth.resume(); setState("idle"); };
  const pickVoice = () => {
    const ofLang = synth.getVoices().filter((v) => (v.lang || "").toLowerCase().startsWith(lang));
    return ofLang.find((v) => /google|natural|online|neural|siri|premium|enhanced/i.test(v.name)) || ofLang[0] || null;
  };
  function speak() {
    synth.cancel(); synth.resume();
    const mine = ++gen, voice = pickVoice();
    setState("playing");
    chunks.forEach((text, i) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = voice ? voice.lang : lang;
      if (voice) u.voice = voice;
      if (i === chunks.length - 1) u.onend = () => { if (mine === gen) setState("idle"); };
      u.onerror = (e) => {
        if (mine !== gen || e.error === "canceled" || e.error === "interrupted") return;
        stop(); alert("No se pudo leer en voz alta (" + e.error + ").");
      };
      synth.speak(u);
    });
  }
  if (!synth) btn.hidden = true;
  else {
    btn.addEventListener("click", () => {
      if (state === "playing") { synth.pause(); setState("paused"); }
      else if (state === "paused") { synth.resume(); setState("playing"); }
      else speak();
    });
    stopBtn.addEventListener("click", stop);
    window.addEventListener("pagehide", () => synth.cancel());
  }
}
const tq = document.getElementById("tq");
if (tq) tq.addEventListener("input", () => {
  const q = tq.value.trim().toLowerCase();
  document.querySelectorAll(".seg").forEach((s) => { s.hidden = !!q && !s.dataset.text.includes(q); });
});`;
