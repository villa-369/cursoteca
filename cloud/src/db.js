// Acceso a la base de datos D1.
import { displayTitle } from "../../extension/core.js";

export const MAX_FRAMES = 12;
export const MAX_ASKS = 40; // preguntas de la web que se guardan por clase mientras la extensión no las recoge
const ID = /^[a-z0-9]{1,16}$/;
export const validId = (id) => ID.test(id || "");

// Guarda (o reemplaza) una clase. Si llegan capturas, reemplazan a las anteriores.
// asksDone: la última pregunta de la web que la extensión ya metió en lesson.chat; se borran hasta ahí.
export async function putLesson(db, id, lesson, frames, asksDone) {
  const s = lesson.summary || {};
  const stmts = [db.prepare(
    `INSERT INTO lessons (id, data, title, course, module, module_order, ord, tldr, host, duration, status, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
     ON CONFLICT(id) DO UPDATE SET data = ?2, title = ?3, course = ?4, module = ?5, module_order = ?6, ord = ?7,
       tldr = ?8, host = ?9, duration = ?10, status = ?11, updated_at = ?12`,
  ).bind(id, JSON.stringify(lesson), displayTitle(lesson), lesson.course || "", lesson.module || "",
    lesson.moduleOrder ?? null, lesson.order ?? null, s.tldr || "", lesson.host || "", lesson.duration || 0,
    lesson.status || "", lesson.updatedAt || Date.now())];
  if (Number.isInteger(asksDone) && asksDone > 0) {
    stmts.push(db.prepare("DELETE FROM asks WHERE id = ?1 AND n <= ?2").bind(id, asksDone));
  }
  if (Array.isArray(frames)) {
    stmts.push(db.prepare("DELETE FROM frames WHERE id = ?1").bind(id));
    frames.slice(0, MAX_FRAMES).forEach((f, n) => {
      if (typeof f?.dataUrl === "string" && f.dataUrl.startsWith("data:image/")) {
        stmts.push(db.prepare("INSERT INTO frames (id, n, t, data) VALUES (?1, ?2, ?3, ?4)").bind(id, n, Number(f.t) || 0, f.dataUrl));
      }
    });
  }
  await db.batch(stmts);
}

export const deleteLesson = (db, id) => db.batch([
  db.prepare("DELETE FROM lessons WHERE id = ?1").bind(id),
  db.prepare("DELETE FROM frames WHERE id = ?1").bind(id),
  db.prepare("DELETE FROM asks WHERE id = ?1").bind(id),
  db.prepare("DELETE FROM audio WHERE id = ?1").bind(id),
  db.prepare("DELETE FROM audio_parts WHERE id = ?1").bind(id),
]);

export async function getAsks(db, id) {
  const { results } = await db.prepare("SELECT n, q, a, at FROM asks WHERE id = ?1 ORDER BY n").bind(id).all();
  return results;
}

export async function addAsk(db, id, q, a) {
  await db.batch([
    db.prepare("INSERT INTO asks (id, q, a, at) VALUES (?1, ?2, ?3, ?4)").bind(id, q, a, Date.now()),
    db.prepare(`DELETE FROM asks WHERE id = ?1 AND n NOT IN
      (SELECT n FROM asks WHERE id = ?1 ORDER BY n DESC LIMIT ?2)`).bind(id, MAX_ASKS),
  ]);
}

// El chat completo: el de la extensión más las preguntas hechas en la web que aún no recogió.
export const withAsks = (chat = [], asks = []) =>
  [...chat, ...asks.flatMap((x) => [{ role: "user", text: x.q }, { role: "assistant", text: x.a }])];

// Lista ligera para «Mis clases», con los mismos campos que el índice de la extensión.
export async function listLessons(db) {
  const { results } = await db.prepare(
    "SELECT id, title, course, module, module_order, ord, tldr, host, duration, status, updated_at FROM lessons",
  ).all();
  return results.map((r) => ({
    key: r.id, title: r.title, course: r.course || "", module: r.module || "", moduleOrder: r.module_order,
    order: r.ord, tldr: r.tldr, host: r.host, duration: r.duration, status: r.status, updatedAt: r.updated_at,
  }));
}

export async function getLesson(db, id) {
  const row = await db.prepare("SELECT data FROM lessons WHERE id = ?1").bind(id).first();
  return row ? JSON.parse(row.data) : null;
}

export async function getFrameTimes(db, id) {
  const { results } = await db.prepare("SELECT n, t FROM frames WHERE id = ?1 ORDER BY n").bind(id).all();
  return results;
}

export async function getFrame(db, id, n) {
  const row = await db.prepare("SELECT data FROM frames WHERE id = ?1 AND n = ?2").bind(id, n).first();
  if (!row) return null;
  const m = row.data.match(/^data:(image\/[a-z+]+);base64,(.*)$/);
  if (!m) return null;
  return { type: m[1], bytes: Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)) };
}
