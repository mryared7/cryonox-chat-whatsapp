// Campañas: mandar la plantilla de presentación de Cryonox (con imagen y botones) a una lista de prospectos,
// en lotes y con límite diario, y seguir cada envío: enviado, entregado, leído, contestó, baja o falló.
//
// Almacén (Netlify Blobs, el mismo del chat):
//   camp/<id>            la campaña con su lista de destinatarios y el estado de cada uno
//   wamid/<hash>         id de un mensaje que salió por la API → campaña y número (para los avisos de entrega)
//   contactado/<tel10>   a quién ya se le mandó la presentación (para no repetir entre campañas) y lo que decía la lista de él:
//                        persona, empresa y municipio, para darlo de alta en el embudo con esos datos si contesta
//   baja/<tel10>         quién pidió no recibir más mensajes de promoción
//   envios/<fecha>       cuántas plantillas salieron ese día (límite diario)
//
// Variables de entorno (opcionales):
//   PLANTILLA_CONTACTO   nombre de la plantilla con nombre de persona (por defecto cryonox_presentacion_urea_contacto)
//   PLANTILLA_EMPRESA    nombre de la plantilla con nombre de empresa (por defecto cryonox_presentacion_urea_empresa)
//   PLANTILLA_IDIOMA     código de idioma con que se aprobaron (por defecto es_MX)
//   PLANTILLA_IMAGEN     dirección de la imagen del encabezado (por defecto <sitio>/img/whatsapp-urea.jpg)
//   CAMPANA_LIMITE_DIA   plantillas por día como máximo (por defecto 200)
//   CAMPANA_PAUSA_MS     milisegundos entre un envío y otro (por defecto 1500)

import { createHash } from "node:crypto";
import { actualizar, leer, nueva, WAID_RE, type Conversacion, type MensajeWA } from "./conversacion.mts";
import { alBajaCampana, alEnviarCampana, type ContactoCampana, type FilaCampana } from "./crm.mts";
import { ahoraMX, almacen, escribirJSON, esperar, telefono10, waDesdeTelefono, waIdUnico } from "./util.mts";
import type { Quien } from "./vendedores.mts";
import { configurado, enviarPlantilla, enviarTexto } from "./whatsapp.mts";

// ---------- Plantillas ----------

export type ClavePlantilla = "contacto" | "empresa";

const PIE = `\n\n[Botones: Quiero precios · No me interesa]`;

/** Texto de cada plantilla tal como se aprobó en Meta ({{1}} = nombre de la persona o de la empresa). */
export const PLANTILLAS: Record<ClavePlantilla, { titulo: string; porDefecto: string; env: string; variable: "nombre" | "empresa"; texto: (v: string) => string }> = {
  contacto: {
    titulo: "Con nombre de persona",
    porDefecto: "cryonox_presentacion_urea_contacto",
    env: "PLANTILLA_CONTACTO",
    variable: "nombre",
    texto: (v) =>
      `Hola ${v}, le saluda *Cryonox*, distribuidor de urea automotriz (DEF) en Puebla.

Surtimos urea para motores diésel con sistema SCR, equivalente a AdBlue®, con licencia API y norma ISO 22241. Hecha en México.

—————————

*Presentaciones:* garrafa de 20 L, tambor de 200 L, tote de 1,000 L y granel.
*Entrega:* en nuestras instalaciones de San Pedro Cholula o en su domicilio, según ubicación y cantidad.
*Facturamos* y, para consumo continuo, instalamos un tótem en consignación en su patio o taller.

¿Le comparto precios para el volumen que maneja?`,
  },
  empresa: {
    titulo: "Con nombre de empresa",
    porDefecto: "cryonox_presentacion_urea_empresa",
    env: "PLANTILLA_EMPRESA",
    variable: "empresa",
    texto: (v) =>
      `Hola, equipo de ${v}. Les saluda *Cryonox*, distribuidor de urea automotriz (DEF) en Puebla.

Surtimos urea para motores diésel con sistema SCR, equivalente a AdBlue®, con licencia API y norma ISO 22241. Hecha en México.

—————————

*Presentaciones:* garrafa de 20 L, tambor de 200 L, tote de 1,000 L y granel.
*Entrega:* en nuestras instalaciones de San Pedro Cholula o en su domicilio, según ubicación y cantidad.
*Facturamos* y, para consumo continuo, instalamos un tótem en consignación en su patio o taller.

¿Les compartimos precios para el volumen que manejan?`,
  },
};

export const esClave = (v: unknown): v is ClavePlantilla => v === "contacto" || v === "empresa";
export const nombrePlantilla = (k: ClavePlantilla) => (Netlify.env.get(PLANTILLAS[k].env) || PLANTILLAS[k].porDefecto).trim();
export const idiomaPlantilla = () => (Netlify.env.get("PLANTILLA_IDIOMA") || "es_MX").trim();
export const imagenPlantilla = (sitio: string) =>
  (Netlify.env.get("PLANTILLA_IMAGEN") || `${sitio.replace(/^http:/, "https:").replace(/\/$/, "")}/img/whatsapp-urea.jpg`).trim();
export const limiteDiario = () => Math.min(Math.max(Math.round(Number(Netlify.env.get("CAMPANA_LIMITE_DIA") || 200)) || 200, 1), 10000);
const pausaEnvios = () => Math.min(Math.max(Number(Netlify.env.get("CAMPANA_PAUSA_MS") ?? 1500), 0), 10000);

/** La variable no puede llevar saltos de línea, tabuladores ni más de 4 espacios seguidos (regla de Meta). */
const limpiarVariable = (v: string) => v.replace(/[\n\r\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, 60);

// ---------- Tipos y llaves ----------

export const ESTADOS = ["pendiente", "enviado", "entregado", "leido", "respondio", "baja", "fallido", "omitido"] as const;
export type EstadoDest = (typeof ESTADOS)[number];
const ORDEN: Record<EstadoDest, number> = { pendiente: 0, enviado: 1, entregado: 2, leido: 3, respondio: 4, baja: 9, fallido: 9, omitido: 9 };

export type Destinatario = {
  tel: string; // 10 dígitos (o internacional sin +)
  nombre: string;
  empresa: string;
  municipio: string;
  estado: EstadoDest;
  plantilla?: ClavePlantilla;
  waId?: string; // como lo registra WhatsApp
  msgId?: string;
  error?: string;
  ts?: string; // último cambio de estado
};

export type Campana = {
  id: string;
  nombre: string;
  creado: string;
  quien: string;
  plantilla: "auto" | ClavePlantilla; // auto: con nombre de persona si lo hay; si no, con el de la empresa
  repetir: boolean; // mandar aunque ya haya recibido la presentación en otra campaña
  estado: "lista" | "enviando" | "pausada" | "terminada";
  nota: string; // por qué se pausó o el último aviso
  actualizado: string;
  programada?: string; // ISO: el envío arranca solo a esta hora (función programada cada 5 minutos)
  programadaPor?: string;
  destinatarios: Destinatario[];
};

export type ResumenCampana = Omit<Campana, "destinatarios"> & { total: number; cuenta: Record<EstadoDest, number> };

export const ID_CAMP_RE = /^k[0-9a-z]{6,20}$/;
const llaveCampana = (id: string) => `camp/${id}`;
const llaveWamid = (id: string) => `wamid/${createHash("sha256").update(id).digest("hex").slice(0, 40)}`;
const llaveContactado = (tel: string) => `contactado/${telefono10(tel)}`;
const llaveBaja = (tel: string) => `baja/${telefono10(tel)}`;
const llaveEnvios = (fecha: string) => `envios/${fecha}`;

export function contar(c: Campana): Record<EstadoDest, number> {
  const out = Object.fromEntries(ESTADOS.map((e) => [e, 0])) as Record<EstadoDest, number>;
  for (const d of c.destinatarios) out[d.estado]++;
  return out;
}

export function resumenCampana(c: Campana): ResumenCampana {
  const { destinatarios, ...resto } = c;
  return { ...resto, total: destinatarios.length, cuenta: contar(c) };
}

const corto = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");

// ---------- Lista ----------

/** Limpia la lista que viene del panel: teléfono válido, nombre o empresa, sin repetidos. */
export function validarFilas(raw: unknown): { filas: FilaCampana[]; descartadas: { fila: number; motivo: string }[] } {
  const filas: FilaCampana[] = [];
  const descartadas: { fila: number; motivo: string }[] = [];
  const vistos = new Set<string>();
  const arr = Array.isArray(raw) ? raw.slice(0, 3000) : [];
  arr.forEach((x: any, i) => {
    const fila = i + 1;
    const digitos = String(x?.telefono ?? "").replace(/\D/g, "");
    const tel = telefono10(digitos);
    if (!(tel.length === 10 || (tel.length >= 11 && tel.length <= 15 && !digitos.startsWith("52")))) {
      descartadas.push({ fila, motivo: "teléfono inválido" });
      return;
    }
    const nombre = corto(x?.nombre, 80);
    const empresa = corto(x?.empresa, 100);
    if (!nombre && !empresa) {
      descartadas.push({ fila, motivo: "sin nombre ni empresa" });
      return;
    }
    if (vistos.has(tel)) {
      descartadas.push({ fila, motivo: "repetido" });
      return;
    }
    vistos.add(tel);
    filas.push({ telefono: tel, nombre, empresa, municipio: corto(x?.municipio, 80) });
  });
  return { filas, descartadas };
}

// ---------- Campañas ----------

export async function leerCampana(id: string): Promise<Campana | null> {
  if (!ID_CAMP_RE.test(id)) return null;
  return ((await almacen().get(llaveCampana(id), { type: "json" })) as Campana | null) ?? null;
}

export async function listarCampanas(): Promise<ResumenCampana[]> {
  const store = almacen();
  const { blobs } = await store.list({ prefix: "camp/" });
  const out: ResumenCampana[] = [];
  for (let i = 0; i < blobs.length; i += 10) {
    const lote = await Promise.all(blobs.slice(i, i + 10).map((b) => store.get(b.key, { type: "json" }).catch(() => null)));
    for (const c of lote) if (c) out.push(resumenCampana(c as Campana));
  }
  return out.sort((a, b) => (a.creado < b.creado ? 1 : -1));
}

export async function crearCampana(
  body: { nombre?: unknown; plantilla?: unknown; repetir?: unknown; filas?: unknown },
  quien: Quien,
): Promise<{ ok: true; campana: Campana; descartadas: { fila: number; motivo: string }[]; prospectosNuevos: number } | { ok: false; error: string }> {
  const nombre = corto(body.nombre, 80) || `Campaña del ${ahoraMX().fecha}`;
  const plantilla = body.plantilla === "auto" || esClave(body.plantilla) ? body.plantilla : "auto";
  const { filas, descartadas } = validarFilas(body.filas);
  if (!filas.length) return { ok: false, error: "La lista no tiene ningún contacto válido (teléfono de 10 dígitos y nombre o empresa)" };
  if (plantilla === "contacto" && filas.every((f) => !f.nombre)) return { ok: false, error: "Ningún contacto tiene nombre de persona para la plantilla de contacto" };
  if (plantilla === "empresa" && filas.every((f) => !f.empresa)) return { ok: false, error: "Ningún contacto tiene nombre de empresa para la plantilla de empresa" };

  const store = almacen();
  const bajas = new Set((await store.list({ prefix: "baja/" })).blobs.map((b) => b.key.slice(5)));
  const ahora = new Date().toISOString();
  const c: Campana = {
    id: `k${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 3).toString(36)}`,
    nombre,
    creado: ahora,
    quien: quien.nombre,
    plantilla,
    repetir: body.repetir === true,
    estado: "lista",
    nota: "",
    actualizado: ahora,
    destinatarios: filas.map((f) => ({
      tel: f.telefono,
      nombre: f.nombre,
      empresa: f.empresa,
      municipio: f.municipio,
      ...(bajas.has(f.telefono) ? { estado: "baja" as const, error: "Pidió no recibir más mensajes", ts: ahora } : { estado: "pendiente" as const }),
    })),
  };
  await store.setJSON(llaveCampana(c.id), c, { onlyIfNew: true });
  // La lista de una campaña no entra al embudo: se llenaba de empresas a las que solo se les mandó una plantilla.
  // Entra quien contesta (desdeWhatsApp lo da de alta con los datos de la lista, que quedan en contactado/<tel>).
  return { ok: true, campana: c, descartadas, prospectosNuevos: 0 };
}

async function cambiarCampana(id: string, cambio: (c: Campana) => Campana | null): Promise<Campana | null> {
  return escribirJSON<Campana>(llaveCampana(id), (c) => {
    if (!c) return null;
    const x = cambio(c);
    if (x) x.actualizado = new Date().toISOString();
    return x;
  });
}

export async function ponerEstado(id: string, estado: Campana["estado"], nota = ""): Promise<Campana | null> {
  return cambiarCampana(id, (c) => {
    if (estado === "enviando" && !c.destinatarios.some((d) => d.estado === "pendiente")) {
      c.estado = "terminada";
      c.nota = "No quedan contactos pendientes.";
      return c;
    }
    c.estado = estado;
    c.nota = nota;
    if (estado === "enviando" || estado === "terminada") {
      delete c.programada;
      delete c.programadaPor;
    }
    return c;
  });
}

// ---------- Envío programado ----------

/** "lun 30 nov, 10:00" en hora de Puebla. */
export function fechaCorta(iso: string): string {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat("es-MX", {
      timeZone: "America/Mexico_City",
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value.replace(/\./g, "")]),
  );
  return `${partes.weekday} ${partes.day} ${partes.month}, ${partes.hour}:${partes.minute}`;
}

/** Programa (o, con cuando = null, quita la programación de) el envío de una campaña lista o pausada. */
export async function programarCampana(
  id: string,
  cuando: string | null,
  quien: string,
  ahora = Date.now(),
): Promise<{ ok: true; campana: Campana } | { ok: false; error: string; status: number }> {
  let ts = 0;
  if (cuando !== null) {
    ts = Date.parse(cuando);
    if (!Number.isFinite(ts)) return { ok: false, error: "Fecha inválida", status: 400 };
    if (ts < ahora + 60_000) return { ok: false, error: "Elige una hora futura", status: 400 };
    if (ts > ahora + 60 * 24 * 3600 * 1000) return { ok: false, error: "Se puede programar hasta 60 días adelante", status: 400 };
  }
  let error = "";
  const c = await cambiarCampana(id, (c) => {
    if (c.estado !== "lista" && c.estado !== "pausada") {
      error = "Solo se programa una campaña que no se está mandando";
      return null;
    }
    if (cuando === null) {
      delete c.programada;
      delete c.programadaPor;
      c.nota = `${quien} quitó la programación.`;
      return c;
    }
    if (!c.destinatarios.some((d) => d.estado === "pendiente")) {
      error = "No quedan contactos pendientes";
      return null;
    }
    c.programada = new Date(ts).toISOString();
    c.programadaPor = quien;
    c.nota = `Se manda sola el ${fechaCorta(c.programada)} (la programó ${quien}).`;
    return c;
  });
  if (error) return { ok: false, error, status: 409 };
  if (!c) return { ok: false, error: "No existe la campaña", status: 404 };
  return { ok: true, campana: c };
}

/**
 * Arranca las campañas cuya hora programada ya llegó. La toma con escritura condicional, así que si dos
 * revisiones coinciden solo una la arranca. Devuelve los id que arrancó.
 */
export async function lanzarProgramadas(
  sitio: string,
  secreto: string,
  ahora = Date.now(),
  disparar: (origen: string, secreto: string, id: string) => Promise<boolean> = dispararCampana,
): Promise<string[]> {
  const listas = (await listarCampanas()).filter(
    (c) => c.programada && Date.parse(c.programada) <= ahora && (c.estado === "lista" || c.estado === "pausada"),
  );
  const arrancadas: string[] = [];
  for (const r of listas) {
    const wa = configurado();
    let tomada = false;
    const c = await cambiarCampana(r.id, (c) => {
      if (!c.programada || Date.parse(c.programada) > ahora || (c.estado !== "lista" && c.estado !== "pausada")) return null;
      const cuando = fechaCorta(c.programada);
      delete c.programada;
      tomada = true;
      if (!wa.ok) {
        c.estado = "pausada";
        c.nota = `No arrancó el envío programado del ${cuando}: falta configurar ${wa.falta.join(", ")}.`;
      } else if (!c.destinatarios.some((d) => d.estado === "pendiente")) {
        c.estado = "terminada";
        c.nota = "No quedan contactos pendientes.";
      } else {
        c.estado = "enviando";
        c.nota = `Envío programado del ${cuando}${c.programadaPor ? ` (lo programó ${c.programadaPor})` : ""}.`;
      }
      delete c.programadaPor;
      return c;
    });
    if (!tomada || !c || c.estado !== "enviando") continue;
    if (await disparar(sitio, secreto, c.id)) arrancadas.push(c.id);
    else await ponerEstado(c.id, "pausada", "No se pudo arrancar el envío programado; vuelve a intentar desde el panel.");
  }
  return arrancadas;
}

export async function eliminarCampana(id: string): Promise<boolean> {
  const c = await leerCampana(id);
  if (!c) return false;
  if (c.estado === "enviando") return false;
  await almacen().delete(llaveCampana(id));
  return true;
}

// ---------- Envío ----------

export async function enviadosHoy(fecha = ahoraMX().fecha): Promise<number> {
  const x = (await almacen().get(llaveEnvios(fecha), { type: "json" }).catch(() => null)) as { n?: number } | null;
  return x?.n || 0;
}

async function sumarEnvio(): Promise<void> {
  await escribirJSON<{ n: number }>(llaveEnvios(ahoraMX().fecha), (x) => ({ n: (x?.n || 0) + 1 })).catch((err) =>
    console.error("No se pudo contar el envío", err),
  );
}

export async function estaDeBaja(tel: string): Promise<boolean> {
  return !!(await almacen().get(llaveBaja(tel), { type: "json" }).catch(() => null));
}

export async function registrarWamid(msgId: string, datos: { waId: string; camp?: string }): Promise<void> {
  if (!msgId) return;
  await almacen()
    .setJSON(llaveWamid(msgId), datos)
    .catch((err) => console.error("No se pudo guardar el id del mensaje", err));
}

/**
 * Manda la plantilla a un número y la deja en su conversación (así la IA sabe qué se le dijo si contesta).
 * Se usa para las campañas, para la prueba y para escribirle a alguien con la ventana de 24 h cerrada.
 */
export async function mandarPlantilla(
  tel: string,
  clave: ClavePlantilla,
  valor: string,
  sitio: string,
  extra: { campana?: string; nombre?: string; quien?: string } = {},
): Promise<{ ok: true; waId: string; id: string } | { ok: false; error: string; detener?: boolean }> {
  const v = limpiarVariable(valor);
  if (!v) return { ok: false, error: `Falta el ${PLANTILLAS[clave].variable === "nombre" ? "nombre" : "nombre de la empresa"}` };
  const r = await enviarPlantilla(waDesdeTelefono(tel), {
    nombre: nombrePlantilla(clave),
    idioma: idiomaPlantilla(),
    imagen: imagenPlantilla(sitio),
    variables: [v],
  });
  if (!r.ok) return r;
  const waId = waIdUnico(WAID_RE.test(r.waId) ? r.waId : waDesdeTelefono(tel));
  const ahora = new Date().toISOString();
  await actualizar(waId, (c) => {
    c = c || nueva(waId);
    if (!c.nombre && extra.nombre) c.nombre = extra.nombre.slice(0, 80);
    c.area = "ventas";
    c.mensajes.push({
      id: r.id,
      rol: "ia",
      tipo: "plantilla",
      texto: PLANTILLAS[clave].texto(v) + PIE,
      ts: ahora,
      estado: "enviado",
      ...(extra.campana ? { campana: extra.campana } : {}),
      ...(extra.quien ? { quien: extra.quien } : {}),
    });
    if (r.id) c.enviadosIA.push(r.id);
    return c;
  }).catch((err) => console.error("No se pudo guardar la plantilla en la conversación", err));
  await registrarWamid(r.id, { waId, ...(extra.campana ? { camp: extra.campana } : {}) });
  await sumarEnvio();
  return { ok: true, waId, id: r.id };
}

/**
 * Manda la campaña: un contacto a la vez, con una pausa entre envíos, hasta terminar, pausarla, llegar al límite
 * diario o acabarse el tiempo (`maxMs`). Devuelve "seguir" si quedó a medias por tiempo (hay que volver a arrancarla).
 */
export async function enviarCampana(id: string, sitio: string, opciones: { maxMs?: number; pausaMs?: number } = {}): Promise<string> {
  const inicio = Date.now();
  const maxMs = opciones.maxMs ?? 13 * 60 * 1000;
  const pausa = opciones.pausaMs ?? pausaEnvios();
  const limite = limiteDiario();
  let hoy = await enviadosHoy();

  for (;;) {
    const c = await leerCampana(id);
    if (!c) return "no-existe";
    if (c.estado !== "enviando") return c.estado;
    const i = c.destinatarios.findIndex((d) => d.estado === "pendiente");
    if (i < 0) {
      await ponerEstado(id, "terminada", "Se mandó a toda la lista.");
      return "terminada";
    }
    if (hoy >= limite) {
      await ponerEstado(id, "pausada", `Llegó al límite de ${limite} envíos por día. Vuelve a darle «Enviar» mañana para seguir.`);
      return "limite";
    }
    if (Date.now() - inicio > maxMs) return "seguir";

    const d = c.destinatarios[i];
    const res = await enviarUno(c, d, sitio);
    if (res.enviado) hoy++;
    await cambiarCampana(id, (x) => {
      const y = x.destinatarios.find((z) => z.tel === d.tel);
      if (y && y.estado === "pendiente") Object.assign(y, res.cambio, { ts: new Date().toISOString() });
      if (res.detener && x.estado === "enviando") {
        x.estado = "pausada";
        x.nota = `Se pausó porque WhatsApp rechazó el envío: ${res.cambio.error}. Revisa que la plantilla esté aprobada y que la cuenta esté activa.`;
      }
      return x;
    });
    if (res.detener) return "error";
    if (res.enviado && pausa) await esperar(pausa);
  }
}

async function enviarUno(
  c: Campana,
  d: Destinatario,
  sitio: string,
): Promise<{ enviado: boolean; detener?: boolean; cambio: Partial<Destinatario> }> {
  if (await estaDeBaja(d.tel)) return { enviado: false, cambio: { estado: "baja", error: "Pidió no recibir más mensajes" } };
  if (!c.repetir) {
    const ya = (await almacen().get(llaveContactado(d.tel), { type: "json" }).catch(() => null)) as { campana?: string } | null;
    if (ya) return { enviado: false, cambio: { estado: "omitido", error: `Ya recibió la presentación${ya.campana ? ` (${ya.campana})` : ""}` } };
  }
  let clave: ClavePlantilla = c.plantilla === "auto" ? (d.nombre ? "contacto" : "empresa") : c.plantilla;
  if (clave === "contacto" && !d.nombre && d.empresa) clave = "empresa";
  if (clave === "empresa" && !d.empresa && d.nombre) clave = "contacto";
  const valor = clave === "contacto" ? d.nombre : d.empresa;
  const r = await mandarPlantilla(d.tel, clave, valor, sitio, { campana: c.id, nombre: d.nombre || d.empresa });
  if (!r.ok) return { enviado: false, detener: r.detener, cambio: { estado: r.detener ? "pendiente" : "fallido", error: r.error, plantilla: clave } };
  await almacen()
    .setJSON(llaveContactado(d.tel), { campana: c.nombre, ts: new Date().toISOString(), nombre: d.nombre || "", empresa: d.empresa || "", municipio: d.municipio || "" })
    .catch((err) => console.error("No se pudo guardar el contacto", err));
  // Si el teléfono ya estaba en el embudo (alguien lo pasó antes), se anota ahí el envío; si no, no se crea nada.
  await alEnviarCampana(d.tel, r.waId, c.nombre).catch((err) => console.error("No se pudo reflejar el envío en el embudo", err));
  return { enviado: true, cambio: { estado: "enviado", plantilla: clave, waId: r.waId, msgId: r.id, error: "" } };
}

/**
 * Lo que decía la lista de la campaña sobre la persona de esta conversación (null si no se le mandó ninguna campaña).
 * Sale de contactado/<tel>; a quien se le mandó antes de que se guardaran ahí esos datos se le busca en la campaña misma.
 */
export async function contactoDeCampana(conv: Conversacion): Promise<ContactoCampana | null> {
  const p = [...conv.mensajes].reverse().find((m) => m.tipo === "plantilla" && m.campana);
  if (!p?.campana) return null;
  const g = (await almacen().get(llaveContactado(conv.waId), { type: "json" }).catch(() => null)) as ContactoCampana | null;
  if (g && (g.nombre || g.empresa || g.municipio)) return { campana: g.campana, nombre: g.nombre, empresa: g.empresa, municipio: g.municipio };
  const c = await leerCampana(p.campana).catch(() => null);
  const tel = telefono10(conv.waId);
  const d = c?.destinatarios.find((x) => x.msgId === p.id) || c?.destinatarios.find((x) => telefono10(x.tel) === tel);
  return { campana: c?.nombre || g?.campana, nombre: d?.nombre, empresa: d?.empresa, municipio: d?.municipio };
}

// ---------- Avisos de entrega, respuestas y bajas ----------

const ESTADO_MSG = { sent: "enviado", delivered: "entregado", read: "leido", failed: "fallido" } as const;

/** WhatsApp avisó que un mensaje se entregó, se leyó o falló: se actualiza la conversación y la campaña. */
export async function alEstadoMensaje(msgId: string, status: string, error = "", recipient = ""): Promise<void> {
  const estado = ESTADO_MSG[status as keyof typeof ESTADO_MSG];
  if (!msgId || !estado) return;
  const ref = (await almacen().get(llaveWamid(msgId), { type: "json" }).catch(() => null)) as { waId: string; camp?: string } | null;
  const waId = ref?.waId || waIdUnico(recipient);
  if (waId && WAID_RE.test(waId)) {
    const rango: Record<string, number> = { enviado: 1, entregado: 2, leido: 3, fallido: 9 };
    await actualizar(waId, (c) => {
      const m = c?.mensajes.find((x) => x.id === msgId);
      if (!c || !m || !m.estado) return null; // solo se siguen los mensajes que salen del panel o de campaña
      if (m.estado === "fallido" || rango[estado] <= rango[m.estado]) return null;
      m.estado = estado;
      if (estado === "fallido" && error) m.error = error.slice(0, 200);
      return c;
    }).catch((err) => console.error("No se pudo guardar el estado del mensaje", err));
  }
  if (ref?.camp) {
    await cambiarCampana(ref.camp, (c) => {
      const d = c.destinatarios.find((x) => x.msgId === msgId);
      if (!d) return null;
      const nuevo = estado as EstadoDest;
      if (d.estado === "baja" || d.estado === "respondio") return null;
      if (nuevo !== "fallido" && ORDEN[nuevo] <= ORDEN[d.estado]) return null;
      d.estado = nuevo;
      if (error) d.error = error.slice(0, 200);
      d.ts = new Date().toISOString();
      return c;
    }).catch((err) => console.error("No se pudo actualizar la campaña", err));
  }
}

/** La persona contestó: si le llegó por campaña, queda como «contestó». */
export async function alContestar(conv: Conversacion): Promise<void> {
  const p = [...conv.mensajes].reverse().find((m) => m.tipo === "plantilla" && m.campana);
  if (!p?.campana) return;
  await cambiarCampana(p.campana, (c) => {
    const d = c.destinatarios.find((x) => x.msgId === p.id);
    if (!d || ORDEN[d.estado] >= ORDEN.respondio) return null;
    d.estado = "respondio";
    d.ts = new Date().toISOString();
    return c;
  }).catch((err) => console.error("No se pudo marcar la respuesta en la campaña", err));
}

const normal = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z ]/gi, "")
    .trim()
    .toLowerCase();

/**
 * Botón «No me interesa» de la plantilla, o ese mismo texto escrito justo después de la presentación.
 * (Un «no me interesa» a media plática lo atiende la IA, sin dar de baja.)
 */
export function esNoMeInteresa(m: Pick<MensajeWA, "texto" | "tipo">, c: Conversacion): boolean {
  if (normal(m.texto) !== "no me interesa") return false;
  if (m.tipo === "button" || m.tipo === "interactive") return true;
  const ultimaEmpresa = [...c.mensajes].reverse().find((x) => x.rol !== "cliente");
  return ultimaEmpresa?.tipo === "plantilla";
}

export const TEXTO_BAJA =
  "Entendido, no le enviaremos más mensajes de promoción. Si más adelante necesita urea automotriz para su diésel, aquí estamos. Gracias.";

/** Da de baja un número: no recibe más campañas, se le confirma una vez y, si ya estaba en el embudo, pasa a Perdido (no entra por darse de baja). */
export async function darDeBaja(waId: string, motivo: string, confirmar = true): Promise<void> {
  const ahora = new Date().toISOString();
  await almacen()
    .setJSON(llaveBaja(waId), { fecha: ahora, motivo })
    .catch((err) => console.error("No se pudo guardar la baja", err));
  let r: Awaited<ReturnType<typeof enviarTexto>> | null = null;
  const previa = await leer(waId);
  if (confirmar && !previa?.baja) r = await enviarTexto(waId, TEXTO_BAJA);
  const conv = await actualizar(waId, (c) => {
    c = c || nueva(waId);
    c.baja = c.baja || ahora;
    c.atendidoHasta = ahora;
    if (r?.ok) {
      c.mensajes.push({ id: r.id, rol: "ia", texto: TEXTO_BAJA, ts: ahora });
      c.enviadosIA.push(r.id);
    }
    return c;
  }).catch((err) => {
    console.error("No se pudo guardar la baja en la conversación", err);
    return null;
  });
  await alBajaCampana(waId).catch((err) => console.error("No se pudo reflejar la baja en el embudo", err));
  const p = conv && [...conv.mensajes].reverse().find((m) => m.tipo === "plantilla" && m.campana);
  if (p?.campana) {
    await cambiarCampana(p.campana, (c) => {
      const d = c.destinatarios.find((x) => x.msgId === p.id);
      if (!d) return null;
      d.estado = "baja";
      d.error = "Contestó «No me interesa»";
      d.ts = ahora;
      return c;
    }).catch((err) => console.error("No se pudo marcar la baja en la campaña", err));
  }
}

/** Quita la baja (por ejemplo, si la persona volvió a pedir información y quiere recibir promociones). */
export async function quitarBaja(waId: string): Promise<void> {
  await almacen().delete(llaveBaja(waId));
  await actualizar(waId, (c) => {
    if (!c?.baja) return null;
    delete c.baja;
    return c;
  });
}

/** Arranca el envío en segundo plano (la función /api/campana responde 202 al instante). */
export async function dispararCampana(origen: string, secreto: string, id: string): Promise<boolean> {
  try {
    const r = await fetch(`${origen}/api/campana`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-clave-interna": secreto },
      body: JSON.stringify({ id }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.error("No se pudo arrancar la campaña", r.status);
    return r.ok;
  } catch (err) {
    console.error("No se pudo arrancar la campaña", String(err).slice(0, 200));
    return false;
  }
}
