// Tests de la sincronización con la nube (extension/cloud.js) con fetch simulado.
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cloudEnabled, validCloudUrl, pingCloud, pushLesson, removeLesson, framesSignature, CLOUD_FRAMES, newAsks, asksToMessages } from "../../extension/cloud.js";
import { hashKey } from "../../extension/core.js";

const s = { cloudUrl: "https://cursoteca.ejemplo.com/", cloudToken: " clave " };
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const capture = (status = 200, body = { ok: true }) => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); };
  return calls;
};

describe("nube", () => {
  test("solo se activa con dirección y clave; solo https (o el propio equipo)", () => {
    assert.equal(cloudEnabled(s), true);
    assert.equal(cloudEnabled({ cloudUrl: "https://x.com", cloudToken: "  " }), false);
    assert.equal(cloudEnabled({}), false);
    assert.equal(validCloudUrl("https://cursoteca.ejemplo.com"), true);
    assert.equal(validCloudUrl("http://cursoteca.ejemplo.com"), false);
    assert.equal(validCloudUrl("http://127.0.0.1:8787"), true);
    assert.equal(validCloudUrl("no es url"), false);
  });

  test("sube la clase con sus tareas y como máximo 12 capturas repartidas", async () => {
    const calls = capture();
    const frames = Array.from({ length: 30 }, (_, i) => ({ t: i * 10, dataUrl: `data:image/jpeg;base64,${i}`, extra: 1 }));
    await pushLesson(s, { key: "https://x.com/a", title: "A" }, { frames, done: { 1: true } });
    const [c] = calls;
    assert.equal(c.url, `https://cursoteca.ejemplo.com/api/lessons/${hashKey("https://x.com/a")}`);
    assert.equal(c.init.method, "PUT");
    assert.equal(c.init.headers.Authorization, "Bearer clave");
    const body = JSON.parse(c.init.body);
    assert.deepEqual(body.lesson.done, { 1: true });
    assert.equal(body.frames.length, CLOUD_FRAMES);
    assert.deepEqual(Object.keys(body.frames[0]), ["t", "dataUrl"]);
    assert.equal(body.frames[0].t, 0);
    assert.ok(body.frames.at(-1).t >= 250, "repartidas hasta el final de la clase");
    assert.ok(body.frames.every((f, i) => i === 0 || f.t > body.frames[i - 1].t));
    // Sin capturas nuevas no se manda el campo, y la nube conserva las que tenía.
    await pushLesson(s, { key: "https://x.com/a" });
    assert.equal("frames" in JSON.parse(calls[1].init.body), false);
  });

  test("errores claros: clave mala, error de la nube y sin conexión", async () => {
    capture(401, { ok: false });
    await assert.rejects(pingCloud(s), /clave de la nube no es correcta/);
    capture(413, { ok: false, error: "La clase es demasiado grande." });
    await assert.rejects(pushLesson(s, { key: "k" }), /demasiado grande/);
    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    await assert.rejects(removeLesson(s, "k"), /No se pudo conectar con tu nube/);
  });

  test("borrar usa DELETE con el mismo id; la firma de capturas cambia si hay capturas nuevas", async () => {
    const calls = capture();
    await removeLesson(s, "https://x.com/a");
    assert.equal(calls[0].init.method, "DELETE");
    assert.match(calls[0].url, new RegExp(`/api/lessons/${hashKey("https://x.com/a")}$`));
    assert.equal(framesSignature([]), "0");
    assert.notEqual(framesSignature([{ t: 1 }]), framesSignature([{ t: 1 }, { t: 90 }]));
  });

  test("preguntas del celular: manda asksDone y solo suma las nuevas, como pares pregunta/respuesta", async () => {
    const calls = capture();
    await pushLesson(s, { key: "k" }, { asksDone: 7 });
    assert.equal(JSON.parse(calls[0].init.body).asksDone, 7);
    await pushLesson(s, { key: "k" });
    assert.equal("asksDone" in JSON.parse(calls[1].init.body), false);
    const asks = [{ n: 7, q: "vieja", a: "x" }, { n: 9, q: "¿Y esto?", a: "En [01:05]." }];
    assert.deepEqual(newAsks(asks, 7).map((x) => x.n), [9]);
    assert.deepEqual(newAsks(undefined, 0), []);
    assert.deepEqual(asksToMessages(newAsks(asks, 7)), [{ role: "user", text: "¿Y esto?" }, { role: "assistant", text: "En [01:05]." }]);
  });
});
