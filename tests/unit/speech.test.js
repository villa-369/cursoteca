// Tests de las funciones puras de texto a voz (node --test).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  plainText, speechText, speechChunks, speechLang, pickVoice, pickTtsModel, pcm16ToWav, base64ToBytes, concatBytes,
  sampleRateOf,
} from "../../extension/speech.js";
import { wavDuration, bytesToBase64 } from "../../extension/core.js";

describe("texto que se lee en voz alta", () => {
  test("quita markdown y marcas de minuto, y cierra cada línea con punto", () => {
    const md = "### Introducción\nEl profesor presenta el tema [00:20]\n\n- Punto **uno**\n- Usa `npm test` [1:02:03]\n1. Primer paso";
    assert.equal(plainText(md), "Introducción.\nEl profesor presenta el tema.\nPunto uno.\nUsa npm test.\nPrimer paso.");
  });

  test("respeta la puntuación que ya trae la línea", () => {
    assert.equal(plainText("¿Qué es esto?\nAsí funciona:\n¡Listo!"), "¿Qué es esto?\nAsí funciona:\n¡Listo!");
  });

  test("lee todo el resumen en el orden de la pantalla, sin minutos", () => {
    const s = {
      tldr: "Clase sobre píxeles [00:10].",
      summary: "### Tema\n- Instalar el píxel",
      key_concepts: [{ concept: "Píxel", explanation: "Código que mide visitas" }],
      steps: ["Abrir el administrador", "Copiar el código"],
      action_items: [{ task: "Analizar el negocio", timestamp: 180 }, { task: "Elegir el módulo [03:17]", timestamp: null }],
      resources: ["Hotmart Club", "Soporte del curso"],
      quotes: [{ text: "Quien quiere venderle a todo el mundo no le vende a nadie.", timestamp: 66 }, { text: "Vende con claridad", timestamp: 25 }],
      chapters: [{ start: 0, title: "Inicio", summary: "Presentación" }, { start: 60, title: "Cierre", summary: "" }],
      review_questions: [{ q: "¿Qué es un píxel?", a: "Un código que mide visitas." }],
      screen_notes: "Se ve el **administrador** de eventos",
    };
    assert.equal(speechText(s, "Clase 3: Píxel"), [
      "Clase 3: Píxel.",
      "Clase sobre píxeles.",
      "Tema.\nInstalar el píxel.",
      "Conceptos clave.\nPíxel: Código que mide visitas.",
      "Paso a paso.\nPaso 1: Abrir el administrador.\nPaso 2: Copiar el código.",
      "Tareas para ti.\nAnalizar el negocio.\nElegir el módulo.",
      "Recursos mencionados.\nHotmart Club.\nSoporte del curso.",
      "Frases destacadas.\n«Quien quiere venderle a todo el mundo no le vende a nadie.»\n«Vende con claridad».",
      "Capítulos.\nInicio: Presentación.\nCierre.",
      "Preguntas de repaso.\n¿Qué es un píxel? Un código que mide visitas.",
      "En pantalla.\nSe ve el administrador de eventos.",
    ].join("\n\n"));
  });

  test("omite las secciones vacías y acepta tareas o frases como texto suelto", () => {
    const out = speechText({ tldr: "Idea.", action_items: ["Practicar"], quotes: ["Hola"], resources: [], chapters: [] }, "");
    assert.equal(out, "Idea.\n\nTareas para ti.\nPracticar.\n\nFrases destacadas.\n«Hola».");
  });

  test("un resumen vacío da texto vacío", () => {
    assert.equal(speechText({}, ""), "");
    assert.equal(speechText(null, "Título"), "");
  });
});

describe("trozos para la voz del navegador", () => {
  test("une frases cortas sin pasar del máximo", () => {
    const chunks = speechChunks("Uno. Dos. Tres.\nCuatro.", 12);
    assert.deepEqual(chunks, ["Uno. Dos.", "Tres.", "Cuatro."]);
  });

  test("corta una frase larga por las comas o los espacios", () => {
    const long = "palabra ".repeat(60).trim() + ".";
    const chunks = speechChunks(long, 100);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((c) => c.length <= 100), "ningún trozo pasa del máximo");
    assert.equal(chunks.join(" "), long);
  });

  test("sin texto no hay trozos", () => {
    assert.deepEqual(speechChunks("  \n "), []);
  });
});

describe("idioma y voz", () => {
  test("traduce el idioma de los apuntes a un código", () => {
    assert.equal(speechLang("español"), "es");
    assert.equal(speechLang("Portugués"), "pt");
    assert.equal(speechLang("inglés"), "en");
    assert.equal(speechLang("klingon"), "es");
    assert.equal(speechLang(""), "es");
  });

  test("prefiere una voz natural del idioma", () => {
    const voices = [
      { name: "Microsoft Helena", lang: "es-ES" },
      { name: "Google español", lang: "es-ES" },
      { name: "Google US English", lang: "en-US" },
    ];
    assert.equal(pickVoice(voices, "es").name, "Google español");
    assert.equal(pickVoice(voices, "en").name, "Google US English");
    assert.equal(pickVoice([{ name: "Microsoft Helena", lang: "es-ES" }], "es").name, "Microsoft Helena");
    assert.equal(pickVoice(voices, "pt"), null);
    assert.equal(pickVoice([], "es"), null);
  });
});

describe("modelo de voz de Gemini", () => {
  test("elige el Flash TTS más reciente y evita Pro", () => {
    const ids = ["models/gemini-3.8-flash", "models/gemini-2.5-flash-preview-tts", "models/gemini-3.8-flash-tts", "models/gemini-3.9-pro-tts"];
    assert.equal(pickTtsModel(ids), "gemini-3.8-flash-tts");
  });
  test("sin modelos de voz devuelve null", () => {
    assert.equal(pickTtsModel(["models/gemini-3.8-flash"]), null);
  });
});

describe("audio PCM de Gemini a WAV", () => {
  test("envuelve el PCM de 16 bits en un WAV con la duración correcta", () => {
    const pcm = new Uint8Array(48000); // 1 s a 24 kHz, 16 bits mono
    const wav = pcm16ToWav(pcm, 24000);
    assert.equal(wav.byteLength, 44 + 48000);
    assert.equal(new TextDecoder().decode(new Uint8Array(wav, 0, 4)), "RIFF");
    assert.equal(wavDuration(wav), 1);
  });

  test("base64 ida y vuelta, y unión de trozos", () => {
    const bytes = new Uint8Array([1, 2, 3, 250]);
    assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
    assert.deepEqual(concatBytes([new Uint8Array([1]), new Uint8Array([2, 3])]), new Uint8Array([1, 2, 3]));
  });

  test("lee la frecuencia del tipo de audio", () => {
    assert.equal(sampleRateOf("audio/L16;codec=pcm;rate=24000"), 24000);
    assert.equal(sampleRateOf("audio/L16"), 24000);
    assert.equal(sampleRateOf(undefined), 24000);
  });
});
