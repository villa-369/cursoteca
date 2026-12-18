// Tests del audio del resumen con Gemini TTS en ai.js, con fetch simulado (node --test).
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { synthesizeSpeech, geminiKeyOf, DEFAULT_SETTINGS } from "../../extension/ai.js";
import { wavDuration, bytesToBase64 } from "../../extension/core.js";

const ok = (obj) => new Response(JSON.stringify(obj), { status: 200 });
// Un segundo de silencio en PCM de 16 bits a 24 kHz, como lo devuelve Gemini.
const audioPart = (seconds = 1) => ({
  inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: bytesToBase64(new Uint8Array(48000 * seconds)) },
});
const models = (ids) => ok({ data: ids.map((id) => ({ id: `models/${id}` })) });

describe("clave de Gemini para el audio", () => {
  test("usa la clave del resumen o la de transcripción si alguno es Gemini", () => {
    assert.equal(geminiKeyOf({ ...DEFAULT_SETTINGS, llmKey: "AIza-1" }), "AIza-1");
    assert.equal(geminiKeyOf({ ...DEFAULT_SETTINGS, llmProvider: "nvidia", llmKey: "nvapi", sttProvider: "gemini", sttKey: "AIza-2" }), "AIza-2");
    assert.equal(geminiKeyOf({ ...DEFAULT_SETTINGS, llmProvider: "nvidia", llmKey: "nvapi" }), "");
  });
});

describe("audio del resumen con Gemini TTS", () => {
  const realFetch = globalThis.fetch;
  let calls;
  beforeEach(() => { calls = []; });
  afterEach(() => { globalThis.fetch = realFetch; });

  test("elige el modelo de voz, manda el texto y devuelve un WAV", async () => {
    const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-tts-1" };
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url.endsWith("/models")) return models(["gemini-3.8-flash", "gemini-3.8-flash-tts"]);
      return ok({ candidates: [{ content: { parts: [audioPart(2)] } }] });
    };
    const { wav, model } = await synthesizeSpeech(settings, "Hola, esta es la clase.");
    assert.equal(model, "gemini-3.8-flash-tts");
    assert.equal(wavDuration(wav), 2);
    const gen = calls.find((c) => c.url.includes(":generateContent"));
    assert.equal(gen.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent");
    assert.equal(gen.init.headers["x-goog-api-key"], "AIza-tts-1");
    const body = JSON.parse(gen.init.body);
    assert.deepEqual(body.generationConfig.responseModalities, ["AUDIO"]);
    assert.ok(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName);
    assert.match(body.contents[0].parts[0].text, /Hola, esta es la clase\./);
  });

  test("un resumen largo se pide por partes y se une en un solo audio", async () => {
    const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-tts-2" };
    let gens = 0;
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return models(["gemini-3.8-flash-tts"]);
      gens++;
      return ok({ candidates: [{ content: { parts: [audioPart(1)] } }] });
    };
    const text = Array.from({ length: 400 }, (_, i) => `Frase número ${i} de la clase.`).join("\n");
    const { wav } = await synthesizeSpeech(settings, text);
    assert.ok(gens > 1, "debe pedir varias partes");
    assert.equal(wavDuration(wav), gens);
  });

  test("si la cuenta no lista modelos de voz usa el modelo por defecto", async () => {
    const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-tts-3" };
    globalThis.fetch = async (url) => {
      calls.push(url);
      if (url.endsWith("/models")) return models(["gemini-3.8-flash"]);
      return ok({ candidates: [{ content: { parts: [audioPart(1)] } }] });
    };
    const { model } = await synthesizeSpeech(settings, "Hola.");
    assert.match(model, /tts/);
    assert.ok(calls.at(-1).includes(`/models/${model}:generateContent`));
  });

  test("avisa si Gemini responde sin audio", async () => {
    const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-tts-4" };
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return models(["gemini-3.8-flash-tts"]);
      return ok({ candidates: [{ content: { parts: [{ text: "no" }] } }], usageMetadata: {} });
    };
    await assert.rejects(synthesizeSpeech(settings, "Hola."), /no devolvió audio/);
  });

  test("sin cupo (429) explica el límite y ofrece la voz del navegador", { timeout: 30000 }, async () => {
    const settings = { ...DEFAULT_SETTINGS, llmKey: "AIza-tts-5" };
    globalThis.fetch = async (url) => {
      if (url.endsWith("/models")) return models(["gemini-3.8-flash-tts"]);
      return new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 });
    };
    await assert.rejects(synthesizeSpeech(settings, "Hola."), /cupo gratis de voz[\s\S]*Escuchar/);
  });

  test("sin clave de Gemini no llama a nada", async () => {
    globalThis.fetch = async () => { throw new Error("no debía llamar"); };
    await assert.rejects(
      synthesizeSpeech({ ...DEFAULT_SETTINGS, llmProvider: "nvidia", llmKey: "nvapi" }, "Hola."),
      /clave de Gemini/,
    );
  });
});
