// Servidor local para ver el panel con datos de ejemplo, sin gastar API:
// sirve /public y responde /api/panel con la función real, un almacén Blobs local,
// y WhatsApp y Claude simulados. Contraseña del panel: demo (equipo) o demo-yared, demo-ricardo (vendedores)
// Ejecutar: node --experimental-strip-types tests/dev-server.mts 8788
import http from "node:http";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { BlobsServer } from "@netlify/blobs/server";

const ROOT = fileURLToPath(new URL("../public/", import.meta.url));
const PORT = Number(process.argv[2] || 8788);

const blobs = new BlobsServer({ directory: mkdtempSync(join(tmpdir(), "blobs-cx-dev-")), token: "tok" });
const { port: blobsPort } = await blobs.start();
const blobsCtx = Buffer.from(
  JSON.stringify({ siteID: "local", token: "tok", edgeURL: `http://localhost:${blobsPort}`, uncachedEdgeURL: `http://localhost:${blobsPort}` }),
).toString("base64");
process.env.NETLIFY_BLOBS_CONTEXT = blobsCtx;
const ENV: Record<string, string> = {
  ANTHROPIC_API_KEY: "sk-local",
  PANEL_PASSWORD: "demo",
  CLAVES_VENDEDORES: "yared:demo-yared,ricardo:demo-ricardo",
  WA_TOKEN: "local",
  WA_PHONE_NUMBER_ID: "111",
  WA_APP_SECRET: "app",
  NETLIFY_BLOBS_CONTEXT: blobsCtx,
  IA_RESPUESTA_SEG: "0", // los datos de ejemplo se crean sin la espera de ritmo natural
  CORREO_API_TOKEN: "local", // los correos de ejemplo se guardan directo; «Revisar ahora» no llega a Hostinger
};
(globalThis as any).Netlify = { env: { get: (k: string) => ENV[k] } };

const util = await import("../netlify/lib/util.mts");
const { responder } = await import("../netlify/lib/responder.mts");
const webhook = (await import("../netlify/functions/whatsapp/whatsapp.mts")).default;
const panel = (await import("../netlify/functions/panel/panel.mts")).default;

// ---------- Simulaciones ----------
const realFetch = globalThis.fetch;
let n = 0;
const guion: Record<string, string> = {
  "Hola, quiero info de la urea": "Hola, bienvenido a Cryonox. ¿Para qué vehículos la necesita y cuánta urea usa al mes, más o menos?",
  "Tengo 8 tractos, gastamos como 2 tambores al mes":
    'Con unos 400 L al mes le conviene el *tambor de 200 L*; si crece su consumo, el tote le sale mejor por litro. ¿Pasa a recogerla o se la llevamos?\n<<PERFIL {"segmento":"flotilla","giro":"Fletes refrigerados","unidadesDiesel":8,"litrosMes":400,"presentacion":"tambor"}>>',
  "Llévenmela a Cuautlancingo, con factura. Soy Juan Pérez de Fletes Pérez":
    'Listo, Juan, paso sus datos a un asesor; le escribe por este mismo WhatsApp con el precio de su escalón.\n<<SOLICITUD {"tipo":"cotizacion","nombre":"Juan Pérez","empresa":"Fletes Pérez","interes":"2 tambores de 200 L al mes","unidad":"Entrega en Cuautlancingo","resumen":"8 tractos con SCR, unos 400 L al mes. Requiere factura."}>>\n<<PERFIL {"municipio":"Cuautlancingo","pago":"contado"}>>',
  "Quiero precios": "Con gusto. ¿Qué presentación le acomoda y cuánta urea usa al mes, más o menos?",
  "Somos taller, usamos unas 15 garrafas al mes":
    'Para 15 garrafas al mes le toca el segundo escalón de precio. ¿Quiere que le pase la cotización?\n<<PERFIL {"segmento":"taller","litrosMes":300,"presentacion":"garrafa"}>>',
};
(globalThis as any).fetch = async (input: any, init: any = {}) => {
  const url = String(input);
  if (url.startsWith("https://api.anthropic.com/")) {
    const body = JSON.parse(init.body);
    const u = body.messages.at(-1);
    const t = typeof u.content === "string" ? u.content : "";
    const texto = Object.entries(guion).find(([k]) => t.includes(k))?.[1] || "Con gusto le ayudo. ¿Me cuenta un poco más?";
    return Response.json({ content: [{ type: "text", text: texto }], stop_reason: "end_turn", usage: {} });
  }
  if (url.includes("/messages")) {
    const b = JSON.parse(init.body || "{}");
    const contacts = b.type === "template" ? [{ input: b.to, wa_id: String(b.to).replace(/^52(\d{10})$/, "521$1") }] : undefined;
    return Response.json({ ...(contacts ? { contacts } : {}), messages: [{ id: `wamid.dev-${++n}` }] });
  }
  if (url.endsWith("/api/responder") || url.endsWith("/api/campana")) return new Response(null, { status: 202 });
  return realFetch(input, init);
};

async function entra(waId: string, nombre: string, texto: string, referral?: object) {
  const id = `wamid.in-${++n}`;
  const payload = {
    entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "111" }, contacts: [{ wa_id: waId, profile: { name: nombre } }], messages: [{ from: waId, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: texto }, ...(referral ? { referral } : {}) }] } }] }],
  };
  const cuerpo = JSON.stringify(payload);
  await webhook(
    new Request("http://local/api/whatsapp", { method: "POST", headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "app").update(cuerpo).digest("hex") }, body: cuerpo }),
    {} as any,
  );
  await responder(waId, id, `http://localhost:${PORT}`, { esperaMs: 0 });
}

const ad = { source_type: "ad", source_id: "1", headline: "Chatea con nosotros", body: "Urea automotriz con entrega en Puebla" };
await entra("5212221234567", "Juan P", "Hola, quiero info de la urea", ad);
await entra("5212221234567", "Juan P", "Tengo 8 tractos, gastamos como 2 tambores al mes");
await entra("5212221234567", "Juan P", "Llévenmela a Cuautlancingo, con factura. Soy Juan Pérez de Fletes Pérez");

// CRM: prospectos dados de alta a mano por los vendedores.
const { accionCRM } = await import("../netlify/lib/crm.mts");
const ricardo = { id: "ricardo", nombre: "Ricardo Del Castillo", vendedor: true };
const yared = { id: "yared", nombre: "Yared Del Castillo", vendedor: true };
const equipo = { id: "equipo", nombre: "Equipo", vendedor: false };
const hoy = util.ahoraMX().fecha;
const alta1 = await accionCRM(
  { accion: "prospecto-alta", datos: { nombre: "Laura Méndez", empresa: "Agro Atlixco", telefono: "2225551234", fuente: "denue", municipio: "Atlixco" }, perfil: { segmento: "maquinaria", flota: 6 }, nota: "Del DENUE: tractores con SCR." },
  ricardo,
);
await accionCRM({ accion: "prospecto-editar", id: (alta1.data.prospecto as any).id, etapa: "contactado", siguiente: { fecha: hoy, texto: "Llevar una garrafa de muestra" } }, ricardo);
await accionCRM(
  { accion: "prospecto-alta", datos: { nombre: "Ing. Rufino", empresa: "Materiales del Sur", telefono: "2228887766", fuente: "calle" }, perfil: { segmento: "flotilla", flota: 14, unidades: 1500 }, nota: "Tienen 14 volteos con SCR." },
  yared,
);

// Campaña de ejemplo: lista de talleres, enviada; uno contesta «Quiero precios» y otro «No me interesa».
const camp = await import("../netlify/lib/campanas.mts");
const c1 = await camp.crearCampana(
  {
    nombre: "Talleres diésel Puebla",
    plantilla: "auto",
    filas: [
      { nombre: "Mario López", empresa: "Taller López", telefono: "2221110001", municipio: "Amozoc" },
      { nombre: "", empresa: "Diésel Express", telefono: "2221110002", municipio: "Puebla" },
      { nombre: "Rosa Díaz", empresa: "Servicio Díaz", telefono: "2221110003" },
      { nombre: "Pedro Ruiz", empresa: "", telefono: "2221110004" },
      { nombre: "", empresa: "Transportes del Valle", telefono: "2221110005" },
    ],
  },
  equipo,
);
if (c1.ok) {
  await camp.ponerEstado(c1.campana.id, "enviando");
  ENV.CAMPANA_LIMITE_DIA = "3";
  await camp.enviarCampana(c1.campana.id, `http://localhost:${PORT}`, { pausaMs: 0 });
  delete ENV.CAMPANA_LIMITE_DIA;
  const k = (await camp.leerCampana(c1.campana.id))!;
  const [d1, d2, d3] = k.destinatarios;
  await camp.alEstadoMensaje(d1.msgId!, "read");
  await camp.alEstadoMensaje(d2.msgId!, "delivered");
  const boton = async (waId: string, nombre: string, texto: string) => {
    const id = `wamid.btn-${++n}`;
    const cuerpo = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "111" }, contacts: [{ wa_id: waId, profile: { name: nombre } }], messages: [{ from: waId, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { text: texto } }] } }] }] });
    await webhook(new Request("http://local/api/whatsapp", { method: "POST", headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "app").update(cuerpo).digest("hex") }, body: cuerpo }), {} as any);
    return id;
  };
  const idB = await boton(d1.waId!, "Mario", "Quiero precios");
  await responder(d1.waId!, idB, `http://localhost:${PORT}`, { esperaMs: 0 });
  await entra(d1.waId!, "Mario", "Somos taller, usamos unas 15 garrafas al mes");
  await boton(d3.waId!, "Rosa", "No me interesa");
}

// ---------- Correos de ejemplo ----------
{
  const store = util.almacen();
  const hace = (min: number) => new Date(Date.now() - min * 60000).toISOString();
  await store.setJSON("correo/estado", { ultimoUid: 104, buzonId: "AC1", buzon: "ventas@cryonox.mx", revisado: hace(1) });
  const base = { adjuntos: 0, automatico: false, interno: false, estado: "pendiente" };
  const ejemplos = [
    { ...base, uid: 101, recibido: hace(180), de: { nombre: "Laura Méndez", correo: "compras@agrotlax.mx" }, asunto: "Re: Urea automotriz para su flotilla", respuesta: true, tipo: "interes", resumen: "Le interesa; pide que le llamen el lunes para ver consumo de 3 tractores.", extracto: "Hola, sí nos interesa. ¿Me pueden llamar el lunes? Tenemos 3 tractores con SCR.\n\nLaura Méndez\nCompras · Agro Tlaxcala", estado: "atendido", atendido: hace(60), atendidoPor: "Yared", seguimiento: { fecha: new Date(Date.now() + 2 * 86400000).toISOString(), nota: "Llamar a Laura para ver el consumo de los 3 tractores", por: "Yared" } },
    { ...base, uid: 102, recibido: hace(95), de: { nombre: "", correo: "mailer-daemon@googlemail.com" }, asunto: "Delivery Status Notification (Failure)", respuesta: false, automatico: true, tipo: "automatico", resumen: "", extracto: "", estado: "atendido" },
    { ...base, uid: 103, recibido: hace(40), de: { nombre: "Ing. Pedro Ruiz", correo: "pruiz@fletesruiz.mx" }, asunto: "RE: Urea automotriz para su flotilla", respuesta: true, tipo: "precio", adjuntos: 1, importante: true, resumen: "Pide precio de 4 tambores al mes para 6 tractos; quiere factura.", extracto: "Buen día, ¿cuánto cuestan 4 tambores al mes? Tenemos 6 tractos. Requiero factura, les adjunto la constancia.\n\nSaludos\nPedro Ruiz", push: { enviados: 2, fallidos: 0, dispositivos: 2 } },
    { ...base, uid: 104, recibido: hace(6), de: { nombre: "Transportes del Valle", correo: "logistica@tdvalle.com.mx" }, asunto: "Información urea DEF", respuesta: false, tipo: "pedido", resumen: "Quiere 2 totes esta semana con entrega en Cuautlancingo.", extracto: "Necesitamos 2 totes esta semana, entrega en nuestro patio de Cuautlancingo. ¿Tienen existencia?", push: { enviados: 2, fallidos: 0, dispositivos: 2 } },
  ];
  ejemplos.push({ ...base, uid: 100, recibido: hace(300), de: { nombre: "Agente 58", correo: "agentecc58@paquetexpress.com.mx" }, asunto: "PAQUETEXPRESS: Muestra de urea automotriz", respuesta: true, tipo: "acuse", resumen: "Acuse: pasó la oferta a su corporativo.", extracto: "Confirmo de recibido el correo electrónico.", estado: "atendido", archivado: hace(20), archivadoPor: "Yared" });
  for (const c of ejemplos) await store.setJSON(`correo/m/${String(c.uid).padStart(10, "0")}`, c);
}

// ---------- Servidor ----------
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json", ".json": "application/json" };
http
  .createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://localhost:${PORT}`);
    if (url.pathname.startsWith("/api/panel")) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const r = await panel(
        new Request(url, { method: req.method, headers: req.headers as any, body: req.method === "POST" ? Buffer.concat(chunks) : undefined }),
        { site: { url: `http://localhost:${PORT}` } } as any,
      );
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    let p = url.pathname === "/" ? "/index.html" : url.pathname === "/panel" ? "/panel.html" : url.pathname;
    if (!extname(p)) p += ".html";
    const file = normalize(join(ROOT, p));
    if (!file.startsWith(ROOT)) return res.writeHead(403).end();
    try {
      const data = await readFile(file);
      res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(404).end("No existe");
    }
  })
  .listen(PORT, () => console.log(`Panel en http://localhost:${PORT}/panel (contraseña: demo) · ${util.ahoraMX().fecha}`));
