// SOLO PARA TESTS. En Playwright no se puede pulsar el icono de la extensión (activeTab),
// así que tabCapture devuelve un id falso; el offscreen lo cambia por un oscilador.
import "./test-mock-fetch.js";

Object.defineProperty(chrome.tabCapture, "getMediaStreamId", {
  configurable: true,
  writable: true,
  value: async ({ targetTabId }) => {
    const { __denyCapture } = await chrome.storage.local.get("__denyCapture");
    if (__denyCapture) throw new Error("Extension has not been invoked for the current page");
    return "fake-stream-" + targetTabId;
  },
});

// Guarda en serie el registro de llamadas simuladas que llega del panel y del offscreen.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type !== "__mock-log") return;
  globalThis.__nvMockLogStore(msg.entry).then(() => reply({ ok: true }), () => reply({ ok: false }));
  return true;
});
