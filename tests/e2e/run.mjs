// Prueba de extremo a extremo de Cursoteca con Playwright (Chromium + extensión cargada).
// Uso: npm run test:e2e   (HEADED=1 para ver el navegador)
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { WORK, SHOTS, VIDEO_SECONDS, CLOUD_KEY, ensureTestVideo, startServer, buildTestExtension, waitFor } from "./lib.mjs";
import { hashKey } from "../../extension/core.js";

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✔ ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    results.push({ name, ok: false, error: e });
    console.log(`  ✖ ${name}\n    ${e.stack || e.message}`);
    throw e;
  }
}

fs.mkdirSync(SHOTS, { recursive: true });
ensureTestVideo();
const extPath = buildTestExtension();
const { server, origin, cloudCalls } = await startServer();
const userDataDir = path.join(WORK, "profile");
fs.rmSync(userDataDir, { recursive: true, force: true });

const context = await chromium.launchPersistentContext(userDataDir, {
  channel: "chromium",
  headless: !process.env.HEADED,
  viewport: { width: 1100, height: 700 },
  args: [
    `--disable-extensions-except=${extPath}`,
    `--load-extension=${extPath}`,
    "--autoplay-policy=no-user-gesture-required",
  ],
});

let panel, lessonPage, sw;
const shot = (name) => panel.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });

// ---------- utilidades sobre la página de la clase ----------
const playerFrame = () => lessonPage.frames().find((f) => f.url().includes("/player/")) || lessonPage.mainFrame();
const videoEval = (fn, arg) => playerFrame().evaluate(
  ([src, a]) => {
    const host = document.querySelector("nv-player");
    const v = host ? host.shadowRoot.querySelector("video") : document.querySelector("video");
    return new Function("v", "a", `return (${src})(v, a)`)(v, a);
  },
  [fn.toString(), arg],
);
const videoState = () => videoEval((v) => ({ t: v.currentTime, paused: v.paused, ended: v.ended, rate: v.playbackRate, muted: v.muted }));

// ---------- utilidades sobre el almacenamiento de la extensión ----------
const storage = (keys) => panel.evaluate((k) => chrome.storage.local.get(k), keys);
const sessionStore = () => panel.evaluate(() => chrome.storage.session.get(null));
async function lessonFor(urlPart) {
  const all = await storage(null);
  return Object.entries(all).find(([k, v]) => k.startsWith("lesson:") && v.url.includes(urlPart))?.[1] || null;
}

async function openPanel() {
  // El panel se abre en una ventana aparte para que la pestaña de la clase siga visible (capturas de pantalla).
  const pagePromise = context.waitForEvent("page");
  await sw.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("panel.html"), type: "popup", width: 420, height: 900 }));
  const p = await pagePromise;
  await p.waitForLoadState("domcontentloaded");
  await p.setViewportSize({ width: 400, height: 900 });
  return p;
}

try {
  sw = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");

  console.log("\nCursoteca — prueba de extremo a extremo\n");

  await step("abre la clase y el panel; sin claves muestra Ajustes", async () => {
    lessonPage = await context.newPage();
    await lessonPage.goto(`${origin}/curso/leccion-1.html`);
    await waitFor(() => lessonPage.frames().some((f) => f.url().includes("/player/")), { what: "iframe del reproductor" });
    panel = await openPanel();
    await panel.waitForSelector("#viewSettings:not([hidden])");
    await shot("01-ajustes");
  });

  await step("configura claves y «Probar claves» responde OK", async () => {
    await panel.fill('input[name="sttKey"]', "gsk_prueba");
    assert.equal(await panel.inputValue("#llmProvider"), "gemini", "Gemini (gratis) debe venir elegido por defecto");
    await panel.fill('input[name="llmKey"]', "AIza-prueba");
    await panel.click("#testBtn");
    await waitFor(async () => /Transcripción OK[\s\S]*Resumen OK/.test(await panel.textContent("#testResult")), { what: "resultado de Probar claves" });
    await panel.click('#settingsForm button[type="submit"]');
    await panel.waitForSelector("#viewLesson:not([hidden])");
    const { settings } = await storage("settings");
    assert.equal(settings.sttKey, "gsk_prueba");
    assert.equal(settings.speed, 1.5);
  });

  await step("muestra la clase con título, dominio y opciones (1,5× por defecto)", async () => {
    await panel.waitForSelector("#startBox:not([hidden])");
    assert.match(await panel.textContent("#lTitle"), /Lección 1/);
    assert.equal(await panel.textContent("#lHost"), "127.0.0.1");
    assert.equal(await panel.inputValue("#optSpeed"), "1.5");
    assert.equal(await panel.isChecked("#optFromStart"), true);
    assert.match(await panel.textContent("#startBtn"), /Transcribir esta clase/);
    await shot("02-clase-inicio");
  });

  await step("sin permiso de captura muestra un error claro", async () => {
    await panel.evaluate(() => chrome.storage.local.set({ __denyCapture: true }));
    await panel.click("#startBtn");
    await panel.waitForSelector("#errorBox:not([hidden])");
    assert.match(await panel.textContent("#errorBox"), /Pulsa el icono de Cursoteca/);
    await shot("03-error-permiso");
    await panel.evaluate(() => chrome.storage.local.remove("__denyCapture"));
  });

  let snapshot;
  await step("inicia a 1,5× desde el inicio y muestra el estado en vivo", async () => {
    await videoEval((v) => { v.currentTime = 7; v.playbackRate = 1; });
    await panel.click("#startBtn");
    await panel.waitForSelector("#liveBox:not([hidden])");
    assert.equal(await panel.isHidden("#errorBox"), true, "el error anterior debe desaparecer");
    const st = await waitFor(async () => { const s = await videoState(); return !s.paused && s.t > 0.5 && s; }, { what: "video reproduciéndose" });
    assert.equal(st.rate, 1.5);
    assert.ok(st.t < 5, `debe empezar desde el inicio (t=${st.t})`);
    await waitFor(async () => (await panel.textContent("#liveText")) === "Escuchando la clase", { what: "texto «Escuchando la clase»" });
    await waitFor(async () => /1,5×/.test(await panel.textContent("#liveTime")), { what: "velocidad en el panel" });
    await waitFor(async () => /% de la clase escuchado/.test(await panel.textContent("#covText")), { what: "porcentaje escuchado" });
    await shot("04-escuchando");
  });

  await step("al pausar el video se transcribe el tramo y aparece en el panel", async () => {
    await waitFor(async () => (await videoState()).t >= 30, { timeout: 40000, what: "minuto 0:30" });
    await videoEval((v) => v.pause());
    const l = await waitFor(async () => { const x = await lessonFor("leccion-1"); return x?.transcript?.length && x; }, { what: "primer tramo transcrito" });
    assert.ok(l.coverage[0][1] >= 29, `cobertura hasta ~30 s: ${JSON.stringify(l.coverage)}`);
    // A 1,5×, 3 s de audio = 4,5 s de video: los segmentos deben estar espaciados ~4,5 s.
    const gaps = l.transcript.slice(1, 4).map((s, i) => s.start - l.transcript[i].start);
    assert.ok(gaps.every((g) => Math.abs(g - 4.5) < 0.6), `espaciado a 1,5×: ${gaps}`);
    assert.ok(!l.transcript.some((s) => /Gracias por ver/.test(s.text)), "debe filtrar alucinaciones");
    snapshot = l.transcript.filter((s) => (s.start + s.end) / 2 >= 10 && (s.start + s.end) / 2 <= 30).map((s) => s.text);
    assert.ok(snapshot.length >= 3);
    await panel.click('.tab[data-tab="transcript"]');
    await waitFor(async () => (await panel.locator("#transcript .seg").count()) === l.transcript.length, { what: "transcripción en el panel" });
    await waitFor(async () => /Video en pausa/.test(await panel.textContent("#liveText")), { what: "estado «Video en pausa»" });
    await shot("05-transcripcion-en-vivo");
  });

  await step("retroceder a 0:10 y volver a escuchar no duplica frases", async () => {
    await videoEval((v) => { v.currentTime = 10; v.play(); });
    await waitFor(async () => (await videoState()).t >= 35, { timeout: 30000, what: "pasar de nuevo el minuto 0:35" });
    await videoEval((v) => v.pause()); // corta el tramo para comprobar la unión ya
    const l = await waitFor(async () => { const x = await lessonFor("leccion-1"); return x.coverage[0][1] >= 34 && x; }, { what: "segundo tramo transcrito" });
    const again = l.transcript.filter((s) => (s.start + s.end) / 2 >= 10 && (s.start + s.end) / 2 <= 30).map((s) => s.text);
    assert.deepEqual(again, snapshot, "las frases de 0:10–0:30 no deben repetirse");
    assert.deepEqual(l.coverage.length, 1, `cobertura continua: ${JSON.stringify(l.coverage)}`);
  });

  await step("al terminar el video genera el resumen automáticamente", async () => {
    await videoEval((v) => v.play());
    await waitFor(async () => !(await panel.isHidden("#busyBox")) || (await lessonFor("leccion-1"))?.status === "done", { timeout: 40000, what: "estado Terminando/Generando" });
    await shot("06-terminando");
    const l = await waitFor(async () => { const x = await lessonFor("leccion-1"); return x?.status === "done" && x; }, { timeout: 30000, what: "resumen generado" });
    const sess = await sessionStore();
    assert.equal(sess.session, undefined, "la sesión de captura debe cerrarse");
    const cov = l.coverage.reduce((a, [x, y]) => a + y - x, 0);
    assert.ok(cov / l.duration >= 0.99, `cobertura ${cov}/${l.duration}`);
    assert.equal(Math.round(l.duration), VIDEO_SECONDS);
    // Sin duplicados: los puntos medios crecen y ninguna frase se repite.
    const texts = l.transcript.map((s) => s.text);
    assert.equal(new Set(texts).size, texts.length);
    for (let i = 1; i < l.transcript.length; i++) assert.ok(l.transcript[i].start >= l.transcript[i - 1].start);
    assert.equal(l.summary.title, "Lección 1: Prueba de Cursoteca");
    const { __mockLog = [] } = await storage("__mockLog");
    const sum = __mockLog.filter((x) => x.kind === "summary").at(-1);
    assert.equal(sum.partial, false, "con el 100 % no debe avisar de clase incompleta");
    const stt = __mockLog.find((x) => x.kind === "stt" && x.prompt);
    assert.equal(stt.language, "es");
    assert.match(stt.prompt, /Lección 1/);
    await panel.waitForSelector("#tab-summary:not([hidden]) .tldr");
    await panel.waitForSelector("#result .tldr");
    await waitFor(async () => /100% de la clase escuchado|Clase de prueba/.test(await panel.textContent("#viewLesson")), { what: "resumen en el panel" });
    await shot("07-resumen");
  });

  await step("las capturas de pantalla se guardan y se mandan al modelo", async () => {
    const all = await storage(null);
    const frames = Object.entries(all).find(([k]) => k.startsWith("frames:"))?.[1] || [];
    assert.ok(frames.length >= 1, "debe haber al menos una captura");
    assert.ok(frames[0].dataUrl.startsWith("data:image/jpeg"));
    const { __mockLog = [] } = await storage("__mockLog");
    const last = __mockLog.filter((x) => x.kind === "summary").at(-1);
    assert.equal(last.model, "gemini-3.8-flash", "debe elegir solo el modelo Flash de Gemini");
    assert.ok(last.images >= 1, "Gemini debe recibir las capturas");
    assert.ok(await panel.locator(".frames figure").count() >= 1);
  });

  await step("clic en un capítulo salta a ese minuto del video", async () => {
    await panel.click('.chap a.ts[data-t="40"]');
    await waitFor(async () => Math.abs((await videoState()).t - 40) < 2, { what: "video en 0:40" });
    await videoEval((v) => v.pause());
  });

  await step("tareas con casilla se guardan", async () => {
    await panel.check(".tasks input[data-i='0']");
    const all = await storage(null);
    const done = Object.entries(all).find(([k]) => k.startsWith("done:"))?.[1];
    assert.equal(done?.["0"], true);
  });

  await step("buscador de la transcripción resalta y salta al minuto", async () => {
    await panel.click('.tab[data-tab="transcript"]');
    await panel.fill("#tSearch", "frase 3 ");
    await waitFor(async () => (await panel.locator("#transcript .seg").count()) === 1, { what: "un resultado" });
    assert.match(await panel.innerHTML("#transcript"), /<mark>Frase 3<\/mark> explicada/i);
    await shot("08-busqueda");
    const t = Number(await panel.getAttribute("#transcript .seg a.ts", "data-t"));
    await panel.click("#transcript .seg a.ts");
    await waitFor(async () => Math.abs((await videoState()).t - t) < 2, { what: `video en ${t}` });
    await videoEval((v) => v.pause());
    await panel.fill("#tSearch", "");
  });

  await step("«Pregúntale» responde citando minutos clicables", async () => {
    await panel.click('.tab[data-tab="ask"]');
    await panel.fill("#askInput", "¿Dónde habla de la cobertura?");
    await panel.click("#askForm button");
    const link = panel.locator('.msg.assistant a.ts[data-t="30"]');
    await link.waitFor();
    await shot("09-preguntale");
    await link.click();
    await waitFor(async () => Math.abs((await videoState()).t - 30) < 2, { what: "video en 0:30" });
    await videoEval((v) => v.pause());
  });

  await step("descargar .md con todos los apuntes", async () => {
    const dl = panel.waitForEvent("download");
    await panel.click("#exportBtn");
    const file = await (await dl).path();
    const md = fs.readFileSync(file, "utf8");
    assert.match(md, /^# Lección 1: Prueba de Cursoteca/);
    assert.match(md, /## Capítulos/);
    assert.match(md, /## Preguntas a Cursoteca\n\n\*\*Pregunta:\*\* .+\n\n.+/); // el chat del paso anterior
    assert.match(md, /## Transcripción/);
  });

  await step("«Mis clases» lista la clase y la abre", async () => {
    await panel.click("#navLibrary");
    await panel.waitForSelector("#library li[data-key]");
    const text = await panel.textContent("#library");
    assert.match(text, /Lección 1: Prueba de Cursoteca/);
    assert.match(text, /Clase de prueba sobre cómo Cursoteca/);
    await shot("10-mis-clases");
    await panel.fill("#libSearch", "no existe");
    assert.equal(await panel.locator("#library li[data-key]").count(), 0);
    await panel.fill("#libSearch", "");
    await panel.click("#library li[data-key]");
    await panel.waitForSelector("#viewLesson:not([hidden]) #result:not([hidden])");
  });

  await step("al volver a abrir la lección los apuntes aparecen solos", async () => {
    await panel.close();
    panel = await openPanel();
    await panel.waitForSelector("#result:not([hidden]) .tldr");
    assert.match(await panel.textContent("#startBtn"), /Volver a escuchar/);
  });

  await step("escuchar el resumen con la voz del navegador y crear el audio con Gemini", async () => {
    await panel.click('.tab[data-tab="summary"]');
    await panel.waitForSelector("#audioBar:not([hidden])");
    // Voz del navegador simulada: anota lo que se lee y termina al instante cuando se pide.
    await panel.evaluate(() => {
      window.__spoken = [];
      Object.assign(window.speechSynthesis, {
        getVoices: () => [], // sin voces instaladas: se pide el idioma y el navegador elige
        speak: (u) => window.__spoken.push({ text: u.text, lang: u.lang }),
        pause() {}, resume() {}, cancel() {},
      });
    });
    await panel.click("#speakBtn");
    assert.match(await panel.textContent("#speakBtn"), /Pausar/);
    const spoken = await panel.evaluate(() => window.__spoken);
    const all = spoken.map((s) => s.text).join(" ");
    assert.match(all, /^Lección 1: Prueba de Cursoteca\. Clase de prueba sobre cómo Cursoteca toma apuntes\./);
    assert.match(all, /Punto dos\./);
    // Se lee todo el resumen, también tareas, recursos y frases destacadas.
    assert.match(all, /Tareas para ti\. Repasar la cobertura\. Practicar en casa\./);
    assert.match(all, /Recursos mencionados\. Groq\. Claude\./);
    assert.match(all, /Frases destacadas\. «Escucha la clase completa»\./);
    assert.match(all, /Preguntas de repaso\. ¿Qué es la cobertura\? Lo ya escuchado\./);
    assert.doesNotMatch(all, /\[00:|\*\*|###/, "sin minutos ni markdown");
    assert.ok(spoken.every((s) => s.lang === "es" && s.text.length <= 220));
    await panel.click("#speakBtn");
    assert.match(await panel.textContent("#speakBtn"), /Seguir/);
    await panel.click("#speakStop");
    assert.match(await panel.textContent("#speakBtn"), /Escuchar/);
    assert.equal(await panel.isHidden("#speakStop"), true);

    await panel.click("#ttsBtn");
    await panel.waitForSelector("#ttsAudio:not([hidden])");
    await waitFor(async () => /Audio listo/.test(await panel.textContent("#toast")), { what: "aviso de audio listo" });
    const { __mockLog } = await storage("__mockLog");
    const call = __mockLog.filter((x) => x.kind === "tts").at(-1);
    assert.equal(call.model, "gemini-3.8-flash-tts");
    assert.equal(call.key, "AIza-prueba");
    assert.match(call.text, /Conceptos clave\.\nCobertura: Partes de la clase ya escuchadas\./);
    await waitFor(() => panel.evaluate(() => document.querySelector("#ttsAudio").duration === 2), { what: "audio de 2 s cargado" });
    assert.match(await panel.textContent("#ttsBtn"), /Volver a crear/);
    await shot("12b-audio");
    const dl = panel.waitForEvent("download");
    await panel.click("#ttsDownload");
    const download = await dl;
    assert.equal(download.suggestedFilename(), "Lección 1 Prueba de Cursoteca.wav");
    const wav = fs.readFileSync(await download.path());
    assert.equal(wav.subarray(0, 4).toString(), "RIFF");
    assert.equal(wav.length, 44 + 96000);

    // El audio queda guardado: al cerrar y abrir el panel sigue ahí, sin pedirlo otra vez.
    await panel.close();
    panel = await openPanel();
    await panel.waitForSelector("#ttsAudio:not([hidden])");
    assert.equal(await panel.textContent("#ttsNote"), "");
  });

  await step("cambiar la transcripción a Gemini con la misma clave del resumen", async () => {
    await panel.click("#navSettings");
    await panel.selectOption("#sttProvider", "gemini");
    await panel.fill('input[name="sttKey"]', ""); // sin clave propia: se usa la de Gemini del resumen
    // Clase en inglés con apuntes en español: Gemini escucha y traduce en la misma petición.
    await panel.selectOption('select[name="language"]', "en");
    await panel.check('input[name="translate"]');
    assert.match(await panel.textContent("#sttHint"), /misma clave del resumen/);
    await panel.click("#testBtn");
    await waitFor(async () => /Transcripción OK[\s\S]*Resumen OK/.test(await panel.textContent("#testResult")), { what: "Probar claves con Gemini" });
    await shot("13-ajustes-gemini");
    await panel.click('#settingsForm button[type="submit"]');
    const { settings } = await storage("settings");
    assert.equal(settings.sttProvider, "gemini");
    assert.equal(settings.sttKey, "AIza-prueba");
    assert.equal(settings.translate, true);
    assert.equal(settings.language, "en");
    await panel.waitForSelector("#viewLesson:not([hidden])");
  });

  await step("lección 2 (transcrita con Gemini): Pausar/Reanudar, Detener sin resumen y «Continuar transcribiendo»", async () => {
    await lessonPage.goto(`${origin}/curso/leccion-2.html`);
    await panel.waitForSelector("#startBox:not([hidden])");
    await waitFor(async () => /Lección 2/.test(await panel.textContent("#lTitle")), { what: "título de la lección 2" });
    await panel.selectOption("#optSpeed", "2");
    await panel.click("#startBtn");
    await panel.waitForSelector("#liveBox:not([hidden])");
    await waitFor(async () => (await videoState()).t >= 8, { timeout: 20000, what: "minuto 0:08" });
    assert.equal((await videoState()).rate, 2);
    await panel.click("#pauseBtn");
    await waitFor(async () => (await videoState()).paused, { what: "video pausado" });
    await waitFor(async () => (await panel.textContent("#liveText")) === "En pausa", { what: "texto «En pausa»" });
    await shot("11-pausa");
    await panel.click("#pauseBtn");
    await waitFor(async () => !(await videoState()).paused, { what: "video reanudado" });
    await waitFor(async () => (await videoState()).t >= 16, { timeout: 20000, what: "minuto 0:16" });
    await panel.click("#cancelBtn");
    const l = await waitFor(async () => { const x = await lessonFor("leccion-2"); return x?.status === "partial" && x; }, { timeout: 20000, what: "lección 2 guardada sin resumen" });
    assert.equal(l.summary, null);
    assert.ok(l.transcript.length > 0);
    // El tramo grabado (webm) se convirtió a WAV mono de 16 kHz antes de mandarlo a Gemini.
    const { __mockLog = [] } = await storage("__mockLog");
    const gem = __mockLog.filter((x) => x.kind === "stt-gemini" && x.duration > 1);
    assert.ok(gem.length >= 1, "debe transcribir con Gemini");
    assert.ok(gem.every((x) => x.isWav && x.format === "wav" && x.sampleRate === 16000), JSON.stringify(gem));
    assert.equal(gem[0].model, "gemini-3.5-flash-lite");
    assert.match(gem[0].prompt, /Lección 2/);
    assert.match(gem[0].prompt, /El audio está en inglés\. Escribe cada frase traducida al español/);
    // A 2×, 3 s de audio = 6 s de video.
    assert.ok(Math.abs(l.transcript[1].start - l.transcript[0].start - 6) < 0.6, JSON.stringify(l.transcript.slice(0, 3)));
    await videoEval((v) => v.pause());
    await panel.waitForSelector("#startBox:not([hidden])");
    await waitFor(async () => /Continuar transcribiendo/.test(await panel.textContent("#startBtn")), { what: "botón «Continuar transcribiendo»" });
    assert.match(await panel.textContent("#fromLabel"), /Seguir desde 00:1\d/);
    assert.equal(await panel.isVisible("#summarizeNowBtn"), true);
    await shot("12-continuar");
  });

  await step("empezar desde un minuto escrito (0:40) en vez del inicio", async () => {
    await panel.fill("#optTime", "abc");
    await panel.click("#startBtn");
    await waitFor(async () => /Escribe el minuto así/.test(await panel.textContent("#toast")), { what: "aviso de minuto inválido" });
    assert.equal(await panel.isVisible("#liveBox"), false);
    await panel.fill("#optTime", "5:00");
    await panel.click("#startBtn");
    await waitFor(async () => /La clase dura 01:00/.test(await panel.textContent("#toast")), { what: "aviso de minuto fuera de la clase" });
    await panel.fill("#optTime", "0:40");
    assert.equal(await panel.isChecked("#optFromStart"), false); // escribir un minuto desmarca «Seguir desde»
    await shot("14-desde-minuto");
    await panel.press("#optTime", "Enter");
    await panel.waitForSelector("#liveBox:not([hidden])");
    const v = await waitFor(async () => { const x = await videoState(); return x.t >= 40 && x.t < 50 && !x.paused && x; }, { timeout: 15000, what: "video en 0:40" });
    assert.equal(v.rate, 2);
    await waitFor(async () => (await videoState()).t >= 46, { timeout: 15000, what: "minuto 0:46" });
    await panel.click("#cancelBtn");
    const l = await waitFor(async () => {
      const x = await lessonFor("leccion-2");
      return x?.status === "partial" && x.transcript.some((t) => t.start >= 40) && x;
    }, { timeout: 20000, what: "tramo desde 0:40 guardado" });
    assert.ok(l.coverage.some(([a, b]) => a >= 39 && a <= 42 && b > a), JSON.stringify(l.coverage));
    assert.ok(!l.transcript.some((t) => t.start > 20 && t.start < 39), "no debe transcribir entre 0:20 y 0:40");
    await videoEval((v) => v.pause());
    await panel.waitForSelector("#startBox:not([hidden])");
    assert.equal(await panel.inputValue("#optTime"), "");
  });

  await step("el resumen de una clase incompleta avisa al modelo", async () => {
    await panel.click("#summarizeNowBtn");
    await waitFor(async () => (await lessonFor("leccion-2"))?.status === "done", { timeout: 20000, what: "resumen de la lección 2" });
    const { __mockLog = [] } = await storage("__mockLog");
    assert.equal(__mockLog.filter((x) => x.kind === "summary").at(-1).partial, true);
  });

  await step("cambiar el título de la lección 2 y asignarla a un curso, módulo y número", async () => {
    assert.match(await panel.textContent("#placeBtn"), /Asignar a un curso/);
    await panel.click("#titleBtn"); // el lápiz junto al título abre el mismo formulario
    assert.equal(await panel.evaluate(() => document.activeElement.id), "pTitle");
    assert.match(await panel.inputValue("#pTitle"), /Lección/);
    await panel.fill("#pTitle", "  Precio sin   regateo ");
    await panel.fill("#pCourse", "Curso de prueba");
    await panel.fill("#pModule", "Fundamentos");
    await panel.press("#pModule", "Tab"); // módulo nuevo en un curso nuevo: Módulo nº 1
    assert.equal(await panel.inputValue("#pModOrder"), "1");
    await panel.fill("#pOrder", "2");
    await panel.click('#placeForm button[type="submit"]');
    const l = await waitFor(async () => { const x = await lessonFor("leccion-2"); return x?.course && x; }, { what: "lección 2 clasificada" });
    assert.deepEqual([l.course, l.module, l.moduleOrder, l.order, l.customTitle], ["Curso de prueba", "Fundamentos", 1, 2, "Precio sin regateo"]);
    await waitFor(async () => (await panel.textContent("#lTitle")) === "Precio sin regateo", { what: "título nuevo en el panel" });
    await waitFor(async () => /Curso de prueba › Módulo 1 · Fundamentos › Clase 2/.test(await panel.textContent("#placeBtn")), { what: "curso visible en la clase" });
  });

  await step("en la lección 1 se proponen módulo y números; un módulo nuevo recibe el siguiente número", async () => {
    await panel.click("#navLibrary");
    await panel.click('#library li[data-key*="leccion-1"]');
    await panel.waitForSelector("#viewLesson:not([hidden]) #placeBtn:not([hidden])");
    await panel.click("#placeBtn");
    assert.equal(await panel.inputValue("#pCourse"), "");
    await panel.fill("#pCourse", "Curso de prueba");
    await panel.press("#pCourse", "Tab"); // al elegir el curso se rellenan módulo y números
    assert.equal(await panel.inputValue("#pModule"), "Fundamentos");
    assert.equal(await panel.inputValue("#pModOrder"), "1");
    assert.equal(await panel.inputValue("#pOrder"), "3");
    await panel.fill("#pModule", "Cierre");
    await panel.press("#pModule", "Tab");
    assert.equal(await panel.inputValue("#pModOrder"), "2");
    assert.equal(await panel.inputValue("#pOrder"), "1");
    await shot("15-clasificar");
    await panel.click('#placeForm button[type="submit"]');
    await waitFor(async () => { const x = await lessonFor("leccion-1"); return x?.module === "Cierre" && x.moduleOrder === 2 && x.order === 1; },
      { what: "lección 1 en el módulo 2" });
  });

  await step("«Mis clases»: filtro por curso, plegar todo, módulos numerados y en orden", async () => {
    await panel.click("#navLibrary");
    const sec = 'section.course[data-course="Curso de prueba"]';
    await panel.waitForSelector(sec);
    const heads = () => panel.locator(`${sec} .module-h`).evaluateAll((els) => els.map((e) => e.firstChild.textContent.trim()));
    assert.deepEqual(await heads(), ["Módulo 1 · Fundamentos", "Módulo 2 · Cierre"]);
    const items = await panel.locator(`${sec} li[data-key]`).evaluateAll((els) => els.map((e) => e.dataset.key));
    assert.ok(items[0].includes("leccion-2") && items[1].includes("leccion-1"), JSON.stringify(items));
    assert.match(await panel.textContent(sec), /2 clases · 2 con resumen/);

    // Filtro: la lista de cursos con su número de clases.
    const options = await panel.locator("#libCourse option").allTextContents();
    assert.deepEqual(options, ["Todos los cursos (1)", "Curso de prueba (2)"]);
    await panel.selectOption("#libCourse", "Curso de prueba");
    assert.equal(await panel.locator("section.course").count(), 1);
    await panel.selectOption("#libCourse", "");

    // Plegar todo deja solo la lista de cursos; se recuerda al volver a abrir el panel.
    assert.match(await panel.textContent("#libFold"), /Plegar todo/);
    await panel.click("#libFold");
    await panel.waitForSelector(`${sec}.closed`);
    assert.match(await panel.textContent("#libFold"), /Desplegar todo/);
    assert.deepEqual((await storage("libUi")).libUi.collapsed, ["Curso de prueba"]);
    await panel.click("#libFold");
    await panel.waitForSelector(`${sec}:not(.closed) li[data-key]`);

    // Cambiar el número del módulo reordena la lista.
    panel.once("dialog", (d) => d.accept("3"));
    await panel.click(`${sec} button[data-act="number-module"][data-module="Fundamentos"]`);
    await waitFor(async () => (await lessonFor("leccion-2"))?.moduleOrder === 3, { what: "módulo Fundamentos como 3" });
    await waitFor(async () => JSON.stringify(await heads()) === JSON.stringify(["Módulo 2 · Cierre", "Módulo 3 · Fundamentos"]), { what: "módulos reordenados" });

    panel.once("dialog", (d) => d.accept("Cierre y ventas"));
    await panel.click(`${sec} button[data-act="rename-module"][data-module="Cierre"]`);
    await waitFor(async () => (await lessonFor("leccion-1"))?.module === "Cierre y ventas", { what: "módulo renombrado" });
    assert.equal((await lessonFor("leccion-1")).moduleOrder, 2);
    await waitFor(async () => (await heads())[0] === "Módulo 2 · Cierre y ventas", { what: "nombre nuevo en la lista" });
    await shot("16-mis-clases-cursos");

    await panel.click(`${sec} .cname`);
    await panel.waitForSelector(`${sec}.closed`);
    assert.equal(await panel.isVisible(`${sec} li[data-key]`), false);
    await panel.click(`${sec} .cname`);
    await panel.waitForSelector(`${sec}:not(.closed) li[data-key]`);

    const dl = panel.waitForEvent("download");
    await panel.click(`${sec} button[data-act="export-course"]`);
    const download = await dl;
    assert.equal(download.suggestedFilename(), "Curso de prueba.md");
    const md = fs.readFileSync(await download.path(), "utf8");
    assert.match(md, /^# Curso de prueba\n\n## Índice\n\n- \*\*Módulo 2 · Cierre y ventas\*\*\n  1\. Lección 1.*\n- \*\*Módulo 3 · Fundamentos\*\*\n  2\. Precio sin regateo/);
    assert.match(md, /## Módulo 2 · Cierre y ventas\n\n### 1\. Lección 1[\s\S]*#### Resumen[\s\S]*## Módulo 3 · Fundamentos\n\n### 2\. Precio sin regateo/);
    assert.match(md, /#### Transcripción/, "el curso completo lleva las transcripciones");

    const dlMod = panel.waitForEvent("download");
    await panel.click(`${sec} button[data-act="export-module"][data-module="Fundamentos"]`);
    const modDownload = await dlMod;
    assert.equal(modDownload.suggestedFilename(), "Curso de prueba - Módulo 3 Fundamentos.md");
    const modMd = fs.readFileSync(await modDownload.path(), "utf8");
    assert.match(modMd, /^# Módulo 3 · Fundamentos\n\nCurso: \*\*Curso de prueba\*\*\n\n## Índice\n\n2\. Precio sin regateo/);
    assert.match(modMd, /## 2\. Precio sin regateo/);
    assert.ok(!modMd.includes("Lección 1"), "el módulo solo lleva sus clases");
    assert.match(modMd, /### Transcripción/, "el módulo lleva las transcripciones");

    await panel.click('#library li[data-key*="leccion-2"]');
    await panel.waitForSelector("#viewLesson:not([hidden]) #result:not([hidden])");
  });

  await step("Nube: probar la conexión, subir todas las clases y subir sola al cambiar una", async () => {
    await panel.click("#navSettings");
    await panel.fill('input[name="cloudUrl"]', `${origin}/cloud/`);
    await panel.fill('input[name="cloudToken"]', "mala");
    await panel.click("#cloudTest");
    await waitFor(async () => /clave de la nube no es correcta/.test(await panel.textContent("#cloudStatus")), { what: "aviso de clave mala" });
    await panel.fill('input[name="cloudToken"]', CLOUD_KEY);
    await panel.click("#cloudTest");
    await waitFor(async () => /Conectado\. Tu nube tiene 0 clases/.test(await panel.textContent("#cloudStatus")), { what: "conexión con la nube" });
    await panel.click("#cloudAll");
    await waitFor(async () => /2 clases subidas/.test(await panel.textContent("#cloudStatus")), { timeout: 20000, what: "subir todas las clases" });
    await shot("17-nube");
    const { settings } = await storage("settings");
    assert.equal(settings.cloudUrl, `${origin}/cloud`);

    const l1 = await lessonFor("leccion-1"), l2 = await lessonFor("leccion-2");
    const puts = (l) => cloudCalls.filter((c) => c.method === "PUT" && c.path === `/api/lessons/${hashKey(l.key)}`);
    // El audio de Gemini de la lección 1 se sube una sola vez, junto con la clase.
    const audioPuts = () => cloudCalls.filter((c) => c.path === `/api/lessons/${hashKey(l1.key)}/audio`);
    assert.equal(audioPuts().length, 1);
    assert.deepEqual(audioPuts()[0], { method: "PUT", path: `/api/lessons/${hashKey(l1.key)}/audio`, size: 44 + 96000, wav: true });
    assert.equal(cloudCalls.filter((c) => c.path === `/api/lessons/${hashKey(l2.key)}/audio`).length, 0, "la lección 2 no tiene audio");
    const [p1] = puts(l1), [p2] = puts(l2);
    assert.ok(p1 && p2, JSON.stringify(cloudCalls.map((c) => c.method + " " + c.path)));
    assert.equal(p1.body.lesson.course, "Curso de prueba");
    assert.equal(p1.body.lesson.moduleOrder, 2);
    assert.ok(p1.body.frames.length >= 1 && p1.body.frames[0].dataUrl.startsWith("data:image/jpeg"), "capturas de la lección 1");
    assert.equal(p2.body.lesson.customTitle, "Precio sin regateo");
    assert.ok(p1.body.lesson.done && typeof p1.body.lesson.done === "object");

    // Al cambiar una clase se sube sola, sin volver a mandar capturas que no cambiaron.
    await panel.click("#navLibrary");
    await panel.click('#library li[data-key*="leccion-1"]');
    await panel.waitForSelector("#viewLesson:not([hidden]) #placeBtn:not([hidden])");
    await panel.click("#placeBtn");
    await panel.fill("#pOrder", "5");
    await panel.click('#placeForm button[type="submit"]');
    const auto = await waitFor(() => puts(l1).find((c) => c.body.lesson.order === 5), { timeout: 15000, what: "subida automática" });
    assert.equal("frames" in auto.body, false);

    // Una pregunta hecha en el celular llega al chat de la clase en la extensión, y se confirma a la nube.
    cloudCalls.asks[hashKey(l1.key)] = [{ n: 3, q: "¿Qué dijo del cierre?", a: "Lo explica en [00:10]." }];
    await panel.click("#placeBtn");
    await panel.fill("#pOrder", "6");
    await panel.click('#placeForm button[type="submit"]');
    await waitFor(async () => ((await lessonFor("leccion-1")).chat || []).some((m) => m.text === "¿Qué dijo del cierre?"),
      { timeout: 15000, what: "pregunta del celular en el chat" });
    const confirm = await waitFor(() => puts(l1).find((c) => c.body.asksDone === 3), { timeout: 15000, what: "confirmación a la nube" });
    assert.equal(confirm.body.lesson.chat.filter((m) => m.text === "¿Qué dijo del cierre?").length, 1);
    await panel.click('.tab[data-tab="ask"]');
    await waitFor(async () => /Qué dijo del cierre/.test(await panel.textContent("#chatLog")), { what: "chat del panel" });
    assert.equal(audioPuts().length, 1, "las subidas siguientes no repiten el audio");

    await panel.click("#navLibrary");
    await panel.click('#library li[data-key*="leccion-2"]');
    await panel.waitForSelector("#viewLesson:not([hidden]) #result:not([hidden])");
  });

  await step("borrar una clase la quita de «Mis clases»", async () => {
    panel.once("dialog", (d) => d.accept());
    await panel.click("#deleteBtn");
    await waitFor(async () => !(await lessonFor("leccion-2")), { what: "lección 2 borrada" });
    const { index } = await storage("index");
    assert.equal(index.length, 1);
    await waitFor(() => cloudCalls.some((c) => c.method === "DELETE"), { what: "clase borrada también de la nube" });
  });
} catch {
  /* el detalle ya se imprimió */
} finally {
  await context.close().catch(() => {});
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} pasos correctos, ${failed.length} fallidos. Capturas en ${SHOTS}`);
process.exit(failed.length ? 1 : 0);
