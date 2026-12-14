// Sincronización opcional con «Cursoteca en la nube» (carpeta cloud/), desplegada en la cuenta
// de Cloudflare de cada persona. Sin dirección y clave en Ajustes, no se envía nada.
import { hashKey, spread } from "./core.js";

export const CLOUD_FRAMES = 12; // capturas que se suben por clase, repartidas por la clase

export const cloudBase = (s) => String(s.cloudUrl || "").trim().replace(/\/+$/, "");
export const cloudEnabled = (s) => !!(cloudBase(s) && String(s.cloudToken || "").trim());

// Solo https (o el propio equipo, para pruebas): la clave viaja en cada petición.
export function validCloudUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname));
  } catch {
    return false;
  }
}

async function call(s, path, init = {}) {
  let r;
  try {
    r = await fetch(cloudBase(s) + path, {
      ...init,
      headers: { Authorization: `Bearer ${String(s.cloudToken).trim()}`, ...(init.headers || {}) },
    });
  } catch {
    throw new Error("No se pudo conectar con tu nube. Revisa la dirección y tu conexión.");
  }
  const body = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Error("La clave de la nube no es correcta.");
  if (!r.ok) throw new Error(body.error || `La nube respondió con un error (${r.status}).`);
  return body;
}

export const pingCloud = (s) => call(s, "/api/ping");

// Firma de las capturas: si no cambió, no se vuelven a subir (son lo que más pesa).
export const framesSignature = (frames = []) => (frames.length ? `${frames.length}:${frames.at(-1).t}` : "0");

// Sube la clase (con sus tareas marcadas). frames: lista completa, o undefined para no tocar las de la nube.
export function pushLesson(s, lesson, { frames, done } = {}) {
  const body = { lesson: { ...lesson, done: done || {} } };
  if (frames) body.frames = spread(frames, CLOUD_FRAMES).map(({ t, dataUrl }) => ({ t, dataUrl }));
  return call(s, `/api/lessons/${hashKey(lesson.key)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export const removeLesson = (s, key) => call(s, `/api/lessons/${hashKey(key)}`, { method: "DELETE" });
