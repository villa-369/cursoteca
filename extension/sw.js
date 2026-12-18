// Service worker: abre el panel, coordina la captura, guarda las clases y genera el resumen.
// Puede reiniciarse en cualquier momento: el estado de la sesión vive en chrome.storage.session.
import { DEFAULT_SETTINGS, summarizeLesson } from "./ai.js";
import { getAudio, putAudio, deleteAudio } from "./audio-store.js";
import { cloudEnabled, pushLesson, pushAudio, removeLesson, framesSignature, newAsks, asksToMessages } from "./cloud.js";
import { lessonKey, hashKey, mergeChunk, covered, courseHint, cleanPlacement, suggestPlacement, displayTitle, cleanTitle, moduleOrderOf } from "./core.js";

const FRAME_EVERY_MS = 90 * 1000;
const FIRST_FRAME_AFTER_MS = 10 * 1000;
const MAX_FRAMES = 40;
const FRAME_MIN_GAP_S = 30;     // no guardar dos capturas del mismo momento del video
const FRAME_WIDTH = 1024;
const BLACK_THRESHOLD = 8;      // brillo medio (0-255) por debajo del cual la captura se considera negra
const START_TIMEOUT_MS = 5000;
const FRAME_LOCK_MS = 3000;     // si el marco del reproductor deja de informar, se acepta otro
const MAX_CHUNK_ERRORS = 5;
const SYNC_DELAY_MS = 4000;
const PULL_MIN_GAP_MS = 30000; // al abrir una clase, recoger preguntas de la web como mucho cada 30 s     // espera a que terminen los cambios seguidos antes de subir a la nube

// ---------- abrir el panel al pulsar el icono ----------
// El clic también concede activeTab, que tabCapture.getMediaStreamId exige para esa pestaña.
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => chrome.sidePanel.open({ windowId: tab.windowId }));
});
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
});

// ---------- almacenamiento ----------
export async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}
const lid = (key) => "lesson:" + hashKey(key);
const fid = (key) => "frames:" + hashKey(key);

async function getLesson(key) {
  return (await chrome.storage.local.get(lid(key)))[lid(key)] || null;
}

// Cola de promesas por nombre: las lecturas-modificaciones-escrituras de un mismo recurso van en serie
// para no perder actualizaciones cuando llegan varios mensajes a la vez.
const queues = new Map();
function serial(name, fn) {
  const prev = queues.get(name) || Promise.resolve();
  const next = prev.then(fn, fn);
  queues.set(name, next.catch(() => {}));
  return next;
}

// fn recibe la clase actual (o null) y devuelve la nueva (o null/undefined para no cambiar nada).
function updateLesson(key, fn) {
  return serial("lesson:" + key, async () => {
    const cur = await getLesson(key);
    const res = await fn(cur);
    if (!res) return cur;
    const saved = { ...res, updatedAt: Date.now() };
    await chrome.storage.local.set({ [lid(key)]: saved });
    await updateIndex(saved);
    if (isSettled(saved.status)) scheduleSync(key);
    return saved;
  }).catch((e) => { console.error("Cursoteca: no se pudo guardar la clase", e); return null; });
}

function updateIndex(l) {
  return serial("index", async () => {
    const { index = [] } = await chrome.storage.local.get("index");
    const entry = {
      key: l.key, url: l.url, title: displayTitle(l), host: l.host, updatedAt: l.updatedAt,
      status: l.status, tldr: l.summary?.tldr || "", duration: l.duration || 0,
      coveredSec: covered(l.coverage || []),
      course: l.course || "", module: l.module || "", moduleOrder: l.moduleOrder ?? null, order: l.order ?? null, courseHint: l.courseHint || null,
    };
    const next = [entry, ...index.filter((x) => x.key !== l.key)].sort((a, b) => b.updatedAt - a.updatedAt);
    await chrome.storage.local.set({ index: next });
  });
}

function removeFromIndex(key) {
  return serial("index", async () => {
    const { index = [] } = await chrome.storage.local.get("index");
    await chrome.storage.local.set({ index: index.filter((x) => x.key !== key) });
  });
}

// ---------- nube (opcional) ----------
// Mientras se escucha o se resume, la clase cambia sin parar: se sube cuando queda quieta.
const isSettled = (status) => !["capturing", "finishing", "summarizing"].includes(status);
const syncTimers = new Map();
function scheduleSync(key) {
  clearTimeout(syncTimers.get(key));
  syncTimers.set(key, setTimeout(() => { syncTimers.delete(key); syncLesson(key).catch(() => {}); }, SYNC_DELAY_MS));
}

const setCloudStatus = (patch) => chrome.storage.local.set({ cloudStatus: { at: Date.now(), ...patch } });

// Sube una clase. force: aunque la subida automática esté desactivada, y con capturas.
function syncLesson(key, { force = false } = {}) {
  return serial("cloud", async () => {
    const settings = await getSettings();
    if (!cloudEnabled(settings) || (!settings.cloudSync && !force)) return false;
    const lesson = await getLesson(key);
    if (!lesson || !isSettled(lesson.status)) return false;
    const id = hashKey(key);
    const store = await chrome.storage.local.get([fid(key), "done:" + id, "cloudState"]);
    const frames = store[fid(key)] || [];
    const state = store.cloudState || {};
    const sig = framesSignature(frames);
    const asksDone = state[id]?.asks || 0;
    let res;
    try {
      res = await pushLesson(settings, lesson, {
        frames: force || state[id]?.frames !== sig ? frames : undefined, done: store["done:" + id], asksDone,
      });
    } catch (e) {
      await setCloudStatus({ ok: false, error: e.message });
      throw e;
    }
    // Preguntas hechas en el celular: se suman al chat de la clase y se suben en la próxima sincronización.
    const fresh = newAsks(res.asks, asksDone);
    if (fresh.length) {
      await updateLesson(key, (l) => l && { ...l, chat: [...(l.chat || []), ...asksToMessages(fresh)].slice(-40) });
    }
    const { cloudState: latest = {} } = await chrome.storage.local.get("cloudState");
    await chrome.storage.local.set({
      cloudState: { ...latest, [id]: { at: Date.now(), frames: sig, asks: fresh.length ? fresh.at(-1).n : asksDone } },
    });
    const audioError = await syncAudio(settings, key).then(() => null, (e) => e.message);
    await setCloudStatus(audioError ? { ok: false, error: `La clase se subió, pero su audio no: ${audioError}` } : { ok: true, error: null });
    return true;
  });
}

// Sube el audio del resumen si es nuevo (cloudAt marca la versión que ya está en la nube).
async function syncAudio(settings, key) {
  const id = hashKey(key);
  const record = await getAudio(id);
  if (!record || record.cloudAt === record.createdAt) return;
  await pushAudio(settings, key, record.blob);
  const now = await getAudio(id); // si se rehízo mientras subía, el nuevo queda pendiente
  if (now?.createdAt === record.createdAt) await putAudio(id, { ...now, cloudAt: record.createdAt });
}

async function syncAll() {
  const { index = [] } = await chrome.storage.local.get("index");
  let sent = 0;
  const failed = [];
  for (const x of index) {
    try { if (await syncLesson(x.key, { force: true })) sent++; } catch (e) { failed.push(e.message); }
    if (failed.length >= 3) break; // si la nube falla, no insistir con todas
  }
  if (failed.length && !sent) throw new Error(failed[0]);
  return { ok: true, sent, failed: failed.length };
}

async function unsyncLesson(key) {
  const settings = await getSettings();
  if (!cloudEnabled(settings)) return;
  const id = hashKey(key);
  try {
    await removeLesson(settings, key);
    const { cloudState = {} } = await chrome.storage.local.get("cloudState");
    const { [id]: _gone, ...rest } = cloudState;
    await chrome.storage.local.set({ cloudState: rest });
  } catch (e) {
    await setCloudStatus({ ok: false, error: `No se pudo borrar de la nube: ${e.message}` });
  }
}

// Marcar tareas se guarda desde el panel (done:<hash>): también se sube.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== "local") return;
  const hashes = Object.keys(changes).filter((k) => k.startsWith("done:")).map((k) => k.slice(5));
  if (!hashes.length) return;
  const { index = [] } = await chrome.storage.local.get("index");
  index.filter((x) => hashes.includes(hashKey(x.key))).forEach((x) => scheduleSync(x.key));
});

function newLesson(key, tab) {
  return {
    key, url: tab.url, title: tab.title || "Clase", host: new URL(tab.url).hostname.replace(/^www\./, ""),
    createdAt: Date.now(), status: "idle", duration: 0, coverage: [], transcript: [], summary: null,
    chat: [], errors: [], course: "", module: "", order: null, courseHint: courseHint(tab.url),
  };
}

// Una clase nueva del mismo curso que otras ya clasificadas cae sola en ese curso, con el siguiente número.
async function newLessonPlaced(key, tab) {
  const l = newLesson(key, tab);
  const { index = [] } = await chrome.storage.local.get("index");
  return { ...l, ...(suggestPlacement(index, l.courseHint) || {}) };
}

// Cambia el nombre de un curso (o de un módulo dentro de un curso) en todas sus clases.
async function renameGroup({ course, module, to }) {
  const name = cleanPlacement({ course: module == null ? to : course, module: module == null ? "" : to });
  const target = module == null ? name.course : name.module;
  if (!target) throw new Error("Escribe un nombre.");
  const { index = [] } = await chrome.storage.local.get("index");
  const hits = index.filter((x) => x.course === course && (module == null || (x.module || "") === module));
  for (const x of hits) {
    await updateLesson(x.key, (l) => l && (module == null ? { ...l, course: target } : { ...l, module: target }));
  }
  return { changed: hits.length };
}

// Un módulo tiene un solo número: se guarda igual en todas sus clases.
async function setModuleOrder({ course, module, moduleOrder }) {
  const { index = [] } = await chrome.storage.local.get("index");
  const n = cleanPlacement({ course, module, moduleOrder }).moduleOrder;
  for (const x of index.filter((e) => e.course === course && e.module === module && (e.moduleOrder ?? null) !== n)) {
    await updateLesson(x.key, (l) => l && { ...l, moduleOrder: n });
  }
}

// Guarda título, curso, módulo y número de una clase. Si el módulo ya existe y no se indicó su número,
// hereda el de sus otras clases; si se indicó, se aplica a todas.
async function classify(msg) {
  const place = cleanPlacement(msg);
  if (place.module && place.moduleOrder == null) {
    const { index = [] } = await chrome.storage.local.get("index");
    place.moduleOrder = moduleOrderOf(index.filter((x) => x.key !== msg.key), place.course, place.module);
  }
  const saved = await updateLesson(msg.key, (l) => l && {
    ...l, ...place, ...(msg.title !== undefined ? { customTitle: cleanTitle(msg.title, l) } : {}),
  });
  if (place.module && place.moduleOrder != null) await setModuleOrder(place);
  return saved;
}

// ---------- sesión de captura (sobrevive a reinicios del service worker) ----------
const getSession = async () => (await chrome.storage.session.get("session")).session || null;
const patchSession = (patch) => serial("session", async () => {
  const s = await getSession();
  if (s) await chrome.storage.session.set({ session: { ...s, ...patch } });
});
const setLive = (patch) => serial("live", async () => {
  const { live = {} } = await chrome.storage.session.get("live");
  await chrome.storage.session.set({ live: { ...live, ...patch } });
});
const clearSession = () => serial("session", () => chrome.storage.session.remove(["session", "live"]));

async function hasOffscreen() {
  const ctxs = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  return ctxs.length > 0;
}
async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Grabar el audio de la clase para transcribirlo",
  });
}
async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
}

// Espera la confirmación del documento que graba (o su error).
let startWaiter = null;
function waitForStart() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { startWaiter = null; reject(new Error("el grabador no respondió a tiempo")); }, START_TIMEOUT_MS);
    startWaiter = {
      ok: () => { clearTimeout(timer); startWaiter = null; resolve(); },
      fail: (err) => { clearTimeout(timer); startWaiter = null; reject(new Error(err)); },
    };
  });
}

const PERMISSION_ERROR = "Chrome no dio permiso para capturar el audio. Pulsa el icono de Cursoteca " +
  "(en la barra de extensiones) estando en la clase y vuelve a intentarlo.";

// Reserva la sesión de forma atómica: dos paneles no pueden empezar a la vez.
function claimSession(tabId) {
  return serial("session", async () => {
    const cur = await getSession();
    if (cur) {
      if (cur.tabId === tabId && !cur.stopping && !cur.starting) return { already: true };
      throw new Error(cur.stopping
        ? "Todavía se están transcribiendo los últimos minutos de la clase anterior. Espera unos segundos."
        : "Ya estás transcribiendo otra clase. Termínala primero.");
    }
    await chrome.storage.session.set({ session: { tabId, starting: true, startingAt: Date.now() } });
    return { already: false };
  });
}

async function startCapture({ tabId, seekTo, rate }) {
  if ((await claimSession(tabId)).already) return { ok: true };
  let key = null;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!/^https?:/.test(tab.url || "")) throw new Error("Abre la clase en una pestaña normal del navegador.");
    const settings = await getSettings();

    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch {
      throw new Error(PERMISSION_ERROR);
    }

    key = lessonKey(tab.url);
    await updateLesson(key, async (l) => ({
      ...(l || await newLessonPlaced(key, tab)),
      courseHint: l?.courseHint || courseHint(tab.url),
      title: tab.title || l?.title || "Clase",
      url: tab.url,
      status: "capturing",
      error: null,
      errors: [],
    }));
    await chrome.storage.session.set({
      session: {
        tabId, windowId: tab.windowId, key, url: tab.url, summarizeAfter: true, stopping: false,
        lastFrameAt: Date.now() - FRAME_EVERY_MS + FIRST_FRAME_AFTER_MS, frameId: null, frameSeenAt: 0,
      },
      live: { key, mode: "waiting", recording: false, pending: 0, videoT: seekTo || 0, startedAt: Date.now() },
    });

    // Inyecta el script en todos los marcos posibles (sirve también en plataformas fuera de la lista).
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] }).catch(() => {});

    try {
      await ensureOffscreen();
      const started = waitForStart();
      chrome.runtime.sendMessage({ target: "offscreen", type: "start", streamId, settings, lessonKey: key, title: tab.title })
        .catch((e) => startWaiter?.fail(e.message));
      await started;
    } catch (e) {
      throw new Error("No se pudo capturar el audio de la pestaña: " + e.message);
    }
    // Si el usuario detuvo la captura mientras arrancaba, no se reactiva el reproductor.
    const s = await getSession();
    if (!s || s.stopping) return { ok: true };
    chrome.tabs.sendMessage(tabId, { type: "capture-on" }).catch(() => {});
    chrome.tabs.sendMessage(tabId, { type: "prepare", seekTo, rate }).catch(() => {});
    return { ok: true };
  } catch (e) {
    await abortCapture(key, e.message, tabId);
    throw e;
  }
}

async function abortCapture(key, error, tabId) {
  if (tabId != null) chrome.tabs.sendMessage(tabId, { type: "capture-off" }).catch(() => {});
  await closeOffscreen();
  await clearSession();
  if (key) await updateLesson(key, (l) => l && { ...l, status: l.summary ? "done" : l.transcript?.length ? "partial" : "error", error });
}

// summarize: generar el resumen al terminar de transcribir lo pendiente.
async function stopCapture({ summarize }) {
  const s = await getSession();
  if (!s || s.stopping || s.starting) return;
  await patchSession({ summarizeAfter: summarize, stopping: true });
  chrome.tabs.sendMessage(s.tabId, { type: "capture-off" }).catch(() => {});
  await updateLesson(s.key, (l) => l && { ...l, status: "finishing" });
  if (await hasOffscreen()) {
    chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }).catch(() => onCaptureDone());
  } else {
    await onCaptureDone();
  }
}

// Toma y borra la sesión de forma atómica: si llega dos veces el aviso de fin, solo uno sigue.
function takeSession() {
  return serial("session", async () => {
    const s = await getSession();
    if (s) await chrome.storage.session.remove(["session", "live"]);
    return s;
  });
}

async function onCaptureDone() {
  const s = await takeSession();
  await closeOffscreen();
  if (!s?.key) return;
  chrome.tabs.sendMessage(s.tabId, { type: "capture-off" }).catch(() => {});
  // Leer a través de la cola de la clase garantiza que los últimos tramos ya se unieron.
  const l = await updateLesson(s.key, () => null);
  if (!l) return;
  if (s.summarizeAfter && l.transcript?.length) return summarize(s.key);
  await updateLesson(s.key, (x) => x && { ...x, status: x.summary ? "done" : "partial" });
}

// Chrome cierra un service worker si una respuesta tarda más de 30 s: mientras se resume
// se le mantiene despierto con una llamada trivial cada 20 s.
const KEEPALIVE_MS = 20000;
async function withKeepAlive(fn) {
  const timer = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), KEEPALIVE_MS);
  try { return await fn(); } finally { clearInterval(timer); }
}

const summarizing = new Set();
async function summarize(key) {
  if (summarizing.has(key)) return;
  summarizing.add(key);
  try {
    await withKeepAlive(() => doSummarize(key));
  } finally {
    summarizing.delete(key);
  }
}

async function doSummarize(key) {
  const settings = await getSettings();
  const l = await updateLesson(key, (x) => x && { ...x, status: "summarizing", summarizingSince: Date.now(), error: null });
  if (!l) return;
  if (!l.transcript?.length) {
    await updateLesson(key, (x) => x && { ...x, status: "partial", error: "Aún no hay transcripción para resumir." });
    return;
  }
  const frames = (await chrome.storage.local.get(fid(key)))[fid(key)] || [];
  try {
    const summary = await summarizeLesson(settings, l, frames);
    await updateLesson(key, (x) => x && { ...x, summary, status: "done", error: null, summarizedAt: Date.now() });
  } catch (e) {
    await updateLesson(key, (x) => x && { ...x, status: "error", error: "No se pudo generar el resumen. " + e.message });
  }
}

// ---------- capturas de pantalla para dar contexto visual ----------
async function maybeCaptureFrame(s, t) {
  if (Date.now() - s.lastFrameAt < FRAME_EVERY_MS) return;
  const settings = await getSettings();
  if (!settings.screenshots) return;
  await patchSession({ lastFrameAt: Date.now() });
  const tab = await chrome.tabs.get(s.tabId).catch(() => null);
  if (!tab?.active) return; // solo si la pestaña de la clase está visible
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  if (win?.state === "minimized") return;
  try {
    const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 70 });
    const dataUrl = await shrink(url);
    if (!dataUrl) return;
    await serial("frames:" + s.key, async () => {
      const frames = (await chrome.storage.local.get(fid(s.key)))[fid(s.key)] || [];
      const next = [...frames.filter((f) => Math.abs(f.t - t) > FRAME_MIN_GAP_S), { t, dataUrl }]
        .sort((a, b) => a.t - b.t);
      // Si hay demasiadas, se descartan repartidas para conservar toda la clase.
      const kept = next.length > MAX_FRAMES ? next.filter((_, i) => i !== Math.floor(next.length / 2)) : next;
      await chrome.storage.local.set({ [fid(s.key)]: kept.slice(-MAX_FRAMES) });
    });
  } catch { /* sin permiso para capturar esta pestaña o no visible */ }
}

// Reduce la captura a 1024 px de ancho en JPEG. Devuelve null si es negra (video protegido).
async function shrink(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const bmp = await createImageBitmap(blob);
  const probe = new OffscreenCanvas(32, 18);
  const pc = probe.getContext("2d");
  pc.drawImage(bmp, 0, 0, 32, 18);
  const px = pc.getImageData(0, 0, 32, 18).data;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
  if (sum / (px.length / 4) / 3 < BLACK_THRESHOLD) return null;
  const w = Math.min(FRAME_WIDTH, bmp.width), h = Math.round((bmp.height * w) / bmp.width);
  const c = new OffscreenCanvas(w, h);
  c.getContext("2d").drawImage(bmp, 0, 0, w, h);
  const out = await c.convertToBlob({ type: "image/jpeg", quality: 0.6 });
  const buf = new Uint8Array(await out.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return "data:image/jpeg;base64," + btoa(bin);
}

// ---------- mensajes de la página ----------
async function onVideoState(msg, sender) {
  const s = await getSession();
  if (!s?.key || s.tabId !== sender.tab.id || s.stopping) return;
  // Si hay varios videos en distintos marcos, se sigue al primero que informó mientras siga vivo.
  const fresh = Date.now() - (s.frameSeenAt || 0) < FRAME_LOCK_MS;
  if (s.frameId != null && s.frameId !== sender.frameId && fresh) return;
  await patchSession({ frameId: sender.frameId, frameSeenAt: Date.now() });

  chrome.runtime.sendMessage({ target: "offscreen", type: "video-state", state: msg }).catch(() => {});
  await setLive({ videoT: msg.t, videoPaused: msg.paused, rate: msg.rate, duration: msg.duration || 0 });
  if (msg.duration) {
    await updateLesson(s.key, (l) => l && Math.abs((l.duration || 0) - msg.duration) > 1 && { ...l, duration: msg.duration });
  }
  if (!msg.paused && !msg.ended) maybeCaptureFrame(s, msg.t);
}

// ---------- mensajes del documento que graba ----------
async function onOffscreenMessage(msg) {
  const s = await getSession();
  switch (msg.type) {
    case "capture-started": startWaiter?.ok(); break;
    case "mode": await setLive({ mode: msg.mode }); break;
    case "recording":
      await setLive(msg.on ? { recording: true, chunkStart: msg.videoStart } : { recording: false, chunkStart: null });
      break;
    case "queue": await setLive({ pending: msg.pending }); break;
    case "chunk-result":
      await updateLesson(msg.lessonKey, (l) => {
        if (!l) return null;
        // El último tramo puede pasarse unos décimos del final del video.
        const end = l.duration ? Math.min(msg.chunk.videoEnd, l.duration) : msg.chunk.videoEnd;
        return mergeChunk(l, { ...msg.chunk, videoEnd: end });
      });
      break;
    case "chunk-error":
      await updateLesson(msg.lessonKey, (l) => l && { ...l, errors: [...(l.errors || []), msg.error].slice(-MAX_CHUNK_ERRORS) });
      break;
    case "video-ended": {
      const st = await getSettings();
      if (s && !s.stopping) await stopCapture({ summarize: st.autoSummary });
      break;
    }
    case "capture-error":
      if (startWaiter) startWaiter.fail(msg.error);
      else await abortCapture(s?.key, "No se pudo capturar el audio: " + msg.error, s?.tabId);
      break;
    case "capture-done": await onCaptureDone(); break;
  }
}

// ---------- mensajes del panel ----------
const panelHandlers = {
  start: (msg) => startCapture(msg),
  stop: () => stopCapture({ summarize: true }),           // "Terminar y resumir"
  cancel: () => stopCapture({ summarize: false }),        // "Detener": guarda lo transcrito, sin resumen
  pause: async (msg) => {
    const s = await getSession();
    if (!s) return;
    chrome.runtime.sendMessage({ target: "offscreen", type: "manual-pause", paused: msg.paused }).catch(() => {});
    chrome.tabs.sendMessage(s.tabId, { type: msg.paused ? "pause-video" : "play-video" }).catch(() => {});
    await setLive({ manualPaused: msg.paused });
  },
  summarize: (msg) => summarize(msg.key),
  classify: (msg) => classify(msg),
  "module-order": (msg) => setModuleOrder(msg),
  rename: (msg) => renameGroup(msg),
  "append-chat": (msg) => updateLesson(msg.key, (l) => l && { ...l, chat: [...(l.chat || []), ...msg.messages].slice(-40) }),
  delete: async (msg) => {
    const s = await getSession();
    if (s?.key === msg.key) throw new Error("Detén la transcripción de esta clase antes de borrarla.");
    const id = hashKey(msg.key);
    await serial("lesson:" + msg.key, () => chrome.storage.local.remove(["lesson:" + id, "frames:" + id, "done:" + id]));
    await removeFromIndex(msg.key);
    // El audio del resumen vive aparte (IndexedDB): si no se puede borrar, la clase igual queda borrada.
    await deleteAudio(id).catch((e) => console.warn("Cursoteca: no se pudo borrar el audio de la clase.", e));
    clearTimeout(syncTimers.get(msg.key));
    unsyncLesson(msg.key);
  },
  "cloud-sync-all": () => syncAll(),
  // Se acaba de crear el audio del resumen: se sube con la clase (si la subida automática está activa).
  "cloud-audio": async (msg) => ({ ok: true, synced: await syncLesson(msg.key) }),
  // Al abrir una clase en el panel: trae las preguntas hechas en el celular.
  "cloud-pull": async (msg) => {
    const { cloudState = {} } = await chrome.storage.local.get("cloudState");
    if (Date.now() - (cloudState[hashKey(msg.key)]?.at || 0) < PULL_MIN_GAP_MS) return { ok: true, skipped: true };
    return { ok: true, synced: await syncLesson(msg.key).catch(() => false) };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === "video-state" && sender.tab) { onVideoState(msg, sender); return; }
  if (msg.type === "content-ready" && sender.tab) {
    getSession().then((s) => {
      if (s && s.tabId === sender.tab.id && !s.stopping) {
        chrome.tabs.sendMessage(sender.tab.id, { type: "capture-on" }, { frameId: sender.frameId }).catch(() => {});
      }
    });
    return;
  }
  if (msg.target === "sw") {
    // Se responde cuando el mensaje ya se procesó (el grabador espera la unión de cada tramo).
    onOffscreenMessage(msg).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message }));
    return true;
  }
  if (msg.target === "offscreen") return; // no es para el service worker

  const handler = panelHandlers[msg.type];
  if (!handler) return;
  Promise.resolve(handler(msg))
    .then((r) => reply(r && r.ok !== undefined ? r : { ok: true }))
    .catch((e) => reply({ ok: false, error: e.message }));
  return true; // respuesta asíncrona
});

// Si la pestaña cambia de lección o se cierra, se termina la captura (transcribiendo lo pendiente).
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url) return;
  const s = await getSession();
  if (s && s.tabId === tabId && !s.stopping && lessonKey(info.url) !== s.key) {
    const st = await getSettings();
    stopCapture({ summarize: st.autoSummary });
  }
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const s = await getSession();
  if (s && s.tabId === tabId && !s.stopping) {
    const st = await getSettings();
    stopCapture({ summarize: st.autoSummary });
  }
});

// Repara clases que quedaron "a medias" (navegador cerrado, extensión recargada o
// service worker detenido a mitad de un resumen): sin sesión activa, pasan a incompletas.
const STALE_SUMMARY_MS = 10 * 60 * 1000;
const STALE_START_MS = 30 * 1000;
async function reconcileStale() {
  const s = await getSession();
  if (s?.starting && Date.now() - s.startingAt > STALE_START_MS) await clearSession();
  const live = s && !s.starting ? s.key : null;
  const { index = [] } = await chrome.storage.local.get("index");
  for (const e of index.filter((x) => ["capturing", "finishing", "summarizing"].includes(x.status) && x.key !== live)) {
    await updateLesson(e.key, (l) => {
      if (!l || Date.now() - (l.updatedAt || 0) < STALE_START_MS) return null; // recién tocada: puede estar empezando
      const summarizingNow = l.status === "summarizing" && (summarizing.has(l.key) || Date.now() - (l.summarizingSince || 0) < STALE_SUMMARY_MS);
      return summarizingNow ? null : { ...l, status: l.summary ? "done" : "partial" };
    });
  }
}
chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.session.clear();
  await reconcileStale();
});
reconcileStale().catch(() => {});
