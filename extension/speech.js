// Texto a voz del resumen: funciones puras, compartidas por el panel y las llamadas a Gemini.
// El panel lo lee con la voz del navegador (gratis, sin clave) o lo convierte en audio con Gemini TTS.

const TIME_MARK = /\s*\[(?:\d{1,2}:)?\d{1,2}:\d{2}\]/g;
const ENDS_SENTENCE = /[.!?…:;]["»”']?$/;
const sentence = (line) => (ENDS_SENTENCE.test(line) ? line : `${line}.`);

// Markdown sencillo del resumen → líneas que se leen bien: sin #, viñetas, negritas, código ni minutos.
export function plainText(md = "") {
  return String(md).split("\n")
    .map((raw) => raw.replace(TIME_MARK, "").trim()
      .replace(/^#{1,6}\s+/, "")
      .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim())
    .filter(Boolean)
    .map(sentence)
    .join("\n");
}

// Lo que se lee de una clase: todo el resumen, en el mismo orden en que se ve en pantalla
// (sin los minutos, que al oído no sirven).
const clean = (text) => String(text ?? "").replace(TIME_MARK, "").trim();
const section = (title, lines) => {
  const kept = lines.map(clean).filter(Boolean).map(sentence);
  return kept.length ? [`${title}.`, ...kept].join("\n") : "";
};

export function speechText(s, title = "") {
  if (!s) return "";
  const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
  const parts = [
    s.tldr && title ? sentence(clean(title)) : "",
    plainText(s.tldr),
    plainText(s.summary),
    section("Conceptos clave", list(s.key_concepts).filter((c) => c.concept)
      .map((c) => `${c.concept}${c.explanation ? `: ${c.explanation}` : ""}`)),
    section("Paso a paso", list(s.steps).map((x, i) => `Paso ${i + 1}: ${clean(x)}`)),
    section("Tareas para ti", list(s.action_items).map((a) => (typeof a === "string" ? a : a.task))),
    section("Recursos mencionados", list(s.resources)),
    section("Frases destacadas", list(s.quotes).map((q) => clean(typeof q === "string" ? q : q.text)).filter(Boolean).map((t) => `«${t}»`)),
    section("Capítulos", list(s.chapters).filter((c) => c.title).map((c) => `${c.title}${c.summary ? `: ${c.summary}` : ""}`)),
    section("Preguntas de repaso", list(s.review_questions).filter((q) => q.q)
      .map((q) => `${sentence(clean(q.q))}${q.a ? ` ${q.a}` : ""}`)),
    s.screen_notes ? ["En pantalla.", plainText(s.screen_notes)].join("\n") : "",
  ];
  return parts.filter(Boolean).join("\n\n");
}

// La voz del navegador se corta con textos largos (Chrome deja de hablar a los ~15 s):
// se lee en trozos de como máximo max caracteres, sin partir frases si se puede.
export function speechChunks(text = "", max = 220) {
  const sentences = String(text).split(/\n+|(?<=[.!?…])\s+/).map((x) => x.trim()).filter(Boolean);
  const chunks = [];
  let cur = "";
  const push = (piece) => {
    if (cur && cur.length + 1 + piece.length > max) { chunks.push(cur); cur = ""; }
    cur = cur ? `${cur} ${piece}` : piece;
  };
  for (const s of sentences) {
    if (s.length <= max) { push(s); continue; }
    for (const piece of splitLong(s, max)) push(piece);
  }
  if (cur) chunks.push(cur);
  return chunks;
}

// Parte una frase demasiado larga por la última coma o espacio antes del máximo.
function splitLong(s, max) {
  const out = [];
  let rest = s;
  while (rest.length > max) {
    const cut = Math.max(rest.lastIndexOf(", ", max - 1) + 1, rest.lastIndexOf(" ", max));
    const at = cut > 0 ? cut : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

const LANG_CODES = [
  [/^espa/, "es"], [/^portu/, "pt"], [/^(ingl|engl)/, "en"], [/^franc/, "fr"], [/^ital/, "it"], [/^alem/, "de"],
];
// «español», «Portugués»… → código de idioma para elegir la voz. Por defecto, español.
export function speechLang(summaryLang = "") {
  const l = String(summaryLang).trim().toLowerCase();
  return LANG_CODES.find(([re]) => re.test(l))?.[1] || "es";
}

// De las voces del navegador, una del idioma; mejor si es de las naturales (Google, «Natural» de Edge…).
const NATURAL_VOICE = /google|natural|online|neural/i;
export function pickVoice(voices, lang) {
  const ofLang = (voices || []).filter((v) => String(v.lang || "").toLowerCase().startsWith(lang));
  return ofLang.find((v) => NATURAL_VOICE.test(v.name)) || ofLang[0] || null;
}

// ---------- Gemini TTS ----------
// De la lista de modelos de la cuenta, el Flash de voz (…-tts) más reciente. Pro gasta más cupo: se evita.
const versionOf = (id) => Number((id.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
export function pickTtsModel(ids) {
  const tts = (ids || []).map((id) => String(id).replace(/^models\//, ""))
    .filter((id) => /^gemini-.*flash.*-tts$/.test(id));
  if (!tts.length) return null;
  return tts.sort((a, b) => versionOf(b) - versionOf(a) || a.length - b.length)[0];
}

// Gemini devuelve PCM de 16 bits mono; el tipo dice la frecuencia («audio/L16;codec=pcm;rate=24000»).
export const TTS_SAMPLE_RATE = 24000;
export function sampleRateOf(mimeType = "") {
  const rate = Number((String(mimeType).match(/rate=(\d+)/) || [])[1]);
  return rate > 0 ? rate : TTS_SAMPLE_RATE;
}

// Envuelve PCM de 16 bits mono en un WAV que el navegador reproduce y se puede descargar.
export function pcm16ToWav(pcm, sampleRate = TTS_SAMPLE_RATE) {
  const buf = new ArrayBuffer(44 + pcm.length);
  const v = new DataView(buf);
  const ascii = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  ascii(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); ascii(8, "WAVE");
  ascii(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ascii(36, "data"); v.setUint32(40, pcm.length, true);
  new Uint8Array(buf, 44).set(pcm);
  return buf;
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function concatBytes(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
