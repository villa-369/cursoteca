// SOLO PARA TESTS. Simula las APIs de transcripción y de resumen interceptando fetch.
// Se carga en el service worker (import), el documento offscreen y el panel (<script>).
(() => {
  if (globalThis.__nvMockInstalled) return;
  globalThis.__nvMockInstalled = true;
  const realFetch = globalThis.fetch.bind(globalThis);
  const SEG_AUDIO_S = 3; // un segmento falso cada 3 s de audio
  let phrase = 0;

  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

  async function audioDuration(blob) {
    try {
      const Ctx = globalThis.OfflineAudioContext || globalThis.AudioContext;
      const ctx = new Ctx(1, 1, 16000);
      const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
      return buf.duration;
    } catch {
      return (blob.size * 8) / 32000; // estimación por el bitrate de grabación
    }
  }

  // El documento offscreen no tiene chrome.storage: el registro lo guarda el service worker.
  // En el service worker (sin document) se guarda directamente; un SW no recibe sus propios mensajes.
  async function log(entry) {
    const e = { ...entry, at: Date.now() };
    if (typeof document === "undefined") return globalThis.__nvMockLogStore(e);
    try { await chrome.runtime.sendMessage({ type: "__mock-log", entry: e }); } catch { /* sin receptor */ }
  }
  let storeQueue = Promise.resolve();
  globalThis.__nvMockLogStore = (entry) => (storeQueue = storeQueue.then(async () => {
    const { __mockLog = [] } = await chrome.storage.local.get("__mockLog");
    await chrome.storage.local.set({ __mockLog: [...__mockLog, entry].slice(-200) });
  }));

  async function transcription(init) {
    const fd = init.body;
    const file = fd.get("file");
    const d = await audioDuration(file);
    const segments = [];
    for (let s = 0; s < d - 0.2; s += SEG_AUDIO_S) {
      segments.push({ start: s, end: Math.min(d, s + SEG_AUDIO_S), text: `Frase ${++phrase} explicada por el profesor.` });
    }
    // Simula también una alucinación de Whisper que debe filtrarse.
    segments.push({ start: d, end: d, text: "Gracias por ver el video." });
    await log({ kind: "stt", duration: d, model: fd.get("model"), language: fd.get("language"), prompt: fd.get("prompt") });
    return json({ text: segments.map((x) => x.text).join(" "), duration: d, segments });
  }

  // Gemini: recibe el WAV en base64 y responde JSON con segmentos (como haría el modelo real).
  async function geminiTranscription(body) {
    const content = body.messages[0].content;
    const audio = content.find((c) => c.type === "input_audio").input_audio;
    const bytes = Uint8Array.from(atob(audio.data), (c) => c.charCodeAt(0));
    const v = new DataView(bytes.buffer);
    const isWav = new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF";
    const d = isWav ? v.getUint32(40, true) / v.getUint32(28, true) : 0;
    const segments = [];
    for (let s = 0; s < d - 0.2; s += SEG_AUDIO_S) {
      segments.push({ start: +s.toFixed(1), end: +Math.min(d, s + SEG_AUDIO_S).toFixed(1), text: `Frase ${++phrase} explicada por el profesor.` });
    }
    await log({ kind: "stt-gemini", duration: d, isWav, format: audio.format, sampleRate: isWav ? v.getUint32(24, true) : 0, model: body.model, prompt: content[0].text });
    return json({ choices: [{ message: { content: "```json\n" + JSON.stringify({ segments }) + "\n```" } }] });
  }

  // Gemini TTS: devuelve 2 s de PCM de 16 bits a 24 kHz (silencio), como el modelo real.
  async function tts(url, init) {
    const body = JSON.parse(init.body);
    const pcm = new Uint8Array(24000 * 2 * 2);
    let bin = "";
    for (let i = 0; i < pcm.length; i += 0x8000) bin += String.fromCharCode(...pcm.subarray(i, i + 0x8000));
    await log({ kind: "tts", model: url.match(/models\/([^:]+):/)[1], key: init.headers["x-goog-api-key"],
      text: body.contents[0].parts[0].text, voice: body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName });
    return json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: btoa(bin) } }] } }] });
  }

  const SUMMARY = {
    title: "Lección 1: Prueba de Cursoteca",
    tldr: "Clase de prueba sobre cómo Cursoteca toma apuntes [00:20].",
    summary: "### Introducción\nEl profesor presenta el tema.\n\n### Desarrollo\n- Punto uno\n- Punto **dos** [00:40]",
    key_concepts: [{ concept: "Cobertura", explanation: "Partes de la clase ya escuchadas." }],
    steps: ["Abrir la clase", "Pulsar Transcribir"],
    action_items: [{ task: "Repasar la cobertura", timestamp: 30 }, "Practicar en casa"],
    resources: ["Groq", "Claude"],
    quotes: [{ text: "Escucha la clase completa", timestamp: 12 }],
    chapters: [{ start: 0, title: "Introducción", summary: "Presentación" }, { start: 20, title: "Desarrollo", summary: "Contenido" }, { start: 40, title: "Cierre", summary: "Conclusión" }],
    review_questions: [{ q: "¿Qué es la cobertura?", a: "Lo ya escuchado." }],
    screen_notes: "Se ve un patrón de prueba con un reloj.",
  };

  function llmText(system, userText, images, model = "claude") {
    if (/Responde solo: OK/.test(system)) return "OK";
    if (/Respondes preguntas/.test(system)) return "Eso se explica en [00:30], cuando el profesor habla de la cobertura.";
    log({ kind: "summary", model, images, partial: /AVISO: solo se transcribió/.test(userText), length: userText.length });
    return "```json\n" + JSON.stringify(SUMMARY) + "\n```";
  }

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.includes("/audio/transcriptions")) return transcription(init);
    if (url.includes("api.anthropic.com") && url.endsWith("/messages")) {
      const body = JSON.parse(init.body);
      const content = body.messages[0].content;
      const text = content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
      const images = content.filter((c) => c.type === "image").length;
      return json({ content: [{ type: "text", text: llmText(body.system, text, images) }] });
    }
    if (url.includes("generativelanguage.googleapis.com") && url.endsWith("/models")) {
      return json({ data: [{ id: "models/gemini-3.8-flash" }, { id: "models/gemini-3.5-flash-lite" }, { id: "models/embedding-001" },
        { id: "models/gemini-3.8-flash-tts" }, { id: "models/gemini-3.9-pro-tts" }] });
    }
    if (url.includes("generativelanguage.googleapis.com") && url.endsWith(":generateContent")) return tts(url, init);
    if (url.endsWith("/chat/completions") && init.body.includes('"input_audio"')) return geminiTranscription(JSON.parse(init.body));
    if (url.endsWith("/chat/completions")) {
      const body = JSON.parse(init.body);
      const sys = body.messages[0].content;
      const user = body.messages[1].content;
      const text = typeof user === "string" ? user : user.filter((c) => c.type === "text").map((c) => c.text).join("\n");
      const images = typeof user === "string" ? 0 : user.filter((c) => c.type === "image_url").length;
      return json({ choices: [{ message: { content: llmText(sys, text, images, body.model) } }] });
    }
    return realFetch(input, init);
  };
})();
