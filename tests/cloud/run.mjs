// Prueba de la nube de Cursoteca: levanta el Worker en local (wrangler dev, D1 local) y prueba la API y las páginas.
// Uso: npm run test:cloud
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLOUD = path.join(HERE, "..", "..", "cloud");
const WORK = path.join(HERE, ".work");
const CONFIG = path.join(CLOUD, "wrangler.example.toml");
const PORT = 8799;
const KEY = "clave-de-prueba-123";
const BASE = `http://127.0.0.1:${PORT}`;
const WRANGLER = path.join(HERE, "..", "..", "node_modules", "wrangler", "bin", "wrangler.js");

fs.rmSync(WORK, { recursive: true, force: true });
const wr = (args, opts = {}) => [process.execPath, [WRANGLER, ...args, "-c", CONFIG, "--persist-to", WORK], { cwd: CLOUD, ...opts }];

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(true); console.log(`  ✔ ${name}`); }
  catch (e) { results.push(false); console.log(`  ✖ ${name}\n    ${e.stack}`); throw e; }
}

console.log("\nCursoteca — prueba de la nube (Worker + D1 en local)\n");

// IA simulada (compatible con OpenAI) para «Pregúntale»: guarda lo que recibe y responde con un minuto.
const aiCalls = [];
const ai = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    aiCalls.push({ url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: `Respuesta ${aiCalls.length}: lo explica en [01:05].` } }] }));
  });
});
await new Promise((r) => ai.listen(0, "127.0.0.1", r));
const AI_BASE = `http://127.0.0.1:${ai.address().port}`;
execFileSync(...wr(["d1", "migrations", "apply", "cursoteca", "--local"], { stdio: "ignore", env: { ...process.env, CI: "1" } }));
const [cmd, args, opts] = wr(["dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1", "--var", `CURSOTECA_TOKEN:${KEY}`,
  "--var", "LLM_KEY:clave-ia", "--var", `LLM_BASE:${AI_BASE}`, "--var", "LLM_MODEL:modelo-prueba", "--show-interactive-dev-session=false"]);
const dev = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
dev.stdout.on("data", (d) => (log += d)); dev.stderr.on("data", (d) => (log += d));

const auth = { Authorization: `Bearer ${KEY}` };
const req = (p, init = {}) => fetch(BASE + p, { redirect: "manual", ...init });
const JPEG = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]).toString("base64");
const lesson = {
  key: "https://youtube.com/watch?v=abcdefghijk", url: "https://www.youtube.com/watch?v=abcdefghijk&list=PL1",
  title: "Pestaña", customTitle: "Precio sin regateo", host: "youtube.com", status: "done", duration: 600, updatedAt: 1765700000000,
  course: "Meta <Ads>", module: "Fundamentos", moduleOrder: 1, order: 2,
  transcript: [{ start: 0, end: 4, text: "Bienvenidos a la clase." }, { start: 65, end: 70, text: "Ahora el precio." }],
  summary: { title: "IA", tldr: "Cómo presentar el precio [01:05].", summary: "### Tema\n- punto **clave**", key_concepts: [], steps: [],
    action_items: [{ task: "Practicar el anclaje", timestamp: 65 }], resources: [], quotes: [], chapters: [{ start: 65, title: "Precio", summary: "" }],
    review_questions: [], screen_notes: "" },
  chat: [{ role: "user", text: "¿Cuándo?" }, { role: "assistant", text: "Al final [01:05]." }],
  done: { 0: true },
};

try {
  for (let i = 0; i < 120; i++) {
    try { await fetch(BASE + "/entrar"); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
    if (i === 119) throw new Error("wrangler dev no arrancó:\n" + log);
  }

  await step("sin clave: la API responde 401 y las páginas mandan a /entrar", async () => {
    assert.equal((await req("/api/ping")).status, 401);
    assert.equal((await req("/api/ping", { headers: { Authorization: "Bearer otra" } })).status, 401);
    const r = await req("/");
    assert.equal(r.status, 303);
    assert.equal(r.headers.get("location"), "/entrar");
    assert.equal((await req("/c/abc")).status, 303);
  });

  await step("con clave: ping, subir una clase con capturas y validar entradas", async () => {
    assert.deepEqual(await (await req("/api/ping", { headers: auth })).json(), { ok: true, lessons: 0 });
    const put = (id, body) => req(`/api/lessons/${id}`, { method: "PUT", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await put("abc123", { lesson, frames: [{ t: 14, dataUrl: JPEG }, { t: 99, dataUrl: "javascript:alert(1)" }] })).status, 200);
    assert.equal((await put("../x", { lesson })).status, 404);
    assert.equal((await put("abc123", { nada: 1 })).status, 400);
    assert.deepEqual(await (await req("/api/ping", { headers: auth })).json(), { ok: true, lessons: 1 });
  });

  let cookie;
  await step("entrar en el celular: clave mala avisa, clave buena deja una cookie HttpOnly", async () => {
    const bad = await req("/entrar", { method: "POST", body: new URLSearchParams({ clave: "mala" }) });
    assert.equal(bad.status, 401);
    assert.match(await bad.text(), /Clave incorrecta/);
    const ok = await req("/entrar", { method: "POST", body: new URLSearchParams({ clave: KEY }) });
    assert.equal(ok.status, 303);
    const set = ok.headers.get("set-cookie");
    assert.match(set, /HttpOnly/);
    assert.match(set, /SameSite=Lax/);
    cookie = set.split(";")[0];
  });

  await step("«Mis clases» en HTML: curso, módulo numerado, clase y texto escapado", async () => {
    const page = await (await req("/", { headers: { Cookie: cookie } })).text();
    assert.match(page, /<link rel="manifest"/);
    assert.match(page, /Meta &lt;Ads&gt;/);
    assert.ok(!page.includes("Meta <Ads>"));
    assert.match(page, /Módulo 1 · Fundamentos/);
    assert.match(page, /<span class="num">2\.<\/span>Precio sin regateo/);
    assert.match(page, /href="\/c\/abc123"/);
  });

  await step("la clase en HTML: resumen, minutos que abren YouTube, tareas, transcripción, chat y capturas", async () => {
    const page = await (await req("/c/abc123", { headers: { Cookie: cookie } })).text();
    assert.match(page, /<h1>Precio sin regateo<\/h1>/);
    assert.match(page, /Meta &lt;Ads&gt; › Módulo 1 · Fundamentos › Clase 2/);
    assert.match(page, /<h4>Tema<\/h4>/);
    assert.match(page, /<b>clave<\/b>/);
    assert.match(page, /href="https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk&t=65s">01:05<\/a>/);
    assert.match(page, /<li class="done"><input type="checkbox" disabled data-i="0" checked/);
    assert.match(page, /Bienvenidos a la clase\./);
    assert.match(page, /class="msg assistant">Al final <a class="ts"/);
    assert.match(page, /src="\/f\/abc123\/0"/);
    assert.ok(!page.includes("/f/abc123/1"), "una captura que no es imagen se descarta");
    const img = await req("/f/abc123/0", { headers: { Cookie: cookie } });
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.equal((await img.arrayBuffer()).byteLength, 9);
    assert.equal((await req("/panel.css")).headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal((await req("/manifest.webmanifest")).status, 200);
  });

  await step("Pregúntale en la web: responde con la IA, guarda la pregunta y la devuelve a la extensión", async () => {
    const askApi = (body, headers = { Cookie: cookie }) => req("/api/lessons/abc123/ask", {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await askApi({ question: "x" }, {})).status, 401);
    assert.equal((await askApi({ question: "   " })).status, 400);
    const r = await askApi({ question: "¿Cuándo habla del <precio>?" });
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    assert.equal(j.answer, "Respuesta 1: lo explica en [01:05].");
    assert.match(j.html, /<div class="msg user">¿Cuándo habla del &lt;precio&gt;\?<\/div>/);
    assert.match(j.html, /href="https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk&t=65s">01:05<\/a>/);
    const sent = aiCalls.at(-1);
    assert.equal(sent.url, "/chat/completions");
    assert.equal(sent.auth, "Bearer clave-ia");
    assert.equal(sent.body.model, "modelo-prueba");
    const prompt = sent.body.messages[1].content;
    assert.match(prompt, /Bienvenidos a la clase/);
    assert.match(prompt, /Alumno: ¿Cuándo\?/, "incluye el chat que vino de la extensión");

    // La segunda pregunta lleva la primera como historia, y la página muestra ambas.
    await askApi({ question: "¿Y después?" });
    assert.match(aiCalls.at(-1).body.messages[1].content, /Alumno: ¿Cuándo habla del <precio>\?/);
    const page = await (await req("/c/abc123", { headers: { Cookie: cookie } })).text();
    assert.match(page, /Pregúntale/);
    assert.match(page, /id="askForm"/);
    assert.match(page, /Respuesta 2: lo explica en/);

    // La extensión sube la clase: recibe las preguntas de la web; al confirmar que las sumó, la nube las borra.
    const put = (body) => req("/api/lessons/abc123", { method: "PUT", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const first = await (await put({ lesson })).json();
    assert.deepEqual(first.asks.map((x) => x.q), ["¿Cuándo habla del <precio>?", "¿Y después?"]);
    const last = first.asks.at(-1).n;
    const merged = { ...lesson, chat: [...lesson.chat, ...first.asks.flatMap((x) => [{ role: "user", text: x.q }, { role: "assistant", text: x.a }])] };
    const second = await (await put({ lesson: merged, asksDone: last })).json();
    assert.deepEqual(second.asks, []);
    const again = await (await req("/c/abc123", { headers: { Cookie: cookie } })).text();
    assert.equal(again.split("Respuesta 2: lo explica").length, 2, "sin preguntas repetidas");
    // Lección sin transcripción: no se puede preguntar.
    await put({ lesson: { ...merged, transcript: [] } });
    assert.equal((await askApi({ question: "¿algo?" })).status, 400);
    await put({ lesson: merged });
  });

  await step("audio del resumen: subirlo, oírlo por partes (Range) y descargarlo con su nombre", async () => {
    // WAV de 2,5 MB: se guarda en 3 partes en D1.
    const size = 2500000;
    const wav = Buffer.alloc(size);
    for (let i = 44; i < size; i++) wav[i] = i % 251;
    wav.write("RIFF", 0); wav.write("WAVE", 8);
    const upload = (id, body, headers = auth) => req(`/api/lessons/${id}/audio`, { method: "PUT", headers: { ...headers, "Content-Type": "audio/wav" }, body });
    assert.equal((await upload("abc123", wav, {})).status, 401);
    assert.equal((await upload("nohay1", wav)).status, 404, "la clase debe existir en la nube");
    assert.equal((await upload("abc123", Buffer.from("no es un wav, es texto cualquiera de prueba con más de 44 bytes"))).status, 400);
    assert.equal((await upload("abc123", wav)).status, 200);

    const full = await req("/a/abc123", { headers: { Cookie: cookie } });
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "audio/wav");
    assert.equal(full.headers.get("accept-ranges"), "bytes");
    assert.ok(Buffer.from(await full.arrayBuffer()).equals(wav), "el audio vuelve entero y sin cambios");

    const part = await req("/a/abc123", { headers: { Cookie: cookie, Range: "bytes=999990-1000009" } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), `bytes 999990-1000009/${size}`);
    assert.ok(Buffer.from(await part.arrayBuffer()).equals(wav.subarray(999990, 1000010)), "rango que cruza dos partes");
    const tail = await req("/a/abc123", { headers: { Cookie: cookie, Range: "bytes=-10" } });
    assert.ok(Buffer.from(await tail.arrayBuffer()).equals(wav.subarray(size - 10)));
    assert.equal((await req("/a/abc123", { headers: { Cookie: cookie, Range: `bytes=${size}-` } })).status, 416);
    assert.equal((await req("/a/abc123")).status, 303, "sin entrar no se oye");

    const dl = await req("/a/abc123?dl=1", { headers: { Cookie: cookie, Range: "bytes=0-1" } });
    assert.equal(dl.headers.get("content-disposition"), `attachment; filename="Precio sin regateo.wav"; filename*=UTF-8''Precio%20sin%20regateo.wav`);

    const page = await (await req("/c/abc123", { headers: { Cookie: cookie } })).text();
    assert.match(page, /id="speakBtn"/);
    assert.match(page, /<audio controls preload="metadata" src="\/a\/abc123\?v=\d+">/);
    assert.match(page, /href="\/a\/abc123\?v=\d+&amp;dl=1" download>⬇ Descargar audio/);
    const speech = JSON.parse(page.match(/<script type="application\/json" id="speech">(.*?)<\/script>/s)[1]);
    assert.equal(speech.lang, "es");
    assert.equal(speech.chunks.join(" "), "Precio sin regateo. Cómo presentar el precio. Tema. punto clave. Tareas para ti. Practicar el anclaje. Capítulos. Precio.");
  });

  await step("se ve bien en un celular (capturas en tests/e2e/screenshots/celular-*.png)", async () => {
    const shots = path.join(HERE, "..", "e2e", "screenshots");
    fs.mkdirSync(shots, { recursive: true });
    const browser = await chromium.launch({ channel: "chromium" });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto(BASE + "/entrar");
    await page.screenshot({ path: path.join(shots, "celular-entrar.png") });
    await page.fill('input[name="clave"]', KEY);
    await page.click('button[type="submit"]');
    await page.waitForSelector("details.course");
    await page.screenshot({ path: path.join(shots, "celular-mis-clases.png") });
    await page.click('a[href="/c/abc123"]');
    await page.waitForSelector(".tldr");
    await page.screenshot({ path: path.join(shots, "celular-clase.png"), fullPage: true });
    // «▶ Escuchar» con la voz del teléfono (simulada): lee los trozos del resumen y se puede pausar y detener.
    await page.evaluate(() => {
      window.__spoken = [];
      Object.assign(window.speechSynthesis, {
        getVoices: () => [], speak: (u) => window.__spoken.push(u.text), pause() {}, resume() {}, cancel() {},
      });
    });
    await page.click("#speakBtn");
    assert.match(await page.textContent("#speakBtn"), /Pausar/);
    assert.match((await page.evaluate(() => window.__spoken)).join(" "), /^Precio sin regateo\./);
    await page.click("#speakBtn");
    assert.match(await page.textContent("#speakBtn"), /Seguir/);
    await page.click("#speakStop");
    assert.match(await page.textContent("#speakBtn"), /Escuchar/);
    // El reproductor carga el audio con la cookie de la sesión (sin pedir otra vez la clave).
    const audioRes = await page.request.get(BASE + (await page.getAttribute("audio", "src")), { headers: { Range: "bytes=0-3" } });
    assert.equal(audioRes.status(), 206);
    assert.equal((await audioRes.body()).toString(), "RIFF");
    await page.click('[data-tab="transcripcion"]');
    assert.equal(await page.isVisible("#resumen"), false);
    await page.fill("#tq", "precio");
    assert.equal(await page.locator(".seg:not([hidden])").count(), 1);
    await page.screenshot({ path: path.join(shots, "celular-transcripcion.png") });
    await page.click('[data-tab="preguntas"]');
    await page.fill("#askInput", "¿Qué tarea deja?");
    await page.click('#askForm button[type="submit"]');
    await page.waitForFunction(() => /Respuesta \d+/.test(document.querySelector("#chatLog").lastElementChild.textContent));
    assert.equal(await page.locator("#chatLog .msg.user").last().textContent(), "¿Qué tarea deja?");
    assert.equal(await page.locator("#chatLog .msg.pending").count(), 0);
    await page.screenshot({ path: path.join(shots, "celular-preguntale.png") });
    await browser.close();
  });

  await step("borrar la clase la quita de la nube", async () => {
    assert.equal((await req("/api/lessons/abc123", { method: "DELETE", headers: auth })).status, 200);
    assert.equal((await req("/c/abc123", { headers: { Cookie: cookie } })).status, 404);
    assert.equal((await req("/f/abc123/0", { headers: { Cookie: cookie } })).status, 404);
    assert.equal((await req("/a/abc123", { headers: { Cookie: cookie } })).status, 404, "el audio se borra con la clase");
    assert.match(await (await req("/", { headers: { Cookie: cookie } })).text(), /Todavía no hay clases/);
    const out = await req("/salir", { headers: { Cookie: cookie } });
    assert.match(out.headers.get("set-cookie"), /Max-Age=0/);
  });
} catch {
  /* el detalle ya se imprimió */
} finally {
  dev.kill();
  ai.close();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed} pasos correctos, ${failed} fallidos.`);
process.exit(failed || !results.length ? 1 : 0);
