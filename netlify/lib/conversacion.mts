// Conversaciones de WhatsApp: una por número, guardada en Netlify Blobs.
// Las escrituras son condicionales (ETag) para que el webhook y la IA no se pisen al guardar.

import type { Area } from "./agencia.mts";
import { ahoraMX, almacen, esperar, telefono10, type Origen } from "./util.mts";

export type MensajeWA = {
  id?: string; // wamid de WhatsApp
  rol: "cliente" | "ia" | "asesor";
  texto: string;
  ts: string; // ISO
  tipo?: string; // text, image, audio, document, …
  mediaId?: string;
  mime?: string;
  reg?: { ok: boolean; folio?: string; motivo?: string };
  auto?: boolean; // respuesta automática (anuncio o app) que salió segundos después del cliente: no pausa la IA
  quien?: string; // asesor que lo escribió desde el panel
  estado?: "enviado" | "entregado" | "leido" | "fallido"; // estado de entrega (mensajes que salen del panel o de campaña)
  campana?: string; // id de la campaña (plantillas)
  error?: string; // por qué WhatsApp no lo entregó
};

export type Conversacion = {
  waId: string;
  nombre: string; // nombre del perfil de WhatsApp
  creado: string;
  actualizado: string;
  origen?: Origen;
  pausa?: { hasta: string; motivo: "asesor" | "panel" };
  area?: Area; // en Cryonox siempre "ventas"
  baja?: string; // pidió no recibir más mensajes de campaña (fecha ISO)
  areaManual?: boolean; // la puso el equipo: la IA ya no la cambia
  atendidoHasta?: string; // el equipo lo marcó atendido en el panel: lo de antes ya no cuenta como "sin responder"
  prospecto?: string; // id del prospecto en el CRM (conversaciones de ventas)
  mensajes: MensajeWA[];
  folios: string[];
  ultimoCliente?: string; // id del último mensaje del cliente
  ultimoClienteTs?: string;
  enviadosIA: string[]; // ids que mandó la IA (para no confundirlos con mensajes del asesor)
  atendiendo?: string; // id del mensaje que la IA ya está contestando (evita respuestas dobles)
  avisoFalla?: string; // última vez que se mandó el mensaje de respaldo
  uso?: Record<string, unknown>;
};

export type ResumenConv = {
  waId: string;
  nombre: string;
  telefono: string;
  actualizado: string;
  mensajes: number;
  ultimo: string;
  ultimoRol: MensajeWA["rol"] | "";
  area: Area | "";
  origen: Origen["tipo"];
  anuncio: string;
  folios: string[];
  pausada: boolean;
  asesor: boolean;
};

const MAX_GUARDADOS = 300;
export const WAID_RE = /^\d{6,20}$/;

export const llaveConv = (waId: string) => `wa/${waId}`;

export function nueva(waId: string, ahora = new Date().toISOString()): Conversacion {
  return { waId, nombre: "", creado: ahora, actualizado: ahora, mensajes: [], folios: [], enviadosIA: [] };
}

export function pausada(c: Conversacion | null, now = new Date()): boolean {
  return !!c?.pausa && c.pausa.hasta > now.toISOString();
}

export async function leer(waId: string): Promise<Conversacion | null> {
  return ((await almacen().get(llaveConv(waId), { type: "json" })) as Conversacion | null) ?? null;
}

/**
 * Lee, cambia y guarda la conversación sin pisar escrituras simultáneas.
 * `cambio` recibe una copia (o null si no existe) y devuelve la nueva versión, o null para no guardar.
 */
export async function actualizar(
  waId: string,
  cambio: (c: Conversacion | null) => Conversacion | null,
): Promise<Conversacion | null> {
  const store = almacen();
  const llave = llaveConv(waId);
  for (let intento = 0; intento < 8; intento++) {
    let actual = await store.getWithMetadata(llave, { type: "json" });
    let etag = actual?.etag;
    if (actual && !etag) {
      // Algunos entornos (el servidor local de pruebas) no devuelven la ETag al leer:
      // se toma del listado y se vuelve a leer, en ese orden, para no guardar sobre datos viejos.
      etag = (await store.list({ prefix: llave })).blobs.find((b) => b.key === llave)?.etag;
      actual = await store.getWithMetadata(llave, { type: "json" });
    }
    const previo = (actual?.data as Conversacion | undefined) ?? null;
    const siguiente = cambio(previo ? structuredClone(previo) : null);
    if (!siguiente) return null;
    siguiente.actualizado = new Date().toISOString();
    if (siguiente.mensajes.length > MAX_GUARDADOS) siguiente.mensajes = siguiente.mensajes.slice(-MAX_GUARDADOS);
    if (siguiente.enviadosIA.length > 60) siguiente.enviadosIA = siguiente.enviadosIA.slice(-60);
    const opciones = previo && etag ? { onlyIfMatch: etag } : { onlyIfNew: true as const };
    const { modified } = await store.setJSON(llave, siguiente, opciones);
    if (modified) {
      await store
        .setJSON(`idx/${ahoraMX().fecha}/${waId}`, resumen(siguiente))
        .catch((err) => console.error("No se pudo actualizar el índice", err));
      return siguiente;
    }
    await esperar(80 + Math.random() * 220);
  }
  throw new Error("No se pudo guardar la conversación (demasiadas escrituras simultáneas)");
}

export function resumen(c: Conversacion): ResumenConv {
  const ultimo = c.mensajes[c.mensajes.length - 1];
  return {
    waId: c.waId,
    nombre: c.nombre,
    telefono: telefono10(c.waId),
    actualizado: c.actualizado,
    mensajes: c.mensajes.length,
    ultimo: (ultimo?.texto || "").replace(/\s+/g, " ").slice(0, 160),
    ultimoRol: ultimo?.rol || "",
    area: c.area || "",
    origen: c.origen?.tipo || "organico",
    anuncio: (c.origen?.titulo || c.origen?.texto || "").slice(0, 120),
    folios: c.folios,
    pausada: pausada(c),
    asesor: c.mensajes.some((m) => m.rol === "asesor" && !m.auto),
  };
}

/**
 * Agrega un mensaje del cliente. WhatsApp no siempre manda los webhooks en orden: la respuesta automática del
 * anuncio (o de la app) puede llegar antes que el mensaje que contesta. Si el chat termina en mensajes de la app
 * que salieron a los pocos segundos de este (`autoSeg`) y antes no había un vendedor en el chat, son esa
 * respuesta automática: el mensaje se pone antes que ellos, se marcan `auto` y se quita la pausa que pusieron.
 * Devuelve cuántos mensajes quedaron como respuesta automática (0 = se agregó al final, como siempre).
 */
export function agregarCliente(c: Conversacion, x: MensajeWA, autoSeg: number, horasPausa: number, now = new Date()): number {
  let i = c.mensajes.length;
  if (autoSeg > 0 && x.tipo !== "reaction") {
    const t = Date.parse(x.ts);
    while (i > 0) {
      const m = c.mensajes[i - 1];
      const d = Date.parse(m.ts) - t;
      if (m.rol !== "asesor" || m.auto || !(d >= 0 && d <= autoSeg * 1000)) break;
      i--;
    }
  }
  if (i < c.mensajes.length) {
    const desde = Date.parse(x.ts) - horasPausa * 3600 * 1000;
    const vendedorAntes = c.mensajes.slice(0, i).some((m) => m.rol === "asesor" && !m.auto && Date.parse(m.ts) >= desde);
    const pausaPanel = c.pausa?.motivo === "panel" && pausada(c, now);
    if (vendedorAntes || pausaPanel) i = c.mensajes.length;
  }
  const n = c.mensajes.length - i;
  if (!n) {
    c.mensajes.push(x);
    return 0;
  }
  for (let k = i; k < c.mensajes.length; k++) c.mensajes[k] = { ...c.mensajes[k], auto: true };
  c.mensajes.splice(i, 0, x);
  if (c.pausa?.motivo === "asesor") delete c.pausa;
  return n;
}

/** Mensajes del cliente que todavía no tienen respuesta (los que van después de la última respuesta). */
export function pendientes(c: Conversacion): MensajeWA[] {
  const out: MensajeWA[] = [];
  for (let i = c.mensajes.length - 1; i >= 0; i--) {
    const m = c.mensajes[i];
    if (m.auto) continue; // una respuesta automática no cuenta como respuesta
    if (m.rol !== "cliente") break;
    out.unshift(m);
  }
  return out;
}
