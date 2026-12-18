// Funciones puras compartidas (sin APIs de Chrome): fáciles de probar con Node.
// Ninguna modifica sus argumentos: siempre devuelven valores nuevos.

export function fmt(sec = 0) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const p = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

// "1:02:03" → 3723, "12:34" → 754
export function parseTs(t) {
  return String(t).split(":").reduce((acc, n) => acc * 60 + Number(n), 0);
}

// Minuto que escribe el alumno para empezar: "12" (minutos), "12:30" o "1:02:30".
// Devuelve segundos, o null si está vacío o no es un tiempo válido.
export function parseClock(text) {
  const t = String(text ?? "").trim();
  if (!/^\d+(:\d{1,2}){0,2}$/.test(t)) return null;
  const parts = t.split(":").map(Number);
  if (parts.slice(1).some((n) => n >= 60)) return null;
  return parts.length === 1 ? parts[0] * 60 : parts.reduce((acc, n) => acc * 60 + n, 0);
}

// ---------- identificador de la clase ----------
// Se quita el #hash y los parámetros de campañas o de posición, pero se conservan
// los que identifican la lección (Skool usa ?md=..., otras plataformas ?lesson=...).
const NOISE_PARAMS = /^(utm_.*|fbclid|gclid|mc_eid|ref|t|time|start|autoplay)$/i;

const YOUTUBE_HOST = /^(www\.|m\.)?youtube\.com$/i;
const YOUTUBE_ID = /^[\w-]{6,}$/;

// En YouTube la clase es el video: da igual si se abrió desde una lista (&list=), un enlace corto
// (youtu.be), Shorts o un directo. Devuelve null si la URL no es un video de YouTube.
function youtubeVideoId(u) {
  if (/^youtu\.be$/i.test(u.host)) return u.pathname.split("/")[1] || null;
  if (!YOUTUBE_HOST.test(u.host)) return null;
  if (u.pathname === "/watch") return u.searchParams.get("v");
  const m = u.pathname.match(/^\/(shorts|live|embed)\/([^/]+)/);
  return m ? m[2] : null;
}

export function lessonKey(url) {
  try {
    const u = new URL(url);
    const yt = youtubeVideoId(u);
    if (yt && YOUTUBE_ID.test(yt)) return `https://youtube.com/watch?v=${yt}`;
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) {
      if (NOISE_PARAMS.test(k)) u.searchParams.delete(k);
    }
    u.searchParams.sort();
    const host = u.host.replace(/^www\./, "");
    return `${u.protocol}//${host}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url;
  }
}

// Hash corto FNV-1a para usar en las claves de almacenamiento.
export function hashKey(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

// ---------- intervalos de cobertura (segundos del video ya escuchados) ----------
const JOIN_GAP = 1; // huecos de menos de 1 s se consideran continuos

export function addInterval(list, a, b) {
  const all = [...(list || []), [a, b]]
    .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && y > x)
    .map(([x, y]) => [x, y])
    .sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const [x, y] of all) {
    const last = out[out.length - 1];
    if (last && x <= last[1] + JOIN_GAP) out[out.length - 1] = [last[0], Math.max(last[1], y)];
    else out.push([x, y]);
  }
  return out;
}

export function covered(list) {
  return (list || []).reduce((acc, [a, b]) => acc + (b - a), 0);
}

export function coveragePct(list, duration) {
  if (!duration) return null;
  return Math.min(100, Math.round((covered(list) / duration) * 100));
}

export const isInside = (list, t) => (list || []).some(([a, b]) => t >= a && t <= b);

// Primer segundo de la clase que aún no se ha escuchado.
// null = la clase está completa. Sin duración conocida, devuelve el final de lo escuchado.
const GAP_TOLERANCE = 5;
export function firstGap(list, duration) {
  let t = 0;
  for (const [a, b] of list || []) {
    if (a > t + GAP_TOLERANCE) return t;
    t = Math.max(t, b);
  }
  if (!duration) return t;
  return t < duration - GAP_TOLERANCE ? t : null;
}

// Une un tramo recién transcrito a la clase y devuelve una clase nueva.
// Si el tramo repite una parte ya transcrita (el alumno retrocedió), se descartan
// las frases cuyo punto medio ya estaba cubierto.
export function mergeChunk(lesson, chunk) {
  const prevCov = lesson.coverage || [];
  const fresh = (chunk.segments || []).filter((s) => !isInside(prevCov, (s.start + s.end) / 2));
  return {
    ...lesson,
    transcript: [...(lesson.transcript || []), ...fresh].sort((a, b) => a.start - b.start),
    coverage: addInterval(prevCov, chunk.videoStart, chunk.videoEnd),
  };
}

// Convierte los segmentos de Whisper (tiempo del audio del tramo) a tiempo del video:
// tiempoVideo = videoStart + tiempoAudio × velocidad.
// Filtra frases inventadas en silencios y repeticiones en bucle.
export function mapSegments(apiSegments, videoStart, rate = 1) {
  const out = [];
  for (const s of apiSegments || []) {
    const text = String(s.text || "").trim();
    if (!text || isHallucination(text)) continue;
    if (out.length && out[out.length - 1].text === text) continue; // Whisper a veces repite en bucle
    out.push({
      start: round2(videoStart + Number(s.start || 0) * rate),
      end: round2(videoStart + Number(s.end || 0) * rate),
      text,
    });
  }
  return out;
}
const round2 = (n) => Math.round(n * 100) / 100;

// Frases que Whisper suele "inventar" en silencios o con música.
const HALLUCINATIONS = [
  /^(¡)?(muchas )?gracias( por (ver|vernos|mirar|su atención)( (el|este) (video|vídeo))?)?[.!¡]*$/i,
  /^subt[ií]tulos (realizados|hechos|creados)? ?por.*$/i,
  /^subt[ií]tulos? por la comunidad de amara.*$/i,
  /^(¡)?suscr[ií]bete.*$/i,
  /^(thanks|thank you)( (so much|very much))?( for watching)?[.!]*$/i,
  /^\[?(m[uú]sica|music|aplausos|silencio|risas)\]?[.!]*$/i,
  /^[\s\p{P}\p{S}]*$/u,
];
export function isHallucination(t) {
  return HALLUCINATIONS.some((r) => r.test(String(t).trim()));
}

export function transcriptText(segments) {
  return (segments || []).map((s) => `[${fmt(s.start)}] ${s.text}`).join("\n");
}

// Divide un texto largo por líneas en partes de como máximo maxLen caracteres.
export function splitText(text, maxLen) {
  const parts = [];
  let cur = "";
  for (const line of String(text).split("\n")) {
    if (cur && cur.length + line.length + 1 > maxLen) { parts.push(cur); cur = ""; }
    cur += (cur ? "\n" : "") + line;
  }
  if (cur) parts.push(cur);
  return parts;
}

// Toma como máximo n elementos repartidos uniformemente.
export function spread(arr, n) {
  if (!arr || arr.length <= n) return arr || [];
  return Array.from({ length: n }, (_, i) => arr[Math.floor((i * arr.length) / n)]);
}

// Aviso para el modelo si la clase no se transcribió completa.
export const PARTIAL_THRESHOLD = 0.85;
export function partialNotice(coverage, duration) {
  if (!duration) return "";
  const ratio = covered(coverage) / duration;
  if (ratio >= PARTIAL_THRESHOLD) return "";
  return `AVISO: solo se transcribió el ${Math.round(ratio * 100)} % de la clase. ` +
    "Resume únicamente lo disponible y no completes las partes que faltan.\n";
}

// ---------- Markdown ----------
// Preguntas y respuestas de «Pregúntale», cada respuesta debajo de su pregunta.
function chatMarkdown(chat) {
  const lines = ["## Preguntas a Cursoteca", ""];
  for (const m of chat) {
    lines.push(m.role === "user" ? `**Pregunta:** ${m.text}` : m.text, "");
  }
  return lines;
}

// Título que se muestra: el que puso el alumno, si no el de la IA y si no el de la pestaña.
const autoTitle = (l) => l?.summary?.title || l?.title || "";
export const displayTitle = (l) => l?.customTitle || autoTitle(l) || "Clase";
// Título que escribe el alumno: vacío o igual al automático significa «usar el automático».
export function cleanTitle(text, lesson) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return t && t !== autoTitle(lesson) ? t : "";
}

// Nombre de archivo seguro a partir del título (sin símbolos que Windows o macOS rechazan).
export const safeFileName = (title) =>
  String(title || "").replace(/[^\p{L}\p{N} _.-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 80) || "clase";

export function toMarkdown(lesson, { withTranscript = true, withChat = true } = {}) {
  const s = lesson.summary || {};
  const ts = (t) => (t != null ? ` (${fmt(t)})` : "");
  const out = [`# ${displayTitle(lesson)}`, "", `Clase: ${lesson.url}`, ""];
  if (s.tldr) out.push(`> ${s.tldr}`, "");
  if (s.summary) out.push("## Resumen", "", s.summary, "");
  if (s.key_concepts?.length) {
    out.push("## Conceptos clave", "", ...s.key_concepts.map((c) => `- **${c.concept}:** ${c.explanation}`), "");
  }
  if (s.steps?.length) out.push("## Paso a paso", "", ...s.steps.map((x, i) => `${i + 1}. ${x}`), "");
  if (s.action_items?.length) {
    out.push("## Tareas para ti", "", ...s.action_items.map((a) => `- [ ] ${a.task}${ts(a.timestamp)}`), "");
  }
  if (s.resources?.length) out.push("## Recursos mencionados", "", ...s.resources.map((r) => `- ${r}`), "");
  if (s.quotes?.length) out.push("## Frases destacadas", "", ...s.quotes.map((q) => `- “${q.text}”${ts(q.timestamp)}`), "");
  if (s.chapters?.length) {
    out.push("## Capítulos", "", ...s.chapters.map((c) => `- **${fmt(c.start)}** ${c.title}${c.summary ? ` — ${c.summary}` : ""}`), "");
  }
  if (s.review_questions?.length) {
    out.push("## Preguntas de repaso", "", ...s.review_questions.map((q) => `- **${q.q}**\n  ${q.a}`), "");
  }
  if (s.screen_notes) out.push("## En pantalla", "", s.screen_notes, "");
  if (withChat && lesson.chat?.length) out.push(...chatMarkdown(lesson.chat));
  if (withTranscript && lesson.transcript?.length) out.push("## Transcripción", "", transcriptText(lesson.transcript), "");
  return out.join("\n");
}

// ---------- JSON del resumen ----------
export const INVALID_SUMMARY = "La IA no devolvió un resumen válido. Prueba «Regenerar resumen».";

export function parseJson(raw) {
  // Algunos modelos escriben su razonamiento y cierran con </think> (sin la etiqueta de apertura).
  const text = String(raw || "").split("</think>").at(-1);
  const fenced = text.match(/```(?:json)?\s*(\{[\s\S]*\})\s*```/);
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  const candidate = fenced ? fenced[1] : start >= 0 && end > start ? text.slice(start, end + 1) : "";
  for (const attempt of [candidate, repairJson(candidate)]) {
    try {
      const parsed = JSON.parse(attempt);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch { /* se prueba la versión reparada */ }
  }
  throw new Error(INVALID_SUMMARY);
}

// Arregla los fallos típicos de los modelos: saltos de línea o tabuladores sin escapar dentro
// de los textos y comas sobrantes antes de } o ]. No toca lo que está dentro de un texto.
function repairJson(s) {
  const ESCAPES = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };
  let out = "", inString = false, escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      out += ESCAPES[c] ?? c;
      continue;
    }
    if (c === '"') inString = true;
    if (c === ",") {
      const next = s.slice(i + 1).match(/^\s*([}\]])/);
      if (next) continue;
    }
    out += c;
  }
  return out;
}

const toNum = (v) => {
  if (v == null || v === "") return null;
  if (typeof v === "string" && v.includes(":")) return parseTs(v); // "12:34" en vez de segundos
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const str = (v) => (v == null ? "" : String(v).trim());
const arr = (v) => (Array.isArray(v) ? v : []);

// Devuelve un resumen con la forma esperada aunque el modelo se salte campos o mezcle tipos.
export function normalizeSummary(d = {}) {
  return {
    title: str(d.title),
    tldr: str(d.tldr),
    summary: str(d.summary),
    key_concepts: arr(d.key_concepts)
      .map((c) => (typeof c === "string" ? { concept: c, explanation: "" } : { concept: str(c?.concept), explanation: str(c?.explanation) }))
      .filter((c) => c.concept),
    steps: arr(d.steps).map(str).filter(Boolean),
    action_items: arr(d.action_items)
      .map((a) => (typeof a === "string" ? { task: a.trim(), timestamp: null } : { task: str(a?.task), timestamp: toNum(a?.timestamp) }))
      .filter((a) => a.task),
    resources: arr(d.resources).map((r) => (typeof r === "string" ? r : str(r?.name || r?.title || r?.url))).map(str).filter(Boolean),
    quotes: arr(d.quotes)
      .map((q) => (typeof q === "string" ? { text: q.trim(), timestamp: null } : { text: str(q?.text), timestamp: toNum(q?.timestamp) }))
      .filter((q) => q.text),
    chapters: arr(d.chapters)
      .map((c) => ({ start: toNum(c?.start) ?? 0, title: str(c?.title), summary: str(c?.summary) }))
      .filter((c) => c.title)
      .sort((a, b) => a.start - b.start),
    review_questions: arr(d.review_questions)
      .map((q) => (typeof q === "string" ? { q: q.trim(), a: "" } : { q: str(q?.q), a: str(q?.a) }))
      .filter((q) => q.q),
    screen_notes: str(d.screen_notes),
  };
}

// ---------- elegir modelo de Gemini ----------
// De la lista de modelos de la cuenta, el Flash estable más reciente (sin "preview", "lite",
// "image", "tts", "audio"…). Con lite: true, el Flash-Lite más reciente.
const versionOf = (id) => (id.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1];
export function pickGeminiModel(ids, { lite = false } = {}) {
  const clean = (ids || []).map((id) => String(id).replace(/^models\//, ""));
  const wanted = lite ? /^gemini-\d+(?:\.\d+)?-flash-lite$/ : /^gemini-\d+(?:\.\d+)?-flash$/;
  const candidates = clean.filter((id) => wanted.test(id));
  if (!candidates.length) return null;
  return candidates.sort((a, b) => Number(versionOf(b)) - Number(versionOf(a)))[0];
}

// ---------- audio para Gemini ----------
// Codifica muestras mono (Float32, -1..1) como WAV PCM de 16 bits.
export function encodeWav(samples, sampleRate) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const ascii = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ascii(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); ascii(8, "WAVE");
  ascii(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ascii(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return buf;
}

// Duración en segundos de un WAV PCM (lee la cabecera).
export function wavDuration(buf) {
  const v = new DataView(buf);
  const byteRate = v.getUint32(28, true);
  const dataLen = v.getUint32(40, true);
  return byteRate ? dataLen / byteRate : 0;
}

export function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Convierte la respuesta de Gemini en segmentos {start, end, text} con tiempos del audio.
// Acepta segundos (número) o "mm:ss"; ordena, recorta al largo del audio y completa los finales que falten.
export const INVALID_TRANSCRIPT = "Gemini no devolvió una transcripción válida.";

// Si la respuesta se cortó a medias (límite de tokens) o trae basura, rescata los segmentos completos.
const SEGMENT_OBJECT = /\{[^{}]*"text"\s*:\s*"(?:[^"\\]|\\.)*"[^{}]*\}/g;
function salvageSegments(raw) {
  const found = [];
  for (const m of String(raw || "").matchAll(SEGMENT_OBJECT)) {
    try { found.push(JSON.parse(m[0])); } catch { /* objeto roto: se descarta */ }
  }
  return found;
}

export function parseTranscriptSegments(raw, audioDur) {
  let list;
  try {
    const data = parseJson(raw);
    list = Array.isArray(data.segments) ? data.segments : [];
  } catch {
    list = salvageSegments(raw);
    if (!list.length) throw new Error(INVALID_TRANSCRIPT);
  }
  const max = audioDur > 0 ? audioDur : Infinity;
  const clamp = (t) => Math.min(max, Math.max(0, t));
  const segs = list
    .map((s) => ({ start: toNum(s?.start), end: toNum(s?.end), text: str(s?.text) }))
    .filter((s) => s.text && s.start != null)
    .map((s) => ({ ...s, start: clamp(s.start) }))
    .sort((a, b) => a.start - b.start);
  return segs.map((s, i) => {
    const next = segs[i + 1]?.start;
    const fallback = next ?? (Number.isFinite(max) ? max : s.start + 5);
    const end = s.end != null && s.end > s.start ? clamp(s.end) : fallback;
    return { start: s.start, end: Math.max(end, s.start), text: s.text };
  });
}

// ---------- cursos y módulos ----------
export const UNCLASSIFIED = "Sin clasificar";
const NO_MODULE = "Sin módulo";
// Listas automáticas de YouTube que no son un curso: «Ver más tarde», «Me gusta» y los mixes (RD…).
const YT_AUTO_LIST = /^(WL|LL|LM|RD.*|UL.*)$/;

// Identificador del curso según la dirección, para clasificar solas las clases nuevas del mismo curso.
// Devuelve null si la plataforma no indica el curso en la URL.
export function courseHint(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    const parts = u.pathname.split("/").filter(Boolean);
    if (/(^|\.)skool\.com$/.test(host)) {
      const i = parts.indexOf("classroom");
      return i === 1 && parts[2] ? `skool:${parts[0]}/${parts[2]}` : null;
    }
    if (/(^|\.)hotmart\.com$/.test(host)) {
      const i = parts.indexOf("products");
      if (i >= 0 && parts[i + 1]) return `hotmart:${parts[i + 1]}`;
      const club = host.match(/^([^.]+)\.club\.hotmart\.com$/);
      return club ? `hotmart:${club[1]}` : null;
    }
    if (/(^|\.)youtube\.com$/.test(host)) {
      const list = u.searchParams.get("list");
      return list && !YT_AUTO_LIST.test(list) ? `youtube:${list}` : null;
    }
    return null;
  } catch {
    return null;
  }
}

const tidy = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 120);

const posInt = (v) => { const n = Number(v); return v !== "" && v != null && Number.isInteger(n) && n > 0 ? n : null; };

// Normaliza lo que escribe el alumno. Sin curso no se guarda módulo ni número; sin módulo, no hay número de módulo.
export function cleanPlacement({ course, module, moduleOrder, order } = {}) {
  const c = tidy(course);
  if (!c) return { course: "", module: "", moduleOrder: null, order: null };
  const m = tidy(module);
  return { course: c, module: m, moduleOrder: m ? posInt(moduleOrder) : null, order: posInt(order) };
}

// «Módulo 4 · Fase 4 Valor». Si el nombre ya empieza por «Módulo 4», no se repite.
export function moduleLabel(module, moduleOrder) {
  if (!module) return NO_MODULE;
  if (!moduleOrder) return module;
  const plain = module.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return new RegExp(`^modulo\\s*${moduleOrder}\\b`).test(plain) ? module : `Módulo ${moduleOrder} · ${module}`;
}

export function nextModuleOrder(entries, course) {
  const nums = entries.filter((x) => x.course === course && x.module && x.moduleOrder).map((x) => x.moduleOrder);
  return nums.length ? Math.max(...nums) + 1 : 1;
}

// Número que ya tiene un módulo en otras clases del curso (o null).
export function moduleOrderOf(entries, course, module) {
  return entries.find((x) => x.course === course && x.module === module && x.moduleOrder)?.moduleOrder ?? null;
}

export function nextOrder(entries, course, module = "") {
  const nums = entries.filter((x) => x.course === course && (x.module || "") === module && x.order).map((x) => x.order);
  return nums.length ? Math.max(...nums) + 1 : 1;
}

// Para una clase nueva: el curso y el último módulo usado por otras clases del mismo curso (misma pista de URL).
export function suggestPlacement(entries, hint) {
  if (!hint) return null;
  const last = entries.filter((x) => x.courseHint === hint && x.course).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!last) return null;
  const module = last.module || "";
  return { course: last.course, module, moduleOrder: module ? last.moduleOrder ?? null : null, order: nextOrder(entries, last.course, module) };
}

const natCmp = (a, b) => String(a).localeCompare(String(b), "es", { numeric: true, sensitivity: "base" });
// Orden dentro de un módulo: por número; las que no tienen número van al final, por título.
const byOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || natCmp(a.title || "", b.title || "");

// Agrupa las clases en cursos → módulos → clases ordenadas. «Sin clasificar» va al final.
export function groupLibrary(entries) {
  const courses = new Map();
  for (const e of entries) {
    const course = e.course || UNCLASSIFIED;
    const module = e.course ? e.module || "" : "";
    if (!courses.has(course)) courses.set(course, new Map());
    const mods = courses.get(course);
    if (!mods.has(module)) mods.set(module, []);
    mods.get(module).push(e);
  }
  const groups = [...courses].map(([course, mods]) => ({
    course,
    count: [...mods.values()].reduce((n, l) => n + l.length, 0),
    modules: [...mods]
      .map(([module, lessons]) => ({
        module,
        moduleOrder: module ? Math.min(...lessons.map((l) => l.moduleOrder || Infinity)) : null,
        lessons: [...lessons].sort(course === UNCLASSIFIED ? (a, b) => b.updatedAt - a.updatedAt : byOrder),
      }))
      .map((m) => ({ ...m, moduleOrder: Number.isFinite(m.moduleOrder) ? m.moduleOrder : null }))
      // Primero los módulos con número (en orden), luego los que no tienen número y al final «Sin módulo».
      .sort((a, b) => (a.module ? 0 : 1) - (b.module ? 0 : 1)
        || (a.moduleOrder ?? Infinity) - (b.moduleOrder ?? Infinity) || natCmp(a.module, b.module)),
  }));
  return groups.sort((a, b) => (a.course === UNCLASSIFIED) - (b.course === UNCLASSIFIED) || natCmp(a.course, b.course));
}


// Apuntes de todo el curso en un solo Markdown: índice y, por módulo, cada clase con su resumen, su chat y su transcripción.
export function courseMarkdown(course, lessons) {
  const [group] = groupLibrary(lessons.map((l) => ({ ...l, course, title: displayTitle(l) })));
  const modules = group?.modules || [];
  const showModules = modules.some((m) => m.module);
  const out = [`# ${course}`, "", "## Índice", ""];
  for (const m of modules) {
    if (showModules) out.push(`- **${moduleLabel(m.module, m.moduleOrder)}**`);
    out.push(...m.lessons.map((l) => `${showModules ? "  " : ""}${l.order ? `${l.order}.` : "-"} ${l.title}`));
  }
  out.push("");
  for (const m of modules) {
    if (showModules) out.push(`## ${moduleLabel(m.module, m.moduleOrder)}`, "");
    for (const l of m.lessons) out.push(...lessonNotes(l, 3));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

// Una clase dentro de un archivo de varias: su título con el nivel pedido y, debajo, sus apuntes
// (resumen, chat y transcripción) con los encabezados bajados para que cuelguen de ese título.
function lessonNotes(l, level) {
  const shift = "#".repeat(level - 1);
  const body = toMarkdown(l).split("\n").slice(1)
    .map((line) => (/^#{1,4} /.test(line) ? `${shift}${line}` : line));
  return [`${"#".repeat(level)} ${l.order ? `${l.order}. ` : ""}${l.title}`, ...body];
}

// Apuntes de un solo módulo de un curso: índice de sus clases y cada clase con su resumen, su chat y su transcripción.
export function moduleMarkdown(course, module, lessons) {
  const [group] = groupLibrary(lessons.filter((l) => (l.module || "") === module)
    .map((l) => ({ ...l, course, title: displayTitle(l) })));
  const m = group?.modules[0] || { module, moduleOrder: null, lessons: [] };
  const out = [`# ${moduleLabel(m.module, m.moduleOrder)}`, "", `Curso: **${course}**`, "", "## Índice", ""];
  out.push(...m.lessons.map((l) => `${l.order ? `${l.order}.` : "-"} ${l.title}`), "");
  for (const l of m.lessons) out.push(...lessonNotes(l, 2));
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}
