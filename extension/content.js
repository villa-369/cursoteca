// Se ejecuta en la página de la clase y en los iframes del reproductor (all_frames).
// Encuentra el <video> principal, informa su estado mientras se transcribe y obedece "saltar a minuto".
// Es idempotente: si se inyecta dos veces en el mismo marco, la segunda no hace nada.
(() => {
  if (window.__cursoteca) return;
  window.__cursoteca = true;

  const REPORT_EVERY_MS = 1000;
  const EVENTS = ["play", "pause", "seeked", "ratechange", "ended", "playing", "loadedmetadata"];
  const PREPARE_RETRY_MS = 500;
  const PREPARE_MAX_TRIES = 20; // el reproductor puede tardar unos segundos en aparecer

  let capturing = false;
  let timer = null;
  let video = null;

  // Busca videos también dentro de shadow DOM abiertos (p. ej. <mux-player>, <media-controller>).
  function allVideos(root = document, out = []) {
    root.querySelectorAll("video").forEach((v) => out.push(v));
    root.querySelectorAll("*").forEach((el) => { if (el.shadowRoot) allVideos(el.shadowRoot, out); });
    return out;
  }

  // El video principal: el que se reproduce, el más grande y el más largo.
  function mainVideo() {
    const vids = allVideos().filter((v) => {
      const r = v.getBoundingClientRect();
      return r.width * r.height > 160 * 90 || v.duration > 30;
    });
    if (!vids.length) return null;
    const score = (v) => {
      const r = v.getBoundingClientRect();
      return (v.paused ? 0 : 1e9) + (v.duration > 60 ? 1e6 : 0) + r.width * r.height;
    };
    return vids.reduce((best, v) => (score(v) > score(best) ? v : best));
  }

  function state(v) {
    return {
      type: "video-state",
      t: v.currentTime,
      paused: v.paused,
      ended: v.ended,
      rate: v.playbackRate,
      duration: Number.isFinite(v.duration) ? v.duration : 0,
      waiting: v.readyState < 3,
    };
  }

  const send = (msg) => { try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch { /* extensión recargada */ } };

  function onEvent() { if (capturing && video) send(state(video)); }

  function attach(v) {
    if (v === video) return;
    EVENTS.forEach((e) => video?.removeEventListener(e, onEvent));
    EVENTS.forEach((e) => v?.addEventListener(e, onEvent));
    video = v;
  }

  function report() {
    attach(mainVideo());
    if (video && capturing) send(state(video));
  }

  function setCapturing(on) {
    capturing = on;
    clearInterval(timer);
    timer = null;
    if (on) { timer = setInterval(report, REPORT_EVERY_MS); report(); }
  }

  // Coloca el video en el minuto y la velocidad pedidos y le da play.
  function prepare(v, { seekTo, rate }) {
    const apply = () => {
      if (seekTo != null) v.currentTime = Math.max(0, Math.min(seekTo, (v.duration || Infinity) - 1));
      if (rate) v.playbackRate = rate;
      v.muted = false; // sin audio no hay nada que transcribir
      v.play?.().catch(() => {});
    };
    if (v.readyState >= 1) apply();
    else v.addEventListener("loadedmetadata", apply, { once: true });
  }

  function prepareWhenReady(msg, tries = 0) {
    const v = mainVideo();
    if (v) return prepare(v, msg);
    if (tries < PREPARE_MAX_TRIES) setTimeout(() => prepareWhenReady(msg, tries + 1), PREPARE_RETRY_MS);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    switch (msg.type) {
      case "capture-on": setCapturing(true); break;
      case "capture-off": setCapturing(false); break;
      case "seek": {
        const v = mainVideo();
        if (!v) return;
        v.currentTime = msg.t;
        v.play?.().catch(() => {});
        reply({ ok: true });
        return;
      }
      case "prepare": prepareWhenReady(msg); break;
      case "pause-video": mainVideo()?.pause(); break;
      case "play-video": mainVideo()?.play?.().catch(() => {}); break;
      case "probe": {
        const v = mainVideo();
        if (!v) return;
        reply({ hasVideo: true, duration: Number.isFinite(v.duration) ? v.duration : 0, t: v.currentTime });
        return;
      }
    }
  });

  // Si la página (o el iframe del reproductor) carga mientras ya se está transcribiendo.
  send({ type: "content-ready" });
})();
