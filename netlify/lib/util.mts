// Utilidades compartidas: almacenamiento, fechas en hora de Puebla, solicitudes y marcadores.
import { getStore } from "@netlify/blobs";
import { AGENCIA, TIPOS, type Area, type Tipo } from "./agencia.mts";

export const TZ = "America/Mexico_City";
export const STORE_NAME = "chat-cryonox";

/** Almacén de Netlify Blobs: conversaciones, solicitudes, avisos y configuración. */
export function almacen() {
  return getStore({ name: STORE_NAME, consistency: "strong" });
}

export const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- Fechas (Puebla) ----------

export function ahoraMX(now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  const hour = p.hour === "24" ? "00" : p.hour;
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: `${hour}:${p.minute}` };
}

export function sumarDias(fecha: string, dias: number): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** 0 = domingo … 6 = sábado */
export function diaSemana(fecha: string): number {
  return new Date(`${fecha}T12:00:00Z`).getUTCDay();
}

/** "martes 17 de noviembre" */
export function fechaLarga(fecha: string): string {
  return new Intl.DateTimeFormat("es-MX", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(
    new Date(`${fecha}T12:00:00Z`),
  );
}

/** Días en que abre la agencia, empezando en `desde`. */
export function diasAbiertos(desde: string, cuantos: number): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < cuantos && i < 40; i++) {
    const f = sumarDias(desde, i);
    if (AGENCIA.horario[diaSemana(f)]) out.push(f);
  }
  return out;
}

/** Primer día para visita o cita: el siguiente día que abre la agencia (no el mismo día). */
export function primerDiaCita(now = new Date()): string {
  return diasAbiertos(sumarDias(ahoraMX(now).fecha, 1), 1)[0];
}

const minutos = (h: string) => {
  const [a, b] = h.split(":").map(Number);
  return a * 60 + b;
};

/** ¿Está abierta la agencia en este momento? */
export function abiertoAhora(now = new Date()): boolean {
  const { fecha, hora } = ahoraMX(now);
  const h = AGENCIA.horario[diaSemana(fecha)];
  return !!h && minutos(hora) >= minutos(h[0]) && minutos(hora) < minutos(h[1]);
}

/** Día y hora dentro del horario de atención, desde hoy (más tarde que la hora actual) y hasta 60 días adelante. */
export function horarioValido(fecha: string, hora: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^\d{2}:\d{2}$/.test(hora)) return false;
  const h = AGENCIA.horario[diaSemana(fecha)];
  if (!h) return false;
  const m = minutos(hora);
  if (m < minutos(h[0]) || m >= minutos(h[1])) return false;
  const hoy = ahoraMX(now);
  if (fecha < hoy.fecha) return false;
  if (fecha === hoy.fecha && m <= minutos(hoy.hora)) return false;
  if (fecha > sumarDias(hoy.fecha, 60)) return false;
  return true;
}

// ---------- Teléfonos ----------

/** "5212221234567" o "522221234567" → "2221234567". Otros países se dejan como vienen. */
export function telefono10(waId: string): string {
  const d = String(waId || "").replace(/\D/g, "");
  if (d.length === 13 && d.startsWith("521")) return d.slice(3);
  if (d.length === 12 && d.startsWith("52")) return d.slice(2);
  return d;
}

export function telefonoBonito(waId: string): string {
  const t = telefono10(waId);
  return t.length === 10 ? `${t.slice(0, 3)} ${t.slice(3, 6)} ${t.slice(6)}` : `+${t}`;
}

// ---------- Solicitudes ----------

export type Resultado = "" | "cotizacion" | "venta" | "sin_interes";

export type Origen = {
  tipo: "anuncio" | "publicacion" | "organico";
  titulo?: string;
  texto?: string;
  sourceId?: string;
  url?: string;
  ctwaClid?: string;
};

export type Solicitud = {
  folio: string;
  creado: string;
  estado: "pendiente" | "atendida";
  atendida?: string;
  resultado: Resultado;
  tipo: Tipo;
  area: Area;
  nombre: string;
  empresa: string;
  telefono: string; // 10 dígitos (o internacional sin +)
  waId: string;
  interes: string;
  unidad: string;
  fecha: string;
  hora: string;
  resumen: string;
  cotizado?: string; // precio o total que la IA le dio al cliente
  pago?: string; // tarjeta, transferencia o efectivo
  factura?: string; // "No requiere", constancia enviada o datos fiscales
  origen: Origen;
  vendedor?: string; // vendedor del prospecto en el CRM
  aviso?: { enviado: boolean; detalle?: string };
  push?: { enviados: number; fallidos: number; dispositivos: number };
};

const corto = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");

export type DatosSolicitud = Pick<
  Solicitud,
  "tipo" | "area" | "nombre" | "empresa" | "interes" | "unidad" | "fecha" | "hora" | "resumen" | "cotizado" | "pago" | "factura"
>;

/** Convierte el marcador que escribió la IA en una solicitud válida, o explica qué falta. */
export function validarSolicitud(raw: any, now = new Date()): { ok: true; datos: DatosSolicitud } | { ok: false; motivo: string } {
  if (!raw || typeof raw !== "object") return { ok: false, motivo: "sin datos" };
  const tipo = (Object.keys(TIPOS) as Tipo[]).includes(raw.tipo) ? (raw.tipo as Tipo) : null;
  if (!tipo) return { ok: false, motivo: "tipo" };
  const area: Area = "ventas";
  const nombre = corto(raw.nombre, 80);
  if (!nombre) return { ok: false, motivo: "falta el nombre" };
  const interes = corto(raw.interes, 160);
  if ((tipo === "cotizacion" || tipo === "pedido") && !interes) return { ok: false, motivo: "falta qué presentación y cuánto quiere" };
  // Fecha y hora son opcionales (p. ej. cuándo pasa a recoger o cuándo quiere la entrega); si vienen, deben ser válidas.
  let fecha = corto(raw.fecha, 10);
  let hora = corto(raw.hora, 5);
  if (fecha || hora) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || (hora && !/^\d{2}:\d{2}$/.test(hora))) return { ok: false, motivo: "fecha u hora con formato inválido" };
    if (fecha < ahoraMX(now).fecha) return { ok: false, motivo: "la fecha ya pasó" };
    if (hora && !horarioValido(fecha, hora, now)) return { ok: false, motivo: "día u hora fuera del horario de atención" };
  } else {
    fecha = "";
    hora = "";
  }
  return {
    ok: true,
    datos: {
      tipo,
      area,
      nombre,
      empresa: corto(raw.empresa, 100),
      interes,
      unidad: corto(raw.unidad, 160),
      fecha,
      hora,
      resumen: corto(raw.resumen, 300),
      cotizado: corto(raw.cotizado, 240),
      pago: corto(raw.pago, 40),
      factura: corto(raw.factura, 300),
    },
  };
}

/** Folio corto para que el cliente y el asesor ubiquen la solicitud: C-1611-4827 */
export function nuevoFolio(now = new Date()): string {
  const { fecha } = ahoraMX(now);
  const n = Math.floor(1000 + Math.random() * 9000);
  return `C-${fecha.slice(8, 10)}${fecha.slice(5, 7)}-${n}`;
}

export function llaveSolicitud(sol: Pick<Solicitud, "creado" | "folio">): string {
  return `sol/${ahoraMX(new Date(sol.creado)).fecha}/${sol.folio}`;
}

/** Guarda una solicitud nueva; si el folio ya existe (muy raro), genera otro. */
export async function guardarSolicitud(sol: Solicitud): Promise<void> {
  const store = almacen();
  for (let intento = 0; intento < 3; intento++) {
    const { modified } = await store.setJSON(llaveSolicitud(sol), sol, { onlyIfNew: true });
    if (modified) return;
    sol.folio = nuevoFolio();
  }
  throw new Error("No se pudo generar un folio único");
}

/** Busca marcadores <<NOMBRE {json}>> en un texto y devuelve los objetos válidos. */
export function marcadores(texto: string, nombre: string): any[] {
  const re = new RegExp(`<<${nombre}\\s*(\\{[\\s\\S]*?\\})\\s*>>`, "g");
  const out: any[] = [];
  for (const m of texto.matchAll(re)) {
    try {
      out.push(JSON.parse(m[1]));
    } catch {
      /* marcador mal formado: se ignora */
    }
  }
  return out;
}

/** Quita todos los marcadores <<…>> de un texto. */
export function sinMarcadores(texto: string): string {
  return texto.replace(/<<[A-Z]+\s*(\{[\s\S]*?\})?\s*>>/g, "").trim();
}

/** Secreto interno entre funciones del sitio: se genera una vez y se guarda. */
export async function secretoInterno(): Promise<string> {
  const store = almacen();
  const llave = "config/interno";
  const actual = (await store.get(llave, { type: "json" })) as { secreto?: string } | null;
  if (actual?.secreto) return actual.secreto;
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const secreto = Buffer.from(bytes).toString("hex");
  const { modified } = await store.setJSON(llave, { secreto }, { onlyIfNew: true });
  if (modified) return secreto;
  return ((await store.get(llave, { type: "json" })) as { secreto: string }).secreto;
}

/** Arranca la función en segundo plano que contesta (responde 202 al instante). */
export async function dispararRespuesta(origen: string, secreto: string, d: { waId: string; id: string }): Promise<boolean> {
  try {
    const r = await fetch(`${origen}/api/responder`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-clave-interna": secreto },
      body: JSON.stringify(d),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.error("No se pudo arrancar la respuesta", r.status);
    return r.ok;
  } catch (err) {
    console.error("No se pudo arrancar la respuesta", String(err).slice(0, 200));
    return false;
  }
}

/** Interruptor general de la IA (desde el panel). */
export async function iaActiva(): Promise<boolean> {
  if ((Netlify.env.get("IA_ACTIVA") || "").toLowerCase() === "false") return false;
  const c = (await almacen().get("config/ia", { type: "json" }).catch(() => null)) as { activa?: boolean } | null;
  return c?.activa !== false;
}

/**
 * Lee, cambia y guarda un documento JSON sin pisar escrituras simultáneas (ETag).
 * `cambio` recibe una copia (o null si no existe) y devuelve la nueva versión, o null para no guardar.
 */
export async function escribirJSON<T>(llave: string, cambio: (actual: T | null) => T | null): Promise<T | null> {
  const store = almacen();
  for (let intento = 0; intento < 10; intento++) {
    let leido = await store.getWithMetadata(llave, { type: "json" });
    let etag = leido?.etag;
    if (leido && !etag) {
      // El servidor local de pruebas no devuelve la ETag al leer: se toma del listado y se vuelve a leer.
      etag = (await store.list({ prefix: llave })).blobs.find((b) => b.key === llave)?.etag;
      leido = await store.getWithMetadata(llave, { type: "json" });
    }
    const previo = (leido?.data as T | undefined) ?? null;
    const siguiente = cambio(previo ? structuredClone(previo) : null);
    if (!siguiente) return null;
    const opciones = previo && etag ? { onlyIfMatch: etag } : { onlyIfNew: true as const };
    const { modified } = await store.setJSON(llave, siguiente, opciones);
    if (modified) return siguiente;
    await esperar(60 + Math.random() * 200);
  }
  throw new Error(`No se pudo guardar ${llave} (demasiadas escrituras simultáneas)`);
}

/** Número de 10 dígitos (México) → número para mandar por WhatsApp ("52" + 10 dígitos). Otros países: tal cual. */
export function waDesdeTelefono(numero: string): string {
  const t = telefono10(numero);
  return t.length === 10 ? `52${t}` : t;
}

/**
 * Número de WhatsApp en una sola forma. En México, Meta registra los celulares como 521 + 10 dígitos,
 * pero algunos avisos (p. ej. los eventos de Kapso) los mandan como 52 + 10 dígitos: sin esto, el mismo
 * cliente quedaba en dos conversaciones y la IA le contestaba dos veces.
 */
export function waIdUnico(v: unknown): string {
  const d = String(v ?? "").replace(/\D/g, "");
  return /^52\d{10}$/.test(d) ? `521${d.slice(2)}` : d;
}
