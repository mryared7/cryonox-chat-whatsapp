// Gasto de la API de Claude: cada respuesta suma sus tokens y su costo al día (blob gasto/<fecha>),
// para mostrar en las pantallas StickS3 cuánto cuesta la IA hoy y en el mes.
// Nunca debe interrumpir una respuesta: si algo falla aquí, solo se registra en los logs.

import { ahoraMX, almacen, esperar } from "./util.mts";

/** Precios en USD por millón de tokens (lista de precios de Claude, noviembre 2026). */
type Precio = { entrada: number; salida: number; cache5m: number; cache1h: number; lectura: number };
export const PRECIOS: Record<string, Precio> = {
  "claude-opus-5-5": { entrada: 4, salida: 20, cache5m: 5, cache1h: 8, lectura: 0.2 },
  "claude-sonnet-5-5": { entrada: 2, salida: 10, cache5m: 2.5, cache1h: 4, lectura: 0.1 },
  // Haiku 5.5: precio para prompts de hasta 100K tokens (las conversaciones del WhatsApp son mucho más cortas).
  "claude-haiku-5-5": { entrada: 0.1, salida: 0.5, cache5m: 0.125, cache1h: 0.2, lectura: 0.01 },
};

/** Si el modelo no está en la lista se usa el de Opus, el más caro, para no quedarse corto. */
function precioDe(modelo: string): Precio {
  const clave = Object.keys(PRECIOS).find((k) => modelo === k || modelo.startsWith(`${k}-`));
  return PRECIOS[clave || "claude-opus-5-5"];
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Costo en USD de una respuesta a partir del campo `usage` de la API. */
export function costoUSD(uso: Record<string, any>): number {
  const p = precioDe(String(uso.model || ""));
  const escrituraTotal = num(uso.cache_creation_input_tokens);
  const de1h = num(uso.cache_creation?.ephemeral_1h_input_tokens);
  const de5m = Math.max(0, escrituraTotal - de1h);
  return (
    (num(uso.input_tokens) * p.entrada +
      num(uso.output_tokens) * p.salida +
      de5m * p.cache5m +
      de1h * p.cache1h +
      num(uso.cache_read_input_tokens) * p.lectura) /
    1e6
  );
}

export type GastoDia = {
  usd: number;
  llamadas: number;
  entrada: number;
  salida: number;
  cacheEscritura: number;
  cacheLectura: number;
};

export const llaveGasto = (fecha: string) => `gasto/${fecha}`;

/** Suma una llamada a la API al gasto del día. No lanza errores. */
export async function sumarGasto(uso: Record<string, any>, now = new Date()): Promise<void> {
  try {
    const store = almacen();
    const llave = llaveGasto(ahoraMX(now).fecha);
    const usd = costoUSD(uso);
    for (let intento = 0; intento < 12; intento++) {
      let actual = await store.getWithMetadata(llave, { type: "json" });
      let etag = actual?.etag;
      if (actual && !etag) {
        // Igual que en conversacion.mts: algunos entornos no devuelven la ETag al leer;
        // se toma del listado y se vuelve a leer, en ese orden.
        etag = (await store.list({ prefix: llave })).blobs.find((b) => b.key === llave)?.etag;
        actual = await store.getWithMetadata(llave, { type: "json" });
      }
      const previo = (actual?.data as GastoDia | undefined) || { usd: 0, llamadas: 0, entrada: 0, salida: 0, cacheEscritura: 0, cacheLectura: 0 };
      const nuevo: GastoDia = {
        usd: previo.usd + usd,
        llamadas: previo.llamadas + 1,
        entrada: previo.entrada + num(uso.input_tokens),
        salida: previo.salida + num(uso.output_tokens),
        cacheEscritura: previo.cacheEscritura + num(uso.cache_creation_input_tokens),
        cacheLectura: previo.cacheLectura + num(uso.cache_read_input_tokens),
      };
      // Escritura condicional: si dos respuestas suman al mismo tiempo, ninguna pisa a la otra.
      const opciones = actual?.data && etag ? { onlyIfMatch: etag } : { onlyIfNew: true as const };
      const { modified } = await store.setJSON(llave, nuevo, opciones);
      if (modified) return;
      await esperar(50 + Math.random() * 150);
    }
    console.warn("No se pudo sumar el gasto de la IA (demasiadas escrituras simultáneas)");
  } catch (err) {
    console.error("No se pudo sumar el gasto de la IA", String(err).slice(0, 200));
  }
}

/** Gasto del día y del mes en curso (hora de Puebla). */
export async function gastoIA(now = new Date()): Promise<{ hoy: number; mes: number; llamadasHoy: number }> {
  const store = almacen();
  const hoy = ahoraMX(now).fecha;
  const { blobs } = await store.list({ prefix: `gasto/${hoy.slice(0, 7)}-` });
  let mes = 0;
  let deHoy: GastoDia | null = null;
  for (let i = 0; i < blobs.length; i += 10) {
    const lote = blobs.slice(i, i + 10);
    const datos = await Promise.all(lote.map((b) => store.get(b.key, { type: "json" }).catch(() => null)));
    lote.forEach((b, j) => {
      const g = datos[j] as GastoDia | null;
      if (!g) return;
      mes += num(g.usd);
      if (b.key === llaveGasto(hoy)) deHoy = g;
    });
  }
  const redondo = (n: number) => Math.round(n * 100) / 100;
  return { hoy: redondo(num((deHoy as GastoDia | null)?.usd)), mes: redondo(mes), llamadasHoy: (deHoy as GastoDia | null)?.llamadas || 0 };
}
