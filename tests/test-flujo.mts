// Pruebas del flujo completo con WhatsApp y Claude simulados y un almacén Blobs local (no gastan API).
// Ejecutar: node --experimental-strip-types tests/test-flujo.mts
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

// ---------- Almacén Blobs local ----------
const blobs = new BlobsServer({ directory: mkdtempSync(join(tmpdir(), "blobs-cx-")), token: "tok" });
const { port } = await blobs.start();
const blobsCtx = Buffer.from(
  JSON.stringify({ siteID: "local", token: "tok", edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}` }),
).toString("base64");
process.env.NETLIFY_BLOBS_CONTEXT = blobsCtx;

const env: Record<string, string> = {
  ANTHROPIC_API_KEY: "sk-test",
  PANEL_PASSWORD: "clave-larga-de-prueba",
  WA_PROVEEDOR: "meta",
  WA_TOKEN: "EAAG-token",
  WA_PHONE_NUMBER_ID: "111222333",
  WA_APP_SECRET: "secreto-app",
  WA_VERIFY_TOKEN: "verifica-cryonox",
  AVISOS_VENTAS: "ventas@ejemplo.com",
  AVISOS_COPIA: "direccion@ejemplo.com",
  CLAUDE_REINTENTO_MS: "10",
  IA_RESPUESTA_SEG: "0",
  NETLIFY_BLOBS_CONTEXT: blobsCtx,
};
(globalThis as any).Netlify = { env: { get: (k: string) => env[k] } };

const util = await import("../netlify/lib/util.mts");
const conv = await import("../netlify/lib/conversacion.mts");
const wa = await import("../netlify/lib/whatsapp.mts");
const { responder, RESPALDO } = await import("../netlify/lib/responder.mts");
const webhook = (await import("../netlify/functions/whatsapp/whatsapp.mts")).default;
const panel = (await import("../netlify/functions/panel/panel.mts")).default;
const { textoHorario } = await import("../netlify/lib/agencia.mts");
const pantalla = await import("../netlify/lib/pantalla.mts");

const SITIO = "https://cryonox-chat.netlify.app";
const cita = util.primerDiaCita();
const domingo = [0, 1, 2, 3, 4, 5, 6].map((i) => util.sumarDias(util.ahoraMX().fecha, i + 2)).find((f) => util.diaSemana(f) === 0)!;

// ---------- WhatsApp y Claude simulados ----------
type Llamada = { url: string; body: any; headers: Record<string, string> };
let enviados: Llamada[] = [];
let leidos: Llamada[] = [];
let claudeReqs: any[] = [];
let disparos: any[] = [];
let modoClaude: "ok" | "caido" = "ok";
let salida = 0;
const realFetch = globalThis.fetch;

function respuestaClaude(req: any): string {
  const ultimo = req.messages.at(-1);
  const t = typeof ultimo.content === "string" ? ultimo.content : ultimo.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
  if (t.includes("[Sistema] La solicitud no se registró")) return "Ese día no abrimos. ¿Le funciona otro día entre semana?";
  if (t.includes("cotizame dos tambores")) {
    return (
      "Listo, paso sus datos a un asesor; le escribe por este mismo WhatsApp.\n" +
      '<<SOLICITUD {"tipo":"cotizacion","nombre":"Juan Pérez","empresa":"Fletes Pérez","interes":"2 tambores de 200 L al mes","unidad":"Entrega en Cuautlancingo","fecha":"","hora":"","resumen":"Flotilla de 8 tractos con SCR, requiere factura"}>>'
    );
  }
  if (t.includes("paso a recoger el domingo")) {
    return `Registro su pedido.\n<<SOLICITUD {"tipo":"pedido","nombre":"Ana","interes":"3 garrafas de 20 L","unidad":"Recoge en el local","fecha":"${domingo}","hora":"10:00","resumen":""}>>`;
  }
  if (t.includes("tengo 12 tractos")) {
    return (
      "Con ese consumo le conviene el *tote de 1,000 L*. ¿Para cuándo lo necesita?\n" +
      '<<PERFIL {"segmento":"flotilla","giro":"Fletes refrigerados","unidadesDiesel":12,"litrosMes":1200,"presentacion":"tote","proveedorActual":"otro distribuidor","plazoMeses":0,"plazoTexto":"esta semana","decisor":"la dueña","pago":"contado","municipio":"Cuautlancingo","empresa":"Mudanzas Sol","nombre":"Sofía Ruiz"}>>'
    );
  }
  if (t.includes("somos de agro atlixco")) return 'Perfecto. ¿Qué presentación le acomoda?\n<<PERFIL {"litrosMes":300,"plazoMeses":1,"pago":"contado"}>>';
  if (t.includes("ya no me escriban")) {
    return 'Entendido, no le enviaremos más mensajes de promoción.\n<<SOLICITUD {"tipo":"humano","nombre":"Rosa","interes":"","unidad":"","fecha":"","hora":"","resumen":"Pidió baja de mensajes"}>>';
  }
  return "Hola, bienvenido a Cryonox. La **garrafa de 20 L** es buena opción.\n## Detalles\n• Se carga a mano";
}

(globalThis as any).fetch = async (input: any, init: any = {}) => {
  const url = String(input);
  const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (url.startsWith("https://api.anthropic.com/")) {
    const body = JSON.parse(init.body);
    claudeReqs.push(body);
    if (modoClaude === "caido") return new Response('{"type":"error"}', { status: 529 });
    return Response.json({
      content: [{ type: "text", text: respuestaClaude(body) }],
      stop_reason: "end_turn",
      usage: { input_tokens: 3000, cache_read_input_tokens: 2500, output_tokens: 60 },
    });
  }
  if (/^https:\/\/(graph\.facebook\.com|waba-v2\.360dialog\.io|api\.kapso\.ai)\/.*messages$/.test(url)) {
    const body = JSON.parse(init.body);
    if (body.status === "read") {
      leidos.push({ url, body, headers });
      return Response.json({ success: true });
    }
    enviados.push({ url, body, headers });
    if (body.type === "template" && body.template?.name === "plantilla_mala") {
      return Response.json({ error: { message: "Template name does not exist", code: 132001, error_data: { details: "template name (plantilla_mala) does not exist in es_MX" } } }, { status: 404 });
    }
    // Como Meta en México: el número que se escribió (52…) regresa como wa_id con 1 (521…).
    const contacts = body.type === "template" && /^52\d{10}$/.test(body.to) ? [{ input: body.to, wa_id: "521" + body.to.slice(2) }] : undefined;
    return Response.json({ ...(contacts ? { contacts } : {}), messages: [{ id: `wamid.salida-${++salida}` }] });
  }
  if (url === "https://graph.facebook.com/v24.0/media-foto") {
    return Response.json({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1", mime_type: "image/jpeg", file_size: 4 });
  }
  if (url.startsWith("https://lookaside.fbsbx.com/")) {
    assert.equal(headers.authorization, "Bearer EAAG-token");
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } });
  }
  if (url.endsWith("/api/campana")) return new Response(null, { status: 202 });
  if (url.endsWith("/api/responder")) {
    disparos.push({ body: JSON.parse(init.body), headers });
    return new Response(null, { status: 202 });
  }
  return realFetch(input, init);
};

// ---------- Ayudas ----------
const firmar = (cuerpo: string, secreto = env.WA_APP_SECRET) => "sha256=" + createHmac("sha256", secreto).update(cuerpo).digest("hex");
const ts = () => String(Math.floor(Date.now() / 1000));
let nId = 0;

function payloadMensajes(waId: string, mensajes: any[], nombre = "Juan P") {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "522227074277", phone_number_id: "111222333" },
              contacts: [{ profile: { name: nombre }, wa_id: waId }],
              messages: mensajes.map((m) => ({ from: waId, id: m.id || `wamid.in-${++nId}`, timestamp: ts(), ...m })),
            },
          },
        ],
      },
    ],
  };
}

// Por defecto el vendedor contesta un minuto después del cliente (a los pocos segundos sería una respuesta automática).
function payloadEco(waId: string, id: string, texto: string, segundosDespues = 60) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "smb_message_echoes",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "522227074277", phone_number_id: "111222333" },
              message_echoes: [{ from: "522227074277", to: waId, id, timestamp: String(Number(ts()) + segundosDespues), type: "text", text: { body: texto } }],
            },
          },
        ],
      },
    ],
  };
}

async function post(payload: unknown, firma?: string) {
  const cuerpo = JSON.stringify(payload);
  const req = new Request(`${SITIO}/api/whatsapp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(firma !== "" ? { "x-hub-signature-256": firma ?? firmar(cuerpo) } : {}) },
    body: cuerpo,
  });
  return webhook(req, {} as any);
}

async function api(qs: string, body?: unknown) {
  const req = new Request(`${SITIO}/api/panel${qs}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${env.PANEL_PASSWORD}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const r = await panel(req, { site: { url: SITIO } } as any);
  return { status: r.status, json: (await r.json()) as any };
}

const limpiar = () => {
  enviados = [];
  leidos = [];
  claudeReqs = [];
  disparos = [];
};
const textoUltimoUser = (req: any) => {
  const u = req.messages.at(-1);
  return typeof u.content === "string" ? u.content : u.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
};

let ok = 0;
async function prueba(nombre: string, fn: () => Promise<void> | void) {
  limpiar();
  await fn();
  ok++;
  console.log("✓", nombre);
}

// ---------- Pruebas ----------
await prueba("la versión del panel coincide con panel-version.json", () => {
  const html = readFileSync(new URL("../public/panel.html", import.meta.url), "utf8");
  const json = JSON.parse(readFileSync(new URL("../public/panel-version.json", import.meta.url), "utf8"));
  assert.equal(html.match(/var VERSION = "([^"]+)"/)?.[1], json.version);
});

await prueba("horario y fechas", () => {
  assert.equal(textoHorario(), "lunes a viernes de 08:00 a 19:00 h");
  assert.equal(util.telefono10("5212221234567"), "2221234567");
  assert.equal(util.telefono10("522221234567"), "2221234567");
  assert.equal(util.horarioValido(cita, "10:00"), true);
  assert.equal(util.horarioValido(cita, "18:30"), true);
  assert.equal(util.horarioValido(cita, "19:00"), false, "a las 19:00 ya cerró");
  assert.equal(util.horarioValido(domingo, "10:00"), false);
  assert.equal(util.horarioValido(util.sumarDias(util.ahoraMX().fecha, -1), "10:00"), false, "no un día que ya pasó");
  assert.equal(util.waDesdeTelefono("222 123 4567"), "522221234567");
  assert.equal(util.waIdUnico("+52 222 123 4567"), "5212221234567");
  assert.equal(util.waIdUnico("5212221234567"), "5212221234567");
  assert.equal(util.waIdUnico("15551234567"), "15551234567");
});

await prueba("validar solicitudes", () => {
  assert.equal(util.validarSolicitud({ tipo: "cotizacion", nombre: "A", interes: "5 tambores" }).ok, true);
  assert.deepEqual(util.validarSolicitud({ tipo: "pedido", nombre: "A" }), { ok: false, motivo: "falta qué presentación y cuánto quiere" });
  assert.deepEqual(util.validarSolicitud({ tipo: "pedido", nombre: "A", interes: "3 garrafas", fecha: domingo, hora: "10:00" }), {
    ok: false,
    motivo: "día u hora fuera del horario de atención",
  });
  const p = util.validarSolicitud({ tipo: "pedido", nombre: "A", interes: "3 garrafas", fecha: cita, hora: "" }) as any;
  assert.deepEqual([p.ok, p.datos.fecha, p.datos.hora], [true, cita, ""], "la fecha sola sirve (para cuándo lo quiere)");
  const r = util.validarSolicitud({ tipo: "humano", area: "servicio", nombre: "B" }) as any;
  assert.equal(r.datos.area, "ventas", "Cryonox tiene una sola área");
  assert.deepEqual(util.validarSolicitud({ tipo: "refacciones", nombre: "C", interes: "Balatas" }), { ok: false, motivo: "tipo" });
});

await prueba("solicitud con precio dado, pago y factura", () => {
  const v = util.validarSolicitud({
    tipo: "pedido",
    nombre: "A",
    interes: "5 tambores",
    cotizado: "5 tambores × $4,071 = $20,355 + IVA ($23,611.80 con IVA)",
    pago: "transferencia",
    factura: "RFC XAXX010101000, Fletes SA de CV, CP 72760, régimen 601, uso por confirmar",
  }) as any;
  assert.equal(v.ok, true);
  assert.deepEqual([v.datos.cotizado, v.datos.pago], ["5 tambores × $4,071 = $20,355 + IVA ($23,611.80 con IVA)", "transferencia"]);
  assert.match(v.datos.factura, /^RFC XAXX010101000/);
});

await prueba("precios: escalones, IVA y totales calculados", async () => {
  const cat = await import("../netlify/lib/catalogo.mts");
  const { SYSTEM_PROMPT } = await import("../netlify/lib/prompt.mts");
  const [garrafa, tambor, tote, granel] = cat.PRECIOS.presentaciones;
  assert.equal(cat.hayPrecios(), true);
  assert.deepEqual(cat.cotizar(garrafa, 9), { precio: 706, subtotal: 6354, total: 7370.64 });
  assert.deepEqual(cat.cotizar(garrafa, 10), { precio: 618, subtotal: 6180, total: 7168.8 }, "10 garrafas ya es el segundo escalón");
  assert.deepEqual(cat.cotizar(tambor, 5), { precio: 4071, subtotal: 20355, total: 23611.8 });
  assert.deepEqual(cat.cotizar(tote, 1), { precio: 17491, subtotal: 17491, total: 20289.56 });
  assert.deepEqual(cat.cotizar(granel, 2500), { precio: 14.95, subtotal: 37375, total: 43355 });
  assert.equal(cat.cotizar(granel, 800), null, "granel desde 1,000 L");
  assert.equal(cat.pesos(18548.4), "$18,548.40");
  assert.match(SYSTEM_PROMPT, /3 a 9 tambores al mes: \$4,071 \+ IVA \(\$4,722\.36 con IVA\) · \$20\.36\/L \+ IVA/);
  assert.match(SYSTEM_PROMPT, /5 = \$20,355 \+ IVA \(\$23,611\.80\)/);
  assert.match(SYSTEM_PROMPT, /tarjeta, transferencia o efectivo/);
  assert.match(SYSTEM_PROMPT, /constancia de situación fiscal/);
  assert.match(SYSTEM_PROMPT, /tote vacío en buenas condiciones/);
  assert.doesNotMatch(SYSTEM_PROMPT, /polar|ecopolar|margen de|costo de compra/i);
});

await prueba("formato de WhatsApp", () => {
  const [t] = wa.formatoWhatsApp("Hola **Juan**\n## Opciones\n• EX8\n\n\n\nFin");
  assert.equal(t, "Hola *Juan*\n*Opciones*\n- EX8\n\nFin");
  const largo = wa.formatoWhatsApp(("Párrafo de prueba. ".repeat(60) + "\n\n").repeat(8));
  assert.ok(largo.length >= 2 && largo.every((p) => p.length <= 3800));
});

await prueba("verificación del webhook (GET)", async () => {
  const bien = await webhook(new Request(`${SITIO}/api/whatsapp?hub.mode=subscribe&hub.verify_token=verifica-cryonox&hub.challenge=12345`), {} as any);
  assert.equal(bien.status, 200);
  assert.equal(await bien.text(), "12345");
  const mal = await webhook(new Request(`${SITIO}/api/whatsapp?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=1`), {} as any);
  assert.equal(mal.status, 403);
});

await prueba("rechaza webhooks sin firma o con firma falsa", async () => {
  const p = payloadMensajes("5212220000001", [{ type: "text", text: { body: "hola" } }]);
  assert.equal((await post(p, "")).status, 401);
  assert.equal((await post(p, "sha256=" + "0".repeat(64))).status, 401);
  assert.equal(await conv.leer("5212220000001"), null);
});

const JUAN = "5212221234567";
let idJuan = "";
await prueba("mensaje desde un anuncio: guarda, recuerda el anuncio y arranca la IA", async () => {
  const p = payloadMensajes(JUAN, [
    {
      id: "wamid.juan-1",
      type: "text",
      text: { body: "Hola, quiero información de la urea" },
      referral: { source_type: "ad", source_id: "120248364182340438", headline: "Chatea con nosotros", body: "Urea automotriz con entrega en Puebla", ctwa_clid: "abc" },
    },
  ]);
  const r = await post(p);
  assert.equal(r.status, 200);
  const c = (await conv.leer(JUAN))!;
  assert.equal(c.nombre, "Juan P");
  assert.equal(c.origen?.tipo, "anuncio");
  assert.equal(c.origen?.titulo, "Chatea con nosotros");
  assert.equal(c.ultimoCliente, "wamid.juan-1");
  assert.equal(disparos.length, 1);
  assert.deepEqual(disparos[0].body, { waId: JUAN, id: "wamid.juan-1" });
  assert.equal(disparos[0].headers["x-clave-interna"], await util.secretoInterno());
  idJuan = "wamid.juan-1";
});

await prueba("Meta reintenta el mismo webhook: no se duplica ni se vuelve a contestar", async () => {
  const p = payloadMensajes(JUAN, [{ id: "wamid.juan-1", type: "text", text: { body: "Hola, quiero información de la urea" } }]);
  await post(p);
  assert.equal(disparos.length, 0);
  assert.equal((await conv.leer(JUAN))!.mensajes.length, 1);
});

await prueba("la IA contesta: leído + escribiendo, contexto del anuncio y formato WhatsApp", async () => {
  assert.equal(await responder(JUAN, idJuan, SITIO, { esperaMs: 0 }), "respondido");
  assert.equal(leidos.length, 1);
  assert.deepEqual(leidos[0].body.typing_indicator, { type: "text" });
  assert.equal(claudeReqs.length, 1);
  const sistema = claudeReqs[0].system.map((b: any) => b.text).join("\n");
  assert.match(sistema, /llegó desde un anuncio/);
  assert.match(sistema, /Urea automotriz con entrega en Puebla/);
  assert.match(sistema, /primer mensaje de la conversación/);
  assert.ok(claudeReqs[0].system[0].cache_control, "el bloque fijo se cachea");
  assert.equal(claudeReqs[0].model, "claude-opus-5-5");
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].url, "https://graph.facebook.com/v24.0/111222333/messages");
  assert.equal(enviados[0].headers.authorization, "Bearer EAAG-token");
  assert.equal(enviados[0].body.to, JUAN);
  assert.equal(enviados[0].body.text.body, "Hola, bienvenido a Cryonox. La *garrafa de 20 L* es buena opción.\n*Detalles*\n- Se carga a mano");
  const c = (await conv.leer(JUAN))!;
  assert.equal(c.mensajes.at(-1)!.rol, "ia");
  assert.ok(c.enviadosIA.includes("wamid.salida-1"));
  assert.equal(await responder(JUAN, idJuan, SITIO, { esperaMs: 0 }), "sin-pendientes", "no contesta dos veces");
});

await prueba("varios mensajes seguidos: solo contesta el último y los junta", async () => {
  await post(payloadMensajes(JUAN, [{ id: "wamid.juan-2", type: "text", text: { body: "Es para reparto" } }]));
  await post(payloadMensajes(JUAN, [{ id: "wamid.juan-3", type: "text", text: { body: "unas 5 toneladas" } }]));
  assert.equal(disparos.length, 2);
  assert.equal(await responder(JUAN, "wamid.juan-2", SITIO, { esperaMs: 0 }), "hay-mensaje-mas-nuevo");
  assert.equal(await responder(JUAN, "wamid.juan-3", SITIO, { esperaMs: 0 }), "respondido");
  assert.equal(claudeReqs.length, 1);
  const msgs = claudeReqs[0].messages;
  assert.equal(msgs.at(-1).role, "user");
  assert.equal(msgs.at(-1).content, "Es para reparto\nunas 5 toneladas");
  assert.equal(msgs.at(-2).role, "assistant");
  assert.doesNotMatch(claudeReqs[0].system[1].text, /primer mensaje/);
});

let folioJuan = "";
await prueba("registra la cotización, manda el folio y avisa al equipo", async () => {
  await post(payloadMensajes(JUAN, [{ id: "wamid.juan-4", type: "text", text: { body: "cotizame dos tambores al mes con factura" } }]));
  assert.equal(await responder(JUAN, "wamid.juan-4", SITIO, { esperaMs: 0 }), "respondido");
  const texto = enviados[0].body.text.body as string;
  assert.doesNotMatch(texto, /<<|SOLICITUD/);
  const m = texto.match(/\*Folio:\* (C-\d{4}-\d{4})$/);
  assert.ok(m, texto);
  folioJuan = m![1];
  const { json } = await api("?vista=solicitudes");
  const s = json.solicitudes.find((x: any) => x.folio === folioJuan);
  assert.equal(s.tipo, "cotizacion");
  assert.equal(s.area, "ventas");
  assert.equal(s.telefono, "2221234567");
  assert.equal(s.waId, JUAN);
  assert.equal(s.empresa, "Fletes Pérez");
  assert.equal(s.origen.tipo, "anuncio");
  assert.equal(s.aviso, undefined, "no se manda correo por cada prospecto");
  assert.deepEqual(s.push, { enviados: 0, fallidos: 0, dispositivos: 0 });
  const c = (await conv.leer(JUAN))!;
  assert.deepEqual(c.folios, [folioJuan]);
  assert.deepEqual(c.mensajes.at(-1)!.reg, { ok: true, folio: folioJuan });
});

await prueba("solicitud no válida: la IA corrige en un segundo intento", async () => {
  await post(payloadMensajes(JUAN, [{ id: "wamid.juan-5", type: "text", text: { body: "paso a recoger el domingo" } }]));
  assert.equal(await responder(JUAN, "wamid.juan-5", SITIO, { esperaMs: 0 }), "respondido");
  assert.equal(claudeReqs.length, 2);
  assert.match(textoUltimoUser(claudeReqs[1]), /no se registró: día u hora fuera del horario/);
  assert.equal(enviados[0].body.text.body, "Ese día no abrimos. ¿Le funciona otro día entre semana?");
  assert.deepEqual((await conv.leer(JUAN))!.folios, [folioJuan], "no registró otra");
});

await prueba("un asesor contesta desde la app: se guarda y la IA se pausa en ese chat", async () => {
  await post(payloadEco(JUAN, "wamid.app-1", "Hola Juan, soy Carlos de ventas, ¿le llamo?"));
  const c = (await conv.leer(JUAN))!;
  assert.equal(c.mensajes.at(-1)!.rol, "asesor");
  assert.equal(c.pausa?.motivo, "asesor");
  assert.ok(conv.pausada(c));
  await post(payloadMensajes(JUAN, [{ id: "wamid.juan-6", type: "text", text: { body: "Sí, después de las 4" } }]));
  assert.equal(await responder(JUAN, "wamid.juan-6", SITIO, { esperaMs: 0 }), "pausada");
  assert.equal(enviados.length, 0);
});

await prueba("los mensajes que mandó la IA no cuentan como del asesor", async () => {
  await api("", { accion: "reanudar", waId: JUAN });
  await post(payloadEco(JUAN, "wamid.salida-1", "Hola, soy el asistente virtual."));
  assert.equal((await conv.leer(JUAN))!.pausa, undefined);
});

await prueba("al reanudar desde el panel, la IA ve lo que dijo el asesor", async () => {
  assert.equal(await responder(JUAN, "wamid.juan-6", SITIO, { esperaMs: 0 }), "respondido");
  const hist = JSON.stringify(claudeReqs[0].messages);
  assert.match(hist, /Mensaje de un asesor de Cryonox.*soy Carlos de ventas/);
  assert.match(claudeReqs[0].system[1].text, /Un asesor de Cryonox ya participó/);
  assert.match(hist, /<<REG \{\\"ok\\":true,\\"folio\\":\\"C-/);
});

await prueba("respuesta automática del anuncio: no pausa y la IA contesta lo que falta", async () => {
  const L = "5212381850731";
  await post(payloadMensajes(L, [{ id: "wamid.l-1", type: "text", text: { body: "¿Cuál es el precio de la urea?" }, referral: { source_type: "ad", headline: "Anuncio en estados" } }]));
  await post(payloadEco(L, "wamid.l-auto", "La urea viene en garrafa, tambor, tote y granel, ¿cuánta urea usa al mes?", 3));
  let c = (await conv.leer(L))!;
  assert.equal(c.mensajes.at(-1)!.auto, true);
  assert.ok(!conv.pausada(c));
  assert.equal(await responder(L, "wamid.l-1", SITIO, { esperaMs: 0 }), "respondido");
  const req = claudeReqs.at(-1);
  assert.equal(req.messages.at(-1).role, "user");
  assert.match(textoUltimoUser(req), /¿Cuál es el precio de la urea\?[\s\S]*Respuesta automática que WhatsApp ya le mandó[\s\S]*garrafa, tambor, tote y granel/);
  assert.doesNotMatch(req.system[1].text, /Un asesor de Cryonox ya participó/);
  // Si el vendedor ya tomó el chat, un mensaje rápido suyo sigue contando como del vendedor.
  await post(payloadEco(L, "wamid.l-vend", "Soy Luis, le paso precios", 70));
  c = (await conv.leer(L))!;
  assert.ok(!c.mensajes.at(-1)!.auto && conv.pausada(c));
  await post(payloadEco(L, "wamid.l-vend2", "¿Le marco?", 2));
  assert.ok(!(await conv.leer(L))!.mensajes.at(-1)!.auto);
});

await prueba("respuesta automática que llega antes que el mensaje del cliente: queda después, no pausa y la IA contesta", async () => {
  const L = "5212223334455";
  // El aviso de la respuesta automática del anuncio llega primero (sale 1 s después que el mensaje del cliente).
  await post(payloadEco(L, "wamid.p-auto", "Con gusto podemos agendar tu visita, ¿cuál es tu necesidad de carga?", 1));
  let c = (await conv.leer(L))!;
  assert.ok(conv.pausada(c) && !c.mensajes[0].auto);
  await post(payloadMensajes(L, [{ id: "wamid.p-1", type: "text", text: { body: "¿En dónde puedo ver el camión?" }, referral: { source_type: "ad", headline: "Chatea con nosotros" } }]));
  c = (await conv.leer(L))!;
  assert.deepEqual(c.mensajes.map((m) => [m.rol, !!m.auto]), [["cliente", false], ["asesor", true]]);
  assert.ok(!conv.pausada(c));
  assert.deepEqual(disparos.at(-1).body, { waId: L, id: "wamid.p-1" });
  assert.equal(await responder(L, "wamid.p-1", SITIO, { esperaMs: 0 }), "respondido");
  assert.match(textoUltimoUser(claudeReqs.at(-1)), /¿En dónde puedo ver el camión\?[\s\S]*Respuesta automática que WhatsApp ya le mandó/);
  // Un mensaje de un vendedor que ya estaba en el chat no se confunde con respuesta automática.
  const V = "5212223334466";
  await post(payloadEco(V, "wamid.v-1", "Soy Luis de ventas, ¿en qué le ayudo?", -120));
  await post(payloadEco(V, "wamid.v-2", "¿Sigue ahí?", 1));
  await post(payloadMensajes(V, [{ id: "wamid.v-c", type: "text", text: { body: "Sí, ¿qué precio tiene?" } }]));
  c = (await conv.leer(V))!;
  assert.deepEqual(c.mensajes.map((m) => [m.rol, !!m.auto]), [["asesor", false], ["asesor", false], ["cliente", false]]);
  assert.ok(conv.pausada(c));
});

await prueba("marcar atendido en el panel: deja de contar como sin responder hasta que el cliente vuelva a escribir", async () => {
  const L = "5212223334477";
  await post(payloadMensajes(L, [{ id: "wamid.at-1", type: "text", text: { body: "¿Tienen urea en tambor?" }, timestamp: String(Math.floor(Date.now() / 1000) - 600) }]));
  await api("", { accion: "pausar", waId: L });
  let r = await api(`?vista=conversacion&waId=${L}`);
  assert.ok(r.json.conversacion.esperaDesde);
  assert.ok((await api("?vista=sinresponder")).json.conversaciones.some((x: any) => x.waId === L));
  r = await api("", { accion: "atendido", waId: L });
  assert.equal(r.json.esperaDesde, null);
  assert.equal((await api(`?vista=conversacion&waId=${L}`)).json.conversacion.esperaDesde, null);
  assert.ok(!(await api("?vista=sinresponder")).json.conversaciones.some((x: any) => x.waId === L));
  assert.equal((await api("", { accion: "atendido", waId: "5210000000000" })).status, 404);
  // Si vuelve a escribir, cuenta de nuevo (pasados los 3 minutos).
  await post(payloadMensajes(L, [{ id: "wamid.at-2", type: "text", text: { body: "¿Y el filtro de aire?" }, timestamp: String(Math.floor(Date.now() / 1000) + 1) }]));
  const c = (await conv.leer(L))!;
  assert.ok(pantalla.esperandoDesde(c, new Date(Date.now() + 5 * 60 * 1000)));
});

await prueba("al reanudar la IA desde el panel contesta al cliente que quedó esperando", async () => {
  const L = "5212381850731";
  await post(payloadMensajes(L, [{ id: "wamid.l-2", type: "text", text: { body: "Y cuál es su precio y qué otros carros tienen" } }]));
  assert.equal(await responder(L, "wamid.l-2", SITIO, { esperaMs: 0 }), "pausada");
  disparos = [];
  const r = await api("", { accion: "reanudar", waId: L });
  assert.equal(r.json.contestara, true);
  assert.deepEqual(disparos.at(-1).body, { waId: L, id: "wamid.l-2" });
  assert.equal(await responder(L, "wamid.l-2", SITIO, { esperaMs: 0 }), "respondido");
  // Si ya no hay nada pendiente, reanudar no dispara nada.
  await api("", { accion: "pausar", waId: L });
  disparos = [];
  assert.equal((await api("", { accion: "reanudar", waId: L })).json.contestara, false);
  assert.equal(disparos.length, 0);
});

await prueba("marcas de seguimiento: importante, estado del cliente y nota", async () => {
  const L = "5212381850731";
  let r = await api("", { accion: "marcar", waId: L, importante: true });
  assert.equal(r.json.marca.importante, true);
  r = await api("", { accion: "marcar", waId: L, estado: "interes", nota: "  Mandar cotización   de 5 tambores el viernes " });
  assert.deepEqual([r.json.marca.importante, r.json.marca.estado, r.json.marca.nota], [true, "interes", "Mandar cotización de 5 tambores el viernes"]);
  assert.equal((await api("", { accion: "marcar", waId: L, estado: "caliente" })).status, 400);
  assert.equal((await api("", { accion: "marcar", waId: "5210000000000", importante: true })).status, 404);
  // Aparece en la lista del día, en la vista de marcadas y al abrir la conversación.
  const dia = await api(`?vista=conversaciones&fecha=${util.ahoraMX().fecha}`);
  assert.equal(dia.json.conversaciones.find((c: any) => c.waId === L).marca.estado, "interes");
  assert.equal(dia.json.conversaciones.find((c: any) => c.waId === JUAN).marca, null);
  const marcadas = await api("?vista=marcadas");
  assert.equal(marcadas.json.conversaciones.length, 1);
  assert.equal(marcadas.json.conversaciones[0].telefono, "2381850731");
  assert.equal((await api(`?vista=conversacion&waId=${L}`)).json.conversacion.marca.nota, "Mandar cotización de 5 tambores el viernes");
  // Quitar todo borra la marca.
  r = await api("", { accion: "marcar", waId: L, importante: false, estado: "", nota: "" });
  assert.equal(r.json.marca, null);
  assert.equal((await api("?vista=marcadas")).json.conversaciones.length, 0);
});

await prueba("área: toda conversación que atiende la IA es de ventas y es prospecto", async () => {
  const R = "5212225550101";
  await post(payloadMensajes(R, [{ id: "wamid.r-1", type: "text", text: { body: "¿Tienen urea en garrafa?" } }]));
  assert.equal(await responder(R, "wamid.r-1", SITIO, { esperaMs: 0 }), "respondido");
  assert.equal((await conv.leer(R))!.area, "ventas");
  assert.equal((await api("", { accion: "area", waId: R, area: "servicio" })).status, 400);
  assert.ok((await api("?vista=crm")).json.prospectos.some((x: any) => x.waId === R));
});

await prueba("ritmo natural: la respuesta no sale antes del tiempo mínimo", async () => {
  const R = "5212225550303";
  await post(payloadMensajes(R, [{ id: "wamid.r-lento", type: "text", text: { body: "Hola, buenas tardes" } }]));
  const inicio = Date.now();
  assert.equal(await responder(R, "wamid.r-lento", SITIO, { esperaMs: 0, minimoMs: 2500 }), "respondido");
  assert.ok(Date.now() - inicio >= 1400, "esperó hasta completar el tiempo mínimo");
});

await prueba("vista «Sin responder» del panel: mismos chats que cuenta la pantalla", async () => {
  const store = util.almacen();
  const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const guardar = async (waId: string, msgs: { rol: "cliente" | "asesor"; min: number; texto: string }[]) => {
    const c = { ...conv.nueva(waId, hace(msgs[0].min)), mensajes: msgs.map((m, i) => ({ id: `wamid.sr.${waId}.${i}`, rol: m.rol, texto: m.texto, ts: hace(m.min), tipo: "text" })) };
    c.actualizado = hace(msgs.at(-1)!.min);
    await store.setJSON(conv.llaveConv(waId), c);
    await store.setJSON(`idx/${util.ahoraMX().fecha}/${waId}`, conv.resumen(c));
  };
  await guardar("5212225559901", [{ rol: "cliente", min: 30, texto: "Info del EX10" }, { rol: "asesor", min: 25, texto: "Claro" }, { rol: "cliente", min: 20, texto: "¿Tienen crédito?" }]);
  await guardar("5212225559902", [{ rol: "cliente", min: 30, texto: "Info del EX6" }, { rol: "asesor", min: 25, texto: "Claro" }, { rol: "cliente", min: 20, texto: "Muchas gracias" }]);
  const r = await api("?vista=sinresponder");
  const ids = r.json.conversaciones.map((c: any) => c.waId);
  assert.ok(ids.includes("5212225559901"));
  assert.ok(!ids.includes("5212225559902"), "un «gracias» no espera respuesta");
  assert.ok(r.json.conversaciones.every((c: any) => c.esperaDesde && "marca" in c));
});

await prueba("pausa manual desde el panel", async () => {
  const r = await api("", { accion: "pausar", waId: JUAN });
  assert.equal(r.json.pausa.motivo, "panel");
  await post(payloadMensajes(JUAN, [{ id: "wamid.juan-7", type: "text", text: { body: "¿Sigue ahí?" } }]));
  assert.equal(await responder(JUAN, "wamid.juan-7", SITIO, { esperaMs: 0 }), "pausada");
  await api("", { accion: "reanudar", waId: JUAN });
});

const ANA = "5212229876543";
await prueba("imagen: la descarga y se la pasa a Claude", async () => {
  await post(payloadMensajes(ANA, [{ id: "wamid.ana-1", type: "image", image: { id: "media-foto", mime_type: "image/jpeg", caption: "esta pieza" } }], "Ana"));
  assert.equal(await responder(ANA, "wamid.ana-1", SITIO, { esperaMs: 0 }), "respondido");
  const u = claudeReqs[0].messages.at(-1);
  assert.equal(u.content[0].type, "image");
  assert.equal(u.content[0].source.media_type, "image/jpeg");
  assert.equal(u.content[0].source.data, Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"));
  assert.equal(u.content[1].text, "[Imagen: esta pieza]");
  assert.equal(claudeReqs[0].messages[0].role, "user");
});

await prueba("nota de voz y reacción", async () => {
  await post(payloadMensajes(ANA, [{ id: "wamid.ana-2", type: "reaction", reaction: { message_id: "wamid.salida-1", emoji: "👍" } }], "Ana"));
  assert.equal(disparos.length, 0, "una reacción no se contesta");
  await post(payloadMensajes(ANA, [{ id: "wamid.ana-3", type: "audio", audio: { id: "media-audio", voice: true } }], "Ana"));
  assert.equal(await responder(ANA, "wamid.ana-3", SITIO, { esperaMs: 0 }), "respondido");
  assert.match(textoUltimoUser(claudeReqs[0]), /Nota de voz/);
  assert.doesNotMatch(JSON.stringify(claudeReqs[0].messages), /Reaccionó/);
});

const LUIS = "5212225550000";
await prueba("si Claude falla: mensaje de respaldo y aviso, sin repetirlo", async () => {
  modoClaude = "caido";
  await post(payloadMensajes(LUIS, [{ id: "wamid.luis-1", type: "text", text: { body: "precio del QT500" } }], "Luis"));
  assert.equal(await responder(LUIS, "wamid.luis-1", SITIO, { esperaMs: 0 }), "error-ia");
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].body.text.body, RESPALDO);
  const c = (await conv.leer(LUIS))!;
  assert.equal(c.folios.length, 1);
  await post(payloadMensajes(LUIS, [{ id: "wamid.luis-2", type: "text", text: { body: "?" } }], "Luis"));
  assert.equal(await responder(LUIS, "wamid.luis-2", SITIO, { esperaMs: 0 }), "error-ia");
  assert.equal(enviados.length, 1, "el respaldo sale una vez cada 6 h");
  modoClaude = "ok";
  const { json } = await api("?vista=solicitudes");
  const s = json.solicitudes.find((x: any) => x.folio === c.folios[0]);
  assert.equal(s.tipo, "humano");
  assert.match(s.resumen, /La IA no pudo responder/);
  assert.deepEqual(s.aviso, { enviado: false, detalle: "Correo sin configurar" }, "la falla de la IA sí intenta el correo");
});

await prueba("con AVISOS_CORREO=si vuelve el correo por cada prospecto", async () => {
  const { avisar } = await import("../netlify/lib/responder.mts");
  const sol: any = { tipo: "cotizacion", area: "ventas", nombre: "Prueba", folio: "C-0000-0001", creado: new Date().toISOString(), estado: "pendiente" };
  await avisar(sol, SITIO);
  assert.equal(sol.aviso, undefined);
  env.AVISOS_CORREO = "si";
  try {
    await avisar(sol, SITIO);
    assert.deepEqual(sol.aviso, { enviado: false, detalle: "Correo sin configurar" });
  } finally {
    delete env.AVISOS_CORREO;
  }
});

await prueba("interruptor general de la IA", async () => {
  await api("", { accion: "ia", activa: false });
  await post(payloadMensajes(LUIS, [{ id: "wamid.luis-3", type: "text", text: { body: "hola" } }], "Luis"));
  assert.equal(await responder(LUIS, "wamid.luis-3", SITIO, { esperaMs: 0 }), "ia-apagada");
  const r = await api("", { accion: "ia", activa: true });
  assert.equal(r.json.iaActiva, true);
  assert.equal(await responder(LUIS, "wamid.luis-3", SITIO, { esperaMs: 0 }), "respondido");
});

await prueba("ignora mensajes de otro número de la misma cuenta", async () => {
  const p: any = payloadMensajes("5212221110000", [{ type: "text", text: { body: "hola" } }]);
  p.entry[0].changes[0].value.metadata.phone_number_id = "999";
  await post(p);
  assert.equal(await conv.leer("5212221110000"), null);
});

await prueba("panel: estado, conversaciones, resultado del prospecto y contraseña", async () => {
  const est = await api("?vista=estado");
  assert.equal(est.json.whatsapp.ok, true);
  assert.equal(est.json.whatsapp.proveedor, "meta");
  assert.equal(est.json.webhook, `${SITIO}/api/whatsapp`);
  const lista = await api(`?vista=conversaciones&fecha=${util.ahoraMX().fecha}`);
  const j = lista.json.conversaciones.find((x: any) => x.waId === JUAN);
  assert.equal(j.origen, "anuncio");
  assert.equal(j.asesor, true);
  assert.deepEqual(j.folios, [folioJuan]);
  const det = await api(`?vista=conversacion&waId=${JUAN}`);
  assert.equal(det.json.conversacion.enviadosIA, undefined);
  assert.ok(det.json.conversacion.mensajes.length >= 10);
  const llave = (await api("?vista=solicitudes")).json.solicitudes.find((x: any) => x.folio === folioJuan).llave;
  const r = await api("", { accion: "resultado", llave, resultado: "cotizacion" });
  assert.equal(r.json.solicitud.resultado, "cotizacion");
  assert.equal(r.json.solicitud.estado, "atendida");
  assert.equal((await api("", { accion: "resultado", llave, resultado: "visita" })).status, 400);
  const sinPass = await panel(new Request(`${SITIO}/api/panel?vista=estado`), {} as any);
  assert.equal(sinPass.status, 401);
});

await prueba("360dialog: clave en el encabezado, envío con D360-API-KEY y media por su dominio", async () => {
  Object.assign(env, { WA_PROVEEDOR: "360dialog", WA_TOKEN: "d360-key", WA_WEBHOOK_SECRET: "clave-webhook-larga" });
  const cuerpo = Buffer.from("{}");
  const h = (o: Record<string, string>) => new Headers(o);
  assert.equal(wa.firmaValida(h({ "x-clave-webhook": "clave-webhook-larga" }), cuerpo, new URL(SITIO)), true);
  assert.equal(wa.firmaValida(h({ "x-clave-webhook": "otra" }), cuerpo, new URL(SITIO)), false);
  assert.equal(wa.firmaValida(h({}), cuerpo, new URL(`${SITIO}/api/whatsapp?clave=clave-webhook-larga`)), true);
  const r = await wa.enviarTexto(JUAN, "hola");
  assert.equal(r.ok, true);
  assert.equal(enviados[0].url, "https://waba-v2.360dialog.io/messages");
  assert.equal(enviados[0].headers["d360-api-key"], "d360-key");
  assert.deepEqual(wa.configurado(), { ok: true, falta: [] });
});

await prueba("Kapso: firma HMAC en X-Webhook-Signature y envío con X-API-Key", async () => {
  Object.assign(env, { WA_PROVEEDOR: "kapso", WA_TOKEN: "kapso-key" });
  const cuerpo = Buffer.from('{"entry":[]}');
  const firma = createHmac("sha256", env.WA_WEBHOOK_SECRET).update(cuerpo).digest("hex");
  assert.equal(wa.firmaValida(new Headers({ "x-webhook-signature": firma }), cuerpo, new URL(SITIO)), true);
  assert.equal(wa.firmaValida(new Headers({ "x-webhook-signature": "ab" + firma.slice(2) }), cuerpo, new URL(SITIO)), false);
  await wa.enviarTexto(JUAN, "hola");
  assert.equal(enviados[0].url, "https://api.kapso.ai/meta/whatsapp/v24.0/111222333/messages");
  assert.equal(enviados[0].headers["x-api-key"], "kapso-key");
  Object.assign(env, { WA_PROVEEDOR: "meta", WA_TOKEN: "EAAG-token" });
  delete env.WA_WEBHOOK_SECRET;
});

await prueba("Kapso (formato de eventos): mensaje recibido con nota de voz transcrita, eco de la app y lote", async () => {
  Object.assign(env, { WA_PROVEEDOR: "kapso", WA_TOKEN: "kapso-key", WA_WEBHOOK_SECRET: "clave-kapso" });
  const K = "5212223334444";
  const enviarKapso = async (evento: string, cuerpoObj: unknown) => {
    const cuerpo = JSON.stringify(cuerpoObj);
    const firma = createHmac("sha256", "clave-kapso").update(cuerpo).digest("hex");
    return webhook(
      new Request(`${SITIO}/api/whatsapp`, { method: "POST", headers: { "x-webhook-event": evento, "x-webhook-signature": firma }, body: cuerpo }),
      {} as any,
    );
  };
  const conversation = { id: "c1", phone_number: "+52 1 222 333 4444", contact_name: "Pedro Kapso", phone_number_id: "111222333" };
  await enviarKapso("whatsapp.message.received", {
    phone_number_id: "111222333",
    is_new_conversation: true,
    conversation,
    message: { id: "wamid.k-1", timestamp: ts(), type: "audio", from: K, audio: { id: "a1", voice: true }, kapso: { direction: "inbound", origin: "cloud_api", transcript: { text: "quiero un EX10 para materiales" } } },
  });
  let c = (await conv.leer(K))!;
  assert.equal(c.nombre, "Pedro Kapso");
  assert.equal(c.mensajes[0].texto, "[Nota de voz transcrita]: quiero un EX10 para materiales");
  assert.deepEqual(disparos.at(-1).body, { waId: K, id: "wamid.k-1" });
  // El mismo mensaje por el webhook crudo de Meta (tipo "meta" en Kapso) trae el anuncio: no se duplica y se guarda el origen.
  const crudo = payloadMensajes(K, [{ id: "wamid.k-1", type: "audio", audio: { id: "a1", voice: true }, referral: { source_type: "ad", headline: "Chatea con nosotros" } }], "Pedro Kapso");
  const cuerpoCrudo = JSON.stringify(crudo);
  await webhook(
    new Request(`${SITIO}/api/whatsapp`, { method: "POST", headers: { "x-webhook-signature": createHmac("sha256", "clave-kapso").update(cuerpoCrudo).digest("hex") }, body: cuerpoCrudo }),
    {} as any,
  );
  c = (await conv.leer(K))!;
  assert.equal(c.mensajes.length, 1);
  assert.equal(c.origen?.tipo, "anuncio");
  // Mensaje que mandó la IA por la API: no pausa.
  await enviarKapso("whatsapp.message.sent", { phone_number_id: "111222333", conversation, message: { id: "wamid.k-ia", to: K, type: "text", text: { body: "Hola" }, kapso: { direction: "outbound", origin: "cloud_api" } } });
  assert.equal((await conv.leer(K))!.mensajes.length, 1);
  // Mensaje del vendedor desde la app: se guarda y pausa la IA.
  await enviarKapso("whatsapp.message.sent", { phone_number_id: "111222333", conversation, message: { id: "wamid.k-app", to: K, timestamp: String(Number(ts()) + 60), type: "text", text: { body: "Le marco en 5 min" }, kapso: { direction: "outbound", origin: "business_app" } } });
  c = (await conv.leer(K))!;
  assert.equal(c.mensajes.at(-1)!.rol, "asesor");
  assert.ok(conv.pausada(c));
  // Lote con dos mensajes
  await enviarKapso("whatsapp.message.received", {
    type: "whatsapp.message.received",
    batch: true,
    data: [
      { phone_number_id: "111222333", conversation: { ...conversation, phone_number: "5212226667777" }, message: { id: "wamid.k-2", from: "5212226667777", type: "text", text: { body: "uno" }, kapso: { direction: "inbound" } } },
      { phone_number_id: "111222333", conversation: { ...conversation, phone_number: "5212226667777" }, message: { id: "wamid.k-3", from: "5212226667777", type: "text", text: { body: "dos" }, kapso: { direction: "inbound" } } },
    ],
  });
  assert.equal((await conv.leer("5212226667777"))!.mensajes.length, 2);

  // Caso real: Kapso manda el número como 52 + 10 dígitos y Meta como 521 + 10 dígitos, y la IA contestaba dos veces.
  disparos = [];
  const T = ts();
  await enviarKapso("whatsapp.message.received", {
    phone_number_id: "111222333",
    conversation: { ...conversation, phone_number: "+52 222 555 1212" },
    message: { id: "wamid.dup-1", timestamp: T, type: "text", from: "522225551212", text: { body: "Hola estoy interesado en urea" }, kapso: { direction: "inbound", origin: "cloud_api" } },
  });
  const crudo2 = JSON.stringify(payloadMensajes("5212225551212", [{ id: "wamid.dup-1", type: "text", text: { body: "Hola estoy interesado en urea" }, timestamp: T }], "Dup"));
  await webhook(
    new Request(`${SITIO}/api/whatsapp`, { method: "POST", headers: { "x-webhook-signature": createHmac("sha256", "clave-kapso").update(crudo2).digest("hex") }, body: crudo2 }),
    {} as any,
  );
  assert.equal(await conv.leer("522225551212"), null, "no se abre una segunda conversación");
  assert.equal((await conv.leer("5212225551212"))!.mensajes.length, 1);
  assert.equal(disparos.length, 1, "la IA contesta una sola vez");
  // Y si el mismo texto llega con otro id a la misma hora, tampoco se duplica.
  await enviarKapso("whatsapp.message.received", {
    phone_number_id: "111222333",
    conversation,
    message: { id: "kapso-otro-id", timestamp: T, type: "text", from: "5212225551212", text: { body: "Hola estoy interesado en urea" }, kapso: { direction: "inbound" } },
  });
  assert.equal((await conv.leer("5212225551212"))!.mensajes.length, 1);
  assert.equal(disparos.length, 1);
  Object.assign(env, { WA_PROVEEDOR: "meta", WA_TOKEN: "EAAG-token" });
  delete env.WA_WEBHOOK_SECRET;
});

await prueba("no contesta mensajes viejos ni los importados del historial", async () => {
  const V = "5212228889999";
  const viejo = String(Math.floor(Date.now() / 1000) - 5 * 3600);
  await post(payloadMensajes(V, [{ id: "wamid.viejo", type: "text", text: { body: "hola de hace rato" }, timestamp: viejo }], "Viejo"));
  assert.equal((await conv.leer(V))!.mensajes.length, 1);
  assert.equal(disparos.length, 0);
  Object.assign(env, { WA_PROVEEDOR: "kapso", WA_TOKEN: "kapso-key", WA_WEBHOOK_SECRET: "clave-kapso" });
  const cuerpo = JSON.stringify({ phone_number_id: "111222333", conversation: { phone_number: "5212228880000" }, message: { id: "wamid.hist", from: "5212228880000", type: "text", text: { body: "viejo" }, kapso: { direction: "inbound", origin: "history_sync" } } });
  await webhook(
    new Request(`${SITIO}/api/whatsapp`, { method: "POST", headers: { "x-webhook-event": "whatsapp.message.received", "x-webhook-signature": createHmac("sha256", "clave-kapso").update(cuerpo).digest("hex") }, body: cuerpo }),
    {} as any,
  );
  assert.equal(await conv.leer("5212228880000"), null);
  Object.assign(env, { WA_PROVEEDOR: "meta", WA_TOKEN: "EAAG-token" });
  delete env.WA_WEBHOOK_SECRET;
});

await prueba("una escritura con versión vieja no pisa la conversación", async () => {
  const W = "5212227778888";
  await post(payloadMensajes(W, [{ id: "wamid.sim-0", type: "text", text: { body: "m0" } }], "Sim"));
  const store = util.almacen();
  const etagVieja = (await store.list({ prefix: `wa/${W}` })).blobs[0].etag;
  await post(payloadMensajes(W, [{ id: "wamid.sim-1", type: "text", text: { body: "m1" } }], "Sim"));
  const r = await store.setJSON(`wa/${W}`, { pisada: true }, { onlyIfMatch: etagVieja });
  assert.equal(r.modified, false);
  assert.equal((await conv.leer(W))!.mensajes.length, 2);
});

// ---------- CRM ----------
const crm = await import("../netlify/lib/crm.mts");

async function apiCon(clave: string, qs: string, body?: unknown) {
  const req = new Request(`${SITIO}/api/panel${qs}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${clave}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const r = await panel(req, { site: { url: SITIO } } as any);
  return { status: r.status, json: (await r.json()) as any };
}

await prueba("CRM: calificación A, B y C", () => {
  const base = crm.perfilVacio();
  assert.equal(crm.calificar(base), "");
  assert.equal(crm.calificar({ ...base, unidades: 1200, plazoMeses: 0, decisor: "el dueño" }), "A");
  assert.equal(crm.calificar({ ...base, flota: 15, plazoMeses: 1, decisor: "gerente de flota" }), "A");
  assert.equal(crm.calificar({ ...base, unidades: 1200, plazoMeses: 0 }), "B");
  assert.equal(crm.calificar({ ...base, unidades: 40, plazoMeses: 0 }), "B");
  assert.equal(crm.calificar({ ...base, flota: 5 }), "B");
  assert.equal(crm.calificar({ ...base, unidades: 60, pago: "credito" }), "C");
  assert.deepEqual(crm.validarPerfil({ unidades: "2", flota: -1, pago: "arrendamiento", segmento: "flotilla", plazoMeses: 200 }), { segmento: "flotilla", unidades: 2, plazoMeses: 60 });
  assert.deepEqual(crm.perfilDesdeIA({ litrosMes: 400, presentacion: "tambor", unidadesDiesel: 8, proveedorActual: "X", giro: "Fletes" }), {
    unidades: 400,
    modelo: "tambor",
    flota: 8,
    flotaMarca: "X",
    uso: "Fletes",
  });
});

await prueba("CRM: la cotización de ventas crea el prospecto, lo asigna por turno y el aviso dice a quién le toca", async () => {
  const { json } = await api("?vista=crm");
  const p = json.prospectos.find((x: any) => x.waId === JUAN);
  assert.ok(p, "no se creó el prospecto de Juan");
  assert.equal(p.vendedor, "yared"); // el primero del turno
  assert.equal(p.nombre, "Juan Pérez");
  assert.equal(p.empresa, "Fletes Pérez");
  assert.equal(p.fuente, "whatsapp");
  assert.equal(p.etapa, "cotizacion"); // pidió cotización y el equipo marcó «Cotización enviada»
  const sol = (await api("?vista=solicitudes")).json.solicitudes.find((x: any) => x.folio === folioJuan);
  assert.equal(sol.vendedor, "yared");
  const ficha = (await api(`?vista=prospecto&id=${p.id}`)).json.prospecto;
  assert.ok(ficha.folios.includes(folioJuan));
  assert.ok(ficha.actividad.some((a: any) => /Asignado por turno a Yared/.test(a.texto)));
  assert.equal((await conv.leer(JUAN))!.prospecto, p.id);
});

const SOFIA = "5212223336666";
await prueba("CRM: el marcador PERFIL llena la ficha, la califica y la IA ve lo que ya se sabe", async () => {
  await post(payloadMensajes(SOFIA, [{ id: "wamid.sofia-1", type: "text", text: { body: "hola, tengo 12 tractos y gasto unos 1200 litros" } }], "Sofi"));
  assert.equal(await responder(SOFIA, "wamid.sofia-1", SITIO, { esperaMs: 0 }), "respondido");
  assert.doesNotMatch(enviados[0].body.text.body, /PERFIL|<</);
  const c = (await conv.leer(SOFIA))!;
  const p = (await crm.leerProspecto(c.prospecto!))!;
  assert.ok(["yared", "ricardo"].includes(p.vendedor), "asignado por turno");
  assert.equal(p.nombre, "Sofía Ruiz"); // cambia el nombre del perfil de WhatsApp por el real
  assert.equal(p.empresa, "Mudanzas Sol");
  assert.equal(p.perfil.flota, 12);
  assert.equal(p.perfil.unidades, 1200);
  assert.equal(p.perfil.modelo, "tote");
  assert.equal(p.perfil.pago, "contado");
  assert.equal(p.municipio, "Cuautlancingo");
  assert.equal(crm.calificacionDe(p), "A");
  assert.equal(p.etapa, "calificado");
  // En el siguiente mensaje la IA recibe los datos ya registrados.
  await post(payloadMensajes(SOFIA, [{ id: "wamid.sofia-2", type: "text", text: { body: "¿y el precio?" } }], "Sofi"));
  claudeReqs = [];
  await responder(SOFIA, "wamid.sofia-2", SITIO, { esperaMs: 0 });
  assert.match(JSON.stringify(claudeReqs[0]), /Datos del prospecto ya registrados: nombre: Sofía Ruiz; empresa: Mudanzas Sol; municipio: Cuautlancingo/);
  assert.match(JSON.stringify(claudeReqs[0]), /consumo: 1,200 L al mes/);
  // Un solo prospecto por número.
  const todos = (await api("?vista=crm")).json.prospectos.filter((x: any) => x.telefono === "2223336666");
  assert.equal(todos.length, 1);
});

await prueba("CRM: claves por vendedor, alta manual, reasignar, siguiente paso y turno", async () => {
  env.CLAVES_VENDEDORES = "ricardo:clave-ricardo-123, yared:clave-yared-456,pedro:otra";
  assert.equal((await apiCon("clave-mala", "?vista=estado")).status, 401);
  assert.equal((await apiCon("otra", "?vista=estado")).status, 401); // pedro no está en la lista de vendedores
  const est = await apiCon("clave-ricardo-123", "?vista=estado");
  assert.equal(est.json.yo.id, "ricardo");
  assert.equal(est.json.clavesVendedores, 2);
  assert.equal((await api("?vista=estado")).json.yo.id, "equipo");

  const alta = await apiCon("clave-ricardo-123", "", {
    accion: "prospecto-alta",
    datos: { nombre: "Laura Méndez", empresa: "Agro Atlixco", telefono: "222 555 1234", fuente: "denue" },
    perfil: { segmento: "flotilla", unidades: 5 },
    nota: "Sacado del DENUE, tiene 3 tractos",
  });
  assert.equal(alta.status, 200, JSON.stringify(alta.json));
  const p = alta.json.prospecto;
  assert.equal(p.vendedor, "ricardo");
  assert.equal(p.etapa, "identificado");
  assert.equal(p.telefono, "2225551234");
  assert.deepEqual(p.perfilManual, ["segmento", "unidades"]);
  const dup = await apiCon("clave-yared-456", "", { accion: "prospecto-alta", datos: { nombre: "Otra", telefono: "2225551234" } });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.id, p.id);
  assert.equal((await apiCon("clave-ricardo-123", "", { accion: "prospecto-alta", datos: { empresa: "X", telefono: "12345" } })).status, 400);

  const ed = await apiCon("clave-ricardo-123", "", {
    accion: "prospecto-editar",
    id: p.id,
    etapa: "contactado",
    vendedor: "yared",
    siguiente: { fecha: "2026-12-01", texto: "Llevar una garrafa de muestra" },
    nota: "Le interesa para enero",
  });
  assert.equal(ed.status, 200);
  const e = ed.json.prospecto;
  assert.equal(e.etapa, "contactado");
  assert.equal(e.vendedor, "yared");
  assert.deepEqual(e.siguiente, { fecha: "2026-12-01", texto: "Llevar una garrafa de muestra" });
  const textos = e.actividad.map((a: any) => `${a.quien}: ${a.texto}`).join("\n");
  assert.match(textos, /Ricardo Del Castillo: Lo pasó a Yared Del Castillo/);
  assert.match(textos, /Ricardo Del Castillo: Le interesa para enero/);
  assert.equal((await apiCon("clave-ricardo-123", "", { accion: "prospecto-editar", id: p.id, etapa: "otra" })).status, 400);
  assert.equal((await apiCon("clave-ricardo-123", "", { accion: "prospecto-editar", id: "m0000nada", etapa: "ganado" })).status, 404);

  // Si después escribe por WhatsApp (con el 1 de los números viejos), es el mismo prospecto: la IA no cambia lo que corrigió el vendedor.
  const LAURA = "5212225551234";
  await post(payloadMensajes(LAURA, [{ id: "wamid.laura-1", type: "text", text: { body: "hola, somos de agro atlixco" } }], "Lau"));
  await responder(LAURA, "wamid.laura-1", SITIO, { esperaMs: 0 });
  const l = (await crm.leerProspecto(p.id))!;
  assert.equal((await conv.leer(LAURA))!.prospecto, p.id);
  assert.equal(l.perfil.unidades, 5);
  assert.equal(l.perfil.plazoMeses, 1);
  assert.equal(l.perfil.pago, "contado");
  assert.equal(l.etapa, "calificado");
  assert.equal(l.vendedor, "yared");
  assert.equal(l.nombre, "Laura Méndez");
  assert.equal((await api("?vista=crm")).json.prospectos.filter((x: any) => x.telefono === "2225551234").length, 1);

  // Turno: Yared sale de turno; solo queda Ricardo.
  const t = await apiCon("clave-yared-456", "", { accion: "turno", vendedor: "yared", enTurno: false });
  assert.equal(t.json.vendedores.find((v: any) => v.id === "yared").enTurno, false);
  assert.equal(t.json.siguienteTurno, "ricardo");
  assert.equal(crm.quienSigue({ ultimo: "ricardo", fuera: ["yared"] }), "ricardo");
  assert.equal(crm.quienSigue({ ultimo: "yared", fuera: ["yared", "ricardo"] }), "");
  await apiCon("clave-yared-456", "", { accion: "turno", vendedor: "yared", enTurno: true });

  // El celular que activa avisos con la clave de un vendedor queda ligado a él.
  const sus = { endpoint: "https://fcm.googleapis.com/fcm/send/abc123", keys: { p256dh: "BPk1x", auth: "aut0" } };
  await apiCon("clave-ricardo-123", "", { accion: "push-alta", suscripcion: sus, areas: ["ventas"], nombre: "iPhone" });
  const { llaveDispositivo } = await import("../netlify/lib/push.mts");
  const disp = (await util.almacen().get(llaveDispositivo(sus.endpoint), { type: "json" })) as any;
  assert.equal(disp.vendedor, "ricardo");
  await util.almacen().delete(llaveDispositivo(sus.endpoint));
  delete env.CLAVES_VENDEDORES;
});

await prueba("CRM: el resultado de la solicitud y la marca de la conversación mueven la etapa", async () => {
  const llave = (await api("?vista=solicitudes")).json.solicitudes.find((x: any) => x.folio === folioJuan).llave;
  await api("", { accion: "resultado", llave, resultado: "venta" });
  const juan = (await api("?vista=crm")).json.prospectos.find((x: any) => x.waId === JUAN);
  assert.equal(juan.etapa, "ganado");
  await api("", { accion: "marcar", waId: SOFIA, estado: "sin_interes" });
  const s = (await crm.leerProspecto((await conv.leer(SOFIA))!.prospecto!))!;
  assert.equal(s.etapa, "perdido");
  assert.equal(s.motivoPerdida, "Sin interés");
});

await prueba("CRM: importar las solicitudes de ventas que ya había (sin duplicar)", async () => {
  const sol = {
    folio: "C-0111-1234",
    creado: new Date(Date.now() - 5 * 86400e3).toISOString(),
    estado: "atendida",
    resultado: "cotizacion",
    tipo: "cotizacion",
    area: "ventas",
    nombre: "Pedro Vieyra",
    empresa: "Materiales Vieyra",
    telefono: "2229990000",
    waId: "5212229990000",
    interes: "EX10",
    unidad: "",
    fecha: "",
    hora: "",
    resumen: "",
    origen: { tipo: "organico" },
  } as any;
  await util.almacen().setJSON(util.llaveSolicitud(sol), sol);
  const r1 = await api("", { accion: "crm-importar" });
  assert.ok(r1.json.creados >= 1); // también el aviso de respaldo de ventas de una prueba anterior
  const p = (await api("?vista=crm")).json.prospectos.find((x: any) => x.telefono === "2229990000");
  assert.equal(p.etapa, "cotizacion");
  assert.equal(p.empresa, "Materiales Vieyra");
  const r2 = await api("", { accion: "crm-importar" });
  assert.equal(r2.json.creados, 0);
  assert.equal(r2.json.actualizados, 0);
});

// ---------- Campañas, avisos de entrega, bajas y contestar desde el panel ----------
/** Los prospectos del embudo que salieron de los teléfonos de las listas de prueba (222 111 000x). */
const enEmbudo = (prospectos: any[]) => prospectos.filter((x) => /^222111000/.test(x.telefono));
const camp = await import("../netlify/lib/campanas.mts");

function payloadEstados(estados: { id: string; status: string; recipient_id: string; errors?: any[] }[]) {
  return {
    object: "whatsapp_business_account",
    entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: "111222333" }, statuses: estados.map((e) => ({ timestamp: ts(), ...e })) } }] }],
  };
}

let idCamp = "";
await prueba("campaña: crear con la lista y descartar lo inválido, sin meter la lista al embudo", async () => {
  const r = await api("", {
    accion: "campana-crear",
    nombre: "Talleres prueba",
    plantilla: "auto",
    filas: [
      { nombre: "Mario López", empresa: "Taller López", telefono: "222 111 0001", municipio: "Amozoc" },
      { nombre: "", empresa: "Transportes del Valle", telefono: "+52 1 222 111 0002" },
      { nombre: "Rosa", empresa: "", telefono: "2221110003" },
      { nombre: "Sin teléfono", empresa: "", telefono: "123" },
      { nombre: "", empresa: "", telefono: "2221110009" },
      { nombre: "Repetido", empresa: "", telefono: "2221110001" },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  idCamp = r.json.campana.id;
  assert.equal(r.json.campana.total, 3);
  assert.equal(r.json.campana.estado, "lista");
  assert.deepEqual(r.json.descartadas.map((d: any) => d.motivo), ["teléfono inválido", "sin nombre ni empresa", "repetido"]);
  assert.equal(r.json.prospectosNuevos, 0);
  assert.equal(enEmbudo((await api("?vista=crm")).json.prospectos).length, 0, "la lista de una campaña no entra al embudo");
  assert.equal((await api("", { accion: "campana-crear", filas: [{ nombre: "X", telefono: "1" }] })).status, 400);
  const lista = await api("?vista=campanas");
  assert.equal(lista.json.campanas[0].cuenta.pendiente, 3);
  assert.equal(lista.json.limiteDia, 200);
  assert.deepEqual(lista.json.plantillas.map((x: any) => x.nombre), ["cryonox_presentacion_urea_contacto", "cryonox_presentacion_urea_empresa"]);
});

await prueba("campaña: manda la plantilla correcta a cada contacto y lo deja en su conversación, no en el embudo", async () => {
  const r = await api("", { accion: "campana-enviar", id: idCamp });
  assert.equal(r.status, 200);
  assert.equal(r.json.campana.estado, "enviando");
  assert.equal(await camp.enviarCampana(idCamp, SITIO, { pausaMs: 0 }), "terminada");
  const plantillas = enviados.filter((e) => e.body?.type === "template");
  assert.equal(plantillas.length, 3);
  const [a, b, c] = plantillas.map((e) => e.body);
  assert.deepEqual([a.to, a.template.name, a.template.language.code], ["522221110001", "cryonox_presentacion_urea_contacto", "es_MX"]);
  assert.deepEqual(a.template.components, [
    { type: "header", parameters: [{ type: "image", image: { link: `${SITIO}/img/whatsapp-urea.jpg` } }] },
    { type: "body", parameters: [{ type: "text", text: "Mario López" }] },
  ]);
  assert.deepEqual([b.template.name, b.template.components[1].parameters[0].text], ["cryonox_presentacion_urea_empresa", "Transportes del Valle"]);
  assert.deepEqual([c.template.name, c.template.components[1].parameters[0].text], ["cryonox_presentacion_urea_contacto", "Rosa"]);
  // La conversación queda con el número como lo regresa WhatsApp (521…) y con el texto de la plantilla.
  const cv = (await conv.leer("5212221110001"))!;
  assert.equal(cv.mensajes[0].tipo, "plantilla");
  assert.equal(cv.mensajes[0].campana, idCamp);
  assert.equal(cv.mensajes[0].estado, "enviado");
  assert.match(cv.mensajes[0].texto, /^Hola Mario López, le saluda \*Cryonox\*/);
  const k = (await camp.leerCampana(idCamp))!;
  assert.equal(k.estado, "terminada");
  assert.deepEqual(k.destinatarios.map((d) => [d.estado, d.waId]), [["enviado", "5212221110001"], ["enviado", "5212221110002"], ["enviado", "5212221110003"]]);
  assert.equal(cv.prospecto, undefined, "mandar la plantilla no liga la conversación a ningún prospecto");
  assert.equal(enEmbudo((await api("?vista=crm")).json.prospectos).length, 0, "nadie de la lista está en el embudo hasta que contesta");
  // Lo que decía la lista queda guardado con su teléfono, para cuando conteste.
  const guardado: any = await util.almacen().get("contactado/2221110001", { type: "json" });
  assert.deepEqual([guardado.campana, guardado.nombre, guardado.empresa, guardado.municipio], ["Talleres prueba", "Mario López", "Taller López", "Amozoc"]);
  assert.equal(await camp.enviadosHoy(), 3);
});

await prueba("campaña: avisos de entregado y leído (y de mensaje fallido)", async () => {
  const k = (await camp.leerCampana(idCamp))!;
  const [d1, d2] = k.destinatarios;
  await post(payloadEstados([{ id: d1.msgId!, status: "delivered", recipient_id: d1.waId! }]));
  await post(payloadEstados([{ id: d1.msgId!, status: "read", recipient_id: d1.waId! }]));
  await post(payloadEstados([{ id: d1.msgId!, status: "delivered", recipient_id: d1.waId! }])); // llega tarde: no regresa
  await post(payloadEstados([{ id: d2.msgId!, status: "failed", recipient_id: d2.waId!, errors: [{ code: 131049, title: "Not delivered", error_data: { details: "Meta chose not to deliver" } }] }]));
  const x = (await camp.leerCampana(idCamp))!;
  assert.deepEqual([x.destinatarios[0].estado, x.destinatarios[1].estado], ["leido", "fallido"]);
  assert.equal(x.destinatarios[1].error, "Meta chose not to deliver");
  assert.equal((await conv.leer(d1.waId!))!.mensajes[0].estado, "leido");
  assert.equal((await conv.leer(d2.waId!))!.mensajes[0].estado, "fallido");
});

await prueba("campaña: contesta «Quiero precios» → la IA sabe de qué empresa es y entra al embudo con los datos de la lista", async () => {
  const W = "5212221110001";
  await post(payloadMensajes(W, [{ id: "wamid.btn-1", type: "button", button: { text: "Quiero precios", payload: "Quiero precios" } }], "Mario"));
  assert.deepEqual(disparos.at(-1).body, { waId: W, id: "wamid.btn-1" });
  assert.equal((await camp.leerCampana(idCamp))!.destinatarios[0].estado, "respondio");
  assert.equal(await responder(W, "wamid.btn-1", SITIO, { esperaMs: 0 }), "respondido");
  const req = claudeReqs.at(-1);
  assert.match(req.system[1].text, /empezó con el mensaje de presentación de campaña/);
  assert.doesNotMatch(req.system[1].text, /primer mensaje de la conversación/);
  assert.match(JSON.stringify(req.messages), /Mensaje de presentación que Cryonox le mandó a esta persona por campaña/);
  assert.equal(req.messages[0].role, "user", "la plática empieza con una línea del cliente");
  assert.match(req.system[1].text, /de la lista de la campaña\): nombre: Mario López; empresa: Taller López; municipio: Amozoc\./, "la IA sabe de qué empresa es aunque todavía no esté en el embudo");
  const todos = enEmbudo((await api("?vista=crm")).json.prospectos);
  assert.deepEqual(todos.map((x: any) => x.telefono), ["2221110001"], "solo entra quien contestó");
  const p = todos[0];
  assert.ok(["yared", "ricardo"].includes(p.vendedor), "al contestar se asigna por turno, con la regla de siempre");
  assert.deepEqual([p.fuente, p.etapa, p.nombre, p.empresa, p.waId], ["campana", "contactado", "Mario López", "Taller López", W], "entra con los datos de la lista, no con el nombre del perfil");
  const ficha = (await api(`?vista=prospecto&id=${p.id}`)).json.prospecto;
  assert.equal(ficha.municipio, "Amozoc");
  assert.ok(ficha.actividad.some((a: any) => /Llegó por WhatsApp: contestó la campaña «Talleres prueba»\. Asignado por turno a /.test(a.texto)));
  assert.equal((await conv.leer(W))!.prospecto, p.id, "la conversación queda ligada al prospecto");
  // El segundo mensaje ya usa la ficha del embudo y no crea otro prospecto.
  await post(payloadMensajes(W, [{ id: "wamid.btn-1b", type: "text", text: { body: "¿y cuánto cuesta la garrafa?" } }], "Mario"));
  assert.equal(await responder(W, "wamid.btn-1b", SITIO, { esperaMs: 0 }), "respondido");
  assert.match(claudeReqs.at(-1).system[1].text, /Datos del prospecto ya registrados: nombre: Mario López; empresa: Taller López; municipio: Amozoc/);
  assert.equal(enEmbudo((await api("?vista=crm")).json.prospectos).length, 1);
});

await prueba("campaña: «No me interesa» da de baja, contesta una vez, no llama a la IA y la siguiente campaña lo salta", async () => {
  const W = "5212221110003";
  await post(payloadMensajes(W, [{ id: "wamid.btn-2", type: "button", button: { text: "No me interesa", payload: "No me interesa" } }], "Rosa"));
  assert.equal(disparos.length, 0, "la IA no contesta");
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].body.text.body, camp.TEXTO_BAJA);
  const c = (await conv.leer(W))!;
  assert.ok(c.baja);
  assert.equal(await camp.estaDeBaja("2221110003"), true);
  assert.equal((await camp.leerCampana(idCamp))!.destinatarios[2].estado, "baja");
  assert.equal((await api("?vista=crm")).json.prospectos.find((x: any) => x.telefono === "2221110003"), undefined, "quien no tiene interés no entra al embudo");
  // Si lo vuelve a tocar, no se le contesta otra vez.
  await post(payloadMensajes(W, [{ id: "wamid.btn-3", type: "button", button: { text: "No me interesa" } }], "Rosa"));
  assert.equal(enviados.length, 1);
  // Una campaña nueva con el mismo número lo marca como baja desde el principio, y no repite a quien ya la recibió.
  const r = await api("", { accion: "campana-crear", nombre: "Segunda", filas: [{ nombre: "Rosa", telefono: "2221110003" }, { nombre: "Mario", telefono: "2221110001" }, { nombre: "Nuevo", telefono: "2221110004" }] });
  const id2 = r.json.campana.id;
  assert.equal(r.json.campana.cuenta.baja, 1);
  await api("", { accion: "campana-enviar", id: id2 });
  enviados = [];
  assert.equal(await camp.enviarCampana(id2, SITIO, { pausaMs: 0 }), "terminada");
  const k = (await camp.leerCampana(id2))!;
  assert.deepEqual(k.destinatarios.map((d) => d.estado), ["baja", "omitido", "enviado"]);
  assert.match(k.destinatarios[1].error!, /Ya recibió la presentación \(Talleres prueba\)/);
  assert.equal(enviados.filter((e) => e.body?.type === "template").length, 1);
  // Quitar la baja desde el panel.
  assert.equal((await api("", { accion: "baja-quitar", waId: W })).status, 200);
  assert.equal(await camp.estaDeBaja("2221110003"), false);
});

await prueba("campaña: programar el envío, quitarlo, y arrancarlo solo a la hora", async () => {
  const r = await api("", { accion: "campana-crear", nombre: "Prueba lunes", filas: [{ empresa: "Fletes Uno", telefono: "2221110201" }, { empresa: "Fletes Dos", telefono: "2221110202" }] });
  const id = r.json.campana.id;
  const lunes = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
  assert.equal((await api("", { accion: "campana-programar", id, cuando: new Date(Date.now() - 60000).toISOString() })).status, 400, "no en el pasado");
  assert.equal((await api("", { accion: "campana-programar", id, cuando: "mañana" })).status, 400);
  const p = await api("", { accion: "campana-programar", id, cuando: lunes });
  assert.equal(p.status, 200);
  assert.equal(p.json.campana.programada, lunes);
  assert.match(p.json.campana.nota, /^Se manda sola el .+ \(la programó Equipo\)\.$/);
  // Antes de la hora no arranca.
  const disparadas: string[] = [];
  const disparar = async (_o: string, _s: string, cid: string) => (disparadas.push(cid), true);
  assert.deepEqual(await camp.lanzarProgramadas(SITIO, "x", Date.now(), disparar), []);
  // Quitar la programación.
  assert.equal((await api("", { accion: "campana-programar", id, cuando: null })).json.campana.programada, undefined);
  assert.deepEqual(await camp.lanzarProgramadas(SITIO, "x", Date.parse(lunes) + 1000, disparar), []);
  // Programar otra vez y llegar a la hora: arranca una sola vez.
  await api("", { accion: "campana-programar", id, cuando: lunes });
  assert.deepEqual(await camp.lanzarProgramadas(SITIO, "x", Date.parse(lunes) + 1000, disparar), [id]);
  assert.deepEqual(await camp.lanzarProgramadas(SITIO, "x", Date.parse(lunes) + 2000, disparar), []);
  assert.deepEqual(disparadas, [id]);
  const c = (await camp.leerCampana(id))!;
  assert.deepEqual([c.estado, c.programada], ["enviando", undefined]);
  assert.match(c.nota, /^Envío programado del .+ \(lo programó Equipo\)\.$/);
  // Mientras se manda ya no se puede programar.
  assert.equal((await api("", { accion: "campana-programar", id, cuando: lunes })).status, 409);
  enviados = [];
  assert.equal(await camp.enviarCampana(id, SITIO, { pausaMs: 0 }), "terminada");
  assert.equal(enviados.filter((e) => e.body?.type === "template").length, 2);
  // Si no arranca el envío, queda en pausa con aviso.
  const r2 = await api("", { accion: "campana-crear", nombre: "Falla", filas: [{ empresa: "Fletes Tres", telefono: "2221110203" }] });
  await api("", { accion: "campana-programar", id: r2.json.campana.id, cuando: lunes });
  assert.deepEqual(await camp.lanzarProgramadas(SITIO, "x", Date.parse(lunes) + 1000, async () => false), []);
  const c2 = (await camp.leerCampana(r2.json.campana.id))!;
  assert.deepEqual([c2.estado, c2.programada], ["pausada", undefined]);
  assert.match(c2.nota, /No se pudo arrancar el envío programado/);
  assert.equal(camp.fechaCorta("2026-11-30T16:00:00.000Z"), "lun 30 nov, 10:00");
});

await prueba("campaña: un «no me interesa» escrito a media plática lo atiende la IA (no es baja)", async () => {
  const W = "5212221110001";
  await post(payloadMensajes(W, [{ id: "wamid.txt-ni", type: "text", text: { body: "No me interesa el tote" } }], "Mario"));
  await post(payloadMensajes(W, [{ id: "wamid.txt-ni2", type: "text", text: { body: "no me interesa" } }], "Mario"));
  assert.equal(disparos.length, 2);
  assert.equal(await camp.estaDeBaja("2221110001"), false);
});

await prueba("campaña: si la IA registra «Pidió baja», ya no recibe campañas", async () => {
  const W = "5212221110005";
  await post(payloadMensajes(W, [{ id: "wamid.rosa-1", type: "text", text: { body: "ya no me escriban por favor" } }], "Rosa"));
  assert.equal(await responder(W, "wamid.rosa-1", SITIO, { esperaMs: 0 }), "respondido");
  assert.equal(await camp.estaDeBaja("2221110005"), true);
  assert.equal(enviados.filter((e) => e.body?.text?.body === camp.TEXTO_BAJA).length, 0, "la IA ya lo confirmó; no se manda otro mensaje");
  assert.equal((await api("?vista=crm")).json.prospectos.find((x: any) => x.telefono === "2221110005"), undefined, "quien pide baja sin estar en el embudo no entra");
  assert.equal((await conv.leer(W))!.prospecto, undefined);
});

await prueba("campaña: si el teléfono ya estaba en el embudo, se liga a ese prospecto y no se duplica", async () => {
  const alta = await api("", { accion: "prospecto-alta", datos: { nombre: "Hugo Paz", empresa: "Fletes Paz", telefono: "2221110006", fuente: "calle" }, nota: "Lo visité en su patio" });
  assert.equal(alta.status, 200, JSON.stringify(alta.json));
  const id = alta.json.prospecto.id;
  const r = await api("", { accion: "campana-crear", nombre: "Ya estaba", filas: [{ nombre: "Hugo", empresa: "Otra razón social", telefono: "2221110006" }] });
  await api("", { accion: "campana-enviar", id: r.json.campana.id });
  assert.equal(await camp.enviarCampana(r.json.campana.id, SITIO, { pausaMs: 0 }), "terminada");
  let ficha = (await api(`?vista=prospecto&id=${id}`)).json.prospecto;
  assert.deepEqual([ficha.etapa, ficha.waId, ficha.fuente], ["contactado", "5212221110006", "calle"], "el envío se anota en el prospecto que ya existía, como antes");
  assert.ok(ficha.actividad.some((a: any) => /Se le mandó el mensaje de presentación \(campaña «Ya estaba»\)/.test(a.texto)));
  const W = "5212221110006";
  await post(payloadMensajes(W, [{ id: "wamid.hugo-1", type: "button", button: { text: "Quiero precios" } }], "Hugo P"));
  assert.equal(await responder(W, "wamid.hugo-1", SITIO, { esperaMs: 0 }), "respondido");
  assert.match(claudeReqs.at(-1).system[1].text, /Datos del prospecto ya registrados: nombre: Hugo Paz; empresa: Fletes Paz/, "la IA usa la ficha del embudo, no la lista");
  const mismos = (await api("?vista=crm")).json.prospectos.filter((x: any) => x.telefono === "2221110006");
  assert.deepEqual(mismos.map((x: any) => [x.id, x.fuente, x.empresa]), [[id, "calle", "Fletes Paz"]], "no se duplica ni se le cambian los datos");
  assert.equal((await conv.leer(W))!.prospecto, id);
});

await prueba("campaña: a quien se le mandó antes de este cambio también entra con los datos de la lista", async () => {
  const r = await api("", { accion: "campana-crear", nombre: "De antes", filas: [{ nombre: "", empresa: "Grúas del Sur", telefono: "2221110007", municipio: "Atlixco" }] });
  await api("", { accion: "campana-enviar", id: r.json.campana.id });
  assert.equal(await camp.enviarCampana(r.json.campana.id, SITIO, { pausaMs: 0 }), "terminada");
  // Así quedaba guardado antes: solo el nombre de la campaña, sin la empresa ni el municipio.
  await util.almacen().setJSON("contactado/2221110007", { campana: "De antes", ts: new Date().toISOString() });
  const W = "5212221110007";
  await post(payloadMensajes(W, [{ id: "wamid.gruas-1", type: "button", button: { text: "Quiero precios" } }], "Beto"));
  assert.equal(await responder(W, "wamid.gruas-1", SITIO, { esperaMs: 0 }), "respondido");
  assert.match(claudeReqs.at(-1).system[1].text, /de la lista de la campaña\): empresa: Grúas del Sur; municipio: Atlixco\./);
  const p = (await api("?vista=crm")).json.prospectos.find((x: any) => x.telefono === "2221110007");
  assert.deepEqual([p.fuente, p.nombre, p.empresa], ["campana", "Beto", "Grúas del Sur"], "sin persona en la lista se queda el nombre del perfil, con la empresa de la lista");
});

await prueba("limpieza: saca del embudo a los que solo entraron por la lista de una campaña y deja a los demás", async () => {
  // Cinco prospectos como los dejaban antes las campañas: alta de lista, sin vendedor y con las notas de la campaña…
  const viejos = [
    ["2223330001", "Vieja Uno"],
    ["2223330002", "Vieja Dos"],
    ["2223330003", "Con nota del equipo"],
    ["2223330004", "Con siguiente paso"],
    ["2223330005", "Ya contestó"],
  ];
  const store = util.almacen();
  const ids: Record<string, string> = {};
  for (const [telefono, empresa] of viejos) {
    const alta = await api("", { accion: "prospecto-alta", datos: { empresa, telefono, fuente: "campana" } });
    assert.equal(alta.status, 200, JSON.stringify(alta.json));
    const id = (ids[telefono] = alta.json.prospecto.id);
    const p: any = await store.get(`crm/p/${id}`, { type: "json" });
    assert.equal(p.vendedor, "");
    p.actividad = [{ ts: p.creado, quien: "Equipo", texto: "Agregado de la lista de la campaña «Denue 500»." }];
    if (telefono !== "2223330001") p.actividad.push({ ts: p.creado, quien: "Campaña", texto: "Se le mandó el mensaje de presentación (campaña «Denue 500»)." }, { ts: p.creado, quien: "Campaña", texto: "Pasó a Contactado." });
    // …y tres que ya no están intactos: nota del equipo, siguiente paso, o ya contestó por WhatsApp.
    if (telefono === "2223330003") p.actividad.push({ ts: p.creado, quien: "Yared Del Castillo", texto: "Le llamé, pide que le marquen en enero." });
    await store.setJSON(`crm/p/${id}`, p);
  }
  assert.equal((await api("", { accion: "prospecto-editar", id: ids["2223330004"], siguiente: { fecha: "2027-01-15", texto: "Marcarle" } })).status, 200);
  await conv.actualizar("522223330005", (c) => {
    c = c || conv.nueva("522223330005");
    c.mensajes.push({ id: "wamid.vieja-5", rol: "cliente", texto: "¿Qué precio tiene?", ts: new Date().toISOString() });
    return c;
  });
  // Solo dirección (clave general): un vendedor no puede.
  env.CLAVES_VENDEDORES = "yared:clave-yared-456";
  const comoVendedor = await apiCon("clave-yared-456", "", { accion: "campana-limpiar-embudo", aplicar: true });
  delete env.CLAVES_VENDEDORES;
  assert.equal(comoVendedor.status, 403);
  const antes = (await api("?vista=crm")).json.prospectos;
  const campanasAntes = JSON.stringify((await api("?vista=campanas")).json.campanas);
  const cuenta = await api("", { accion: "campana-limpiar-embudo" });
  assert.deepEqual([cuenta.status, cuenta.json.cuantos, cuenta.json.aplicado], [200, 2, false], "primero solo cuenta");
  assert.equal((await api("?vista=crm")).json.prospectos.length, antes.length, "contar no saca a nadie");
  const hecho = await api("", { accion: "campana-limpiar-embudo", aplicar: true });
  assert.deepEqual([hecho.json.cuantos, hecho.json.aplicado], [2, true]);
  const quedan = (await api("?vista=crm")).json.prospectos;
  assert.equal(quedan.length, antes.length - 2);
  assert.deepEqual(quedan.filter((x: any) => /^222333000/.test(x.telefono)).map((x: any) => x.telefono).sort(), ["2223330003", "2223330004", "2223330005"], "se quedan el de la nota del equipo, el del siguiente paso y el que ya contestó");
  assert.equal(await store.get(`crm/p/${ids["2223330001"]}`, { type: "json" }), null);
  // Los que contestaron una campaña (fuente «Lista de campaña», con vendedor) y los demás prospectos se quedan.
  for (const tel of ["2221110001", "2221110006", "2221110007", "2225551234"]) assert.ok(quedan.some((x: any) => x.telefono === tel), `se queda ${tel}`);
  // No toca las campañas ni las conversaciones.
  assert.equal(JSON.stringify((await api("?vista=campanas")).json.campanas), campanasAntes);
  assert.ok((await conv.leer("5212221110001"))!.mensajes.length > 1);
  assert.equal((await api("", { accion: "campana-limpiar-embudo", aplicar: true })).json.cuantos, 0, "la segunda vez ya no hay nada que sacar");
});

await prueba("campaña: límite diario y error de plantilla pausan el envío", async () => {
  env.CAMPANA_LIMITE_DIA = String(await camp.enviadosHoy()); // ya se llegó al límite de hoy
  const r = await api("", { accion: "campana-crear", nombre: "Límite", filas: [{ nombre: "A", telefono: "2221110010" }, { nombre: "B", telefono: "2221110011" }] });
  const id = r.json.campana.id;
  await api("", { accion: "campana-enviar", id });
  assert.equal(await camp.enviarCampana(id, SITIO, { pausaMs: 0 }), "limite");
  let k = (await camp.leerCampana(id))!;
  assert.equal(k.estado, "pausada");
  assert.match(k.nota, /límite de \d+ envíos por día/);
  assert.deepEqual(k.destinatarios.map((d) => d.estado), ["pendiente", "pendiente"]);
  delete env.CAMPANA_LIMITE_DIA;
  env.PLANTILLA_CONTACTO = "plantilla_mala";
  await api("", { accion: "campana-enviar", id });
  assert.equal(await camp.enviarCampana(id, SITIO, { pausaMs: 0 }), "error");
  k = (await camp.leerCampana(id))!;
  assert.equal(k.estado, "pausada");
  assert.match(k.nota, /WhatsApp rechazó el envío: 404 · 132001 template name \(plantilla_mala\) does not exist/);
  assert.equal(k.destinatarios[0].estado, "pendiente", "sigue pendiente para cuando se corrija");
  delete env.PLANTILLA_CONTACTO;
  // Pausar y borrar desde el panel.
  assert.equal((await api("", { accion: "campana-pausar", id })).json.campana.estado, "pausada");
  assert.equal((await api("", { accion: "campana-eliminar", id })).status, 200);
  assert.equal(await camp.leerCampana(id), null);
  assert.equal((await api("", { accion: "campana-enviar", id: "nada" })).status, 400);
});

await prueba("panel: contestar al cliente dentro de 24 h (pausa la IA) y plantilla cuando ya pasaron", async () => {
  const W = "5212221110001";
  let r = await api("", { accion: "enviar-mensaje", waId: W, texto: "Hola Mario, el tote está en **$X**. ¿Se lo llevo el lunes?" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(enviados[0].body.text.body, "Hola Mario, el tote está en *$X*. ¿Se lo llevo el lunes?");
  let c = (await conv.leer(W))!;
  const m = c.mensajes.at(-1)!;
  assert.deepEqual([m.rol, m.quien, m.estado], ["asesor", "Equipo", "enviado"]);
  assert.equal(c.pausa?.motivo, "asesor");
  assert.ok((await api(`?vista=conversacion&waId=${W}`)).json.conversacion.ventanaHasta);
  // El aviso de entrega también llega a los mensajes del panel.
  await post(payloadEstados([{ id: m.id!, status: "delivered", recipient_id: W }]));
  assert.equal((await conv.leer(W))!.mensajes.at(-1)!.estado, "entregado");
  // Ventana cerrada: el último mensaje del cliente fue hace más de 24 h.
  const V = "5212221110020";
  await post(payloadMensajes(V, [{ id: "wamid.viejo-24", type: "text", text: { body: "hola" }, timestamp: String(Math.floor(Date.now() / 1000) - 30 * 3600) }], "Viejo"));
  r = await api("", { accion: "enviar-mensaje", waId: V, texto: "¿Sigue interesado?" });
  assert.equal(r.status, 409);
  assert.equal(r.json.ventanaCerrada, true);
  assert.equal((await api(`?vista=conversacion&waId=${V}`)).json.conversacion.ventanaHasta, "");
  r = await api("", { accion: "enviar-plantilla", waId: V, plantilla: "contacto", valor: "Pedro" });
  assert.equal(r.status, 200);
  c = (await conv.leer("5212221110020"))!;
  assert.equal(c.mensajes.at(-1)!.tipo, "plantilla");
  assert.equal((await api("", { accion: "enviar-mensaje", waId: W, texto: "  " })).status, 400);
  assert.equal((await api("", { accion: "enviar-plantilla", telefono: "2221", plantilla: "contacto", valor: "X" })).status, 400);
  // Prueba de la plantilla a un número nuevo.
  r = await api("", { accion: "campana-prueba", telefono: "222 579 0000", plantilla: "empresa", valor: "Cryonox" });
  assert.equal(r.status, 200);
  assert.equal(r.json.waId, "5212225790000");
});

await prueba("panel: detalle de la campaña con sus contactos", async () => {
  const r = await api(`?vista=campana&id=${idCamp}`);
  assert.equal(r.json.campana.destinatarios.length, 3);
  assert.equal(r.json.campana.cuenta.respondio, 1);
  assert.equal((await api("?vista=campana&id=k000")).status, 400);
});

await blobs.stop();
console.log(`\n${ok} pruebas correctas`);
