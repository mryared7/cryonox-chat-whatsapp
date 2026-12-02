// Pruebas de los avisos de correo (API de correo de Hostinger y Claude simulados, Blobs local).
// Ejecutar: node --experimental-strip-types tests/test-correo.mts
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

const blobs = new BlobsServer({ directory: mkdtempSync(join(tmpdir(), "blobs-correo-")), token: "tok" });
const { port } = await blobs.start();
const blobsCtx = Buffer.from(
  JSON.stringify({ siteID: "local", token: "tok", edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}` }),
).toString("base64");
process.env.NETLIFY_BLOBS_CONTEXT = blobsCtx;

const env: Record<string, string> = {
  ANTHROPIC_API_KEY: "sk-test",
  PANEL_PASSWORD: "clave-larga-de-prueba",
  CORREO_API_TOKEN: "mail-token",
  CLAUDE_REINTENTO_MS: "10",
  NETLIFY_BLOBS_CONTEXT: blobsCtx,
};
(globalThis as any).Netlify = { env: { get: (k: string) => env[k] } };

const SITIO = "https://cryonox-chat.netlify.app";
const API = "https://api.mail.hostinger.com/api/v1";

// ---------- Buzón y Claude simulados ----------
type Msg = { uid: number; unseen: boolean; from: { name: string; address: string }; subject: string; inReplyTo: string | null; date: string; texto: string; attachments?: unknown[] };
let bandeja: Msg[] = [];
let parches: { uid: number; body: any }[] = [];
let claudeReqs: any[] = [];
let autorizaciones: string[] = [];
let enviados: any[] = [];
let fallaEnvio = "";
const realFetch = globalThis.fetch;

(globalThis as any).fetch = async (input: any, init: any = {}) => {
  const url = String(input);
  const metodo = init.method || "GET";
  if (url.startsWith(API)) {
    autorizaciones.push(String(init.headers?.authorization || ""));
    const ruta = url.slice(API.length);
    if (ruta === "/me") {
      return Response.json({
        data: { orderResourceId: "OR1", mailboxes: [{ resourceId: "AC1", address: "ventas@cryonox.mx" }, { resourceId: "AC2", address: "yared@cryonox.mx" }] },
      });
    }
    let m = ruta.match(/^\/mailboxes\/AC1\/folders\/INBOX\/messages\?(.*)$/);
    if (m && metodo === "GET") {
      const q = new URLSearchParams(m[1]);
      assert.equal(q.get("sort"), "-uid");
      const data = [...bandeja]
        .sort((a, b) => b.uid - a.uid)
        .slice(0, Number(q.get("perPage")))
        .map(({ texto, ...x }) => ({ path: "INBOX", flags: x.unseen ? [] : ["\\Seen"], size: 100, to: [], cc: [], bcc: [], messageId: `<${x.uid}@x>`, attachments: [], ...x }));
      return Response.json({ data, pagination: { page: 1, perPage: 30, total: data.length, totalPages: 1 } });
    }
    m = ruta.match(/^\/mailboxes\/AC1\/folders\/INBOX\/messages\/(\d+)\/text$/);
    if (m) {
      const x = bandeja.find((b) => b.uid === Number(m![1]));
      return x ? Response.json({ data: { text: x.texto, html: "" } }) : Response.json({ error: "No", code: "ERR_MESSAGE_NOT_FOUND" }, { status: 404 });
    }
    if (ruta === "/mailboxes/AC1/send" && metodo === "POST") {
      const body = JSON.parse(init.body);
      if (fallaEnvio) return Response.json({ error: "Falla", code: fallaEnvio }, { status: 500 });
      if (body.inReplyTo && !bandeja.some((b) => b.uid === body.inReplyTo.uid)) {
        return Response.json({ error: "Message not found", code: "ERR_NOT_FOUND" }, { status: 404 });
      }
      enviados.push(body);
      return new Response(null, { status: 204 });
    }
    m = ruta.match(/^\/mailboxes\/AC1\/folders\/INBOX\/messages\/(\d+)$/);
    if (m && metodo === "PATCH") {
      parches.push({ uid: Number(m[1]), body: JSON.parse(init.body) });
      return Response.json({ data: {} });
    }
    return Response.json({ error: "Ruta no simulada", code: "ERR" }, { status: 404 });
  }
  if (url.startsWith("https://api.anthropic.com/")) {
    const body = JSON.parse(init.body);
    claudeReqs.push(body);
    const t = String(body.messages.at(-1).content);
    if (t.includes("calcula largo")) {
      const corta = body.max_tokens < 8000;
      return Response.json({
        content: [{ type: "text", text: corta ? "Unos 90 a 140 L al mes.\n- En garrafas serían" : "Unos 90 a 140 L al mes.\n- En garrafas serían 7 al mes: $4,942 + IVA." }],
        stop_reason: corta ? "max_tokens" : "end_turn",
        usage: { input_tokens: 400, output_tokens: corta ? body.max_tokens : 900 },
      });
    }
    const salida = t.includes("Confirmo de recibido")
      ? '{"resumen":"Confirma que recibió el correo y lo canalizó a su corporativo.","tipo":"acuse"}'
      : t.includes("boletín semanal")
        ? '{"resumen":"Boletín de ofertas.","tipo":"automatico"}'
        : t.includes("cuánto cuestan")
      ? '{"resumen":"Pide precio de 4 tambores al mes para 6 tractos; quiere factura.","tipo":"precio"}'
      : t.includes("no nos interesa")
        ? '{"resumen":"No le interesa por ahora.","tipo":"no_interes"}'
        : '{"resumen":"Pide información.","tipo":"interes"}';
    return Response.json({ content: [{ type: "text", text: salida }], stop_reason: "end_turn", usage: { input_tokens: 400, output_tokens: 30 } });
  }
  return realFetch(input, init);
};

const correo = await import("../netlify/lib/correo.mts");
const panel = (await import("../netlify/functions/panel/panel.mts")).default;

let pushes: { title: string; body: string; url: string; tag: string }[] = [];
const push = async (c: any) => {
  pushes.push(c);
  return { enviados: 1, fallidos: 0, dispositivos: 1 };
};

let ok = 0;
async function prueba(nombre: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    ok++;
    console.log(`✓ ${nombre}`);
  } catch (err) {
    console.error(`✗ ${nombre}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function apiPanel(qs: string, body?: unknown) {
  const req = new Request(`${SITIO}/api/panel${qs}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${env.PANEL_PASSWORD}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const r = await panel(req, { site: { url: SITIO } } as any);
  return { status: r.status, json: (await r.json()) as any };
}

const hace = (min: number) => new Date(Date.now() - min * 60000).toISOString();

// ---------- Pruebas ----------

await prueba("limpiar el cuerpo: quita el correo citado (Gmail, Outlook) y usa el HTML si no hay texto", () => {
  const gmail = "Buenas tardes, ¿cuánto cuestan?\n\nSaludos\nPedro\n\nEl jue, 26 nov 2026 a las 10:00, Cryonox <ventas@cryonox.mx> escribió:\n> Hola Pedro\n> le saluda Cryonox";
  assert.equal(correo.limpiarCuerpo(gmail), "Buenas tardes, ¿cuánto cuestan?\n\nSaludos\nPedro");
  const outlook = "Me interesa, llámenme.\r\n\r\nDe: Cryonox <ventas@cryonox.mx>\r\nEnviado: jueves, 26 de noviembre de 2026 10:00\r\nPara: Pedro";
  assert.equal(correo.limpiarCuerpo(outlook), "Me interesa, llámenme.");
  assert.equal(correo.limpiarCuerpo("", "<p>Hola&nbsp;equipo</p><p>Quiero <b>2 totes</b></p>"), "Hola equipo\nQuiero 2 totes");
  assert.equal(correo.limpiarCuerpo("Ok\n-----Mensaje original-----\nDe: x"), "Ok");
});

await prueba("detecta correos automáticos por remitente o asunto", () => {
  assert.equal(correo.esAutomatico("mailer-daemon@googlemail.com", "Delivery Status Notification (Failure)"), true);
  assert.equal(correo.esAutomatico("pedro@fletes.mx", "Respuesta automática: Presentación Cryonox"), true);
  assert.equal(correo.esAutomatico("no-reply@banco.mx", "Su estado de cuenta"), true);
  assert.equal(correo.esAutomatico("pedro@fletes.mx", "Re: Urea para su flotilla"), false);
});

await prueba("primera revisión: toma el último correo como punto de partida y no avisa de los viejos", async () => {
  bandeja = [
    { uid: 10, unseen: false, from: { name: "Viejo", address: "viejo@x.mx" }, subject: "Hola", inReplyTo: null, date: hace(600), texto: "viejo" },
    { uid: 11, unseen: true, from: { name: "Viejo 2", address: "viejo2@x.mx" }, subject: "Hola", inReplyTo: null, date: hace(500), texto: "viejo" },
  ];
  const r = await correo.revisarCorreo(SITIO, { push });
  assert.deepEqual(r, { nuevos: 0, primeraVez: true });
  assert.equal(pushes.length, 0);
  const e = await correo.leerEstadoCorreo();
  assert.deepEqual([e?.ultimoUid, e?.buzonId, e?.buzon], [11, "AC1", "ventas@cryonox.mx"]);
  assert.ok(autorizaciones.every((a) => a === "Bearer mail-token"));
});

await prueba("correos nuevos: avisa de las respuestas de prospectos con resumen; no de automáticos ni internos", async () => {
  bandeja.push(
    {
      uid: 12,
      unseen: true,
      from: { name: "Pedro Ruiz", address: "Pedro@FletesRuiz.mx" },
      subject: "RE: Urea automotriz para su flotilla",
      inReplyTo: "<presentacion@cryonox.mx>",
      date: hace(5),
      texto: "Buen día, ¿cuánto cuestan 4 tambores al mes? Tenemos 6 tractos. Requiero factura.\n\nEl jue, 26 nov 2026 a las 10:00, Cryonox <ventas@cryonox.mx> escribió:\n> Le saluda Cryonox",
      attachments: [{}],
    },
    { uid: 13, unseen: true, from: { name: "Ana", address: "ana@transportes.mx" }, subject: "Respuesta automática: Urea automotriz", inReplyTo: "<x>", date: hace(4), texto: "Estoy de vacaciones" },
    { uid: 14, unseen: false, from: { name: "Ricardo", address: "ricardo@cryonox.mx" }, subject: "Lista de prospectos", inReplyTo: null, date: hace(3), texto: "Te paso la lista" },
    { uid: 15, unseen: false, from: { name: "", address: "compras@agro.mx" }, subject: "Urea", inReplyTo: null, date: hace(2), texto: "Gracias, por ahora no nos interesa." },
  );
  claudeReqs = [];
  const r = await correo.revisarCorreo(SITIO, { push });
  assert.deepEqual(r, { nuevos: 4 });
  assert.equal(claudeReqs.length, 2, "solo se resumen los correos de personas de fuera");
  assert.match(claudeReqs[0].messages[0].content, /¿cuánto cuestan 4 tambores/);
  assert.doesNotMatch(claudeReqs[0].messages[0].content, /Le saluda Cryonox/, "sin el correo citado");
  assert.deepEqual(
    pushes.map((p) => [p.title, p.tag]),
    [
      ["Contestó por correo: Pedro Ruiz", "correo-12"],
      ["Correo nuevo: compras@agro.mx", "correo-15"],
    ],
  );
  assert.equal(pushes[0].body, "Pide precio de 4 tambores al mes para 6 tractos; quiere factura. · Asunto: RE: Urea automotriz para su flotilla");
  assert.equal(pushes[0].url, `${SITIO}/panel#correo=12`);
  assert.deepEqual(parches, [{ uid: 12, body: { removeFlags: ["\\Seen"] } }, { uid: 13, body: { removeFlags: ["\\Seen"] } }], "los no leídos se quedan como no leídos");

  const lista = await correo.listarCorreos();
  assert.deepEqual(lista.map((c) => c.uid), [15, 14, 13, 12]);
  const c12 = lista.find((c) => c.uid === 12)!;
  assert.deepEqual(
    [c12.de, c12.respuesta, c12.tipo, c12.estado, c12.adjuntos, c12.extracto],
    [{ nombre: "Pedro Ruiz", correo: "pedro@fletesruiz.mx" }, true, "precio", "pendiente", 1, "Buen día, ¿cuánto cuestan 4 tambores al mes? Tenemos 6 tractos. Requiero factura."],
  );
  const c13 = lista.find((c) => c.uid === 13)!;
  assert.deepEqual([c13.automatico, c13.estado, c13.tipo, c13.push], [true, "atendido", "automatico", undefined]);
  const c14 = lista.find((c) => c.uid === 14)!;
  assert.deepEqual([c14.interno, c14.estado, c14.push], [true, "atendido", undefined]);
  assert.equal(lista.find((c) => c.uid === 15)!.tipo, "no_interes");
  assert.equal((await correo.leerEstadoCorreo())?.ultimoUid, 15);
});

// Nota: el servidor local de Blobs no hace atómicas las escrituras condicionales, así que aquí no se prueba
// que dos revisiones simultáneas avisen una sola vez (en Netlify sí lo garantiza la ETag).
await prueba("sin correos nuevos no avisa otra vez; el siguiente correo avisa una sola vez", async () => {
  pushes = [];
  assert.deepEqual(await correo.revisarCorreo(SITIO, { push }), { nuevos: 0 });
  assert.equal(pushes.length, 0);
  bandeja.push({ uid: 16, unseen: false, from: { name: "Luis", address: "luis@taller.mx" }, subject: "Información", inReplyTo: null, date: hace(1), texto: "Quiero información" });
  assert.deepEqual(await correo.revisarCorreo(SITIO, { push }), { nuevos: 1 });
  assert.deepEqual(await correo.revisarCorreo(SITIO, { push }), { nuevos: 0 });
  assert.equal(pushes.length, 1);
});

await prueba("si el token no ve el buzón, guarda el error y no mueve el punto de partida", async () => {
  env.CORREO_BUZON = "compras@cryonox.mx";
  await assert.rejects(correo.revisarCorreo(SITIO, { push }), /no tiene acceso a compras@cryonox\.mx/);
  delete env.CORREO_BUZON;
  const e = await correo.leerEstadoCorreo();
  assert.match(e?.error || "", /buzones del token: ventas@cryonox\.mx, yared@cryonox\.mx/);
  assert.equal(e?.ultimoUid, 16);
  await correo.revisarCorreo(SITIO, { push });
  assert.equal((await correo.leerEstadoCorreo())?.error, undefined, "la siguiente revisión correcta borra el error");
});

await prueba("panel: lista de correos, marcar atendido y revisar ahora", async () => {
  const v = await apiPanel("?vista=correos");
  assert.equal(v.status, 200);
  assert.deepEqual([v.json.configurado, v.json.buzon, v.json.correos.length], [true, "ventas@cryonox.mx", 5]);
  const m = await apiPanel("", { accion: "correo-estado", uid: 12, estado: "atendido" });
  assert.equal(m.status, 200);
  assert.deepEqual([m.json.correo.estado, m.json.correo.atendidoPor], ["atendido", "Equipo"]);
  const p = await apiPanel("", { accion: "correo-estado", uid: 12, estado: "pendiente" });
  assert.deepEqual([p.json.correo.estado, p.json.correo.atendidoPor], ["pendiente", undefined]);
  assert.equal((await apiPanel("", { accion: "correo-estado", uid: 999, estado: "atendido" })).status, 404);
  assert.equal((await apiPanel("", { accion: "correo-estado", uid: 12, estado: "borrar" })).status, 400);
  delete env.CORREO_API_TOKEN;
  assert.equal((await apiPanel("", { accion: "correo-revisar" })).status, 400);
  assert.equal((await apiPanel("?vista=correos")).json.configurado, false);
  env.CORREO_API_TOKEN = "mail-token";
});

await prueba("acuse de recibo de una empresa: sí avisa; un boletín no, pero se puede pasar a pendientes", async () => {
  pushes = [];
  bandeja.push(
    {
      uid: 17,
      unseen: true,
      from: { name: "", address: "agentecc58@paquetexpress.com.mx" },
      subject: "RE: Urea automotriz para su flotilla",
      inReplyTo: "<presentacion@cryonox.mx>",
      date: hace(1),
      texto: "Confirmo de recibido el correo electrónico con su solicitud, la cual se ha canalizado al área correspondiente de nuestro corporativo.",
    },
    { uid: 18, unseen: true, from: { name: "Refaccionaria", address: "ofertas@refacciones.mx" }, subject: "Ofertas de diciembre", inReplyTo: null, date: hace(1), texto: "Nuestro boletín semanal" },
  );
  assert.deepEqual(await correo.revisarCorreo(SITIO, { push }), { nuevos: 2 });
  assert.match(claudeReqs.at(-2).system[0].text, /"acuse" \(la empresa confirma que recibió el correo/);
  assert.deepEqual(pushes.map((p) => [p.title, p.tag]), [["Acuse de recibo: agentecc58@paquetexpress.com.mx", "correo-17"]]);
  const lista = await correo.listarCorreos();
  const c17 = lista.find((c) => c.uid === 17)!;
  assert.deepEqual([c17.tipo, c17.automatico, c17.estado], ["acuse", false, "pendiente"]);
  const c18 = lista.find((c) => c.uid === 18)!;
  assert.deepEqual([c18.tipo, c18.automatico, c18.estado, c18.push], ["automatico", true, "atendido", undefined]);

  const r = await apiPanel("", { accion: "correo-no-auto", uid: 18 });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.correo.automatico, r.json.correo.tipo, r.json.correo.estado], [false, "otro", "pendiente"]);
  assert.equal((await apiPanel("", { accion: "correo-no-auto", uid: 999 })).status, 404);
});

await prueba("importante, archivar y seguimiento: avisa en la fecha, una sola vez, y lo regresa a pendientes", async () => {
  pushes = [];
  let r = await apiPanel("", { accion: "correo-importante", uid: 12, importante: true });
  assert.equal(r.json.correo.importante, true);
  r = await apiPanel("", { accion: "correo-importante", uid: 12, importante: false });
  assert.equal(r.json.correo.importante, undefined);

  r = await apiPanel("", { accion: "correo-archivar", uid: 15, archivar: true });
  assert.ok(r.json.correo.archivado);
  assert.equal(r.json.correo.archivadoPor, "Equipo");
  r = await apiPanel("", { accion: "correo-archivar", uid: 15, archivar: false });
  assert.equal(r.json.correo.archivado, undefined);
  assert.equal((await apiPanel("", { accion: "correo-archivar", uid: 999, archivar: true })).status, 404);

  const enDias = (d: number) => new Date(Date.now() + d * 86400000).toISOString();
  assert.equal((await apiPanel("", { accion: "correo-seguimiento", uid: 12, fecha: new Date(Date.now() - 3600000).toISOString() })).status, 400);
  assert.equal((await apiPanel("", { accion: "correo-seguimiento", uid: 12, fecha: "mañana" })).status, 400);
  assert.equal((await apiPanel("", { accion: "correo-seguimiento", uid: 12, fecha: enDias(400) })).status, 400);
  assert.equal((await apiPanel("", { accion: "correo-seguimiento", uid: 999, fecha: enDias(1) })).status, 404);

  const fecha = enDias(3);
  r = await apiPanel("", { accion: "correo-seguimiento", uid: 12, fecha, nota: "  Volver a escribir   a compras " });
  assert.equal(r.status, 200);
  assert.deepEqual(
    [r.json.correo.seguimiento.fecha, r.json.correo.seguimiento.nota, r.json.correo.seguimiento.por, r.json.correo.estado],
    [fecha, "Volver a escribir a compras", "Equipo", "atendido"],
  );
  await apiPanel("", { accion: "correo-archivar", uid: 12, archivar: true });

  assert.deepEqual(await correo.revisarSeguimientos(SITIO, { push }), { avisados: 0 }, "antes de la fecha no avisa");
  const despues = new Date(Date.parse(fecha) + 60000);
  assert.deepEqual(await correo.revisarSeguimientos(SITIO, { push }, despues), { avisados: 1 });
  assert.deepEqual(await correo.revisarSeguimientos(SITIO, { push }, despues), { avisados: 0 }, "no avisa dos veces");
  assert.deepEqual(
    pushes.map((p) => [p.title, p.body, p.url, p.tag]),
    [["Seguimiento: Pedro Ruiz", "Volver a escribir a compras · Pide precio de 4 tambores al mes para 6 tractos; quiere factura.", `${SITIO}/panel#correo=12`, "correo-seg-12"]],
  );
  const c12 = (await correo.listarCorreos()).find((c) => c.uid === 12)!;
  assert.deepEqual([c12.estado, c12.archivado, !!c12.seguimiento?.avisado, c12.seguimiento?.push?.enviados], ["pendiente", undefined, true, 1]);
  r = await apiPanel("", { accion: "correo-estado", uid: 12, estado: "atendido" });
  assert.equal(r.json.correo.seguimiento, undefined, "al marcarlo atendido se cierra el seguimiento");

  // Quitar o cambiar la fecha antes de que venza: la fecha vieja ya no avisa.
  await apiPanel("", { accion: "correo-seguimiento", uid: 16, fecha });
  r = await apiPanel("", { accion: "correo-seguimiento", uid: 16, fecha: null });
  assert.equal(r.json.correo.seguimiento, undefined);
  assert.deepEqual(await correo.revisarSeguimientos(SITIO, { push }, despues), { avisados: 0 });
  await apiPanel("", { accion: "correo-seguimiento", uid: 16, fecha });
  const fecha2 = enDias(10);
  await apiPanel("", { accion: "correo-seguimiento", uid: 16, fecha: fecha2 });
  assert.deepEqual(await correo.revisarSeguimientos(SITIO, { push }, despues), { avisados: 0 });
  assert.deepEqual(await correo.revisarSeguimientos(SITIO, { push }, new Date(Date.parse(fecha2) + 60000)), { avisados: 1 });
  assert.equal(pushes.at(-1)!.title, "Seguimiento: Luis");

  // A un correo marcado como automático también se le puede dar seguimiento: deja de ser automático.
  r = await apiPanel("", { accion: "correo-seguimiento", uid: 13, fecha });
  assert.deepEqual([r.json.correo.automatico, r.json.correo.tipo, r.json.correo.estado], [false, "otro", "atendido"]);
  assert.deepEqual(await correo.revisarSeguimientos(SITIO, { push }, despues), { avisados: 1 });
  const c13 = (await correo.listarCorreos()).find((c) => c.uid === 13)!;
  assert.deepEqual([c13.automatico, c13.estado], [false, "pendiente"]);
});

await prueba("contestar desde el panel: sale de ventas@ ligado al original, lo marca atendido y pone seguimiento", async () => {
  enviados = [];
  pushes = [];
  const vendedor = { nombre: "Yared Del Castillo", vendedor: true };
  assert.deepEqual(await correo.contestarCorreo(17, { texto: "   " }, vendedor), { error: "Escribe la respuesta", status: 400 });
  assert.equal((await correo.contestarCorreo(17, { texto: "Hola", cc: "compras@paquetexpress, x" }, vendedor)).status, 400);
  assert.equal((await correo.contestarCorreo(999, { texto: "Hola" }, vendedor)).status, 404);
  assert.equal(enviados.length, 0);

  const seg = new Date(Date.now() + 7 * 86400000).toISOString();
  const r = await correo.contestarCorreo(
    17,
    { texto: "Buen día:\r\n\r\nGracias por confirmar.", cc: "Compras@Paquetexpress.com.mx; compras@paquetexpress.com.mx", seguimiento: seg },
    vendedor,
  );
  assert.ok(r.correo, r.error);
  assert.equal(enviados.length, 1);
  const e = enviados[0];
  assert.deepEqual([e.to, e.cc, e.subject, e.displayName, e.inReplyTo], [
    ["agentecc58@paquetexpress.com.mx"],
    ["compras@paquetexpress.com.mx"],
    "RE: Urea automotriz para su flotilla",
    "Yared Del Castillo · Cryonox",
    { uid: 17, folder: "INBOX" },
  ]);
  assert.match(e.text, /^Buen día:\n\nGracias por confirmar\.\n\nEl .+, agentecc58@paquetexpress\.com\.mx escribió:\n> Confirmo de recibido/);
  const c = r.correo!;
  assert.deepEqual([c.estado, c.atendidoPor, c.respuestas?.length, c.respuestas?.[0].por, c.seguimiento?.fecha], ["atendido", "Yared Del Castillo", 1, "Yared Del Castillo", seg]);

  // Por el panel, como equipo; si el original ya no está en la Bandeja, se manda sin ligar.
  bandeja = bandeja.filter((b) => b.uid !== 16);
  const p = await apiPanel("", { accion: "correo-contestar", uid: 16, texto: "Con gusto le mando la información.", asunto: "Información de urea" });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.deepEqual([enviados[1].subject, enviados[1].displayName, enviados[1].inReplyTo, enviados[1].to], ["Información de urea", "Cryonox", undefined, ["luis@taller.mx"]]);

  fallaEnvio = "ERR_INTERNAL";
  const f = await apiPanel("", { accion: "correo-contestar", uid: 12, texto: "Hola" });
  assert.equal(f.status, 502);
  assert.match(f.json.error, /No se pudo enviar/);
  fallaEnvio = "";
  assert.equal((await correo.listarCorreos()).find((x) => x.uid === 12)!.respuestas, undefined, "si falla no se registra");
});

await prueba("Claude: si la respuesta se corta por el tope, la vuelve a pedir con más espacio; sin bloques vacíos", async () => {
  const { pedirRespuesta } = await import("../netlify/lib/claude.mts");
  claudeReqs = [];
  const r = await pedirRespuesta("Sistema", "", [{ role: "user", content: "calcula largo" }]);
  assert.equal(r.stop, "end_turn");
  assert.match(r.texto, /7 al mes: \$4,942 \+ IVA\.$/);
  assert.deepEqual(claudeReqs.map((b) => b.max_tokens), [4000, 8000]);
  assert.equal(claudeReqs[0].system.length, 1, "sin el bloque variable vacío");
  claudeReqs = [];
  await pedirRespuesta("Sistema", "Contexto", [{ role: "user", content: "hola" }]);
  assert.deepEqual([claudeReqs.length, claudeReqs[0].system.length, claudeReqs[0].max_tokens], [1, 2, 4000]);
});

await blobs.stop();
console.log(`\n${ok} pruebas OK`);
