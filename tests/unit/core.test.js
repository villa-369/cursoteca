// Tests de las funciones puras de Cursoteca (node --test).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  fmt, parseTs, parseClock, lessonKey, hashKey, addInterval, covered, coveragePct, firstGap, isInside,
  mergeChunk, mapSegments, isHallucination, transcriptText, splitText, spread, partialNotice,
  toMarkdown, parseJson, normalizeSummary,
} from "../../extension/core.js";
import { buildSummaryPrompt } from "../../extension/ai.js";

describe("formato de tiempo", () => {
  test("formatea minutos y horas", () => {
    assert.equal(fmt(0), "00:00");
    assert.equal(fmt(65.9), "01:05");
    assert.equal(fmt(3723), "1:02:03");
    assert.equal(fmt(-4), "00:00");
    assert.equal(fmt(undefined), "00:00");
  });
  test("parseClock lee el minuto que escribe el alumno", () => {
    assert.equal(parseClock("12"), 720); // un número solo = minutos
    assert.equal(parseClock("12:30"), 750);
    assert.equal(parseClock(" 1:02:03 "), 3723);
    assert.equal(parseClock("0:05"), 5);
    for (const bad of ["", "  ", "abc", "12:75", "1:2:3:4", "-3", "12:", ":30"]) assert.equal(parseClock(bad), null, bad);
  });
  test("parseTs es el inverso de fmt", () => {
    assert.equal(parseTs("12:34"), 754);
    assert.equal(parseTs("1:02:03"), 3723);
    for (const s of [0, 59, 61, 754, 3723]) assert.equal(parseTs(fmt(s)), s);
  });
});

describe("conversión de tiempos de Whisper al video", () => {
  test("a 1,5× el tiempo del video avanza 1,5 s por cada segundo de audio", () => {
    const segs = mapSegments([{ start: 0, end: 4, text: "Hola" }, { start: 10, end: 20, text: "Segundo tema" }], 100, 1.5);
    assert.deepEqual(segs, [
      { start: 100, end: 106, text: "Hola" },
      { start: 115, end: 130, text: "Segundo tema" },
    ]);
  });
  test("a 1× y 2×", () => {
    assert.equal(mapSegments([{ start: 3, end: 5, text: "a" }], 10, 1)[0].start, 13);
    assert.equal(mapSegments([{ start: 3, end: 5, text: "a" }], 10, 2)[0].end, 20);
  });
  test("filtra frases inventadas en silencios y repeticiones en bucle", () => {
    const segs = mapSegments([
      { start: 0, end: 2, text: " Gracias por ver el video. " },
      { start: 2, end: 4, text: "Subtítulos realizados por la comunidad de Amara.org" },
      { start: 4, end: 6, text: "Vamos a configurar el pixel" },
      { start: 6, end: 8, text: "Vamos a configurar el pixel" },
      { start: 8, end: 9, text: "..." },
      { start: 9, end: 10, text: "" },
    ], 0, 1);
    assert.deepEqual(segs.map((s) => s.text), ["Vamos a configurar el pixel"]);
  });
  test("no descarta frases normales que contienen 'gracias'", () => {
    assert.equal(isHallucination("Gracias a este truco ahorras tiempo"), false);
    assert.equal(isHallucination("¡Muchas gracias!"), true);
    assert.equal(isHallucination("[Música]"), true);
    assert.equal(isHallucination("Thanks for watching!"), true);
  });
});

describe("cobertura", () => {
  test("une intervalos solapados o casi contiguos y no modifica la lista original", () => {
    const orig = [[0, 10], [20, 30]];
    const res = addInterval(orig, 9.5, 20.5);
    assert.deepEqual(res, [[0, 30]]);
    assert.deepEqual(orig, [[0, 10], [20, 30]]);
    assert.deepEqual(addInterval([[0, 10]], 10.8, 15), [[0, 15]]); // hueco < 1 s
    assert.deepEqual(addInterval([[0, 10]], 12, 15), [[0, 10], [12, 15]]);
    assert.deepEqual(addInterval([], 5, 5), []); // intervalo vacío
  });
  test("segundos y porcentaje cubiertos", () => {
    assert.equal(covered([[0, 10], [20, 25]]), 15);
    assert.equal(coveragePct([[0, 50]], 100), 50);
    assert.equal(coveragePct([[0, 101]], 100), 100);
    assert.equal(coveragePct([[0, 50]], 0), null);
  });
  test("primer hueco por transcribir", () => {
    assert.equal(firstGap([], 100), 0);
    assert.equal(firstGap([[0, 40]], 100), 40);
    assert.equal(firstGap([[0, 40], [60, 100]], 100), 40);
    assert.equal(firstGap([[0, 97]], 100), null); // casi completa = completa
    assert.equal(firstGap([[10, 100]], 100), 0);
    assert.equal(firstGap([[0, 30]], 0), 30); // sin duración conocida
  });
  test("isInside", () => {
    assert.equal(isInside([[0, 10]], 5), true);
    assert.equal(isInside([[0, 10]], 11), false);
  });
});

describe("unir tramos", () => {
  const seg = (start, end, text) => ({ start, end, text });
  const base = { key: "k", transcript: [], coverage: [] };

  test("agrega frases y cobertura sin modificar la clase original", () => {
    const chunk = { videoStart: 0, videoEnd: 30, segments: [seg(0, 10, "uno"), seg(10, 30, "dos")] };
    const res = mergeChunk(base, chunk);
    assert.equal(res.transcript.length, 2);
    assert.deepEqual(res.coverage, [[0, 30]]);
    assert.deepEqual(base.transcript, []);
    assert.deepEqual(base.coverage, []);
  });

  test("retroceder y volver a escuchar no duplica frases", () => {
    let l = mergeChunk(base, { videoStart: 0, videoEnd: 60, segments: [seg(0, 20, "a"), seg(20, 40, "b"), seg(40, 60, "c")] });
    // El alumno retrocede a 30 s y escucha hasta 90 s
    l = mergeChunk(l, { videoStart: 30, videoEnd: 90, segments: [seg(30, 45, "b'"), seg(45, 60, "c'"), seg(60, 75, "d"), seg(75, 90, "e")] });
    assert.deepEqual(l.transcript.map((s) => s.text), ["a", "b", "c", "d", "e"]);
    assert.deepEqual(l.coverage, [[0, 90]]);
  });

  test("una frase que empieza antes del final cubierto pero cuyo punto medio queda fuera se conserva", () => {
    let l = mergeChunk(base, { videoStart: 0, videoEnd: 30, segments: [seg(0, 30, "a")] });
    l = mergeChunk(l, { videoStart: 25, videoEnd: 60, segments: [seg(25, 45, "b")] }); // medio 35 > 30
    assert.deepEqual(l.transcript.map((s) => s.text), ["a", "b"]);
  });

  test("saltar hacia adelante deja un hueco y las frases quedan ordenadas", () => {
    let l = mergeChunk(base, { videoStart: 100, videoEnd: 130, segments: [seg(100, 130, "tarde")] });
    l = mergeChunk(l, { videoStart: 0, videoEnd: 30, segments: [seg(0, 30, "temprano")] });
    assert.deepEqual(l.transcript.map((s) => s.text), ["temprano", "tarde"]);
    assert.deepEqual(l.coverage, [[0, 30], [100, 130]]);
    assert.equal(firstGap(l.coverage, 130), 30);
  });

  test("flujo completo a 1,5× con mapSegments", () => {
    // 20 s de audio a 1,5× desde el minuto 1 = 60 s → 90 s del video
    const chunk = { videoStart: 60, videoEnd: 60 + 20 * 1.5, segments: mapSegments([{ start: 0, end: 10, text: "x" }, { start: 10, end: 20, text: "y" }], 60, 1.5) };
    const l = mergeChunk(base, chunk);
    assert.deepEqual(l.transcript, [seg(60, 75, "x"), seg(75, 90, "y")]);
    assert.deepEqual(l.coverage, [[60, 90]]);
  });
});

describe("clave de la lección", () => {
  test("Skool conserva ?md= y quita el resto del ruido", () => {
    const a = lessonKey("https://www.skool.com/mi-comunidad/classroom/abc123?md=f00dbeef&utm_source=email#comentarios");
    const b = lessonKey("https://skool.com/mi-comunidad/classroom/abc123/?fbclid=xyz&md=f00dbeef");
    assert.equal(a, "https://skool.com/mi-comunidad/classroom/abc123?md=f00dbeef");
    assert.equal(a, b);
    const other = lessonKey("https://www.skool.com/mi-comunidad/classroom/abc123?md=otra");
    assert.notEqual(a, other);
  });
  test("Hotmart: cada lección por su ruta, sin hash ni utm", () => {
    const a = lessonKey("https://hotmart.com/es/club/mi-curso/products/123456/content/AbCdEf?utm_medium=x#top");
    assert.equal(a, "https://hotmart.com/es/club/mi-curso/products/123456/content/AbCdEf");
    assert.notEqual(a, lessonKey("https://hotmart.com/es/club/mi-curso/products/123456/content/ZzZzZz"));
  });
  test("YouTube: la clase es el video (v=), venga de una lista, de un enlace corto o de Shorts", () => {
    const k = "https://youtube.com/watch?v=dQw4w9WgXcQ";
    for (const url of [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=4&pp=abc",
      "https://www.youtube.com/watch?list=PL123&v=dQw4w9WgXcQ&t=1234s&si=xyz",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share",
      "https://youtu.be/dQw4w9WgXcQ?si=abc&t=30",
      "https://www.youtube.com/shorts/dQw4w9WgXcQ",
      "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
    ]) assert.equal(lessonKey(url), k, url);
    assert.notEqual(lessonKey("https://www.youtube.com/watch?v=otroVideo01"), k);
    // Páginas de YouTube que no son un video se quedan como estaban.
    assert.equal(lessonKey("https://www.youtube.com/@canal/videos"), "https://youtube.com/@canal/videos");
  });
  test("ignora el orden de los parámetros y los de tiempo", () => {
    assert.equal(lessonKey("https://x.com/l?b=2&a=1&t=30"), lessonKey("https://x.com/l?a=1&b=2"));
  });
  test("URL inválida se devuelve tal cual; hash estable", () => {
    assert.equal(lessonKey("no es url"), "no es url");
    assert.equal(hashKey("abc"), hashKey("abc"));
    assert.notEqual(hashKey("abc"), hashKey("abd"));
  });
});

describe("utilidades de texto", () => {
  test("transcriptText con marcas de tiempo", () => {
    assert.equal(transcriptText([{ start: 65, end: 70, text: "Hola" }]), "[01:05] Hola");
  });
  test("splitText respeta el máximo y no pierde líneas", () => {
    const text = Array.from({ length: 50 }, (_, i) => `línea ${i}`).join("\n");
    const parts = splitText(text, 60);
    assert.ok(parts.every((p) => p.length <= 60));
    assert.equal(parts.join("\n"), text);
  });
  test("spread reparte uniformemente", () => {
    assert.deepEqual(spread([1, 2, 3], 5), [1, 2, 3]);
    assert.deepEqual(spread([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 5), [0, 2, 4, 6, 8]);
  });
});

describe("aviso de clase incompleta", () => {
  test("avisa por debajo del 85 %", () => {
    assert.match(partialNotice([[0, 50]], 100), /50 %/);
    assert.equal(partialNotice([[0, 90]], 100), "");
    assert.equal(partialNotice([[0, 10]], 0), "");
  });
  test("el prompt del resumen incluye el aviso y las marcas de las capturas", () => {
    const lesson = { title: "Clase 1", duration: 600, coverage: [[0, 300]], transcript: [] };
    const p = buildSummaryPrompt(lesson, "[00:00] hola", [{ t: 90 }, { t: 180 }]);
    assert.match(p, /AVISO: solo se transcribió el 50 %/);
    assert.match(p, /01:30, 03:00/);
    assert.match(p, /"review_questions"/);
    const full = buildSummaryPrompt({ ...lesson, coverage: [[0, 600]] }, "x");
    assert.doesNotMatch(full, /AVISO/);
  });
});

describe("JSON del resumen", () => {
  test("extrae el JSON de un bloque de código o con texto alrededor", () => {
    assert.deepEqual(parseJson('```json\n{"title":"A"}\n```'), { title: "A" });
    assert.deepEqual(parseJson('Aquí tienes: {"title":"B"} ¡listo!'), { title: "B" });
  });
  test("ignora el razonamiento que el modelo escribe antes de </think>", () => {
    assert.deepEqual(parseJson('Pienso {que} el resumen...\n</think>\n{"title":"C"}'), { title: "C" });
  });
  test("repara saltos de línea sin escapar y comas sobrantes", () => {
    const raw = '{"title":"D","summary":"### Tema\n- punto\tuno","steps":["a","b",],}';
    assert.deepEqual(parseJson(raw), { title: "D", summary: "### Tema\n- punto\tuno", steps: ["a", "b"] });
  });
  test("no toca comas ni saltos dentro de un texto ya válido", () => {
    assert.deepEqual(parseJson('{"t":"a,}b ,] c\\nd"}'), { t: "a,}b ,] c\nd" });
  });
  test("error claro si no es JSON", () => {
    assert.throws(() => parseJson("lo siento, no puedo"), /no devolvió un resumen válido/);
    assert.throws(() => parseJson("[1,2]"), /no devolvió un resumen válido/);
  });
  test("normaliza tipos y campos faltantes sin modificar la entrada", () => {
    const input = {
      title: " Título ", tldr: "Lo esencial",
      key_concepts: ["ROAS", { concept: "CPA", explanation: "coste por adquisición" }, { explanation: "sin nombre" }],
      steps: ["uno", "", null],
      action_items: ["Hacer la tarea", { task: "Ver el video 2", timestamp: "12:30" }, { task: "x", timestamp: "abc" }],
      quotes: [{ text: "Frase", timestamp: "75" }],
      chapters: [{ start: 120, title: "B" }, { start: "0", title: "A", summary: "intro" }, { start: 5 }],
      review_questions: ["¿Qué es ROAS?", { q: "¿CPA?", a: "coste" }],
      resources: ["Canva", { name: "Notion" }],
    };
    const copy = structuredClone(input);
    const s = normalizeSummary(input);
    assert.deepEqual(input, copy);
    assert.equal(s.title, "Título");
    assert.equal(s.summary, "");
    assert.equal(s.screen_notes, "");
    assert.deepEqual(s.key_concepts, [{ concept: "ROAS", explanation: "" }, { concept: "CPA", explanation: "coste por adquisición" }]);
    assert.deepEqual(s.steps, ["uno"]);
    assert.deepEqual(s.action_items, [
      { task: "Hacer la tarea", timestamp: null },
      { task: "Ver el video 2", timestamp: 750 },
      { task: "x", timestamp: null },
    ]);
    assert.deepEqual(s.quotes, [{ text: "Frase", timestamp: 75 }]);
    assert.deepEqual(s.chapters.map((c) => [c.start, c.title]), [[0, "A"], [120, "B"]]);
    assert.deepEqual(s.review_questions, [{ q: "¿Qué es ROAS?", a: "" }, { q: "¿CPA?", a: "coste" }]);
    assert.deepEqual(s.resources, ["Canva", "Notion"]);
  });
  test("acepta un objeto vacío", () => {
    const s = normalizeSummary({});
    assert.deepEqual(s.chapters, []);
    assert.equal(s.title, "");
  });
});

describe("Markdown", () => {
  const lesson = {
    title: "Clase de prueba", url: "https://skool.com/c/classroom/x?md=1",
    transcript: [{ start: 0, end: 5, text: "Hola" }, { start: 65, end: 70, text: "Tema dos" }],
    summary: normalizeSummary({
      title: "Píxel de Meta", tldr: "Cómo instalar el píxel.", summary: "### Instalación\nPaso clave.",
      key_concepts: [{ concept: "Píxel", explanation: "código de seguimiento" }],
      steps: ["Crear el píxel", "Instalarlo"],
      action_items: [{ task: "Instalar el píxel", timestamp: 65 }],
      resources: ["Events Manager"], quotes: [{ text: "Mide todo", timestamp: 5 }],
      chapters: [{ start: 0, title: "Intro", summary: "presentación" }],
      review_questions: [{ q: "¿Qué es el píxel?", a: "Un código" }], screen_notes: "Se ve el administrador",
    }),
  };
  test("incluye todas las secciones y la transcripción", () => {
    const md = toMarkdown(lesson);
    for (const s of ["# Píxel de Meta", "> Cómo instalar el píxel.", "## Resumen", "## Conceptos clave", "- **Píxel:** código de seguimiento",
      "## Paso a paso", "1. Crear el píxel", "## Tareas para ti", "- [ ] Instalar el píxel (01:05)", "## Recursos mencionados",
      "## Frases destacadas", "“Mide todo” (00:05)", "## Capítulos", "- **00:00** Intro — presentación", "## Preguntas de repaso",
      "## En pantalla", "## Transcripción", "[01:05] Tema dos"]) {
      assert.ok(md.includes(s), `falta: ${s}`);
    }
  });
  test("sin transcripción ni resumen", () => {
    const md = toMarkdown(lesson, { withTranscript: false });
    assert.ok(!md.includes("## Transcripción"));
    const bare = toMarkdown({ title: "Sin resumen", url: "u", transcript: [] });
    assert.ok(bare.startsWith("# Sin resumen"));
  });
  test("incluye el chat de «Pregúntale» antes de la transcripción", () => {
    const chat = [
      { role: "user", text: "¿Dónde se instala?" },
      { role: "assistant", text: "En el encabezado [01:05].\nLuego se prueba." },
    ];
    const md = toMarkdown({ ...lesson, chat });
    assert.ok(md.includes("## Preguntas a Cursoteca"));
    assert.ok(md.includes("**Pregunta:** ¿Dónde se instala?"));
    assert.ok(md.includes("En el encabezado [01:05].\nLuego se prueba."));
    assert.ok(md.indexOf("## Preguntas a Cursoteca") < md.indexOf("## Transcripción"));
    assert.ok(!toMarkdown({ ...lesson, chat }, { withChat: false }).includes("## Preguntas a Cursoteca"));
    assert.ok(!toMarkdown(lesson).includes("## Preguntas a Cursoteca")); // sin chat, sin sección
  });
});

describe("audio y transcripción de Gemini", () => {
  test("encodeWav crea un WAV válido y wavDuration lo mide", async () => {
    const { encodeWav, wavDuration } = await import("../../extension/core.js");
    const samples = new Float32Array(16000 * 2).map((_, i) => Math.sin(i / 10));
    const buf = encodeWav(samples, 16000);
    assert.equal(buf.byteLength, 44 + samples.length * 2);
    assert.equal(new TextDecoder().decode(new Uint8Array(buf, 0, 4)), "RIFF");
    assert.equal(wavDuration(buf), 2);
    const clipped = new DataView(encodeWav(new Float32Array([2, -2]), 16000));
    assert.equal(clipped.getInt16(44, true), 0x7fff);
    assert.equal(clipped.getInt16(46, true), -0x8000);
  });

  test("bytesToBase64 coincide con Buffer", async () => {
    const { bytesToBase64 } = await import("../../extension/core.js");
    const bytes = new Uint8Array(100000).map((_, i) => i % 256);
    assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString("base64"));
  });

  test("parseTranscriptSegments ordena, acepta mm:ss, recorta y completa finales", async () => {
    const { parseTranscriptSegments } = await import("../../extension/core.js");
    const raw = '```json\n{"segments":[{"start":"00:12","end":"00:20.5","text":"segundo"},' +
      '{"start":0,"end":6,"text":"primero"},{"start":30,"text":"sin final"},{"start":5,"text":""},' +
      '{"start":250,"end":400,"text":"fuera de rango"}]}\n```';
    const segs = parseTranscriptSegments(raw, 100);
    assert.deepEqual(segs, [
      { start: 0, end: 6, text: "primero" },
      { start: 12, end: 20.5, text: "segundo" },
      { start: 30, end: 100, text: "sin final" },
      { start: 100, end: 100, text: "fuera de rango" },
    ]);
    assert.deepEqual(parseTranscriptSegments('{"segments":[]}', 10), []);
    assert.throws(() => parseTranscriptSegments("no hay json", 10), /no devolvió una transcripción válida/);
    assert.throws(() => parseTranscriptSegments("", 10), /no devolvió una transcripción válida/);
  });

  test("parseTranscriptSegments rescata los segmentos completos de una respuesta cortada", async () => {
    const { parseTranscriptSegments } = await import("../../extension/core.js");
    // Gemini llegó al límite de tokens a mitad del tercer segmento.
    const raw = '{"segments": [{"start": 0.0, "end": 5.5, "text": "Hola, \\"bienvenidos\\"."},' +
      ' {"start": 5.5, "end": 11, "text": "Hoy vemos {perfiles}."}, {"start": 11, "end": 1';
    assert.deepEqual(parseTranscriptSegments(raw, 60), [
      { start: 0, end: 5.5, text: 'Hola, "bienvenidos".' },
      { start: 5.5, end: 11, text: "Hoy vemos {perfiles}." },
    ]);
  });
});

describe("cursos y módulos", async () => {
  const { courseHint, cleanPlacement, suggestPlacement, nextOrder, groupLibrary, courseMarkdown, UNCLASSIFIED } = await import("../../extension/core.js");

  test("reconoce el curso por la dirección", () => {
    assert.equal(courseHint("https://www.skool.com/mi-comunidad/classroom/abc123?md=f00d"), "skool:mi-comunidad/abc123");
    assert.equal(courseHint("https://hotmart.com/es/club/mi-curso/products/123456/content/AbCdEf"), "hotmart:123456");
    assert.equal(courseHint("https://micurso.club.hotmart.com/lesson/Xy12/intro"), "hotmart:micurso");
    assert.equal(courseHint("https://www.youtube.com/watch?v=abcdefghijk&list=PLxyz123&index=3"), "youtube:PLxyz123");
    // Sin lista, o con listas automáticas («Ver más tarde», mixes), no hay curso.
    assert.equal(courseHint("https://www.youtube.com/watch?v=abcdefghijk"), null);
    assert.equal(courseHint("https://www.youtube.com/watch?v=abcdefghijk&list=WL"), null);
    assert.equal(courseHint("https://www.youtube.com/watch?v=abcdefghijk&list=RDabcdefghijk"), null);
    assert.equal(courseHint("https://otra.com/curso/1"), null);
    assert.equal(courseHint("no es url"), null);
  });

  test("limpia lo que escribe el alumno", () => {
    assert.deepEqual(cleanPlacement({ course: "  Meta   Ads ", module: " Módulo 1 ", moduleOrder: "2", order: "3" }), { course: "Meta Ads", module: "Módulo 1", moduleOrder: 2, order: 3 });
    assert.deepEqual(cleanPlacement({ course: "Meta Ads", module: "", moduleOrder: 4, order: "abc" }), { course: "Meta Ads", module: "", moduleOrder: null, order: null }); // sin módulo no hay número de módulo
    assert.deepEqual(cleanPlacement({ course: "Meta Ads", order: -2 }), { course: "Meta Ads", module: "", moduleOrder: null, order: null });
    assert.deepEqual(cleanPlacement({ course: "  ", module: "M1", moduleOrder: 1, order: 2 }), { course: "", module: "", moduleOrder: null, order: null }); // sin curso no hay módulo
  });

  const index = [
    { key: "a", course: "Meta Ads", module: "Módulo 1", moduleOrder: 1, order: 1, courseHint: "skool:c/1", updatedAt: 10 },
    { key: "b", course: "Meta Ads", module: "Módulo 1", moduleOrder: 1, order: 2, courseHint: "skool:c/1", updatedAt: 30 },
    { key: "c", course: "Meta Ads", module: "Módulo 2", moduleOrder: 2, order: 1, courseHint: "skool:c/1", updatedAt: 20 },
    { key: "d", course: "n8n", module: "", order: 4, courseHint: "youtube:PL1", updatedAt: 5 },
    { key: "e", courseHint: "skool:c/1", updatedAt: 40 }, // sin clasificar
  ];

  test("siguiente número dentro del módulo", () => {
    assert.equal(nextOrder(index, "Meta Ads", "Módulo 1"), 3);
    assert.equal(nextOrder(index, "Meta Ads", "Módulo 9"), 1);
    assert.equal(nextOrder(index, "n8n", ""), 5);
  });

  test("una clase nueva del mismo curso cae en su curso, en el último módulo usado, con el siguiente número", () => {
    assert.deepEqual(suggestPlacement(index, "skool:c/1"), { course: "Meta Ads", module: "Módulo 1", moduleOrder: 1, order: 3 });
    assert.deepEqual(suggestPlacement(index, "youtube:PL1"), { course: "n8n", module: "", moduleOrder: null, order: 5 });
    assert.equal(suggestPlacement(index, "skool:otro/9"), null);
    assert.equal(suggestPlacement(index, null), null);
  });

  test("agrupa por curso y módulo, en orden, con «Sin clasificar» al final", () => {
    const g = groupLibrary([
      ...index,
      { key: "f", course: "Meta Ads", module: "Módulo 10", order: 1, updatedAt: 1 },
      { key: "g", course: "Meta Ads", module: "Módulo 1", order: null, title: "Extra", updatedAt: 2 },
    ]);
    assert.deepEqual(g.map((c) => c.course), ["Meta Ads", "n8n", UNCLASSIFIED]);
    const meta = g[0];
    assert.equal(meta.count, 5);
    assert.deepEqual(meta.modules.map((m) => m.module), ["Módulo 1", "Módulo 2", "Módulo 10"]); // orden natural
    assert.deepEqual(meta.modules[0].lessons.map((l) => l.key), ["a", "b", "g"]); // sin número, al final
    assert.deepEqual(g[2].modules[0].lessons.map((l) => l.key), ["e"]);
  });

  test("Markdown del curso completo: índice y cada clase dentro de su módulo, con transcripción", () => {
    const mk = (key, module, order, title) => ({
      key, url: `https://x.com/${key}`, title, module, order, course: "Meta Ads",
      transcript: [{ start: 0, end: 3, text: "texto literal" }],
      summary: normalizeSummary({ title, tldr: `Idea de ${title}`, summary: "### Tema\nDetalle", chapters: [{ start: 0, title: "Intro" }] }),
      chat: [{ role: "user", text: "¿Y esto?" }, { role: "assistant", text: "Así [00:01]." }],
    });
    const md = courseMarkdown("Meta Ads", [mk("c", "Módulo 2", 1, "Campañas"), mk("b", "Módulo 1", 2, "Eventos"), mk("a", "Módulo 1", 1, "Píxel")]);
    assert.ok(md.startsWith("# Meta Ads\n"));
    assert.match(md, /## Índice\n\n- \*\*Módulo 1\*\*\n  1\. Píxel\n  2\. Eventos\n- \*\*Módulo 2\*\*\n  1\. Campañas/);
    const order = ["## Módulo 1", "### 1. Píxel", "### 2. Eventos", "## Módulo 2", "### 1. Campañas"].map((h) => md.indexOf(h));
    assert.ok(order.every((p, i) => p >= 0 && (i === 0 || p > order[i - 1])), JSON.stringify(order));
    assert.match(md, /#### Resumen/);
    assert.match(md, /##### Tema/); // los subtítulos del resumen bajan de nivel
    assert.match(md, /#### Preguntas a Cursoteca/);
    assert.match(md, /#### Transcripción\n\n\[00:00\] texto literal/);
  });
});

describe("título propio de la clase", async () => {
  const { displayTitle, courseMarkdown, cleanTitle } = await import("../../extension/core.js");
  const base = { key: "k", url: "https://x.com/k", title: "Título de la pestaña", course: "C", order: 1, transcript: [],
    summary: normalizeSummary({ title: "Título de la IA" }) };

  test("manda el título propio, luego el de la IA y luego el de la pestaña", () => {
    assert.equal(displayTitle({ ...base, customTitle: "Mi título" }), "Mi título");
    assert.equal(displayTitle(base), "Título de la IA");
    assert.equal(displayTitle({ ...base, summary: null }), "Título de la pestaña");
    assert.equal(displayTitle({}), "Clase");
  });
  test("se usa en el .md de la clase y en el del curso", () => {
    const l = { ...base, customTitle: "Mi título" };
    assert.ok(toMarkdown(l).startsWith("# Mi título\n"));
    assert.match(courseMarkdown("C", [l]), /### 1\. Mi título/);
  });
  test("vacío o igual al automático vuelve al automático", () => {
    assert.equal(cleanTitle("  Precio   sin regateo ", base), "Precio sin regateo");
    assert.equal(cleanTitle("   ", base), "");
    assert.equal(cleanTitle("Título de la IA", base), "");
  });
});

describe("número de módulo", async () => {
  const { moduleLabel, nextModuleOrder, moduleOrderOf, groupLibrary, courseMarkdown } = await import("../../extension/core.js");

  test("se muestra como «Módulo N · nombre» sin repetir si el nombre ya lo dice", () => {
    assert.equal(moduleLabel("Fase 4 Valor", 4), "Módulo 4 · Fase 4 Valor");
    assert.equal(moduleLabel("Módulo 2", 2), "Módulo 2");
    assert.equal(moduleLabel("modulo 3: Ventas", 3), "modulo 3: Ventas");
    assert.equal(moduleLabel("Bonus", null), "Bonus");
    assert.equal(moduleLabel("", null), "Sin módulo");
  });

  const entries = [
    { key: "a", course: "C", module: "Cierre", moduleOrder: 3, order: 1, updatedAt: 1 },
    { key: "b", course: "C", module: "Bases", moduleOrder: 1, order: 1, updatedAt: 2 },
    { key: "c", course: "C", module: "Ventas", moduleOrder: 2, order: 1, updatedAt: 3 },
    { key: "d", course: "C", module: "Bonus", moduleOrder: null, order: 1, updatedAt: 4 },
    { key: "e", course: "Otro", module: "X", moduleOrder: 7, order: 1, updatedAt: 5 },
  ];

  test("siguiente número de módulo y número de un módulo existente", () => {
    assert.equal(nextModuleOrder(entries, "C"), 4);
    assert.equal(nextModuleOrder(entries, "Nuevo"), 1);
    assert.equal(moduleOrderOf(entries, "C", "Ventas"), 2);
    assert.equal(moduleOrderOf(entries, "C", "Bonus"), null);
    assert.equal(moduleOrderOf(entries, "C", "No existe"), null);
  });

  test("los módulos se ordenan por su número, no por el nombre; los sin número van al final", () => {
    const [c] = groupLibrary(entries.filter((x) => x.course === "C"));
    assert.deepEqual(c.modules.map((m) => [m.module, m.moduleOrder]), [["Bases", 1], ["Ventas", 2], ["Cierre", 3], ["Bonus", null]]);
  });

  test("el Markdown del curso numera los módulos", () => {
    const lessons = entries.filter((x) => x.course === "C").map((x) => ({ ...x, title: `Clase ${x.key}`, url: "u", transcript: [] }));
    const md = courseMarkdown("C", lessons);
    const heads = ["## Módulo 1 · Bases", "## Módulo 2 · Ventas", "## Módulo 3 · Cierre", "## Bonus"].map((h) => md.indexOf(h));
    assert.ok(heads.every((p, i) => p >= 0 && (i === 0 || p > heads[i - 1])), JSON.stringify(heads));
    assert.match(md, /- \*\*Módulo 1 · Bases\*\*/);
  });
});

describe("Markdown de un módulo", async () => {
  const { moduleMarkdown } = await import("../../extension/core.js");
  const mk = (key, module, order, title) => ({
    key, url: `https://x.com/${key}`, title, module, moduleOrder: 1, order, course: "Meta Ads",
    transcript: [{ start: 0, end: 3, text: "texto literal" }],
    summary: normalizeSummary({ title, tldr: `Idea de ${title}`, summary: "### Tema\nDetalle", chapters: [{ start: 0, title: "Intro" }] }),
    chat: [{ role: "user", text: "¿Y esto?" }, { role: "assistant", text: "Así [00:01]." }],
  });

  test("solo el módulo: título con curso, índice y cada clase en orden, con transcripción", () => {
    const md = moduleMarkdown("Meta Ads", "Bases", [mk("b", "Bases", 2, "Eventos"), mk("a", "Bases", 1, "Píxel")]);
    assert.ok(md.startsWith("# Módulo 1 · Bases\n\nCurso: **Meta Ads**\n"), md.slice(0, 80));
    assert.match(md, /## Índice\n\n1\. Píxel\n2\. Eventos\n/);
    const order = ["## 1. Píxel", "## 2. Eventos"].map((h) => md.indexOf(h));
    assert.ok(order.every((p, i) => p >= 0 && (i === 0 || p > order[i - 1])), JSON.stringify(order));
    assert.match(md, /\n### Resumen/);
    assert.match(md, /\n#### Tema/); // los subtítulos del resumen bajan un nivel
    assert.match(md, /\n### Preguntas a Cursoteca/);
    assert.match(md, /\n### Transcripción\n\n\[00:00\] texto literal/);
  });

  test("ignora clases de otros módulos", () => {
    const md = moduleMarkdown("Meta Ads", "Bases", [mk("a", "Bases", 1, "Píxel"), mk("c", "Otro", 1, "Ajena")]);
    assert.ok(!md.includes("Ajena"));
  });
});
