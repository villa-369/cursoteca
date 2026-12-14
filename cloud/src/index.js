// Cursoteca en la nube: recibe las clases desde la extensión y las muestra en HTML para el celular.
import panelCss from "../../extension/panel.css";
import { isAuthorized, checkKey, sessionCookie, clearCookie } from "./auth.js";
import { validId, putLesson, deleteLesson, listLessons, getLesson, getFrameTimes, getFrame } from "./db.js";
import { loginPage, libraryPage, lessonPage } from "./pages.js";

const MAX_BODY_BYTES = 20 * 1024 * 1024;
const html = (body, status = 200, headers = {}) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers } });
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

async function api(req, env, url) {
  if (!(await isAuthorized(req, env))) return json({ ok: false, error: "Clave incorrecta." }, 401);
  if (url.pathname === "/api/ping") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM lessons").first();
    return json({ ok: true, lessons: row.n });
  }
  const m = url.pathname.match(/^\/api\/lessons\/([^/]+)$/);
  if (!m || !validId(m[1])) return json({ ok: false, error: "No encontrado." }, 404);
  const id = m[1];
  if (req.method === "DELETE") { await deleteLesson(env.DB, id); return json({ ok: true }); }
  if (req.method !== "PUT") return json({ ok: false, error: "Método no permitido." }, 405);
  if (Number(req.headers.get("Content-Length") || 0) > MAX_BODY_BYTES) return json({ ok: false, error: "La clase es demasiado grande." }, 413);
  let body;
  try { body = await req.json(); } catch { return json({ ok: false, error: "JSON inválido." }, 400); }
  if (!body?.lesson || typeof body.lesson !== "object") return json({ ok: false, error: "Falta la clase." }, 400);
  await putLesson(env.DB, id, body.lesson, body.frames);
  return json({ ok: true });
}

async function login(req, env, url) {
  const secure = url.protocol === "https:";
  if (req.method !== "POST") return html(loginPage());
  const form = await req.formData();
  const key = String(form.get("clave") || "").trim();
  if (!(await checkKey(key, env))) return html(loginPage("Clave incorrecta."), 401);
  return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": sessionCookie(key, secure) } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (!env.CURSOTECA_TOKEN) return html("<p>Falta configurar la clave: <code>wrangler secret put CURSOTECA_TOKEN</code>.</p>", 500);
    if (path === "/panel.css") return new Response(panelCss, { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
    if (path.startsWith("/api/")) return api(req, env, url);
    if (path === "/entrar") return login(req, env, url);
    if (path === "/salir") return new Response(null, { status: 303, headers: { Location: "/entrar", "Set-Cookie": clearCookie(url.protocol === "https:") } });
    if (!(await isAuthorized(req, env))) return new Response(null, { status: 303, headers: { Location: "/entrar" } });

    if (path === "/") return html(libraryPage(await listLessons(env.DB)));
    const lesson = path.match(/^\/c\/([^/]+)$/);
    if (lesson && validId(lesson[1])) {
      const data = await getLesson(env.DB, lesson[1]);
      if (!data) return html("<p>Esa clase no existe. <a href='/'>Volver</a></p>", 404);
      return html(lessonPage(lesson[1], data, await getFrameTimes(env.DB, lesson[1])));
    }
    const frame = path.match(/^\/f\/([^/]+)\/(\d+)$/);
    if (frame && validId(frame[1])) {
      const img = await getFrame(env.DB, frame[1], Number(frame[2]));
      if (img) return new Response(img.bytes, { headers: { "Content-Type": img.type, "Cache-Control": "private, max-age=86400" } });
    }
    return html("<p>No encontrado. <a href='/'>Volver</a></p>", 404);
  },
};
