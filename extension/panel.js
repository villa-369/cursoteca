// Panel lateral de Cursoteca
import {
  fmt, parseTs, parseClock, lessonKey, hashKey, covered, coveragePct, firstGap, addInterval, toMarkdown,
  groupLibrary, courseMarkdown, suggestPlacement, nextOrder, UNCLASSIFIED, displayTitle,
  moduleLabel, nextModuleOrder, moduleOrderOf,
} from "./core.js";
import { DEFAULT_SETTINGS, STT_PRESETS, LLM_PRESETS, missingSettings, askLesson, complete, transcribeBlob } from "./ai.js";

const $ = (s) => document.querySelector(s);
const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const linkTs = (html) => html.replace(/\[((?:\d{1,2}:)?\d{1,2}:\d{2})\]/g, (_, t) => `<a class="ts" data-t="${parseTs(t)}">${t}</a>`);
const tsLink = (t) => (t == null ? "" : ` <a class="ts" data-t="${t}">${fmt(t)}</a>`);
const lid = (key) => "lesson:" + hashKey(key);
const fid = (key) => "frames:" + hashKey(key);
const send = (msg) => chrome.runtime.sendMessage(msg);

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

function md(text = "") {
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
  return linkTs(out.join(""));
}

// ---------------- estado ----------------
let tab = null;          // pestaña activa
let viewKey = null;      // clase que se muestra
let fromLibrary = false; // se abrió desde "Mis clases" (no es la pestaña actual)
let lesson = null, frames = [], session = null, live = {}, settings = { ...DEFAULT_SETTINGS };
let lastSummaryJson = "", lastTranscriptLen = -1, lastChatLen = -1;
let activeTab = "summary";
let startError = "";     // error al intentar empezar (p. ej. falta el permiso de captura)

async function loadSettings() {
  const { settings: s } = await chrome.storage.local.get("settings");
  settings = { ...DEFAULT_SETTINGS, ...(s || {}) };
}

async function refreshTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  tab = t || null;
  if (!fromLibrary) {
    const k = tab && /^https?:/.test(tab.url || "") ? lessonKey(tab.url) : null;
    if (k !== viewKey) { viewKey = k; startError = ""; resetRenderCache(); await loadDone(); }
  }
  await loadAll();
}

function resetRenderCache() { lastSummaryJson = ""; lastTranscriptLen = -1; lastChatLen = -1; $("#tSearch").value = ""; $("#placeForm").hidden = true; }

// Las capturas pesan varios MB: solo se vuelven a leer cuando cambian o cambia la clase.
let framesKey = null, framesDirty = true;

async function loadAll() {
  const key = viewKey;
  const sess = await chrome.storage.session.get(["session", "live"]);
  const wantFrames = key && (framesDirty || framesKey !== key);
  const got = key ? await chrome.storage.local.get(wantFrames ? [lid(key), fid(key)] : [lid(key)]) : {};
  if (key !== viewKey) return; // se cambió de clase mientras se leía: ya hay otra lectura en marcha
  session = sess.session || null; live = sess.live || {};
  lesson = key ? got[lid(key)] || null : null;
  if (!key) frames = [];
  else if (wantFrames) { frames = got[fid(key)] || []; framesKey = key; framesDirty = false; }
  render();
}

let reloadTimer;
const scheduleReload = () => { clearTimeout(reloadTimer); reloadTimer = setTimeout(loadAll, 120); };

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session") return scheduleReload();
  if (changes.settings) loadSettings().then(scheduleReload);
  if (changes.index && currentView === "library") renderLibrary();
  if (viewKey && changes[fid(viewKey)]) framesDirty = true;
  if (viewKey && (changes[lid(viewKey)] || changes[fid(viewKey)])) scheduleReload();
});
chrome.tabs.onActivated.addListener(() => { fromLibrary = false; refreshTab(); });
chrome.tabs.onUpdated.addListener((id, info) => {
  if (tab && id === tab.id && (info.url || info.title || info.status === "complete")) { if (info.url) fromLibrary = false; refreshTab(); }
});
chrome.windows?.onFocusChanged?.addListener(() => refreshTab());

// ---------------- vistas ----------------
let currentView = "lesson";
function showView(v) {
  currentView = v;
  for (const [id, name] of [["#viewLesson", "lesson"], ["#viewLibrary", "library"], ["#viewSettings", "settings"]]) $(id).hidden = v !== name;
  $("#navLesson").classList.toggle("active", v === "lesson");
  $("#navLibrary").classList.toggle("active", v === "library");
  $("#navSettings").classList.toggle("active", v === "settings");
  if (v === "library") renderLibrary();
  if (v === "settings") fillSettings();
}
$("#navLesson").onclick = () => { fromLibrary = false; refreshTab(); showView("lesson"); };
$("#navLibrary").onclick = () => showView("library");
$("#navSettings").onclick = () => showView("settings");
$("#goSettings").onclick = () => showView("settings");

// ---------------- render de la clase ----------------
function render() {
  const isWeb = !!viewKey;
  $("#noLesson").hidden = isWeb;
  $("#lessonBox").hidden = !isWeb;
  if (!isWeb) return;

  const isCurrentTab = tab && lessonKey(tab.url || "") === viewKey;
  $("#lHost").textContent = lesson?.host || (tab ? new URL(tab.url).hostname.replace(/^www\./, "") : "");
  $("#lTitle").textContent = lesson ? displayTitle(lesson) : tab?.title || "Clase";
  $("#openLesson").hidden = isCurrentTab || !lesson;
  renderPlacement();

  const missing = missingSettings(settings);
  $("#setupBanner").hidden = !missing.length;
  $("#setupMissing").textContent = missing.join(" y ");

  const status = lesson?.status || "idle";
  const capturingThis = session && session.key === viewKey && !session.stopping;
  const capturingOther = session && session.key !== viewKey;
  const busy = ["finishing", "summarizing"].includes(status) || (session && session.key === viewKey && session.stopping);

  $("#liveBox").hidden = !capturingThis;
  $("#otherCapture").hidden = !capturingOther;
  $("#busyBox").hidden = !busy || capturingThis;
  $("#busyText").textContent = status === "summarizing" ? "Generando el resumen con IA…" : "Terminando de transcribir los últimos minutos…";
  $("#startBox").hidden = capturingThis || capturingOther || busy || !isCurrentTab;

  // Opciones de inicio
  const cov = lesson?.coverage || [];
  const dur = lesson?.duration || 0;
  const gap = firstGap(cov, dur);
  const hasSome = covered(cov) > 5;
  const complete_ = dur > 0 && gap == null;
  if (!$("#startBox").hidden) {
    $("#startBtn").classList.toggle("primary", !complete_);
    $("#startBox").classList.toggle("compact", complete_ && !!lesson?.summary && !$("#startBox").dataset.expanded);
    $("#startBtn").textContent = complete_ ? "↻ Volver a escuchar la clase" : hasSome ? "▶ Continuar transcribiendo" : "▶ Transcribir esta clase";
    $("#fromLabel").textContent = hasSome && !complete_ ? `Seguir desde ${fmt(gap ?? 0)} (lo que falta)` : "Desde el inicio";
    if (!$("#startBox").dataset.init || $("#startBox").dataset.key !== viewKey) {
      $("#optFromStart").checked = hasSome ? !complete_ : settings.fromStart;
      $("#optSpeed").value = String(settings.speed);
      $("#optTime").value = "";
      $("#startBox").dataset.init = "1"; $("#startBox").dataset.key = viewKey;
      delete $("#startBox").dataset.expanded;
      $("#startBox").classList.toggle("compact", complete_ && !!lesson?.summary);
    }
    $("#summarizeNowBtn").hidden = !(lesson?.transcript?.length && !lesson.summary);
  }

  if (capturingThis) renderLive(cov, dur);

  $("#errorBox").hidden = !(status === "error" && lesson?.error) && !startError;
  $("#errorBox").textContent = startError || lesson?.error || "";
  const errs = lesson?.errors || [];
  $("#chunkErrors").hidden = !(errs.length && (capturingThis || !lesson?.summary));
  $("#chunkErrors").textContent = errs.length ? `Algún tramo no se pudo transcribir: ${errs.at(-1)}` : "";

  const hasResult = !!(lesson?.transcript?.length || lesson?.summary);
  $("#result").hidden = !hasResult;
  if (hasResult) {
    const sj = JSON.stringify(lesson.summary) + frames.length + status;
    if (sj !== lastSummaryJson) {
      const appeared = lesson.summary && !lastSummaryJson.startsWith("{");
      lastSummaryJson = sj; renderSummary();
      if (appeared && lastTranscriptLen !== -1) showTab("summary");
    }
    if (lesson.transcript.length !== lastTranscriptLen) { lastTranscriptLen = lesson.transcript.length; renderTranscript(); }
    if ((lesson.chat || []).length !== lastChatLen) { lastChatLen = (lesson.chat || []).length; renderChat(); }
    $("#regenBtn").disabled = !lesson.transcript.length || status === "summarizing";
  }
}

function renderLive(cov, dur) {
  const on = !!live.recording && !live.manualPaused;
  $("#liveDot").classList.toggle("on", on);
  $("#liveText").textContent = live.manualPaused ? "En pausa"
    : on ? "Escuchando la clase"
    : live.mode === "waiting" ? "Buscando el reproductor…"
    : live.videoPaused ? "Video en pausa — dale play" : "Esperando el audio…";
  $("#liveTime").textContent = live.mode === "free" ? "" :
    `${fmt(live.videoT || 0)}${dur ? " / " + fmt(dur) : ""}${live.rate && live.rate !== 1 ? ` · ${String(live.rate).replace(".", ",")}×` : ""}`;
  $("#pauseBtn").textContent = live.manualPaused ? "Reanudar" : "Pausar";
  $("#freeMode").hidden = live.mode !== "free";
  // Incluye el tramo que se está grabando ahora mismo (aún no transcrito)
  if (live.recording && live.chunkStart != null && live.mode === "video" && (live.videoT || 0) > live.chunkStart) {
    cov = addInterval(cov, live.chunkStart, live.videoT);
  }
  const total = dur || Math.max(60, ...cov.map(([, b]) => b), live.videoT || 0);
  $("#covBar").innerHTML = cov.map(([a, b]) => `<i style="left:${(a / total) * 100}%;width:${Math.max(0.5, ((b - a) / total) * 100)}%"></i>`).join("") +
    (live.mode === "video" ? `<b style="left:${Math.min(99.5, ((live.videoT || 0) / total) * 100)}%"></b>` : "");
  const pct = coveragePct(cov, dur);
  const pending = live.pending ? ` · transcribiendo ${live.pending} tramo${live.pending > 1 ? "s" : ""}…` : "";
  $("#covText").textContent = (pct != null ? `${pct}% de la clase escuchado` : `${fmt(covered(cov))} escuchados`) + pending;
}

function renderSummary() {
  const s = lesson.summary;
  const el = $("#tab-summary");
  const frameStrip = frames.length
    ? `<h3>Capturas</h3><div class="frames">${frames.map((f) => `<figure data-t="${f.t}"><img src="${f.dataUrl}" alt="Captura en ${fmt(f.t)}"/><figcaption>${fmt(f.t)}</figcaption></figure>`).join("")}</div>` : "";
  if (!s) {
    el.innerHTML = `<p class="muted">${lesson.status === "summarizing" ? "Generando el resumen…" :
      session?.key === viewKey ? "El resumen se genera cuando termines. Mientras tanto, mira la transcripción en vivo." :
      "Todavía no hay resumen. Pulsa “Generar resumen” cuando tengas la transcripción."}</p>${frameStrip}`;
    return;
  }
  const done = doneTasks;
  const list = (title, items) => items?.length ? `<h3>${title}</h3><ul>${items.map((i) => `<li>${linkTs(esc(i))}</li>`).join("")}</ul>` : "";
  el.innerHTML = `
    ${s.tldr ? `<div class="tldr">${linkTs(esc(s.tldr))}</div>` : ""}
    ${s.summary ? `<h3>Resumen</h3><div class="md">${md(s.summary)}</div>` : ""}
    ${s.key_concepts.length ? `<h3>Conceptos clave</h3>${s.key_concepts.map((c) => `<div class="concept"><b>${esc(c.concept)}</b>${linkTs(esc(c.explanation || ""))}</div>`).join("")}` : ""}
    ${s.steps.length ? `<h3>Paso a paso</h3><ol>${s.steps.map((x) => `<li>${linkTs(esc(x))}</li>`).join("")}</ol>` : ""}
    ${s.action_items.length ? `<h3>Tareas para ti</h3><ul class="tasks">${s.action_items.map((a, i) => `
      <li class="${done[i] ? "done" : ""}"><input type="checkbox" data-i="${i}" ${done[i] ? "checked" : ""}/>
      <span><span class="txt">${esc(a.task)}</span>${tsLink(a.timestamp)}</span></li>`).join("")}</ul>` : ""}
    ${list("Recursos mencionados", s.resources)}
    ${s.quotes.length ? `<h3>Frases destacadas</h3>${s.quotes.map((q) => `<div class="quote">“${esc(q.text)}”${tsLink(q.timestamp)}</div>`).join("")}` : ""}
    ${s.chapters.length ? `<h3>Capítulos</h3>${s.chapters.map((c) => `<div class="chap"><a class="ts" data-t="${c.start}">${fmt(c.start)}</a><div><b>${esc(c.title)}</b><div class="muted">${esc(c.summary || "")}</div></div></div>`).join("")}` : ""}
    ${s.review_questions.length ? `<h3>Preguntas de repaso</h3>${s.review_questions.map((q) => `<details class="qa"><summary>${esc(q.q)}</summary><p>${linkTs(esc(q.a))}</p></details>`).join("")}` : ""}
    ${s.screen_notes ? `<h3>En pantalla</h3><div class="md">${md(s.screen_notes)}</div>` : ""}
    ${frameStrip}`;
}

let doneTasks = {};
async function loadDone() { doneTasks = (await chrome.storage.local.get("done:" + hashKey(viewKey || "")))["done:" + hashKey(viewKey || "")] || {}; }
$("#tab-summary").addEventListener("change", (e) => {
  if (!e.target.matches(".tasks input")) return;
  doneTasks[e.target.dataset.i] = e.target.checked;
  chrome.storage.local.set({ ["done:" + hashKey(viewKey)]: doneTasks });
  e.target.closest("li").classList.toggle("done", e.target.checked);
});

function renderTranscript() {
  const q = $("#tSearch").value.trim().toLowerCase();
  const segs = lesson.transcript || [];
  const re = q ? new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi") : null;
  // Se resalta sobre el texto original y se escapa cada trozo (no se rompen entidades como &amp;).
  const highlight = (text) => text.split(re).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join("");
  const box = $("#transcript");
  const nearBottom = box.getBoundingClientRect().bottom - window.innerHeight < 80;
  box.innerHTML = segs.length ? segs.map((s) => {
    if (q && !s.text.toLowerCase().includes(q)) return "";
    return `<div class="seg"><a class="ts" data-t="${s.start}">${fmt(s.start)}</a><div>${re ? highlight(s.text) : esc(s.text)}</div></div>`;
  }).join("") || `<p class="muted">Sin resultados.</p>` : `<p class="muted">La transcripción aparecerá aquí cada pocos minutos.</p>`;
  if (session?.key === viewKey && !q && nearBottom && activeTab === "transcript") window.scrollTo(0, document.body.scrollHeight);
}
$("#tSearch").addEventListener("input", () => lesson && renderTranscript());

function renderChat() {
  const msgs = lesson.chat || [];
  $("#chatLog").innerHTML = msgs.length
    ? msgs.map((m) => `<div class="msg ${m.role}">${m.role === "assistant" ? linkTs(esc(m.text)) : esc(m.text)}</div>`).join("")
    : `<p class="muted">Pregunta lo que no te quedó claro: “¿Qué herramienta recomendó para…?”, “Explícame de nuevo el paso 3”, “¿En qué minuto habla de precios?”</p>`;
}

// ---------------- tabs del resultado ----------------
function showTab(name) {
  activeTab = name;
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  ["summary", "transcript", "ask"].forEach((n) => ($(`#tab-${n}`).hidden = n !== name));
}
document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));

// ---------------- saltar al minuto ----------------
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-t]");
  if (!el || !$("#viewLesson").contains(el)) return;
  e.preventDefault();
  const t = Number(el.dataset.t);
  if (!tab || lessonKey(tab.url || "") !== viewKey) return toast("Abre esta clase para saltar a ese minuto.");
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "seek", t });
  } catch {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] }).catch(() => {});
    chrome.tabs.sendMessage(tab.id, { type: "seek", t }).catch(() => toast("No encontré el reproductor en esta página."));
  }
});

// ---------------- acciones ----------------
$("#startBtn").onclick = async () => {
  if ($("#startBox").classList.contains("compact")) {
    $("#startBox").dataset.expanded = "1"; $("#startBox").classList.remove("compact"); return;
  }
  const missing = missingSettings(settings);
  if (missing.length) { toast(`Primero configura ${missing.join(" y ")}.`); return showView("settings"); }
  const rate = Number($("#optSpeed").value);
  const fromStart = $("#optFromStart").checked;
  const cov = lesson?.coverage || [];
  const hasSome = covered(cov) > 5;
  const gap = firstGap(cov, lesson?.duration || 0);
  const typed = $("#optTime").value.trim();
  const fromTime = parseClock(typed);
  if (typed && fromTime == null) { toast("Escribe el minuto así: 12 o 12:30 (o 1:02:30)."); $("#optTime").focus(); return; }
  const dur = lesson?.duration || 0;
  if (fromTime != null && dur > 0 && fromTime >= dur) { toast(`La clase dura ${fmt(dur)}. Elige un minuto anterior.`); $("#optTime").focus(); return; }
  // Un minuto escrito manda sobre «Desde el inicio» / «Seguir desde».
  const seekTo = fromTime != null ? fromTime : fromStart ? (hasSome && gap != null ? gap : 0) : null;
  await chrome.storage.local.set({ settings: { ...settings, speed: rate, fromStart: hasSome ? settings.fromStart : fromStart } });
  startError = "";
  $("#startBtn").disabled = true;
  const r = await send({ type: "start", tabId: tab.id, seekTo, rate }).catch((e) => ({ ok: false, error: e.message }));
  $("#startBtn").disabled = false;
  if (!r?.ok) { startError = r?.error || "No se pudo empezar."; render(); }
  else { $("#optTime").value = ""; showTab("transcript"); } // el minuto escrito vale solo para esta vez
};
// «Desde el inicio» y «desde el minuto» se excluyen: elegir uno desmarca el otro.
$("#optTime").oninput = () => { if ($("#optTime").value.trim()) $("#optFromStart").checked = false; };
$("#optFromStart").onchange = () => { if ($("#optFromStart").checked) $("#optTime").value = ""; };
$("#optTime").onkeydown = (e) => { if (e.key === "Enter") $("#startBtn").click(); };
$("#summarizeNowBtn").onclick = () => send({ type: "summarize", key: viewKey });
$("#pauseBtn").onclick = () => send({ type: "pause", paused: !live.manualPaused });
$("#stopBtn").onclick = () => { send({ type: "stop" }); showTab("summary"); };
$("#cancelBtn").onclick = () => send({ type: "cancel" }); // guarda lo transcrito, sin resumen
$("#regenBtn").onclick = () => { send({ type: "summarize", key: viewKey }); showTab("summary"); };
$("#gotoCapture").onclick = async () => {
  if (!session) return;
  await chrome.tabs.update(session.tabId, { active: true });
  await chrome.windows.update(session.windowId, { focused: true }).catch(() => {});
};
$("#openLesson").onclick = () => lesson && tab && chrome.tabs.update(tab.id, { url: lesson.url });

$("#copyBtn").onclick = async () => {
  try { await navigator.clipboard.writeText(toMarkdown(lesson, { withTranscript: false, withChat: false })); toast("Apuntes copiados"); }
  catch { toast("No se pudo copiar"); }
};
function downloadMarkdown(title, text) {
  const name = String(title || "").replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 80) || "clase";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  a.download = name + ".md";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$("#exportBtn").onclick = () => downloadMarkdown(displayTitle(lesson), toMarkdown(lesson));
$("#deleteBtn").onclick = async () => {
  if (!confirm("¿Borrar la transcripción y el resumen de esta clase?")) return;
  const r = await send({ type: "delete", key: viewKey }).catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) return toast(r?.error || "No se pudo borrar.");
  resetRenderCache();
  if (fromLibrary) { fromLibrary = false; showView("library"); }
  refreshTab();
};

$("#askForm").onsubmit = async (e) => {
  e.preventDefault();
  const q = $("#askInput").value.trim();
  if (!q || !lesson?.transcript?.length) return;
  $("#askInput").value = "";
  const log = $("#chatLog");
  log.querySelector("p.muted")?.remove();
  log.insertAdjacentHTML("beforeend", `<div class="msg user">${esc(q)}</div><div class="msg assistant pending">Pensando…</div>`);
  try {
    const answer = await askLesson(settings, lesson, q);
    await send({ type: "append-chat", key: viewKey, messages: [{ role: "user", text: q }, { role: "assistant", text: answer }] });
  } catch (err) {
    log.querySelector(".pending").outerHTML = `<div class="msg assistant">⚠️ ${esc(err.message)}</div>`;
  }
};

// ---------------- curso, módulo y número de la clase ----------------
const getIndex = async () => (await chrome.storage.local.get("index")).index || [];
const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
const fillDatalist = (sel, values) => { $(sel).innerHTML = values.map((v) => `<option value="${esc(v)}"></option>`).join(""); };

function renderPlacement() {
  const btn = $("#placeBtn");
  btn.hidden = !lesson || !$("#placeForm").hidden; // solo para clases ya guardadas
  $("#titleBtn").hidden = btn.hidden;
  if (!lesson) { $("#placeForm").hidden = true; return; }
  btn.textContent = lesson.course
    ? `📚 ${[lesson.course, lesson.module && moduleLabel(lesson.module, lesson.moduleOrder), lesson.order ? `Clase ${lesson.order}` : ""].filter(Boolean).join(" › ")}  ✏️`
    : "＋ Asignar a un curso";
}

// Clases de otros (el índice sin la que se está editando), para proponer módulo y número.
let placeIndex = [];
async function openPlacement(focus = "#pCourse") {
  placeIndex = (await getIndex()).filter((x) => x.key !== viewKey);
  const sug = lesson.course ? null : suggestPlacement(placeIndex, lesson.courseHint);
  $("#pTitle").value = displayTitle(lesson);
  $("#pCourse").value = lesson.course || sug?.course || "";
  $("#pModule").value = lesson.module || sug?.module || "";
  $("#pModOrder").value = lesson.moduleOrder || sug?.moduleOrder || "";
  $("#pOrder").value = lesson.order || sug?.order || "";
  fillDatalist("#courseList", uniq(placeIndex.map((x) => x.course)));
  refreshModules();
  $("#placeForm").hidden = false;
  $("#placeBtn").hidden = true;
  $("#titleBtn").hidden = true;
  $(focus).focus();
}
function closePlacement() { $("#placeForm").hidden = true; renderPlacement(); }
function refreshModules() {
  const course = $("#pCourse").value.trim();
  fillDatalist("#moduleList", uniq(placeIndex.filter((x) => x.course === course).map((x) => x.module)));
}
// Número del módulo: el que ya tiene en otras clases o, si es un módulo nuevo, el siguiente del curso.
function proposeModuleOrder(course, module) {
  $("#pModOrder").value = module ? moduleOrderOf(placeIndex, course, module) ?? nextModuleOrder(placeIndex, course) : "";
}
// Al elegir un curso se propone su último módulo usado y los números; el alumno puede cambiarlos.
$("#pCourse").addEventListener("change", () => {
  refreshModules();
  const course = $("#pCourse").value.trim();
  const last = placeIndex.filter((x) => x.course === course).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (last && !$("#pModule").value.trim()) $("#pModule").value = last.module || "";
  const module = $("#pModule").value.trim();
  if (course && !$("#pModOrder").value) proposeModuleOrder(course, module);
  if (course && !$("#pOrder").value) $("#pOrder").value = nextOrder(placeIndex, course, module);
});
$("#pModule").addEventListener("change", () => {
  const course = $("#pCourse").value.trim();
  if (!course) return;
  const module = $("#pModule").value.trim();
  proposeModuleOrder(course, module);
  $("#pOrder").value = nextOrder(placeIndex, course, module);
});
$("#placeBtn").onclick = () => openPlacement();
$("#titleBtn").onclick = () => openPlacement("#pTitle");
$("#placeCancel").onclick = closePlacement;
$("#placeClear").onclick = async () => {
  await send({ type: "classify", key: viewKey, course: "" });
  closePlacement();
};
$("#placeForm").onsubmit = async (e) => {
  e.preventDefault();
  // Sin curso se puede guardar solo el título.
  const r = await send({ type: "classify", key: viewKey, title: $("#pTitle").value,
    course: $("#pCourse").value, module: $("#pModule").value, moduleOrder: $("#pModOrder").value, order: $("#pOrder").value })
    .catch((err) => ({ ok: false, error: err.message }));
  if (!r?.ok) return toast(r?.error || "No se pudo guardar.");
  closePlacement();
};

// ---------------- biblioteca ----------------
// Cursos plegados y curso elegido en el filtro: se recuerdan entre aperturas del panel.
const collapsed = new Set();
let libCourse = "", libUiLoaded = false;
async function loadLibUi() {
  if (libUiLoaded) return;
  const { libUi = {} } = await chrome.storage.local.get("libUi");
  (libUi.collapsed || []).forEach((c) => collapsed.add(c));
  libCourse = libUi.course || "";
  libUiLoaded = true;
}
const saveLibUi = () => chrome.storage.local.set({ libUi: { collapsed: [...collapsed], course: libCourse } });
const STATUS_LABELS = { partial: "Incompleta", capturing: "Escuchando", finishing: "Terminando", summarizing: "Resumiendo", error: "Error" };

function libraryItem(x) {
  return `<li data-key="${esc(x.key)}">
      <div class="t">${x.order && x.course ? `<span class="num">${x.order}.</span>` : ""}${esc(x.title)}</div>
      <div class="m">${esc(x.host)} · ${new Date(x.updatedAt).toLocaleDateString("es", { dateStyle: "medium" })}
        ${x.duration ? `· ${fmt(x.duration)}` : ""}${STATUS_LABELS[x.status] ? `<span class="badge ${x.status}">${STATUS_LABELS[x.status]}</span>` : ""}</div>
      ${x.tldr ? `<div class="d">${esc(x.tldr.replace(/\s*\[(?:\d{1,2}:)?\d{1,2}:\d{2}\]/g, ""))}</div>` : ""}</li>`;
}

function courseSection(g, searching) {
  const isCourse = g.course !== UNCLASSIFIED;
  const done = g.modules.reduce((n, m) => n + m.lessons.filter((l) => l.tldr).length, 0);
  const closed = !searching && collapsed.has(g.course);
  const tools = isCourse
    ? `<button class="mini" data-act="rename-course" title="Cambiar el nombre del curso">✏️</button>
       <button class="mini" data-act="export-course" title="Descargar los apuntes de todo el curso">⬇ .md</button>`
    : "";
  const modules = g.modules.map((m) => `
      ${isCourse && m.module ? `<div class="module-h">${esc(moduleLabel(m.module, m.moduleOrder))}
        <button class="mini" data-act="number-module" data-module="${esc(m.module)}" title="Cambiar el número del módulo">#</button>
        <button class="mini" data-act="rename-module" data-module="${esc(m.module)}" title="Cambiar el nombre del módulo">✏️</button></div>` : ""}
      <ul class="library">${m.lessons.map(libraryItem).join("")}</ul>`).join("");
  return `<section class="course${closed ? " closed" : ""}" data-course="${esc(g.course)}">
    <div class="course-h" data-act="fold"><span class="fold">${closed ? "▸" : "▾"}</span><span class="cname">${esc(g.course)}</span>
      <span class="count">${g.count} ${g.count === 1 ? "clase" : "clases"}${isCourse ? ` · ${done} con resumen` : ""}</span>
      <span class="sp"></span>${tools}</div>
    <div class="course-b">${modules}</div></section>`;
}

// Filtro por curso: «Todos los cursos» o uno solo (con su número de clases).
function renderCourseFilter(all) {
  if (libCourse && !all.some((g) => g.course === libCourse)) libCourse = "";
  const courses = all.filter((g) => g.course !== UNCLASSIFIED).length;
  $("#libCourse").innerHTML = `<option value="">Todos los cursos (${courses})</option>`
    + all.map((g) => `<option value="${esc(g.course)}">${esc(g.course)} (${g.count})</option>`).join("");
  $("#libCourse").value = libCourse;
}

async function renderLibrary() {
  await loadLibUi();
  const index = await getIndex();
  const all = groupLibrary(index);
  renderCourseFilter(all);
  const q = $("#libSearch").value.trim().toLowerCase();
  const hits = index.filter((x) => (!libCourse || (x.course || UNCLASSIFIED) === libCourse)
    && (!q || `${x.title} ${x.tldr} ${x.host} ${x.course || ""} ${x.module || ""}`.toLowerCase().includes(q)));
  const groups = groupLibrary(hits);
  $("#library").innerHTML = groups.length
    ? groups.map((g) => courseSection(g, !!q)).join("")
    : `<p class="muted">${index.length ? "Ninguna clase coincide con la búsqueda." : "Todavía no tienes clases transcritas."}</p>`;
  const allClosed = groups.length > 0 && groups.every((g) => collapsed.has(g.course));
  $("#libFold").textContent = allClosed ? "▾ Desplegar todo" : "▸ Plegar todo";
  $("#libFold").hidden = !groups.length || !!q;
}

$("#libCourse").onchange = () => { libCourse = $("#libCourse").value; saveLibUi(); renderLibrary(); };
$("#libFold").onclick = async () => {
  const shown = groupLibrary(await getIndex()).map((g) => g.course).filter((c) => !libCourse || c === libCourse);
  const allClosed = shown.every((c) => collapsed.has(c));
  shown.forEach((c) => (allClosed ? collapsed.delete(c) : collapsed.add(c)));
  saveLibUi();
  renderLibrary();
};

async function exportCourse(course) {
  const keys = (await getIndex()).filter((x) => x.course === course).map((x) => lid(x.key));
  const stored = await chrome.storage.local.get(keys);
  const lessons = keys.map((k) => stored[k]).filter(Boolean);
  if (!lessons.length) return toast("Este curso no tiene clases guardadas.");
  downloadMarkdown(course, courseMarkdown(course, lessons));
  const missing = lessons.filter((l) => !l.summary).length;
  toast(missing ? `Curso descargado. ${missing} ${missing === 1 ? "clase aún no tiene" : "clases aún no tienen"} resumen.` : "Curso descargado");
}

async function renameFromLibrary(course, module) {
  const current = module ?? course;
  const to = prompt(module != null ? `Nuevo nombre del módulo «${module}»:` : `Nuevo nombre del curso «${course}»:`, current);
  if (to == null || !to.trim() || to.trim() === current) return;
  if (module == null && collapsed.delete(course)) { collapsed.add(to.trim()); saveLibUi(); }
  if (module == null && libCourse === course) { libCourse = to.trim(); saveLibUi(); }
  const r = await send({ type: "rename", course, module, to }).catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) toast(r?.error || "No se pudo cambiar el nombre.");
}

async function numberModule(course, module) {
  const answer = prompt(`Número del módulo «${module}» (1, 2, 3…). Déjalo vacío para quitarlo:`);
  if (answer == null) return;
  const n = answer.trim() === "" ? null : Number(answer);
  if (n !== null && !(Number.isInteger(n) && n > 0)) return toast("Escribe un número entero: 1, 2, 3…");
  const r = await send({ type: "module-order", course, module, moduleOrder: n }).catch((e) => ({ ok: false, error: e.message }));
  if (!r?.ok) toast(r?.error || "No se pudo cambiar el número.");
}

$("#libSearch").oninput = renderLibrary;
$("#library").onclick = async (e) => {
  const act = e.target.closest("[data-act]");
  const section = e.target.closest("section.course");
  const course = section?.dataset.course;
  if (act?.dataset.act === "export-course") return exportCourse(course);
  if (act?.dataset.act === "rename-course") return renameFromLibrary(course);
  if (act?.dataset.act === "rename-module") return renameFromLibrary(course, act.dataset.module);
  if (act?.dataset.act === "number-module") return numberModule(course, act.dataset.module);
  if (act?.dataset.act === "fold") {
    if (collapsed.has(course)) collapsed.delete(course); else collapsed.add(course);
    saveLibUi();
    return renderLibrary();
  }
  const li = e.target.closest("li[data-key]");
  if (!li) return;
  viewKey = li.dataset.key;
  fromLibrary = !(tab && lessonKey(tab.url || "") === viewKey);
  resetRenderCache();
  await loadDone();
  await loadAll();
  showView("lesson");
  showTab("summary");
};

// ---------------- ajustes ----------------
function fillSelect(sel, presets) {
  sel.innerHTML = Object.entries(presets).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("");
}
fillSelect($("#sttProvider"), STT_PRESETS);
fillSelect($("#llmProvider"), LLM_PRESETS);

const KEY_HINTS = {
  stt: {
    groq: 'Gratis y sin tarjeta: entra con tu cuenta de Google en <a href="https://console.groq.com/keys" target="_blank">console.groq.com/keys</a> y pulsa «Create API Key». El plan gratis transcribe unas 8 horas de audio al día.',
    openai: 'Crea una clave en <a href="https://platform.openai.com/api-keys" target="_blank">platform.openai.com</a>.',
    gemini: 'Gratis y sin tarjeta: crea la clave en <a href="https://aistudio.google.com/apikey" target="_blank">aistudio.google.com/apikey</a>. Puedes usar la misma clave del resumen (déjala vacía aquí si ya la pusiste abajo). Usa el modelo Lite, que tiene más cupo diario; los minutos son algo menos precisos que con Groq.',
    custom: "Cualquier servidor compatible con /audio/transcriptions de OpenAI (p. ej. un Whisper local).",
  },
  llm: {
    gemini: 'Gratis y sin tarjeta: entra con tu cuenta de Google en <a href="https://aistudio.google.com/apikey" target="_blank">aistudio.google.com/apikey</a> y pulsa «Create API key». Lee también las capturas. El modelo se elige solo; si agotas el cupo diario se usa el modelo Lite.',
    nvidia: 'Crea una clave en <a href="https://build.nvidia.com" target="_blank">build.nvidia.com</a> (créditos gratis limitados). No lee las capturas de pantalla.',
    anthropic: 'Crea una clave en <a href="https://console.anthropic.com" target="_blank">console.anthropic.com</a>. Claude también lee las capturas de pantalla.',
    openai: 'Crea una clave en <a href="https://platform.openai.com/api-keys" target="_blank">platform.openai.com</a>.',
    groq: "Puedes usar la misma clave de Groq de la transcripción. No lee capturas y su cupo gratis por minuto es bajo: sirve para clases cortas.",
    custom: "Ollama en tu PC: inicia Ollama con OLLAMA_ORIGINS=chrome-extension://* para permitir la extensión.",
  },
};
function updateHints() {
  const f = $("#settingsForm");
  const sp = f.sttProvider.value, lp = f.llmProvider.value;
  $("#sttHint").innerHTML = KEY_HINTS.stt[sp];
  $("#llmHint").innerHTML = KEY_HINTS.llm[lp];
  f.sttModel.placeholder = STT_PRESETS[sp].model === "auto" ? "automático (el mejor gratuito)" : STT_PRESETS[sp].model; f.sttBase.placeholder = STT_PRESETS[sp].base;
  f.llmModel.placeholder = LLM_PRESETS[lp].model === "auto" ? "automático (el mejor gratuito)" : LLM_PRESETS[lp].model; f.llmBase.placeholder = LLM_PRESETS[lp].base;
}
$("#sttProvider").onchange = updateHints;
$("#llmProvider").onchange = updateHints;

function fillSettings() {
  const f = $("#settingsForm");
  for (const [k, v] of Object.entries(settings)) {
    const el = f.elements[k];
    if (!el) continue;
    if (el.type === "checkbox") el.checked = !!v; else el.value = v ?? "";
  }
  updateHints();
  $("#testResult").textContent = "";
}
function readSettings() {
  const f = $("#settingsForm");
  const out = { ...settings };
  for (const el of f.elements) {
    if (!el.name) continue;
    out[el.name] = el.type === "checkbox" ? el.checked : el.value.trim();
  }
  // Si transcripción y resumen usan el mismo servicio, basta con escribir la clave una vez.
  if (out.llmProvider === out.sttProvider) {
    if (!out.llmKey) out.llmKey = out.sttKey;
    if (!out.sttKey) out.sttKey = out.llmKey;
  }
  return out;
}
// Las URLs personalizadas (otro servidor de Whisper, Ollama remoto, OpenRouter…) necesitan permiso de acceso.
async function requestCustomHosts(s) {
  const origins = [s.sttBase, s.llmBase].filter(Boolean).map((u) => {
    try { return new URL(u).origin + "/*"; } catch { return null; }
  }).filter(Boolean);
  if (!origins.length) return true;
  // Se pide sin esperas previas: Chrome exige que la llamada siga al clic del usuario.
  return chrome.permissions.request({ origins }).catch(() => false);
}

$("#settingsForm").onsubmit = async (e) => {
  e.preventDefault();
  const next = readSettings();
  if (!(await requestCustomHosts(next))) toast("Sin permiso para la URL personalizada: puede que no funcione.");
  settings = next;
  await chrome.storage.local.set({ settings });
  toast("Ajustes guardados");
  showView("lesson");
  render();
};
$("#testBtn").onclick = async () => {
  const s = readSettings();
  const out = $("#testResult");
  out.textContent = "Probando…";
  const res = [];
  try { await transcribeBlob(silentWav(), s); res.push("✅ Transcripción OK"); }
  catch (e) { res.push("❌ Transcripción: " + e.message); }
  try { await complete(s, "Responde solo: OK", "Prueba", [], 10); res.push("✅ Resumen OK"); }
  catch (e) { res.push("❌ Resumen: " + e.message); }
  out.textContent = res.join("\n");
  out.style.whiteSpace = "pre-wrap";
};
function silentWav(sec = 1, rate = 16000) {
  const n = sec * rate, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  return new Blob([buf], { type: "audio/wav" });
}

// ---------------- inicio ----------------
(async () => {
  await loadSettings();
  await refreshTab();
  await loadDone();
  showView(missingSettings(settings).length && !lesson ? "settings" : "lesson");
})();
