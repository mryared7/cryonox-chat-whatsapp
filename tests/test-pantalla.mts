// Pruebas del resumen para las pantallas StickS3 (/api/stick) con un almacén Blobs local.
// Ejecutar: node --experimental-strip-types tests/test-pantalla.mts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

const blobs = new BlobsServer({ directory: mkdtempSync(join(tmpdir(), "blobs-cx-stick-")), token: "tok" });
const { port } = await blobs.start();
const blobsCtx = Buffer.from(
  JSON.stringify({ siteID: "local", token: "tok", edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}` }),
).toString("base64");
process.env.NETLIFY_BLOBS_CONTEXT = blobsCtx;
const env: Record<string, string> = { STICK_CLAVE: "clave-pantalla", NETLIFY_BLOBS_CONTEXT: blobsCtx };
(globalThis as any).Netlify = { env: { get: (k: string) => env[k] } };

const util = await import("../netlify/lib/util.mts");
const conv = await import("../netlify/lib/conversacion.mts");
const { resumenPantalla } = await import("../netlify/lib/pantalla.mts");
const stick = (await import("../netlify/functions/stick/stick.mts")).default;

const store = util.almacen();
const hoy = util.ahoraMX().fecha;
const hace = (min: number) => new Date(Date.now() - min * 60 * 1000).toISOString();

// ---------- Conversaciones ----------
// Se guardan como las guarda el webhook: la conversación completa (wa/<waId>) y su resumen
// en el índice del día (idx/<fecha>/<waId>).
type Msg = { rol: "cliente" | "ia" | "asesor"; min: number; tipo?: string; auto?: boolean; texto?: string };
const ayer = util.sumarDias(hoy, -1);
async function conversacion(waId: string, fecha: string, msgs: Msg[]) {
  const mensajes = msgs.map((m, i) => ({
    id: `wamid.${waId}.${i}`, rol: m.rol, texto: m.texto ?? (m.tipo === "reaction" ? "[Reaccionó con 👍]" : "hola"),
    ts: hace(m.min), tipo: m.tipo || "text", ...(m.auto ? { auto: true } : {}),
  }));
  const c = { ...conv.nueva(waId, hace(msgs[0].min)), mensajes };
  c.actualizado = hace(msgs[msgs.length - 1].min);
  await store.setJSON(conv.llaveConv(waId), c);
  await store.setJSON(`idx/${fecha}/${waId}`, conv.resumen(c));
}
// Hoy
await conversacion("5210000000001", hoy, [{ rol: "cliente", min: 10 }]); // esperando hace 10 min → sin responder
await conversacion("5210000000002", hoy, [{ rol: "cliente", min: 1 }]); // acaba de escribir: la IA está contestando
await conversacion("5210000000003", hoy, [{ rol: "cliente", min: 31 }, { rol: "ia", min: 30 }]);
await conversacion("5210000000004", hoy, [{ rol: "cliente", min: 900 }, { rol: "asesor", min: 5 }]);
// Le contestó la IA y el cliente solo reaccionó con 👍: no espera respuesta
await conversacion("5210000000005", hoy, [{ rol: "cliente", min: 40 }, { rol: "ia", min: 39 }, { rol: "cliente", min: 20, tipo: "reaction" }]);
// Escribió, nadie contestó, y luego reaccionó a algo: sigue esperando por su mensaje de texto
await conversacion("5210000000006", hoy, [{ rol: "cliente", min: 50 }, { rol: "cliente", min: 45, tipo: "reaction" }]);
// Ayer
await conversacion("5210000000009", ayer, [{ rol: "cliente", min: 600 }]); // escribió anoche y nadie le contestó → sin responder
await conversacion("5210000000008", ayer, [{ rol: "cliente", min: 701 }, { rol: "ia", min: 700 }]); // ayer quedó contestada
// La 004 ayer quedó esperando, pero hoy ya le contestó un asesor: vale lo de hoy, no cuenta
await store.setJSON(`idx/${ayer}/5210000000004`, { waId: "5210000000004", ultimoRol: "cliente", actualizado: hace(900) });
// Antier: ya no cuenta
await conversacion("5210000000007", util.sumarDias(hoy, -2), [{ rol: "cliente", min: 3000 }]);

// ---------- Solicitudes ----------
let f = 1000;
const sol = (fecha: string, datos: Partial<util.Solicitud>) => {
  const folio = `C-${fecha.slice(8, 10)}${fecha.slice(5, 7)}-${f++}`;
  return store.setJSON(`sol/${fecha}/${folio}`, {
    folio, creado: `${fecha}T15:00:00.000Z`, estado: "pendiente", resultado: "", tipo: "cotizacion", area: "ventas",
    nombre: "X", empresa: "", telefono: "", waId: "", interes: "", unidad: "", fecha: "", hora: "", resumen: "",
    origen: { tipo: "organico" }, ...datos,
  });
};
await sol(hoy, { origen: { tipo: "anuncio", titulo: "WhatsApp IA" } }); // hoy, pendiente, anuncio
await sol(hoy, { tipo: "pedido", estado: "atendida", fecha: hoy, hora: "10:00" }); // pedido de hoy
await sol(util.sumarDias(hoy, -3), { tipo: "pedido", estado: "atendida", resultado: "venta" }); // pedido de hace 3 días, compró
await sol(util.sumarDias(hoy, -10), { estado: "atendida", resultado: "cotizacion", origen: { tipo: "anuncio" } });
await sol(util.sumarDias(hoy, -20), { estado: "atendida", resultado: "venta" });
await sol(util.sumarDias(hoy, -29), { tipo: "humano" }); // pendiente
await sol(util.sumarDias(hoy, -45), { resultado: "venta" }); // fuera de los 30 días

let ok = 0;
const prueba = async (nombre: string, fn: () => Promise<void>) => { await fn(); ok++; console.log("✓", nombre); };

await prueba("cuenta conversaciones y prospectos como el panel", async () => {
  const r = await resumenPantalla();
  assert.equal(r.ia, true);
  assert.match(r.hora, /^\d{2}:\d{2}$/);
  assert.deepEqual(r.hoy, { chats: 6, prospectos: 2, pedidos: 1 });
  // Hoy: la 001 y la 006 (la reacción no cuenta como respuesta). La 002 la está contestando la IA
  // y la 005 solo reaccionó con 👍. Ayer: la 009, que escribió de noche.
  assert.equal(r.sinResponder, 3);
  assert.equal(r.pendientes, 2);
  assert.deepEqual(r.pendientesArea, { ventas: 2 });
  assert.deepEqual(r.d30, { prospectos: 6, anuncio: 2, cotizacion: 3, pedido: 2, venta: 2 });
  // Sin gasto registrado todavía
  assert.deepEqual(r.gastoIA, { hoy: 0, mes: 0, llamadasHoy: 0 });
});

await prueba("los cierres («gracias», «ok», emojis) no cuentan como sin responder; las preguntas sí", async () => {
  const { esCierre, conversacionesSinResponder } = await import("../netlify/lib/pantalla.mts");
  for (const t of ["Muchas gracias 🙏", "ok perfecto", "Gracias, que le vaya bien!", "👍👍", "Excelente, quedo atento", "Va, de acuerdo"])
    assert.equal(esCierre({ tipo: "text", texto: t }), true, t);
  for (const t of ["Gracias, ¿tienen crédito?", "Sí", "hola", "Gracias, mañana paso a las 10", "ok mándame la cotización"])
    assert.equal(esCierre({ tipo: "text", texto: t }), false, t);
  assert.equal(esCierre({ tipo: "image", texto: "[Imagen]" }), false);
  await conversacion("5210000000010", hoy, [{ rol: "cliente", min: 30 }, { rol: "asesor", min: 20 }, { rol: "cliente", min: 10, texto: "Muchas gracias 🙏" }]);
  await conversacion("5210000000011", hoy, [{ rol: "cliente", min: 30 }, { rol: "asesor", min: 20 }, { rol: "cliente", min: 10, texto: "Gracias, ¿tienen crédito?" }]);
  await conversacion("5210000000012", hoy, [{ rol: "cliente", min: 30 }, { rol: "ia", min: 29 }, { rol: "cliente", min: 10, texto: "ok perfecto" }]);
  await conversacion("5210000000013", hoy, [{ rol: "cliente", min: 40 }, { rol: "ia", min: 39 }, { rol: "cliente", min: 10, texto: "Sí" }]);
  assert.equal((await resumenPantalla()).sinResponder, 5);
  const lista = await conversacionesSinResponder();
  assert.deepEqual(lista.map((c) => c.waId).sort(), ["5210000000001", "5210000000006", "5210000000009", "5210000000011", "5210000000013"]);
  assert.ok(lista[0].esperaDesde <= lista[lista.length - 1].esperaDesde, "las que llevan más tiempo esperando van primero");
});

await prueba("cuenta los pendientes (incluye 'hablar con un asesor')", async () => {
  await sol(hoy, { tipo: "pedido", fecha: util.primerDiaCita(), hora: "10:00" });
  await sol(hoy, { tipo: "humano", area: "ventas" });
  const r = await resumenPantalla();
  assert.equal(r.pendientes, 4);
  assert.deepEqual(r.pendientesArea, { ventas: 4 });
});

await prueba("incluye lo que va costando la IA", async () => {
  const { sumarGasto } = await import("../netlify/lib/gasto.mts");
  await sumarGasto({ model: "claude-opus-5-5", input_tokens: 100000, output_tokens: 10000 }); // $0.40 + $0.20
  const r = await resumenPantalla();
  assert.deepEqual(r.gastoIA, { hoy: 0.6, mes: 0.6, llamadasHoy: 1 });
});

await prueba("refleja la IA apagada desde el panel", async () => {
  await store.setJSON("config/ia", { activa: false, cambiado: new Date().toISOString() });
  assert.equal((await resumenPantalla()).ia, false);
  await store.setJSON("config/ia", { activa: true, cambiado: new Date().toISOString() });
});

await prueba("pide la clave y no expone datos de clientes", async () => {
  const llamar = async (qs: string) => {
    const r = await stick(new Request(`https://x.netlify.app/api/stick${qs}`));
    return { status: r.status, body: (await r.json()) as any };
  };
  assert.equal((await llamar("")).status, 401);
  assert.equal((await llamar("?clave=otra")).status, 401);
  const r = await llamar("?clave=clave-pantalla");
  assert.equal(r.status, 200);
  assert.equal(r.body.d30.prospectos, 8);
  const texto = JSON.stringify(r.body);
  assert.ok(!/C-\d{4}-\d{4}|521\d{10}|WhatsApp IA/.test(texto), "sin folios, teléfonos ni anuncios");
});

await prueba("sin STICK_CLAVE configurada responde 503", async () => {
  delete env.STICK_CLAVE;
  const r = await stick(new Request("https://x.netlify.app/api/stick?clave=algo"));
  assert.equal(r.status, 503);
  env.STICK_CLAVE = "clave-pantalla";
});

await blobs.stop();
console.log(`\n${ok} pruebas OK`);
