// Escuchar el resumen de la clase: con la voz del navegador (gratis, al instante)
// o como audio de Gemini con voz natural, guardado con la clase y descargable.
import { hashKey, displayTitle, safeFileName } from "./core.js";
import { speechText, speechChunks, speechLang, pickVoice } from "./speech.js";
import { synthesizeSpeech, geminiKeyOf } from "./ai.js";
import { getAudio, putAudio } from "./audio-store.js";

const $ = (s) => document.querySelector(s);
const synth = () => window.speechSynthesis;

// state(): { key, lesson, settings } de la clase que muestra el panel.
export function createAudioBar({ toast, state }) {
  let speakState = "idle"; // idle | playing | paused
  let speechGen = 0;       // cada lectura nueva invalida los avisos de la anterior
  let spokenText = "";
  let audioUrl = null, shownRecordAt = null, generatingKey = null;
  let syncGen = 0; // si dos lecturas del audio guardado se cruzan, gana la última que se pidió
  const GENERATING = "Creando el audio… (puede tardar un minuto)";

  const textOf = () => {
    const { lesson } = state();
    return lesson?.summary ? speechText(lesson.summary, displayTitle(lesson)) : "";
  };

  function setSpeakState(next) {
    speakState = next;
    $("#speakBtn").textContent = next === "playing" ? "⏸ Pausar" : next === "paused" ? "▶ Seguir" : "▶ Escuchar";
    $("#speakStop").hidden = next === "idle";
  }

  function stop() {
    speechGen++;
    // Chrome puede quedarse «en pausa» tras cancel(): resume() deja lista la próxima lectura.
    if (speakState !== "idle") { synth()?.cancel(); synth()?.resume(); }
    setSpeakState("idle");
  }

  function speak() {
    const s = synth();
    if (!s) return toast("Este navegador no puede leer en voz alta.");
    const text = textOf();
    const chunks = speechChunks(text);
    if (!chunks.length) return;
    s.cancel();
    s.resume();
    const gen = ++speechGen;
    const lang = speechLang(state().settings.summaryLang);
    const voice = pickVoice(s.getVoices(), lang);
    spokenText = text;
    setSpeakState("playing");
    try {
      queueChunks(s, chunks, gen, voice, lang);
    } catch (e) {
      speechFailed(s, e.message);
    }
  }

  function speechFailed(s, reason) {
    speechGen++;
    s.cancel();
    setSpeakState("idle");
    toast(`No se pudo leer en voz alta (${reason}). Prueba el audio con Gemini.`);
  }

  function queueChunks(s, chunks, gen, voice, lang) {
    chunks.forEach((chunk, i) => {
      const u = new SpeechSynthesisUtterance(chunk);
      u.lang = voice?.lang || lang;
      if (voice) u.voice = voice;
      if (i === chunks.length - 1) u.onend = () => gen === speechGen && setSpeakState("idle");
      u.onerror = (e) => {
        if (gen === speechGen && !["canceled", "interrupted"].includes(e.error)) speechFailed(s, e.error);
      };
      s.speak(u);
    });
  }

  $("#speakBtn").onclick = () => {
    if (speakState === "playing") { synth().pause(); setSpeakState("paused"); }
    else if (speakState === "paused") { synth().resume(); setSpeakState("playing"); }
    else speak();
  };
  $("#speakStop").onclick = stop;

  function showRecord(record, text) {
    const player = $("#ttsAudio");
    if (!record) {
      if (audioUrl) {
        player.pause();
        player.removeAttribute("src");
        player.load(); // sin esto el audio anterior podría seguir sonando
        URL.revokeObjectURL(audioUrl);
      }
      audioUrl = null; shownRecordAt = null;
      player.hidden = true; $("#ttsRow").hidden = true;
      $("#ttsBtn").textContent = "🎧 Crear audio con Gemini";
      return;
    }
    if (record.createdAt !== shownRecordAt) {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      audioUrl = URL.createObjectURL(record.blob);
      shownRecordAt = record.createdAt;
      player.src = audioUrl;
    }
    const stale = record.textHash !== hashKey(text);
    player.hidden = false; $("#ttsRow").hidden = false;
    $("#ttsDownload").href = audioUrl;
    $("#ttsDownload").download = `${safeFileName(displayTitle(state().lesson))}.wav`;
    $("#ttsNote").textContent = stale ? "El resumen cambió desde que se creó este audio." : "";
    $("#ttsBtn").textContent = stale ? "🎧 Rehacer el audio" : "🎧 Volver a crear el audio";
  }

  // Al cambiar de clase o de resumen: corta la lectura si el texto ya no es el mismo y busca el audio guardado.
  async function sync() {
    const { key } = state();
    const text = textOf();
    const gen = ++syncGen;
    if (speakState !== "idle" && text !== spokenText) stop();
    const record = key && text ? await getAudio(hashKey(key)).catch((e) => {
      console.warn("Cursoteca: no se pudo leer el audio guardado.", e);
      return null;
    }) : null;
    if (gen !== syncGen || state().key !== key) return; // llegó otra lectura más nueva o se cambió de clase
    showRecord(record, text);
    // Solo se crea un audio a la vez: mientras tanto el botón queda ocupado en todas las clases.
    $("#ttsBtn").disabled = !!generatingKey;
    if (generatingKey === key) $("#ttsBtn").textContent = GENERATING;
  }

  $("#ttsBtn").onclick = async () => {
    const { key, settings } = state();
    const text = textOf();
    if (!key || !text || generatingKey) return;
    if (!geminiKeyOf(settings)) return toast("Para el audio con Gemini hace falta su clave en Ajustes. Mientras tanto usa «▶ Escuchar».");
    generatingKey = key;
    $("#ttsBtn").disabled = true;
    $("#ttsBtn").textContent = GENERATING;
    $("#ttsNote").textContent = "";
    try {
      const { wav, model } = await synthesizeSpeech(settings, text);
      // Si la clase se borró mientras se creaba el audio, no se guarda (nadie lo borraría después).
      const lessonId = `lesson:${hashKey(key)}`;
      if (!(await chrome.storage.local.get(lessonId))[lessonId]) return;
      await putAudio(hashKey(key), { blob: new Blob([wav], { type: "audio/wav" }), textHash: hashKey(text), model, createdAt: Date.now() });
      if (state().key === key) toast("Audio listo");
      // Con la nube activa, el audio también se sube para oírlo en el celular.
      chrome.runtime.sendMessage({ type: "cloud-audio", key })
        .catch((e) => console.warn("Cursoteca: no se pudo subir el audio a la nube.", e));
    } catch (e) {
      toast(e.message);
    } finally {
      generatingKey = null;
      await sync();
    }
  };

  return { sync, stop, setVisible: (on) => ($("#audioBar").hidden = !on) };
}
