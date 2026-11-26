// Resumen en números para las pantallas StickS3 de escritorio: sin nombres, teléfonos ni mensajes.
// Mismas reglas que el panel: los prospectos son las solicitudes de los últimos 30 días.

import type { Area } from "./agencia.mts";
import { leer, pendientes, type Conversacion, type MensajeWA, type ResumenConv } from "./conversacion.mts";
import { gastoIA } from "./gasto.mts";
import { ahoraMX, almacen, iaActiva, sumarDias, type Solicitud } from "./util.mts";

/** Un mensaje del cliente (que no sea reacción) sin respuesta por más de este tiempo cuenta como "sin responder". */
export const ESPERA_SIN_RESPONDER_MS = 3 * 60 * 1000;

// Palabras de un mensaje de cierre ("gracias", "ok, perfecto", "que le vaya bien"): no esperan respuesta.
const CIERRE = new Set(
  ("gracias muchas mil ok okay oki okey va vale sale perfecto excelente listo de acuerdo entendido enterado " +
    "igualmente saludos bendiciones buen buena buenas dia dias tarde tardes noche noches hasta luego pronto " +
    "quedo atento atenta muy amable super genial claro bien esta bueno que le te vaya y a usted ud con gusto " +
    "por todo su apoyo atencion gracia graciaas grax thx").split(" "),
);

/** Un mensaje del cliente que no espera respuesta: reacción, sticker, solo emojis o un cierre corto sin pregunta. */
export function esCierre(m: Pick<MensajeWA, "tipo" | "texto">): boolean {
  if (m.tipo === "reaction" || m.tipo === "sticker") return true;
  if (m.tipo && m.tipo !== "text") return false;
  const t = m.texto || "";
  if (/[?¿]/.test(t)) return false;
  const limpio = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9ñ\s]/g, " ").trim();
  if (!limpio) return true; // solo emojis o signos
  const palabras = limpio.split(/\s+/);
  return palabras.length <= 8 && palabras.every((p) => CIERRE.has(p));
}

/** Desde cuándo espera respuesta el cliente (el último mensaje que la necesita), o null si no espera. */
export function esperandoDesde(conv: Conversacion, now = new Date()): string | null {
  // Lo que el equipo marcó como atendido en el panel (lo resolvió por teléfono, en persona…) ya no cuenta.
  const espera = pendientes(conv).filter((m) => !esCierre(m) && !(conv.atendidoHasta && m.ts <= conv.atendidoHasta));
  const ultimo = espera[espera.length - 1];
  return ultimo && now.getTime() - Date.parse(ultimo.ts) > ESPERA_SIN_RESPONDER_MS ? ultimo.ts : null;
}

/** Conversaciones de hoy y de ayer donde el cliente espera respuesta (las mismas que cuenta la pantalla). */
export async function conversacionesSinResponder(now = new Date()): Promise<(ResumenConv & { esperaDesde: string })[]> {
  const store = almacen();
  const hoy = ahoraMX(now).fecha;
  const leerDia = async (fecha: string) => {
    const { blobs } = await store.list({ prefix: `idx/${fecha}/` });
    return (await leerVarios(store, blobs.map((b) => b.key))).map(([, c]) => c as ResumenConv);
  };
  // Una conversación puede estar en los dos días: vale su resumen más reciente.
  const ultimas = new Map<string, ResumenConv>();
  for (const c of [...(await leerDia(sumarDias(hoy, -1))), ...(await leerDia(hoy))]) {
    const previa = ultimas.get(c.waId);
    if (!previa || previa.actualizado < c.actualizado) ultimas.set(c.waId, c);
  }
  // Solo las que terminan en un mensaje del cliente; de esas se revisa la conversación completa.
  const candidatas = [...ultimas.values()].filter((c) => c.ultimoRol === "cliente");
  const out: (ResumenConv & { esperaDesde: string })[] = [];
  for (let i = 0; i < candidatas.length; i += 10) {
    const lote = await Promise.all(candidatas.slice(i, i + 10).map((c) => leer(c.waId).catch(() => null)));
    lote.forEach((c, j) => {
      const desde = c ? esperandoDesde(c, now) : null;
      if (desde) out.push({ ...candidatas[i + j], esperaDesde: desde });
    });
  }
  return out.sort((a, b) => (a.esperaDesde < b.esperaDesde ? -1 : 1));
}

export type ResumenPantalla = {
  hora: string;
  ia: boolean;
  /** Clientes esperando respuesta (conversaciones de hoy y de ayer). */
  sinResponder: number;
  hoy: { chats: number; prospectos: number; pedidos: number };
  pendientes: number;
  pendientesArea: Record<Area, number>;
  d30: { prospectos: number; anuncio: number; cotizacion: number; pedido: number; venta: number };
  /** Lo que ha costado la API de Claude (USD), desde que se empezó a registrar. */
  gastoIA: { hoy: number; mes: number; llamadasHoy: number };
};

export async function resumenPantalla(now = new Date()): Promise<ResumenPantalla> {
  const store = almacen();
  const { fecha: hoy, hora } = ahoraMX(now);

  // Conversaciones de hoy (índice idx/<fecha>/<waId>, el mismo que usa el panel).
  const { blobs: idxHoy } = await store.list({ prefix: `idx/${hoy}/` });
  // Clientes esperando respuesta: hoy y ayer (para no perder a quien escribió de noche).
  // Las reacciones, los stickers y los cierres ("gracias", "ok") no esperan respuesta.
  const sinResponder = (await conversacionesSinResponder(now)).length;

  // Prospectos de los últimos 30 días (llave sol/<fecha>/<folio>).
  const desde = sumarDias(hoy, -30);
  const { blobs } = await store.list({ prefix: "sol/" });
  const sols = await leerVarios(
    store,
    blobs.map((b) => b.key).filter((k) => k.slice(4, 14) >= desde),
  );
  const n = (f: (s: Solicitud, llave: string) => boolean) => sols.filter(([k, s]) => f(s as Solicitud, k)).length;

  const pendiente = (s: Solicitud) => s.estado === "pendiente";

  return {
    hora,
    ia: await iaActiva(),
    sinResponder,
    hoy: {
      chats: idxHoy.length,
      prospectos: n((_, k) => k.slice(4, 14) === hoy),
      pedidos: n((s, k) => s.tipo === "pedido" && k.slice(4, 14) === hoy),
    },
    pendientes: n(pendiente),
    pendientesArea: {
      ventas: n((s) => pendiente(s)),
    },
    gastoIA: await gastoIA(now),
    d30: {
      prospectos: sols.length,
      anuncio: n((s) => s.origen?.tipo === "anuncio"),
      cotizacion: n((s) => s.resultado === "cotizacion" || s.resultado === "venta"),
      pedido: n((s) => s.tipo === "pedido"),
      venta: n((s) => s.resultado === "venta"),
    },
  };
}

async function leerVarios(store: ReturnType<typeof almacen>, llaves: string[]): Promise<[string, unknown][]> {
  const out: [string, unknown][] = [];
  for (let i = 0; i < llaves.length; i += 10) {
    const lote = llaves.slice(i, i + 10);
    const datos = await Promise.all(lote.map((k) => store.get(k, { type: "json" }).catch(() => null)));
    lote.forEach((k, j) => {
      if (datos[j]) out.push([k, datos[j]]);
    });
  }
  return out;
}
