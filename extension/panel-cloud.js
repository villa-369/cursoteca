// Ajustes → «Nube (opcional)»: probar la conexión y subir todas las clases.
import { cloudEnabled, validCloudUrl, pingCloud } from "./cloud.js";

const $ = (s) => document.querySelector(s);

function showStatus(text, ok) {
  const el = $("#cloudStatus");
  el.textContent = text;
  el.classList.toggle("ok", ok === true);
  el.classList.toggle("bad", ok === false);
}

// Último resultado de la sincronización automática (lo guarda el service worker).
export async function showLastCloudStatus(settings) {
  const { cloudStatus } = await chrome.storage.local.get("cloudStatus");
  if (!cloudEnabled(settings)) return showStatus("", null);
  if (!cloudStatus) return showStatus("Todavía no se ha subido ninguna clase.", null);
  const when = new Date(cloudStatus.at).toLocaleString("es", { dateStyle: "short", timeStyle: "short" });
  showStatus(cloudStatus.ok ? `✅ Última subida: ${when}` : `❌ ${cloudStatus.error} (${when})`, cloudStatus.ok);
}

// deps: { readSettings, requestCustomHosts, saveSettings, send }
export function initCloudSettings({ readSettings, requestCustomHosts, saveSettings, send }) {
  const ready = (s) => {
    if (!cloudEnabled(s)) { showStatus("Escribe la dirección y la clave de tu nube.", false); return false; }
    if (!validCloudUrl(s.cloudUrl)) { showStatus("La dirección debe empezar por https://", false); return false; }
    return true;
  };

  $("#cloudTest").onclick = async () => {
    const s = readSettings();
    if (!ready(s)) return;
    if (!(await requestCustomHosts(s))) return showStatus("Chrome no dio permiso para conectar con esa dirección.", false);
    showStatus("Probando…", null);
    try {
      const r = await pingCloud(s);
      showStatus(`✅ Conectado. Tu nube tiene ${r.lessons} ${r.lessons === 1 ? "clase" : "clases"}.`, true);
    } catch (e) {
      showStatus(`❌ ${e.message}`, false);
    }
  };

  $("#cloudAll").onclick = async () => {
    const s = readSettings();
    if (!ready(s)) return;
    if (!(await requestCustomHosts(s))) return showStatus("Chrome no dio permiso para conectar con esa dirección.", false);
    await saveSettings(s); // el service worker sube con los ajustes guardados
    showStatus("Subiendo tus clases…", null);
    $("#cloudAll").disabled = true;
    const r = await send({ type: "cloud-sync-all" }).catch((e) => ({ ok: false, error: e.message }));
    $("#cloudAll").disabled = false;
    if (!r?.ok) return showStatus(`❌ ${r?.error || "No se pudo subir."}`, false);
    const n = r.sent;
    showStatus(`✅ ${n} ${n === 1 ? "clase subida" : "clases subidas"}${r.failed ? `; ${r.failed} con error` : ""}.`, !r.failed);
  };
}
