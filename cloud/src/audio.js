// Audio del resumen en la nube: lo sube la extensión (PUT /api/lessons/:id/audio) y se oye o
// descarga en el celular (GET /a/:id). Responde a «Range»: Safari en iPhone no reproduce audio sin eso.
import { safeFileName, displayTitle } from "../../extension/core.js";

export const AUDIO_PART_BYTES = 1000000;
export const MAX_AUDIO_BYTES = 60 * 1024 * 1024; // ~20 min de voz de Gemini en WAV
const WAV = "audio/wav";

// ¿Es un WAV? (cabecera RIFF…WAVE)
export function isWav(bytes) {
  const tag = (o) => String.fromCharCode(...bytes.subarray(o, o + 4));
  return bytes.length > 44 && tag(0) === "RIFF" && tag(8) === "WAVE";
}

export async function putAudio(db, id, bytes) {
  await db.batch([
    db.prepare("DELETE FROM audio WHERE id = ?1").bind(id),
    db.prepare("DELETE FROM audio_parts WHERE id = ?1").bind(id),
  ]);
  // Una parte por petición: un lote con todo el audio podría pasar el límite de tamaño de D1.
  for (let n = 0; n * AUDIO_PART_BYTES < bytes.length; n++) {
    const part = bytes.slice(n * AUDIO_PART_BYTES, (n + 1) * AUDIO_PART_BYTES);
    await db.prepare("INSERT INTO audio_parts (id, n, data) VALUES (?1, ?2, ?3)").bind(id, n, part.buffer).run();
  }
  await db.prepare("INSERT INTO audio (id, size, part_size, type, created_at) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(id, bytes.length, AUDIO_PART_BYTES, WAV, Date.now()).run();
}

export const getAudioMeta = (db, id) =>
  db.prepare("SELECT size, part_size, type, created_at FROM audio WHERE id = ?1").bind(id).first();

// Bytes start..end (incluidos) del audio, leyendo solo las partes necesarias.
async function readAudio(db, id, meta, start, end) {
  const first = Math.floor(start / meta.part_size), last = Math.floor(end / meta.part_size);
  const { results } = await db.prepare("SELECT n, data FROM audio_parts WHERE id = ?1 AND n BETWEEN ?2 AND ?3 ORDER BY n")
    .bind(id, first, last).all();
  const parts = results.map((r) => new Uint8Array(r.data));
  const joined = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { joined.set(p, at); at += p.length; }
  const offset = start - first * meta.part_size;
  return joined.subarray(offset, offset + end - start + 1);
}

// «bytes=a-b», «bytes=a-» o «bytes=-n». null si no hay rango; false si no se puede servir.
export function parseRange(header, size) {
  const m = String(header || "").match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return header ? false : null;
  let start, end;
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  return start <= end && start < size ? { start, end } : false;
}

// Nombre del archivo al descargar: con tildes (filename*) y una versión ASCII por si el navegador es viejo.
function disposition(lesson) {
  const name = `${safeFileName(lesson ? displayTitle(lesson) : "")}.wav`;
  const ascii = name.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/"/g, "") || "clase.wav";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export async function serveAudio(req, db, id, lesson, download) {
  const meta = await getAudioMeta(db, id);
  if (!meta) return new Response("Esta clase no tiene audio.", { status: 404 });
  const range = parseRange(req.headers.get("Range"), meta.size);
  const headers = { "Content-Type": meta.type, "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=3600" };
  if (download) headers["Content-Disposition"] = disposition(lesson);
  if (range === false) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${meta.size}` } });
  const { start, end } = range || { start: 0, end: meta.size - 1 };
  const body = await readAudio(db, id, meta, start, end);
  return new Response(body, {
    status: range ? 206 : 200,
    headers: { ...headers, "Content-Length": String(body.length), ...(range ? { "Content-Range": `bytes ${start}-${end}/${meta.size}` } : {}) },
  });
}
