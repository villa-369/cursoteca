// Utilidades de la prueba E2E: video de prueba, servidor local y copia de la extensión para tests.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..", "..");
export const EXT_SRC = path.join(ROOT, "extension");
export const WORK = path.join(HERE, ".work");
export const SHOTS = path.join(HERE, "screenshots");
export const VIDEO_SECONDS = 60;

// Video de 60 s con un patrón de colores, un reloj y un tono (VP8 + Opus: Chromium lo reproduce sin códecs propietarios).
export function ensureTestVideo() {
  const out = path.join(WORK, "media", "clase.webm");
  if (fs.existsSync(out)) return out;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync("ffmpeg", [
    "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=15",
    "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000",
    "-t", String(VIDEO_SECONDS), "-c:v", "libvpx", "-b:v", "400k", "-g", "15", "-c:a", "libopus", "-b:a", "48k", out,
  ]);
  return out;
}

const TYPES = { ".html": "text/html; charset=utf-8", ".webm": "video/webm", ".js": "text/javascript" };

// Servidor estático con soporte de Range (necesario para poder saltar en el video).
// Nube simulada en /cloud/api/* (misma API que cloud/src/index.js); guarda cada petición en cloudCalls.
export const CLOUD_KEY = "clave-e2e";
// cloudCalls.asks[id]: preguntas hechas «en el celular» que la nube devuelve al subir esa clase.
function fakeCloud(req, res, url, cloudCalls) {
  const chunks = [];
  req.on("data", (d) => chunks.push(d));
  req.on("end", () => {
    const reply = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== `Bearer ${CLOUD_KEY}`) return reply(401, { ok: false, error: "Clave incorrecta." });
    const pathName = url.slice("/cloud".length);
    const bytes = Buffer.concat(chunks);
    if (pathName.endsWith("/audio")) {
      cloudCalls.push({ method: req.method, path: pathName, size: bytes.length, wav: bytes.subarray(0, 4).toString() === "RIFF" });
      return reply(200, { ok: true, size: bytes.length });
    }
    const raw = bytes.toString("utf8");
    cloudCalls.push({ method: req.method, path: pathName, body: raw ? JSON.parse(raw) : null });
    if (pathName === "/api/ping") return reply(200, { ok: true, lessons: 0 });
    const id = pathName.split("/")[3];
    if (req.method === "PUT") {
      const done = JSON.parse(raw).asksDone || 0;
      cloudCalls.asks[id] = (cloudCalls.asks[id] || []).filter((x) => x.n > done);
      return reply(200, { ok: true, asks: cloudCalls.asks[id] });
    }
    return reply(200, { ok: true });
  });
}

export function startServer() {
  const roots = { "/media/": path.join(WORK, "media"), "/": path.join(HERE, "site") };
  const cloudCalls = Object.assign([], { asks: {} });
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (url.startsWith("/cloud/")) return fakeCloud(req, res, url, cloudCalls);
    const prefix = url.startsWith("/media/") ? "/media/" : "/";
    const file = path.join(roots[prefix], url.slice(prefix.length));
    if (!file.startsWith(roots[prefix]) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end("no encontrado");
    }
    const size = fs.statSync(file).size;
    const type = TYPES[path.extname(file)] || "application/octet-stream";
    const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      res.writeHead(206, { "Content-Type": type, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes", "Content-Length": end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, cloudCalls, origin: `http://127.0.0.1:${server.address().port}` })));
}

// Copia de la extensión con los simuladores de tabCapture y de las APIs de IA.
export function buildTestExtension() {
  const dest = path.join(WORK, "ext");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(EXT_SRC, dest, { recursive: true });
  for (const f of fs.readdirSync(path.join(HERE, "shims"))) fs.copyFileSync(path.join(HERE, "shims", f), path.join(dest, f));

  const manifestPath = path.join(dest, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.name += " (TEST)";
  // Sin el clic en el icono no hay activeTab: en la copia de test se da acceso a la página local.
  manifest.host_permissions.push("http://127.0.0.1/*", "<all_urls>");
  manifest.content_scripts[0].matches.push("http://127.0.0.1/*");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const patch = (file, from, to) => {
    const p = path.join(dest, file);
    const src = fs.readFileSync(p, "utf8");
    if (!src.includes(from)) throw new Error(`No se pudo preparar ${file} para los tests`);
    fs.writeFileSync(p, src.replace(from, to));
  };
  patch("sw.js", 'import { DEFAULT_SETTINGS', 'import "./test-shim-sw.js";\nimport { DEFAULT_SETTINGS');
  patch("offscreen.html", '<script type="module"', '<script src="test-mock-fetch.js"></script><script src="test-shim-offscreen.js"></script><script type="module"');
  patch("panel.html", '<script type="module"', '<script src="test-mock-fetch.js"></script><script src="test-shim-panel.js"></script><script type="module"');
  return dest;
}

export async function waitFor(fn, { timeout = 15000, interval = 250, what = "condición" } = {}) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`Tiempo agotado esperando: ${what}${last instanceof Error ? ` (${last.message})` : ""}`);
}
