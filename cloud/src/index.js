// Cursoteca en la nube: recibe las clases desde la extensión y las muestra en HTML para el celular.
import panelCss from "../../extension/panel.css";
import { isAuthorized, checkKey, sessionCookie, clearCookie } from "./auth.js";
import { validId, putLesson, deleteLesson, listLessons, getLesson, getFrameTimes, getFrame, getAsks, addAsk, withAsks } from "./db.js";
import { loginPage, libraryPage, lessonPage, chatHtml } from "./pages.js";
import { putAudio, getAudioMeta, serveAudio, isWav, MAX_AUDIO_BYTES } from "./audio.js";
import { askLesson } from "../../extension/ai.js";

const MAX_BODY_BYTES = 20 * 1024 * 1024;
const MAX_QUESTION_CHARS = 1000;

// «Pregúntale» en la web usa la IA con la clave guardada como secreto en Cloudflare (LLM_KEY).
const aiSettings = (env) => ({
  llmProvider: env.LLM_PROVIDER || "gemini",
  llmKey: env.LLM_KEY,
  llmModel: env.LLM_MODEL || "",
  llmBase: env.LLM_BASE || "",
  nvidiaBackupKey: env.NVIDIA_KEY || "", // opcional: respaldo si Gemini está saturado
  summaryLang: env.NOTES_LANG || "español",
});

async function ask(req, env, id) {
  if (req.method !== "POST") return json({ ok: false, error: "Método no permitido." }, 405);
  if (!env.LLM_KEY) {
    return json({ ok: false, error: "Falta la clave de IA en la nube. En la carpeta cloud: npx wrangler secret put LLM_KEY" }, 503);
  }
  let body;
  try { body = await req.json(); } catch { return json({ ok: false, error: "JSON inválido." }, 400); }
  const question = String(body?.question || "").trim().slice(0, MAX_QUESTION_CHARS);
  if (!question) return json({ ok: false, error: "Escribe una pregunta." }, 400);
  const lesson = await getLesson(env.DB, id);
  if (!lesson) return json({ ok: false, error: "Esa clase no existe." }, 404);
  if (!lesson.transcript?.length) return json({ ok: false, error: "Esta clase no tiene transcripción." }, 400);
  let answer;
  try {
    answer = await askLesson(aiSettings(env), { ...lesson, chat: withAsks(lesson.chat, await getAsks(env.DB, id)) }, question);
  } catch (e) {
    return json({ ok: false, error: e.message || "La IA no respondió." }, 502);
  }
  if (!answer) return json({ ok: false, error: "La IA devolvió una respuesta vacía. Prueba de nuevo." }, 502);
  await addAsk(env.DB, id, question, answer);
  return json({ ok: true, answer, html: chatHtml(lesson, [{ role: "user", text: question }, { role: "assistant", text: answer }]) });
}
// La extensión sube el audio del resumen (WAV) de una clase que ya está en la nube.
async function uploadAudio(req, env, id) {
  if (req.method !== "PUT") return json({ ok: false, error: "Método no permitido." }, 405);
  if (Number(req.headers.get("Content-Length") || 0) > MAX_AUDIO_BYTES) return json({ ok: false, error: "El audio es demasiado grande." }, 413);
  if (!(await getLesson(env.DB, id))) return json({ ok: false, error: "Esa clase no existe en la nube: súbela primero." }, 404);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_AUDIO_BYTES) return json({ ok: false, error: "El audio es demasiado grande." }, 413);
  if (!isWav(bytes)) return json({ ok: false, error: "El audio debe ser un archivo WAV." }, 400);
  await putAudio(env.DB, id, bytes);
  return json({ ok: true, size: bytes.length });
}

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
  const m = url.pathname.match(/^\/api\/lessons\/([^/]+?)(\/ask|\/audio)?$/);
  if (!m || !validId(m[1])) return json({ ok: false, error: "No encontrado." }, 404);
  const id = m[1];
  if (m[2] === "/ask") return ask(req, env, id);
  if (m[2] === "/audio") return uploadAudio(req, env, id);
  if (req.method === "DELETE") { await deleteLesson(env.DB, id); return json({ ok: true }); }
  if (req.method !== "PUT") return json({ ok: false, error: "Método no permitido." }, 405);
  if (Number(req.headers.get("Content-Length") || 0) > MAX_BODY_BYTES) return json({ ok: false, error: "La clase es demasiado grande." }, 413);
  let body;
  try { body = await req.json(); } catch { return json({ ok: false, error: "JSON inválido." }, 400); }
  if (!body?.lesson || typeof body.lesson !== "object") return json({ ok: false, error: "Falta la clase." }, 400);
  await putLesson(env.DB, id, body.lesson, body.frames, body.asksDone);
  // Devuelve las preguntas hechas en la web para que la extensión las sume al chat de la clase.
  return json({ ok: true, asks: await getAsks(env.DB, id) });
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
      const [frames, asks, audio] = await Promise.all([
        getFrameTimes(env.DB, lesson[1]), getAsks(env.DB, lesson[1]), getAudioMeta(env.DB, lesson[1])]);
      return html(lessonPage(lesson[1], { ...data, chat: withAsks(data.chat, asks) }, frames,
        { audio, notesLang: env.NOTES_LANG || "español" }));
    }
    const audioPath = path.match(/^\/a\/([^/]+)$/);
    if (audioPath && validId(audioPath[1])) {
      const id = audioPath[1], download = url.searchParams.has("dl");
      return serveAudio(req, env.DB, id, download ? await getLesson(env.DB, id) : null, download);
    }
    const frame = path.match(/^\/f\/([^/]+)\/(\d+)$/);
    if (frame && validId(frame[1])) {
      const img = await getFrame(env.DB, frame[1], Number(frame[2]));
      if (img) return new Response(img.bytes, { headers: { "Content-Type": img.type, "Cache-Control": "private, max-age=86400" } });
    }
    return html("<p>No encontrado. <a href='/'>Volver</a></p>", 404);
  },
};
