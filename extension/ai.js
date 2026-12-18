// Llamadas a las APIs de IA (transcripción y resumen).
import {
  fmt, parseJson, INVALID_SUMMARY, normalizeSummary, transcriptText, spread, splitText, partialNotice, pickGeminiModel,
  encodeWav, wavDuration, bytesToBase64, parseTranscriptSegments, INVALID_TRANSCRIPT,
} from "./core.js";
import { pickTtsModel, sampleRateOf, pcm16ToWav, base64ToBytes, concatBytes } from "./speech.js";

export const DEFAULT_SETTINGS = {
  sttProvider: "groq",
  sttKey: "",
  sttModel: "",
  sttBase: "",
  language: "es",
  llmProvider: "gemini", // gratis con una cuenta de Google, sin tarjeta
  llmKey: "",
  llmModel: "",
  llmBase: "",
  nvidiaBackupKey: "", // opcional: si Gemini está saturado o sin cupo, el resumen lo hace NVIDIA
  summaryLang: "español",
  translate: false, // traducir la transcripción al idioma de los apuntes (clases en otro idioma)
  screenshots: true,
  autoSummary: true,
  fromStart: true,
  speed: 1.5,
  cloudUrl: "",      // «Cursoteca en la nube» (opcional): dirección de tu Worker en Cloudflare
  cloudToken: "",
  cloudSync: true,   // subir cada clase sola cuando termina o cambia
};

export const STT_PRESETS = {
  groq: { base: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", label: "Groq (gratis, recomendado)" },
  // Gemini no tiene /audio/transcriptions: se le manda el audio como WAV y devuelve JSON con los tiempos.
  gemini: { base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "auto", label: "Gemini (Google, gratis)" },
  openai: { base: "https://api.openai.com/v1", model: "whisper-1", label: "OpenAI" },
  custom: { base: "http://localhost:8000/v1", model: "whisper-1", label: "Otro compatible con OpenAI" },
};

// model "auto": se elige el mejor modelo gratuito disponible en la cuenta (ver resolveModel).
// reasoning: lo que se añade a la petición para que los modelos que "piensan" lo hagan poco
// (cada servicio lo pide a su manera).
export const LLM_PRESETS = {
  gemini: {
    base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "auto", label: "Gemini (Google, gratis)",
    vision: true, reasoning: { reasoning_effort: "low" }, jsonMode: true,
  },
  // Llama 3.3 70B se retiró el 25/08/2026; Nemotron 3.5 Super VL es gratis y lee capturas.
  nvidia: {
    base: "https://integrate.api.nvidia.com/v1", model: "nvidia/nemotron-3.5-super-vl-120b-a12b", label: "NVIDIA Nemotron (gratis)",
    vision: true, reasoning: { chat_template_kwargs: { enable_thinking: true, low_effort: true } },
  },
  anthropic: { base: "https://api.anthropic.com/v1", model: "claude-sonnet-5-5", label: "Claude (Anthropic)", vision: true },
  openai: { base: "https://api.openai.com/v1", model: "gpt-4o-mini", label: "OpenAI", vision: true, jsonMode: true },
  groq: { base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", label: "Groq (gratis, solo clases cortas)", vision: false },
  custom: { base: "http://localhost:11434/v1", model: "llama3.1", label: "Ollama / otro compatible", vision: false },
};

const stt = (s) => ({
  base: (s.sttBase || STT_PRESETS[s.sttProvider]?.base || "").replace(/\/+$/, ""),
  model: s.sttModel || STT_PRESETS[s.sttProvider]?.model,
  key: sttKeyOf(s),
});
// Si transcripción y resumen usan el mismo servicio, una sola clave sirve para ambos.
const sttKeyOf = (s) => s.sttKey || (s.sttProvider === s.llmProvider ? s.llmKey : "");
const llmKeyOf = (s) => s.llmKey || (s.sttProvider === s.llmProvider ? s.sttKey : "");
const llm = (s) => ({
  base: (s.llmBase || LLM_PRESETS[s.llmProvider]?.base || "").replace(/\/+$/, ""),
  model: s.llmModel || LLM_PRESETS[s.llmProvider]?.model,
  vision: LLM_PRESETS[s.llmProvider]?.vision ?? false,
  reasoning: LLM_PRESETS[s.llmProvider]?.reasoning ?? null,
  jsonMode: LLM_PRESETS[s.llmProvider]?.jsonMode ?? false,
});

export function missingSettings(s) {
  const out = [];
  if (!sttKeyOf(s) && s.sttProvider !== "custom") out.push("la clave de transcripción");
  if (!llmKeyOf(s) && s.llmProvider !== "custom") out.push("la clave del resumen");
  return out;
}

const BUSY_STATUSES = new Set([500, 502, 503, 504]);
const BUSY_MESSAGE = "el servicio de IA está saturado ahora mismo (pasa en horas pico y suele durar poco). Espera unos minutos y vuelve a intentarlo.";

async function errorText(r) {
  if (BUSY_STATUSES.has(r.status)) return BUSY_MESSAGE;
  const t = await r.text();
  try {
    const parsed = JSON.parse(t);
    // Gemini a veces envuelve el error en una lista: [{ "error": { ... } }]
    const j = Array.isArray(parsed) ? parsed[0] || {} : parsed;
    const msg = j.error?.message || j.error || t;
    return typeof msg === "string" ? msg : JSON.stringify(msg);
  } catch {
    return t.slice(0, 300);
  }
}

const RETRIES = 3;
const RETRY_BASE_MS = 4000;
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const retryable = (status) => status === 408 || status === 429 || status >= 500;
// Con Gemini automático, si un modelo se queda sin cupo (429), está saturado (5xx) o no responde a tiempo,
// se prueba el otro.
const shouldSwitchModel = (e) => e.timeout || /\((429|5\d\d)\)/.test(e.message);
// Una transcripción ilegible (respuesta cortada, vacía o sin JSON) también merece otro modelo.
const isInvalidTranscript = (e) => e.message === INVALID_TRANSCRIPT;

// fetch con tiempo máximo y reintentos ante 429/5xx o caídas de red. Si se agota el tiempo no se reintenta:
// esperar otra vez al mismo modelo multiplicaría la espera, y quien llama puede probar otro modelo.
// makeInit se llama en cada intento (un FormData o un body no se reutilizan entre intentos).
async function fetchWithRetry(url, makeInit, { label, timeoutMs }) {
  let lastErr;
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    if (attempt) await sleep(RETRY_BASE_MS * attempt);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { ...makeInit(), signal: ctrl.signal });
      if (r.ok) return r;
      lastErr = new Error(`${label} (${r.status}): ${await errorText(r)}`);
      if (!retryable(r.status)) throw lastErr;
    } catch (e) {
      if (e === lastErr) throw e;
      if (e.name === "AbortError") throw timeoutError(label, timeoutMs);
      lastErr = new Error(`${label}: no se pudo conectar (${e.message}). Revisa tu conexión o la URL del servicio.`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function timeoutError(label, timeoutMs) {
  const limit = timeoutMs >= 60000 ? `${Math.round(timeoutMs / 60000)} min` : `${Math.round(timeoutMs / 1000)} s`;
  const err = new Error(`${label}: el servicio tardó demasiado en responder (más de ${limit}). `
    + "Suele pasar en horas pico: espera unos minutos y vuelve a intentarlo.");
  err.timeout = true;
  return err;
}

// --------- transcripción de un tramo de audio ---------
const STT_TIMEOUT_MS = 120000;

export async function transcribeBlob(blob, settings, contextPrompt = "") {
  try {
    return await transcribePrimary(blob, settings, contextPrompt);
  } catch (e) {
    // Si el servicio está saturado o sin cupo y hay clave de respaldo, transcribe NVIDIA.
    if (!settings.nvidiaBackupKey || !(shouldSwitchModel(e) || isInvalidTranscript(e))) throw e;
    try {
      return await transcribeWithNvidia(blob, settings, contextPrompt);
    } catch (e2) {
      throw new Error(`${e.message} Tampoco respondió el respaldo de NVIDIA: ${e2.message}`);
    }
  }
}

async function transcribePrimary(blob, settings, contextPrompt) {
  // Gemini escucha y traduce a la vez; Whisper solo transcribe, así que se traduce después.
  if (settings.sttProvider === "gemini") return transcribeWithGemini(blob, settings, contextPrompt);
  const segs = await transcribeWithWhisper(blob, settings, contextPrompt);
  return needsTranslation(settings) ? translateSegments(settings, segs) : segs;
}

async function transcribeWithWhisper(blob, settings, contextPrompt) {
  const { base, model } = stt(settings);
  const makeInit = () => {
    const fd = new FormData();
    fd.append("file", blob, blob.type.includes("wav") ? "tramo.wav" : "tramo.webm");
    fd.append("model", model);
    fd.append("response_format", "verbose_json");
    fd.append("timestamp_granularities[]", "segment");
    fd.append("temperature", "0");
    if (settings.language) fd.append("language", settings.language);
    // El título de la clase ayuda a Whisper con nombres propios y jerga.
    if (contextPrompt) fd.append("prompt", contextPrompt.slice(0, 400));
    return {
      method: "POST",
      headers: sttKeyOf(settings) ? { Authorization: `Bearer ${sttKeyOf(settings)}` } : {},
      body: fd,
    };
  };
  const r = await fetchWithRetry(`${base}/audio/transcriptions`, makeInit, { label: "Transcripción", timeoutMs: STT_TIMEOUT_MS });
  const j = await r.json();
  if (Array.isArray(j.segments) && j.segments.length) return j.segments;
  return j.text ? [{ start: 0, end: j.duration || 0, text: j.text }] : [];
}

// --------- transcripción con Gemini ---------
const GEMINI_SAMPLE_RATE = 16000; // mono 16 kHz: 5 min ≈ 9,6 MB, dentro del límite de 20 MB por petición
const GEMINI_STT_MAX_TOKENS = 12000;

// Decodifica el tramo grabado (webm/opus) y lo convierte a WAV mono de 16 kHz.
// Necesita OfflineAudioContext: funciona en el documento offscreen y en el panel.
async function toWav(blob) {
  if (blob.type.includes("wav")) return blob.arrayBuffer();
  const data = await blob.arrayBuffer();
  const tmp = new OfflineAudioContext(1, 1, GEMINI_SAMPLE_RATE);
  const decoded = await tmp.decodeAudioData(data);
  const frames = Math.max(1, Math.ceil(decoded.duration * GEMINI_SAMPLE_RATE));
  const ctx = new OfflineAudioContext(1, frames, GEMINI_SAMPLE_RATE);
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  src.connect(ctx.destination);
  src.start();
  const rendered = await ctx.startRendering();
  return encodeWav(rendered.getChannelData(0), GEMINI_SAMPLE_RATE);
}

const LANG_NAMES = { es: "español", pt: "portugués", en: "inglés" };
const targetLang = (settings) => (settings.summaryLang || "español").trim();

// ¿Hay que traducir? Solo si está activado y la clase no está ya en el idioma de los apuntes.
// Con «Detectar automáticamente» no se sabe el idioma, así que se traduce (lo que ya esté bien queda igual).
export function needsTranslation(settings) {
  if (!settings.translate) return false;
  const source = LANG_NAMES[settings.language];
  return !source || source !== targetLang(settings).toLowerCase();
}

export function geminiTranscriptPrompt(settings, title, audioDur) {
  const lang = LANG_NAMES[settings.language];
  const translate = needsTranslation(settings);
  const target = targetLang(settings);
  const langLine = translate
    ? `${lang ? `El audio está en ${lang}.` : ""} Escribe cada frase traducida al ${target}, de forma fiel y natural (si alguna ya está en ${target}, déjala igual).`
    : lang ? `El audio está en ${lang}; escribe la transcripción en ${lang}.` : "Escribe en el idioma en que se habla.";
  const rule = translate
    ? "Traduce todo lo que se dice, frase por frase: no resumas ni añadas nada."
    : "Escribe solo lo que se dice: no resumas, no traduzcas, no añadas nada.";
  return `${translate ? "Escucha" : "Transcribe literalmente"} este audio de una clase grabada${title ? ` titulada "${title}"` : ""}.
${langLine}
El audio dura ${audioDur.toFixed(1)} segundos.
Divide el texto en segmentos de una o dos frases (unos 5 a 15 segundos cada uno), en orden.
"start" y "end" son los segundos desde el inicio de ESTE audio (números con un decimal), entre 0 y ${audioDur.toFixed(1)}.
${rule} Omite música, ruidos y silencios.
Si no se habla nada, devuelve {"segments": []}.
Responde SOLO con JSON: {"segments": [{"start": 0.0, "end": 6.5, "text": "..."}]}`;
}

// Transcribe mandando el audio WAV a un modelo de chat que escucha (Gemini o NVIDIA Omni).
// reasoning: cómo pedirle a ese servicio que piense poco o nada.
async function chatTranscribe(api, model, b64, prompt, reasoning, label) {
  const r = await fetchWithRetry(`${api.base}/chat/completions`, () => ({
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${api.key}` },
    body: JSON.stringify({
      model,
      max_tokens: GEMINI_STT_MAX_TOKENS,
      ...reasoning,
      messages: [{
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "input_audio", input_audio: { data: b64, format: "wav" } },
        ],
      }],
    }),
  }), { label, timeoutMs: STT_TIMEOUT_MS });
  const j = await r.json();
  return stripThinking(j.choices?.[0]?.message?.content || "");
}

// El audio ya convertido a WAV, su duración y el texto que se le pide al modelo.
async function chatAudioInput(blob, settings, title) {
  const wav = await toWav(blob);
  const audioDur = wavDuration(wav);
  return { audioDur, b64: bytesToBase64(new Uint8Array(wav)), prompt: geminiTranscriptPrompt(settings, title, audioDur) };
}

// Pensar poco y obligar a responder con JSON: menos respuestas con texto suelto o a medias.
const GEMINI_STT_OPTIONS = { reasoning_effort: "low", response_format: { type: "json_object" } };

async function transcribeWithGemini(blob, settings, title) {
  const api = stt(settings);
  const { audioDur, b64, prompt } = await chatAudioInput(blob, settings, title);
  const run = async (model) =>
    parseTranscriptSegments(await chatTranscribe(api, model, b64, prompt, GEMINI_STT_OPTIONS, "Transcripción (Gemini)"), audioDur);
  // Flash-Lite primero: el plan gratis le da muchas más peticiones al día que a Flash.
  // Si está saturado o su respuesta no se puede leer, se prueba con Flash.
  try {
    return await run(await resolveModel(api, { lite: true }));
  } catch (e) {
    if (api.model !== "auto" || !(shouldSwitchModel(e) || isInvalidTranscript(e))) throw e;
    return run(await resolveModel(api));
  }
}

// --------- transcripción de respaldo con NVIDIA ---------
// Nemotron Omni escucha audio (WAV, hasta 1 hora) y es gratis. Su ficha avisa que transcribe peor
// con ruido o fuera del inglés: por eso es solo respaldo. Sin razonamiento, para que sea rápido.
const NVIDIA_STT = { base: "https://integrate.api.nvidia.com/v1", model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning" };
const NVIDIA_STT_REASONING = { chat_template_kwargs: { enable_thinking: false } };

async function transcribeWithNvidia(blob, settings, title) {
  const { audioDur, b64, prompt } = await chatAudioInput(blob, settings, title);
  const api = { base: NVIDIA_STT.base, key: settings.nvidiaBackupKey };
  const raw = await chatTranscribe(api, NVIDIA_STT.model, b64, prompt, NVIDIA_STT_REASONING, "Transcripción (NVIDIA)");
  return parseTranscriptSegments(raw, audioDur);
}

// --------- traducción de lo que transcribió Whisper ---------
const TRANSLATE_MAX_TOKENS = 6000;

// Traduce el texto de cada frase con el servicio del resumen (Flash-Lite si es Gemini automático),
// manteniendo los tiempos. Si algo falla, se queda el texto original: mejor en inglés que perderlo.
export async function translateSegments(settings, segments) {
  if (!segments.length) return segments;
  const target = targetLang(settings);
  const system = `Eres traductor de clases grabadas. Traduce al ${target} cada texto de la lista, de forma fiel y natural. ` +
    `Conserva nombres propios, marcas, comandos y código. Si un texto ya está en ${target}, déjalo igual. ` +
    `Responde SOLO con JSON: {"texts": ["..."]}, con exactamente ${segments.length} textos en el mismo orden.`;
  const text = JSON.stringify({ texts: segments.map((s) => s.text) });
  try {
    const api = llmApi(settings);
    const model = await resolveModel(api, { lite: true });
    const raw = await completeWith(settings, model, system, text, [], TRANSLATE_MAX_TOKENS, { json: true });
    const texts = parseJson(raw).texts;
    const valid = Array.isArray(texts) && texts.length === segments.length && texts.every((t) => typeof t === "string" && t.trim());
    if (!valid) throw new Error("la traducción no tiene el mismo número de frases");
    return segments.map((s, i) => ({ ...s, text: texts[i].trim() }));
  } catch (e) {
    console.warn("Cursoteca: no se pudo traducir este tramo; se guarda el original.", e.message);
    return segments;
  }
}

// --------- LLM ---------
const LLM_TIMEOUT_MS = 180000;
const THINKING_EXTRA_TOKENS = 4000; // los modelos que "piensan" gastan tokens antes de responder

// Google cambia a menudo qué modelos son gratuitos: con "auto" se consulta la lista de la cuenta
// y se elige el mejor Flash disponible (o Flash-Lite si se pide como respaldo).
const modelCache = new Map();
// api: { base, model, key } del servicio (resumen o transcripción).
async function resolveModel(api, { lite = false } = {}) {
  const { base, model, key } = api;
  if (model !== "auto") return model;
  const cacheKey = `${base}|${key}|${lite}`;
  if (modelCache.has(cacheKey)) return modelCache.get(cacheKey);
  const r = await fetchWithRetry(`${base}/models`, () => ({
    headers: { Authorization: `Bearer ${key}` },
  }), { label: "Gemini", timeoutMs: 20000 });
  const ids = ((await r.json()).data || []).map((m) => m.id);
  const picked = pickGeminiModel(ids, { lite }) || pickGeminiModel(ids, { lite: !lite });
  if (!picked) throw new Error("Gemini: no encontré un modelo Flash disponible en tu cuenta. Escribe uno en Ajustes → Avanzado.");
  modelCache.set(cacheKey, picked);
  return picked;
}

const llmApi = (s) => ({ ...llm(s), key: llmKeyOf(s) });

// opts.json: se espera un objeto JSON (se pide en modo estricto si el servicio lo permite).
export async function complete(settings, system, text, images = [], maxTokens = 4000, opts = {}) {
  try {
    return await completeWithLite(settings, system, text, images, maxTokens, opts);
  } catch (e) {
    const backup = nvidiaBackup(settings);
    if (!backup || !shouldSwitchModel(e)) throw e;
    try {
      return await completeWith(backup, LLM_PRESETS.nvidia.model, system, text, images, maxTokens, opts);
    } catch (e2) {
      throw new Error(`${e.message} Tampoco respondió el respaldo de NVIDIA: ${e2.message}`);
    }
  }
}

async function completeWithLite(settings, system, text, images, maxTokens, opts) {
  try {
    return await completeWith(settings, await resolveModel(llmApi(settings)), system, text, images, maxTokens, opts);
  } catch (e) {
    // El modelo Flash gratuito tiene pocas peticiones al día y a veces se satura: se usa Flash-Lite.
    if (llm(settings).model !== "auto" || !shouldSwitchModel(e)) throw e;
    const lite = await resolveModel(llmApi(settings), { lite: true });
    return completeWith(settings, lite, system, text, images, maxTokens, opts);
  }
}

// Ajustes para pedir el resumen a NVIDIA cuando Gemini no puede (solo si hay clave de respaldo).
function nvidiaBackup(settings) {
  if (settings.llmProvider !== "gemini" || !settings.nvidiaBackupKey) return null;
  return { ...settings, llmProvider: "nvidia", llmKey: settings.nvidiaBackupKey, llmModel: "", llmBase: "" };
}

const TRUNCATED = "La respuesta de la IA se cortó por ser demasiado larga. Prueba «Regenerar resumen» o elige otro modelo en Ajustes.";

async function completeWith(settings, model, system, text, images, maxTokens, opts = {}) {
  const { base, vision, reasoning, jsonMode } = llm(settings);
  const imgs = vision ? images : [];
  if (settings.llmProvider === "anthropic") {
    const content = imgs.map((d) => ({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: d.split(",")[1] },
    }));
    content.push({ type: "text", text });
    const r = await fetchWithRetry(`${base}/messages`, () => ({
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": llmKeyOf(settings),
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content }] }),
    }), { label: "Claude", timeoutMs: LLM_TIMEOUT_MS });
    const j = await r.json();
    if (opts.json && j.stop_reason === "max_tokens") throw new Error(TRUNCATED);
    return (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  }
  const user = imgs.length
    ? [{ type: "text", text }, ...imgs.map((d) => ({ type: "image_url", image_url: { url: d } }))]
    : text;
  const r = await fetchWithRetry(`${base}/chat/completions`, () => ({
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(llmKeyOf(settings) ? { Authorization: `Bearer ${llmKeyOf(settings)}` } : {}),
    },
    body: JSON.stringify({
      model,
      max_tokens: reasoning ? maxTokens + THINKING_EXTRA_TOKENS : maxTokens,
      ...(reasoning || {}),
      ...(opts.json && jsonMode ? { response_format: { type: "json_object" } } : {}),
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
  }), { label: "IA", timeoutMs: LLM_TIMEOUT_MS });
  const j = await r.json();
  if (opts.json && j.choices?.[0]?.finish_reason === "length") throw new Error(TRUNCATED);
  return stripThinking(j.choices?.[0]?.message?.content || "");
}

// Algunos modelos escriben su razonamiento en <think>…</think> antes de la respuesta.
// A veces llega solo el cierre </think> (la apertura iba en la plantilla): se quita todo lo anterior.
const stripThinking = (text) => text.replace(/<think>[\s\S]*?<\/think>/g, "").split("</think>").at(-1).trim();

// --------- resumen de la clase ---------
export const MAX_SINGLE = 150000; // caracteres de transcripción que caben en una sola llamada
const MAX_FRAMES_TO_MODEL = 12;
const SUMMARY_MAX_TOKENS = 8000;

const SYSTEM = (lang) => `Eres un asistente que toma apuntes de clases grabadas (cursos online), al estilo de Fathom.
Recibes la transcripción del profesor con marcas de tiempo [mm:ss] y, a veces, capturas de lo que se veía en el video.
Escribe SIEMPRE en ${lang}. Sé concreto y útil para un alumno que quiere aprender y repasar: conserva nombres,
cifras, herramientas, fórmulas, comandos y ejemplos reales. No inventes nada que no esté en el audio o en las imágenes.
Responde SOLO con un objeto JSON válido, sin texto antes ni después.`;

const FORMAT = `Devuelve exactamente este JSON:
{
  "title": "título corto y específico de la clase",
  "tldr": "1-2 frases con lo esencial que enseña la clase",
  "summary": "resumen en markdown, organizado con ### subtítulos por tema, párrafos cortos y viñetas",
  "key_concepts": [{"concept": "nombre", "explanation": "explicación clara en 1-2 frases"}],
  "steps": ["paso o procedimiento enseñado, en orden (vacío si la clase no enseña un proceso)"],
  "action_items": [{"task": "tarea, ejercicio o acción que el profesor pide o recomienda hacer", "timestamp": segundos_o_null}],
  "resources": ["herramienta, sitio, libro, plantilla o enlace mencionado"],
  "quotes": [{"text": "frase literal destacada del profesor", "timestamp": segundos}],
  "chapters": [{"start": segundos, "title": "tema", "summary": "una frase"}],
  "review_questions": [{"q": "pregunta para repasar", "a": "respuesta breve"}],
  "screen_notes": "qué se mostró en pantalla y fue importante (vacío si no hay capturas)"
}
Los capítulos cubren toda la clase en orden, con "start" en segundos (número). Entre 3 y 6 preguntas de repaso.`;

// Arma el texto que recibe el modelo (exportado para poder probarlo).
export function buildSummaryPrompt(lesson, transcriptOrNotes, frames = []) {
  const dur = lesson.duration || lesson.transcript?.at(-1)?.end || 0;
  const partial = partialNotice(lesson.coverage || [], dur);
  const frameInfo = frames.length ? `Capturas adjuntas, en orden, tomadas en: ${frames.map((f) => fmt(f.t)).join(", ")}.\n` : "";
  return `Clase: "${lesson.title}"\nDuración: ${fmt(dur)}.\n${partial}${frameInfo}\nTRANSCRIPCIÓN:\n${transcriptOrNotes}\n\n${FORMAT}`;
}

export async function summarizeLesson(settings, lesson, frames = []) {
  const lang = settings.summaryLang || "español";
  let text = transcriptText(lesson.transcript || []);
  // Clases muy largas: se toman apuntes por partes y luego se unen en el resumen final.
  if (text.length > MAX_SINGLE) {
    const notes = [];
    for (const part of splitText(text, MAX_SINGLE / 2)) {
      notes.push(await complete(settings,
        `Toma apuntes detallados en ${lang} de este tramo de una clase. Conserva las marcas de tiempo [mm:ss] de cada tema, conceptos, pasos, tareas, recursos y frases literales destacadas. No inventes nada.`,
        part, [], 3000));
    }
    text = "APUNTES POR TRAMOS (la clase era muy larga):\n\n" + notes.join("\n\n---\n\n");
  }
  const fr = spread(frames, MAX_FRAMES_TO_MODEL);
  const prompt = buildSummaryPrompt(lesson, text, fr);
  const ask = (p) => complete(settings, SYSTEM(lang), p, fr.map((f) => f.dataUrl), SUMMARY_MAX_TOKENS, { json: true });
  try {
    return normalizeSummary(parseJson(await ask(prompt)));
  } catch (e) {
    if (e.message !== INVALID_SUMMARY) throw e;
    // Un JSON roto suele ser un fallo puntual del modelo: se pide otra vez, una sola.
    return normalizeSummary(parseJson(await ask(`${prompt}\n\nIMPORTANTE: tu respuesta anterior no era un JSON válido. Responde SOLO con el objeto JSON, sin texto antes ni después.`)));
  }
}

export async function askLesson(settings, lesson, question) {
  const lang = settings.summaryLang || "español";
  const s = lesson.summary || {};
  const history = (lesson.chat || []).slice(-6).map((m) => `${m.role === "user" ? "Alumno" : "Asistente"}: ${m.text}`).join("\n");
  const prompt = `RESUMEN:\n${s.tldr || ""}\n${s.summary || ""}\n\nTRANSCRIPCIÓN:\n${transcriptText(lesson.transcript || []).slice(0, MAX_SINGLE)}\n\n` +
    (history ? `CONVERSACIÓN PREVIA:\n${history}\n\n` : "") + `PREGUNTA: ${question}`;
  const sys = `Respondes preguntas de un alumno sobre una clase grabada, usando solo su transcripción y resumen. ` +
    `Responde en ${lang}, claro y breve. Cita los momentos relevantes con su marca de tiempo entre corchetes, ` +
    `por ejemplo [12:34]. Si la respuesta no está en la clase, dilo y, si ayuda, explica el concepto de forma general aclarando que no viene de la clase.`;
  return (await complete(settings, sys, prompt, [], 1500)).trim();
}

// --------- audio del resumen (Gemini TTS) ---------
// La voz de Gemini no está en la API compatible con OpenAI: se usa la nativa (generateContent).
const GEMINI_NATIVE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_OPENAI = LLM_PRESETS.gemini.base;
const DEFAULT_TTS_MODEL = "gemini-2.5-flash-preview-tts";
const TTS_VOICE = "Kore"; // voz clara y firme; Gemini habla el idioma del texto
const TTS_TIMEOUT_MS = 240000;
// Cada petición devuelve unos 10 min de audio como máximo: un resumen cabe casi siempre en una sola.
// Se parte solo si es muy largo, porque el plan gratis da muy pocas peticiones de voz al día.
const TTS_MAX_CHARS = 6000;
const TTS_STYLE = "Lee en voz alta, con voz clara y cercana de profesor y a ritmo tranquilo, estos apuntes de una clase:";
const NO_GEMINI_KEY = "Para crear el audio hace falta una clave de Gemini (Ajustes → Resumen o Transcripción). Mientras tanto puedes usar «▶ Escuchar».";
const TTS_QUOTA = "Se agotó el cupo gratis de voz de Gemini (son pocos audios al día). Usa «▶ Escuchar», con la voz del navegador, o vuelve a intentarlo mañana.";
const NO_AUDIO = "Gemini no devolvió audio. Vuelve a intentarlo en un momento.";

// La clave de Gemini que ya tenga el usuario, la del resumen o la de transcripción.
export function geminiKeyOf(s) {
  if (s.llmProvider === "gemini" && llmKeyOf(s)) return llmKeyOf(s);
  if (s.sttProvider === "gemini" && sttKeyOf(s)) return sttKeyOf(s);
  return "";
}

async function resolveTtsModel(key) {
  const cacheKey = `tts|${key}`;
  if (modelCache.has(cacheKey)) return modelCache.get(cacheKey);
  const r = await fetchWithRetry(`${GEMINI_OPENAI}/models`, () => ({
    headers: { Authorization: `Bearer ${key}` },
  }), { label: "Gemini", timeoutMs: 20000 });
  // Si la lista no trae modelos de voz (Google no siempre los incluye), se prueba el conocido.
  const picked = pickTtsModel(((await r.json()).data || []).map((m) => m.id)) || DEFAULT_TTS_MODEL;
  modelCache.set(cacheKey, picked);
  return picked;
}

// Pide el audio de un trozo de texto. Devuelve { pcm, rate }.
async function ttsRequest(key, model, text) {
  let r;
  try {
    r = await fetchWithRetry(`${GEMINI_NATIVE}/models/${model}:generateContent`, () => ({
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${TTS_STYLE}\n\n${text}` }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: TTS_VOICE } } },
        },
      }),
    }), { label: "Audio (Gemini)", timeoutMs: TTS_TIMEOUT_MS });
  } catch (e) {
    throw /\(429\)/.test(e.message) ? new Error(TTS_QUOTA) : e;
  }
  const parts = (await r.json()).candidates?.[0]?.content?.parts || [];
  const audio = parts.find((p) => p.inlineData?.data)?.inlineData;
  if (!audio) throw new Error(NO_AUDIO);
  return { pcm: base64ToBytes(audio.data), rate: sampleRateOf(audio.mimeType) };
}

// Convierte el texto del resumen en un WAV. Devuelve { wav: ArrayBuffer, model }.
export async function synthesizeSpeech(settings, text) {
  const key = geminiKeyOf(settings);
  if (!key) throw new Error(NO_GEMINI_KEY);
  const model = await resolveTtsModel(key);
  const pieces = [];
  for (const part of splitText(text, TTS_MAX_CHARS)) pieces.push(await ttsRequest(key, model, part));
  return { wav: pcm16ToWav(concatBytes(pieces.map((p) => p.pcm)), pieces[0]?.rate), model };
}
