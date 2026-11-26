// Pruebas del gasto de la API de Claude (netlify/lib/gasto.mts) con un almacén Blobs local.
// Ejecutar: node --experimental-strip-types tests/test-gasto.mts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

const blobs = new BlobsServer({ directory: mkdtempSync(join(tmpdir(), "blobs-hy-gasto-")), token: "tok" });
const { port } = await blobs.start();
const blobsCtx = Buffer.from(
  JSON.stringify({ siteID: "local", token: "tok", edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}` }),
).toString("base64");
process.env.NETLIFY_BLOBS_CONTEXT = blobsCtx;
const env: Record<string, string> = { NETLIFY_BLOBS_CONTEXT: blobsCtx };
(globalThis as any).Netlify = { env: { get: (k: string) => env[k] } };

const util = await import("../netlify/lib/util.mts");
const { costoUSD, sumarGasto, gastoIA, llaveGasto } = await import("../netlify/lib/gasto.mts");
const store = util.almacen();

let ok = 0;
const prueba = async (nombre: string, fn: () => Promise<void> | void) => { await fn(); ok++; console.log("✓", nombre); };
const cerca = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

await prueba("costo de una respuesta con Opus 5.5 (entrada, salida y caché)", () => {
  // 1,000 entrada × $4 + 300 salida × $20 + 5,000 escritura de caché × $5 + 20,000 lectura × $0.20, por millón
  const uso = { model: "claude-opus-5-5", input_tokens: 1000, output_tokens: 300, cache_creation_input_tokens: 5000, cache_read_input_tokens: 20000 };
  cerca(costoUSD(uso), (1000 * 4 + 300 * 20 + 5000 * 5 + 20000 * 0.2) / 1e6);
});

await prueba("Sonnet y Haiku usan su propio precio; un modelo desconocido se cobra como Opus", () => {
  const base = { input_tokens: 1_000_000, output_tokens: 0 };
  cerca(costoUSD({ ...base, model: "claude-sonnet-5-5" }), 2);
  cerca(costoUSD({ ...base, model: "claude-haiku-5-5" }), 0.1);
  cerca(costoUSD({ ...base, model: "claude-opus-5-5-20260922" }), 4);
  cerca(costoUSD({ ...base, model: "modelo-nuevo" }), 4);
  cerca(costoUSD({}), 0);
});

await prueba("la caché de 1 hora se cobra a su precio", () => {
  const uso = { model: "claude-opus-5-5", cache_creation_input_tokens: 3000, cache_creation: { ephemeral_1h_input_tokens: 1000 } };
  cerca(costoUSD(uso), (2000 * 5 + 1000 * 8) / 1e6);
});

const hoy = util.ahoraMX().fecha;
const uso = { model: "claude-opus-5-5", input_tokens: 2000, output_tokens: 500, cache_read_input_tokens: 10000 };
const unaRespuesta = costoUSD(uso);

await prueba("10 respuestas seguidas suman todo", async () => {
  for (let i = 0; i < 10; i++) await sumarGasto(uso);
  const g = (await store.get(llaveGasto(hoy), { type: "json" })) as any;
  assert.equal(g.llamadas, 10);
  assert.equal(g.entrada, 20000);
  assert.equal(g.salida, 5000);
  assert.equal(g.cacheLectura, 100000);
  cerca(g.usd, unaRespuesta * 10);
});

// Choque de versiones: otra respuesta guarda entre la lectura y la escritura.
// (El servidor local no hace atómicas las escrituras *simultáneas*; Netlify sí. Aquí se fuerza el choque
// de forma ordenada: la primera escritura condicional falla y debe releer y volver a intentar.)
await prueba("si otra respuesta guardó antes, relee y no pisa su suma", async () => {
  const otraFecha = "2000-01-02";
  await store.setJSON(llaveGasto(otraFecha), { usd: 1, llamadas: 1, entrada: 0, salida: 0, cacheEscritura: 0, cacheLectura: 0 });
  const real = (store as any).constructor.prototype.setJSON;
  let primera = true;
  (store as any).constructor.prototype.setJSON = async function (this: any, k: string, v: unknown, o: any) {
    if (primera && k === llaveGasto(otraFecha)) {
      primera = false;
      // Otra respuesta se adelanta y guarda su llamada
      await real.call(this, k, { usd: 2, llamadas: 2, entrada: 0, salida: 0, cacheEscritura: 0, cacheLectura: 0 });
    }
    return real.call(this, k, v, o);
  };
  try {
    await sumarGasto({ model: "claude-opus-5-5", output_tokens: 50000 }, new Date("2000-01-02T18:00:00Z")); // $1
  } finally {
    (store as any).constructor.prototype.setJSON = real;
  }
  const g = (await store.get(llaveGasto(otraFecha), { type: "json" })) as any;
  assert.equal(g.llamadas, 3, "la suma de la otra respuesta no se perdió");
  cerca(g.usd, 3);
});

await prueba("gasto de hoy y del mes (sin el mes pasado)", async () => {
  const mes = hoy.slice(0, 7);
  const otroDia = `${mes}-01` === hoy ? null : `${mes}-01`;
  if (otroDia) await store.setJSON(llaveGasto(otroDia), { usd: 3.5, llamadas: 70, entrada: 0, salida: 0, cacheEscritura: 0, cacheLectura: 0 });
  await store.setJSON(llaveGasto(util.sumarDias(`${mes}-01`, -1)), { usd: 99, llamadas: 9, entrada: 0, salida: 0, cacheEscritura: 0, cacheLectura: 0 });
  const g = await gastoIA();
  const hoyUSD = Math.round(unaRespuesta * 10 * 100) / 100;
  assert.equal(g.hoy, hoyUSD);
  assert.equal(g.llamadasHoy, 10);
  assert.equal(g.mes, Math.round((unaRespuesta * 10 + (otroDia ? 3.5 : 0)) * 100) / 100);
});

await prueba("si el almacén falla, no truena (la respuesta al cliente sigue)", async () => {
  const real = process.env.NETLIFY_BLOBS_CONTEXT;
  process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ siteID: "x", token: "x", edgeURL: "http://localhost:1" })).toString("base64");
  env.NETLIFY_BLOBS_CONTEXT = process.env.NETLIFY_BLOBS_CONTEXT;
  await sumarGasto(uso); // no debe lanzar
  process.env.NETLIFY_BLOBS_CONTEXT = real; env.NETLIFY_BLOBS_CONTEXT = real!;
});

await blobs.stop();
console.log(`\n${ok} pruebas OK`);
