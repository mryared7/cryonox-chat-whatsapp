// Números del WhatsApp para las pantallas StickS3 de escritorio: GET /api/stick?clave=<STICK_CLAVE>
// Tiene su propia clave (variable STICK_CLAVE), distinta de la contraseña del panel,
// porque esta clave queda guardada dentro de cada pantalla. Solo regresa conteos.

import type { Config } from "@netlify/functions";
import { createHash, timingSafeEqual } from "node:crypto";
import { resumenPantalla, type ResumenPantalla } from "../../lib/pantalla.mts";

// Varias pantallas preguntan cada pocos minutos: se guarda el resultado 2 minutos
// para no leer el almacén en cada consulta.
const VIGENCIA_MS = 2 * 60 * 1000;
let memoria: { cuando: number; datos: ResumenPantalla } | null = null;

export default async (req: Request) => {
  const clave = Netlify.env.get("STICK_CLAVE");
  if (!clave) return json({ error: "Falta configurar STICK_CLAVE en Netlify" }, 503);
  if (!iguales(new URL(req.url).searchParams.get("clave") || "", clave)) return json({ error: "clave incorrecta" }, 401);
  try {
    if (!memoria || Date.now() - memoria.cuando > VIGENCIA_MS) memoria = { cuando: Date.now(), datos: await resumenPantalla() };
    return json(memoria.datos);
  } catch (err) {
    console.error("Error del resumen para pantallas", err);
    return json({ error: "Error al leer los datos" }, 500);
  }
};

export const config: Config = {
  path: "/api/stick",
  method: ["GET"],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ["ip", "domain"] },
};

function iguales(dada: string, clave: string): boolean {
  const a = createHash("sha256").update(dada).digest();
  const b = createHash("sha256").update(clave).digest();
  return dada.length > 0 && timingSafeEqual(a, b);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
