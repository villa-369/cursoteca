// Documento oculto que graba el audio de la pestaña de la clase en tramos y los transcribe.
// Cada tramo corresponde a reproducción continua del video, así cada frase queda ligada
// al minuto exacto de la clase aunque el alumno pause, adelante, retroceda o cambie la velocidad.
// Ojo: aquí solo existe chrome.runtime; todo resultado se envía al service worker por mensajes.
import { transcribeBlob } from "./ai.js";
import { mapSegments } from "./core.js";

const MAX_CHUNK_MS = 5 * 60 * 1000; // tramos de 5 min de audio: resultados progresivos y archivos pequeños
const MIN_CHUNK_S = 1.5;            // tramos más cortos no valen la pena (suelen ser silencio)
const JUMP_TOLERANCE_S = 2.5;       // diferencia entre el minuto esperado y el real que se considera un salto
const NO_VIDEO_TIMEOUT_MS = 4000;   // sin <video> en este tiempo → modo libre (si aparece después, se pasa a modo video)
const BITRATE = 32000;

let S = null; // sesión activa

const post = (msg) => chrome.runtime.sendMessage({ target: "sw", ...msg }).catch(() => {});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== "offscreen") return;
  switch (msg.type) {
    case "start": start(msg).catch((e) => post({ type: "capture-error", error: e.message })); break;
    case "video-state": onVideoState(msg.state); break;
    case "manual-pause": onManualPause(msg.paused); break;
    case "stop": stop(); break;
  }
});

async function start({ streamId, settings, lessonKey, title }) {
  if (S) return post({ type: "capture-started" });
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
    video: false,
  });
  // Capturar una pestaña la silencia: se reenvía el audio a los altavoces para que sigas oyendo la clase.
  const ctx = new AudioContext();
  ctx.createMediaStreamSource(stream).connect(ctx.destination);

  S = {
    stream, ctx, settings, lessonKey, title,
    mode: "waiting", // waiting → video (sincronizado con el <video>) | free (sin video detectado)
    cur: null,       // tramo que se está grabando
    queue: [],       // tramos esperando transcripción
    busy: false,
    pendingStops: 0, // grabadores detenidos cuyo onstop aún no llegó
    freeOffset: 0,   // en modo libre: segundos de audio grabados hasta ahora
    manualPaused: false,
    stopping: false,
    endedSent: false,
    mime: MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm",
  };
  post({ type: "capture-started" });
  setTimeout(() => {
    if (S && S.mode === "waiting" && !S.stopping) {
      S.mode = "free";
      post({ type: "mode", mode: "free" });
      if (!S.manualPaused) startChunk(S.freeOffset, 1);
    }
  }, NO_VIDEO_TIMEOUT_MS);
}

function onManualPause(paused) {
  if (!S || S.stopping) return;
  S.manualPaused = paused;
  if (paused) stopChunk();
  else if (S.mode === "free") startChunk(S.freeOffset, 1);
  // En modo video, el siguiente estado del reproductor reanuda la grabación.
}

function onVideoState(st) {
  if (!S || S.stopping) return;
  if (S.mode === "free") stopChunk(); // apareció el reproductor: lo grabado hasta ahora queda con el reloj libre
  if (S.mode !== "video") { S.mode = "video"; post({ type: "mode", mode: "video" }); }
  if (S.manualPaused) return stopChunk();

  if (st.paused || st.ended) {
    stopChunk();
    if (st.ended && !S.endedSent) { S.endedSent = true; post({ type: "video-ended" }); }
    return;
  }
  S.endedSent = false;
  const now = performance.now();
  if (!S.cur) return startChunk(st.t, st.rate);
  const expected = S.cur.videoStart + ((now - S.cur.startedAt) / 1000) * S.cur.rate;
  const jumped = Math.abs(st.t - expected) > JUMP_TOLERANCE_S;
  if (jumped || st.rate !== S.cur.rate || now - S.cur.startedAt > MAX_CHUNK_MS) {
    stopChunk();
    startChunk(st.t, st.rate);
  }
}

function startChunk(videoStart, rate) {
  if (!S || S.cur || S.stopping) return;
  const rec = new MediaRecorder(S.stream, { mimeType: S.mime, audioBitsPerSecond: BITRATE });
  const parts = [];
  const chunk = { rec, parts, videoStart, rate, startedAt: performance.now(), audioDur: 0 };
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  rec.onstop = () => onRecorderStopped(chunk);
  rec.onerror = () => onRecorderStopped(chunk);
  rec.start(1000);
  S.cur = chunk;
  post({ type: "recording", on: true, videoStart, rate });
  // En modo libre no llegan estados del video que corten el tramo: se corta por tiempo aquí.
  if (S.mode === "free") {
    chunk.timer = setTimeout(() => {
      if (S?.cur === chunk) { stopChunk(); startChunk(S.freeOffset, 1); }
    }, MAX_CHUNK_MS);
  }
}

function stopChunk() {
  if (!S?.cur) return;
  const c = S.cur;
  S.cur = null;
  clearTimeout(c.timer);
  c.audioDur = (performance.now() - c.startedAt) / 1000;
  // Se actualiza ya (no en onstop) para que el siguiente tramo libre empiece en el segundo correcto.
  if (S.mode === "free") S.freeOffset += c.audioDur;
  if (c.rec.state !== "inactive") { S.pendingStops++; c.done = false; c.rec.stop(); } else c.done = true;
  post({ type: "recording", on: false });
}

function onRecorderStopped(chunk) {
  if (!S || chunk.done) return;
  chunk.done = true;
  if (S.cur === chunk) {
    // El grabador falló a mitad del tramo (no lo detuvimos nosotros): se cierra aquí.
    S.cur = null;
    clearTimeout(chunk.timer);
    chunk.audioDur = (performance.now() - chunk.startedAt) / 1000;
    if (S.mode === "free") S.freeOffset += chunk.audioDur;
    post({ type: "recording", on: false });
  } else {
    S.pendingStops--;
  }
  if (chunk.audioDur >= MIN_CHUNK_S && chunk.parts.length) {
    S.queue.push({
      blob: new Blob(chunk.parts, { type: "audio/webm" }),
      videoStart: chunk.videoStart, rate: chunk.rate, audioDur: chunk.audioDur,
    });
    postQueue();
  }
  pump();
}

const postQueue = () => post({ type: "queue", pending: S.queue.length + (S.busy ? 1 : 0) });

// Transcribe los tramos de uno en uno, en orden.
async function pump() {
  if (!S) return;
  if (S.busy) return;
  if (!S.queue.length) return maybeFinish();
  S.busy = true;
  const job = S.queue.shift();
  postQueue();
  const session = S;
  try {
    const segs = await transcribeBlob(job.blob, session.settings, session.title);
    // Se espera la confirmación: así el aviso de fin nunca llega antes que el último tramo.
    await post({
      type: "chunk-result",
      lessonKey: session.lessonKey,
      chunk: {
        videoStart: job.videoStart,
        videoEnd: job.videoStart + job.audioDur * job.rate,
        segments: mapSegments(segs, job.videoStart, job.rate),
        audioDur: job.audioDur,
      },
    });
  } catch (e) {
    post({ type: "chunk-error", lessonKey: session.lessonKey, error: e.message, videoStart: job.videoStart });
  }
  if (S !== session) return;
  S.busy = false;
  postQueue();
  pump();
}

// Se cierra solo cuando no queda nada grabando, por cerrar ni por transcribir.
function maybeFinish() {
  if (!S?.stopping || S.busy || S.queue.length || S.cur || S.pendingStops > 0) return;
  const key = S.lessonKey;
  S.stream.getTracks().forEach((t) => t.stop());
  S.ctx.close().catch(() => {});
  S = null;
  post({ type: "capture-done", lessonKey: key });
}

// Detiene la grabación pero transcribe todo lo ya grabado antes de avisar que terminó.
function stop() {
  if (!S) return post({ type: "capture-done" });
  S.stopping = true;
  stopChunk();
  pump(); // si el último tramo aún se está cerrando, onRecorderStopped lo encola y vuelve a llamar a pump()
}
