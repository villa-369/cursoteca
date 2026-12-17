// Tests del proveedor Gemini en ai.js con fetch simulado (node --test).
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { pickGeminiModel } from "../../extension/core.js";
import { complete, summarizeLesson, DEFAULT_SETTINGS } from "../../extension/ai.js";

describe("elegir modelo de Gemini", () => {
  const ids = [
    "models/gemini-2.5-flash", "models/gemini-3.8-flash", "models/gemini-3.8-flash-preview-09",
    "models/gemini-3.5-flash-lite", "models/gemini-3.8-flash-image", "models/gemini-3.1-pro", "models/embedding-001",
  ];
  test("elige el Flash estable más reciente", () => {
    assert.equal(pickGeminiModel(ids), "gemini-3.8-flash");
  });
  test("con lite elige el Flash-Lite", () => {
    assert.equal(pickGeminiModel(ids, { lite: true }), "gemini-3.5-flash-lite");
  });
  test("sin candidatos devuelve null", () => {
    assert.equal(pickGeminiModel(["models/embedding-001"]), null);
  });
});

describe("Gemini por la API compatible con OpenAI", () => {
  const realFetch = globalThis.fetch;
  let calls;
  const ok = (obj) => new Response(JSON.stringify(obj), { status: 200 });
  const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-prueba" };

  beforeEach(() => { calls = []; });
  afterEach(() => { globalThis.fetch = realFetch; });

  test("Gemini es el proveedor por defecto", () => {
    assert.equal(DEFAULT_SETTINGS.llmProvider, "gemini");
    assert.equal(DEFAULT_SETTINGS.sttProvider, "groq");
  });

  test("resuelve el modelo, manda imágenes y reserva tokens para pensar", async () => {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url.endsWith("/models")) return ok({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }] });
      return ok({ choices: [{ message: { content: "hola" } }] });
    };
    const out = await complete(settings, "sistema", "texto", ["data:image/jpeg;base64,AAA"], 1000);
    assert.equal(out, "hola");
    assert.ok(calls[0].url.startsWith("https://generativelanguage.googleapis.com/v1beta/openai/models"));
    assert.equal(calls[0].init.headers.Authorization, "Bearer AIza-prueba");
    const body = JSON.parse(calls[1].init.body);
    assert.equal(body.model, "gemini-3.8-flash");
    assert.equal(body.reasoning_effort, "low");
    assert.equal(body.max_tokens, 5000);
    assert.equal(body.messages[1].content[1].image_url.url, "data:image/jpeg;base64,AAA");
  });

  test("si se agota el cupo de Flash (429) usa Flash-Lite", { timeout: 30000 }, async () => {
    globalThis.fetch = async (url, init = {}) => {
      if (url.endsWith("/models")) return ok({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }] });
      const model = JSON.parse(init.body).model;
      calls.push(model);
      if (model === "gemini-3.8-flash") return new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 });
      return ok({ choices: [{ message: { content: "desde lite" } }] });
    };
    const out = await complete(settings, "s", "t", [], 100);
    assert.equal(out, "desde lite");
    assert.equal(calls.at(-1), "gemini-3.5-flash-lite");
  });

  test("si Flash está saturado (503) usa Flash-Lite", { timeout: 30000 }, async () => {
    globalThis.fetch = async (url, init = {}) => {
      if (url.endsWith("/models")) return ok({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }] });
      const model = JSON.parse(init.body).model;
      calls.push(model);
      if (model === "gemini-3.8-flash") {
        return new Response(JSON.stringify([{ error: { code: 503, message: "high demand", status: "UNAVAILABLE" } }]), { status: 503 });
      }
      return ok({ choices: [{ message: { content: "desde lite" } }] });
    };
    const out = await complete(settings, "s", "t", [], 100);
    assert.equal(out, "desde lite");
    assert.equal(calls.at(-1), "gemini-3.5-flash-lite");
  });

  test("si todo está saturado da un mensaje claro, sin JSON crudo", { timeout: 60000 }, async () => {
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return ok({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }] });
      return new Response(JSON.stringify([{ error: { code: 503, message: "This model is currently experiencing high demand." } }]), { status: 503 });
    };
    const err = await complete(settings, "s", "t", [], 100).catch((e) => e);
    assert.match(err.message, /saturad/);
    assert.doesNotMatch(err.message, /[[{]/);
  });

  test("con un modelo escrito a mano no consulta la lista ni cambia de modelo", async () => {
    globalThis.fetch = async (url, init = {}) => {
      calls.push(url);
      return new Response(JSON.stringify({ error: { message: "clave inválida" } }), { status: 400 });
    };
    await assert.rejects(complete({ ...settings, llmModel: "gemini-x" }, "s", "t"), /IA \(400\): clave inválida/);
    assert.equal(calls.length, 1);
  });
});

describe("NVIDIA como respaldo de Gemini", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-prueba", nvidiaBackupKey: "nvapi-respaldo" };
  const models = () => new Response(JSON.stringify({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }] }));

  test("si Flash y Flash-Lite están saturados, responde NVIDIA", { timeout: 60000 }, async () => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      if (url.endsWith("/models")) return models();
      calls.push({ url, init });
      if (url.includes("generativelanguage")) return new Response("[]", { status: 503 });
      return new Response(JSON.stringify({ choices: [{ message: { content: "desde nvidia" } }] }));
    };
    const out = await complete(settings, "s", "t", ["data:image/jpeg;base64,AAA"], 100);
    assert.equal(out, "desde nvidia");
    const last = calls.at(-1);
    assert.equal(last.url, "https://integrate.api.nvidia.com/v1/chat/completions");
    assert.equal(last.init.headers.Authorization, "Bearer nvapi-respaldo");
    const body = JSON.parse(last.init.body);
    assert.equal(body.model, "nvidia/nemotron-3.5-super-vl-120b-a12b");
    assert.equal(body.messages[1].content[1].image_url.url, "data:image/jpeg;base64,AAA");
  });

  test("un error que no es de saturación no pasa a NVIDIA", async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return models();
      urls.push(url);
      return new Response(JSON.stringify({ error: { message: "clave inválida" } }), { status: 400 });
    };
    await assert.rejects(complete(settings, "s", "t"), /clave inválida/);
    assert.ok(urls.every((u) => !u.includes("nvidia")));
  });

  test("si NVIDIA también falla, el mensaje cuenta los dos fallos", { timeout: 90000 }, async () => {
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return models();
      if (url.includes("generativelanguage")) return new Response("[]", { status: 503 });
      return new Response(JSON.stringify({ error: { message: "clave de NVIDIA inválida" } }), { status: 401 });
    };
    const err = await complete(settings, "s", "t").catch((e) => e);
    assert.match(err.message, /saturad/);
    assert.match(err.message, /NVIDIA/);
    assert.match(err.message, /clave de NVIDIA inválida/);
  });
});

describe("la IA tarda demasiado en responder", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-prueba", nvidiaBackupKey: "nvapi-respaldo" };
  const models = () => new Response(JSON.stringify({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }] }));
  // Lo mismo que pasa cuando se cumple el tiempo máximo y se corta la petición.
  const timeout = () => Promise.reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));

  test("no se vuelve a esperar al mismo modelo: pasa a Flash-Lite", async () => {
    const asked = [];
    globalThis.fetch = async (url, init = {}) => {
      if (url.endsWith("/models")) return models();
      const { model } = JSON.parse(init.body);
      asked.push(model);
      if (model === "gemini-3.8-flash") return timeout();
      return new Response(JSON.stringify({ choices: [{ message: { content: "desde lite" } }] }));
    };
    assert.equal(await complete(settings, "s", "t"), "desde lite");
    assert.deepEqual(asked, ["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  });

  test("si Gemini no responde a tiempo, responde NVIDIA", async () => {
    const urls = [];
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return models();
      urls.push(url);
      if (url.includes("generativelanguage")) return timeout();
      return new Response(JSON.stringify({ choices: [{ message: { content: "desde nvidia" } }] }));
    };
    assert.equal(await complete(settings, "s", "t"), "desde nvidia");
    assert.equal(urls.length, 3); // Flash, Flash-Lite y NVIDIA, una vez cada uno
  });

  test("sin respaldo, el error llega tras un solo intento y dice qué hacer", async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return timeout(); };
    const s = { ...DEFAULT_SETTINGS, llmProvider: "nvidia", llmKey: "nvapi" };
    await assert.rejects(complete(s, "s", "t"), /tardó demasiado en responder \(más de 3 min\).*vuelve a intentarlo/);
    assert.equal(calls, 1);
  });
});

describe("NVIDIA como respaldo al transcribir", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const wavBlob = async () => {
    const { encodeWav } = await import("../../extension/core.js");
    return new Blob([encodeWav(new Float32Array(16000 * 3), 16000)], { type: "audio/wav" });
  };
  const settings = { ...DEFAULT_SETTINGS, sttKey: "gsk-prueba", llmKey: "AIza", nvidiaBackupKey: "nvapi-respaldo" };

  test("si Groq está saturado, transcribe NVIDIA Omni con el audio WAV", { timeout: 60000 }, async () => {
    const { transcribeBlob } = await import("../../extension/ai.js");
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url.includes("groq.com")) return new Response("", { status: 503 });
      return new Response(JSON.stringify({ choices: [{ message: {
        content: '<think>…</think>{"segments":[{"start":0.5,"end":2.5,"text":"Hola clase"}]}',
      } }] }));
    };
    const segs = await transcribeBlob(await wavBlob(), settings, "Clase 1");
    assert.deepEqual(segs, [{ start: 0.5, end: 2.5, text: "Hola clase" }]);
    const last = calls.at(-1);
    assert.equal(last.url, "https://integrate.api.nvidia.com/v1/chat/completions");
    assert.equal(last.init.headers.Authorization, "Bearer nvapi-respaldo");
    const body = JSON.parse(last.init.body);
    assert.equal(body.model, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning");
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    const audio = body.messages[0].content.find((c) => c.type === "input_audio");
    assert.equal(audio.input_audio.format, "wav");
    assert.match(body.messages[0].content[0].text, /Clase 1/);
  });

  test("sin clave de respaldo, el error de Groq llega igual", { timeout: 60000 }, async () => {
    const { transcribeBlob } = await import("../../extension/ai.js");
    const urls = [];
    globalThis.fetch = async (url) => { urls.push(url); return new Response("", { status: 503 }); };
    await assert.rejects(transcribeBlob(await wavBlob(), { ...settings, nvidiaBackupKey: "" }), /Transcripción \(503\): .*saturad/);
    assert.ok(urls.every((u) => !u.includes("nvidia")));
  });
});

describe("NVIDIA (Nemotron con visión)", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const settings = { ...DEFAULT_SETTINGS, llmProvider: "nvidia", llmKey: "nvapi-prueba" };

  test("usa Nemotron, manda capturas y pide razonamiento bajo a su manera", async () => {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    };
    const out = await complete(settings, "s", "t", ["data:image/jpeg;base64,AAA"], 1000);
    assert.equal(out, "ok");
    assert.equal(calls.length, 1); // modelo fijo: no consulta la lista
    assert.equal(calls[0].url, "https://integrate.api.nvidia.com/v1/chat/completions");
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.model, "nvidia/nemotron-3.5-super-vl-120b-a12b");
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true, low_effort: true });
    assert.equal(body.reasoning_effort, undefined);
    assert.equal(body.max_tokens, 5000);
    assert.equal(body.messages[1].content[1].image_url.url, "data:image/jpeg;base64,AAA");
  });

  test("quita el razonamiento <think> antes de la respuesta", async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({
      choices: [{ message: { content: '<think>armo el {json} así</think>\n{"title":"Clase"}' } }],
    }));
    assert.equal(await complete(settings, "s", "t"), '{"title":"Clase"}');
  });
});

describe("transcripción con Gemini", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  test("manda el audio WAV, usa Flash-Lite y devuelve segmentos con tiempos", async () => {
    const { encodeWav } = await import("../../extension/core.js");
    const { transcribeBlob, geminiTranscriptPrompt } = await import("../../extension/ai.js");
    const wav = new Blob([encodeWav(new Float32Array(16000 * 3), 16000)], { type: "audio/wav" });
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }] }));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"segments":[{"start":0.5,"end":2.5,"text":"Hola clase"}]}' } }] }));
    };
    // Solo hay clave en el resumen: la misma clave de Gemini sirve para transcribir.
    const settings = { ...DEFAULT_SETTINGS, sttProvider: "gemini", sttKey: "", llmProvider: "gemini", llmKey: "AIza-x" };
    const segs = await transcribeBlob(wav, settings, "Clase 1");
    assert.deepEqual(segs, [{ start: 0.5, end: 2.5, text: "Hola clase" }]);
    const req = calls.find((c) => c.url.endsWith("/chat/completions"));
    assert.equal(req.init.headers.Authorization, "Bearer AIza-x");
    const body = JSON.parse(req.init.body);
    assert.equal(body.model, "gemini-3.5-flash-lite");
    const audio = body.messages[0].content.find((c) => c.type === "input_audio");
    assert.equal(audio.input_audio.format, "wav");
    assert.equal(Buffer.from(audio.input_audio.data, "base64").subarray(0, 4).toString(), "RIFF");
    const prompt = body.messages[0].content[0].text;
    assert.match(prompt, /español/);
    assert.match(prompt, /3\.0 segundos/);
    assert.match(prompt, /Clase 1/);
    assert.match(geminiTranscriptPrompt({ language: "" }, "", 10), /idioma en que se habla/);
  });

  test("con la misma clave para ambos servicios no faltan claves", async () => {
    const { missingSettings } = await import("../../extension/ai.js");
    assert.deepEqual(missingSettings({ ...DEFAULT_SETTINGS, sttProvider: "gemini", llmKey: "AIza" }), []);
    assert.equal(missingSettings({ ...DEFAULT_SETTINGS, llmKey: "AIza" }).length, 1); // Groq necesita su propia clave
  });
});

describe("traducir la transcripción al idioma de los apuntes", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const models = () => new Response(JSON.stringify({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }] }));
  const chat = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  const english = [{ start: 0, end: 4, text: "Welcome to the class." }, { start: 4, end: 9, text: "Let's install the pixel." }];
  const groqTranslate = { ...DEFAULT_SETTINGS, sttKey: "gsk_x", llmKey: "AIza-t", language: "en", translate: true };

  test("solo traduce si está activado y el idioma de la clase es otro", async () => {
    const { needsTranslation } = await import("../../extension/ai.js");
    assert.equal(needsTranslation({ ...DEFAULT_SETTINGS, language: "en" }), false); // desactivado por defecto
    assert.equal(needsTranslation(groqTranslate), true);
    assert.equal(needsTranslation({ ...groqTranslate, language: "es", summaryLang: "Español" }), false);
    assert.equal(needsTranslation({ ...groqTranslate, language: "" }), true); // detectar idioma: se traduce por si acaso
  });

  test("con Groq: transcribe en inglés y traduce cada frase con Flash-Lite, sin tocar los tiempos", async () => {
    const { transcribeBlob } = await import("../../extension/ai.js");
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url.endsWith("/audio/transcriptions")) return new Response(JSON.stringify({ segments: english }));
      if (url.endsWith("/models")) return models();
      return chat('```json\n{"texts": ["Bienvenidos a la clase.", "Vamos a instalar el píxel."]}\n```');
    };
    const segs = await transcribeBlob(new Blob(["x"], { type: "audio/webm" }), groqTranslate, "Pixel class");
    assert.deepEqual(segs, [
      { start: 0, end: 4, text: "Bienvenidos a la clase." },
      { start: 4, end: 9, text: "Vamos a instalar el píxel." },
    ]);
    assert.equal(calls.find((c) => c.url.endsWith("/audio/transcriptions")).init.body.get("language"), "en");
    const req = calls.filter((c) => c.url.endsWith("/chat/completions"));
    assert.equal(req.length, 1);
    const body = JSON.parse(req[0].init.body);
    assert.equal(body.model, "gemini-3.5-flash-lite");
    assert.equal(req[0].init.headers.Authorization, "Bearer AIza-t");
    assert.match(JSON.stringify(body.messages), /español/);
    assert.match(JSON.stringify(body.messages), /Let's install the pixel/);
  });

  test("si la traducción falla o no cuadra, se queda el texto original", async () => {
    const { transcribeBlob } = await import("../../extension/ai.js");
    globalThis.fetch = async (url) => {
      if (url.endsWith("/audio/transcriptions")) return new Response(JSON.stringify({ segments: english }));
      if (url.endsWith("/models")) return models();
      return chat('{"texts": ["Solo una"]}');
    };
    assert.deepEqual(await transcribeBlob(new Blob(["x"]), groqTranslate), english);
    globalThis.fetch = async (url) => {
      if (url.endsWith("/audio/transcriptions")) return new Response(JSON.stringify({ segments: english }));
      return new Response("{}", { status: 400 });
    };
    assert.deepEqual(await transcribeBlob(new Blob(["x"]), groqTranslate), english);
  });

  test("con Gemini: escucha y traduce en una sola petición", async () => {
    const { encodeWav } = await import("../../extension/core.js");
    const { transcribeBlob, geminiTranscriptPrompt } = await import("../../extension/ai.js");
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url.endsWith("/models")) return models();
      return chat('{"segments":[{"start":0.5,"end":2.5,"text":"Hola clase"}]}');
    };
    const settings = { ...groqTranslate, sttProvider: "gemini", sttKey: "", llmProvider: "gemini" };
    const wav = new Blob([encodeWav(new Float32Array(16000 * 3), 16000)], { type: "audio/wav" });
    assert.deepEqual(await transcribeBlob(wav, settings), [{ start: 0.5, end: 2.5, text: "Hola clase" }]);
    assert.equal(calls.filter((c) => c.url.endsWith("/chat/completions")).length, 1);
    const prompt = geminiTranscriptPrompt(settings, "", 3);
    assert.match(prompt, /inglés/);
    assert.match(prompt, /tradu\w+ al español/);
    assert.doesNotMatch(prompt, /no traduzcas/);
    assert.match(geminiTranscriptPrompt({ ...settings, translate: false }, "", 3), /no traduzcas/);
  });
});

describe("resumen con JSON inválido", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-prueba" };
  const lesson = { title: "Clase", duration: 60, transcript: [{ start: 0, end: 60, text: "hola" }] };
  const models = () => new Response(JSON.stringify({ data: [{ id: "models/gemini-3.8-flash" }] }));

  test("pide JSON estricto a Gemini y reintenta una vez si la respuesta no se puede leer", async () => {
    const bodies = [];
    globalThis.fetch = async (url, init = {}) => {
      if (url.endsWith("/models")) return models();
      bodies.push(JSON.parse(init.body));
      const content = bodies.length === 1 ? "lo siento, aquí va: {roto" : '{"title":"Bien","tldr":"ok"}';
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }));
    };
    const s = await summarizeLesson(settings, lesson);
    assert.equal(s.title, "Bien");
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0].response_format, { type: "json_object" });
    assert.match(bodies[1].messages[1].content, /no era un JSON válido/);
  });

  test("si el reintento también falla, muestra el error claro", async () => {
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return models();
      return new Response(JSON.stringify({ choices: [{ message: { content: "nada" } }] }));
    };
    await assert.rejects(summarizeLesson(settings, lesson), /no devolvió un resumen válido/);
  });

  test("avisa si la respuesta se cortó por largo", async () => {
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return models();
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"title":"a' }, finish_reason: "length" }] }));
    };
    await assert.rejects(summarizeLesson(settings, lesson), /se cortó/);
  });
});
