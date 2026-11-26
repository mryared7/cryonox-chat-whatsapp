// Función en segundo plano (hasta 15 minutos): la IA contesta un mensaje de WhatsApp.
// La arranca el webhook con una clave interna; nadie más puede llamarla.
// Nunca lanza error: si lo hiciera, Netlify la reintentaría y el cliente podría recibir dos respuestas.

import type { Config } from "@netlify/functions";
import { WAID_RE } from "../../lib/conversacion.mts";
import { responder } from "../../lib/responder.mts";
import { secretoInterno } from "../../lib/util.mts";

export default async (req: Request) => {
  try {
    if (req.method !== "POST") return;
    const secreto = await secretoInterno();
    if (req.headers.get("x-clave-interna") !== secreto) {
      console.warn("Llamada a /api/responder sin clave interna");
      return;
    }
    const { waId, id } = (await req.json().catch(() => ({}))) as { waId?: string; id?: string };
    if (typeof waId !== "string" || !WAID_RE.test(waId) || typeof id !== "string" || !id) return;
    const resultado = await responder(waId, id, new URL(req.url).origin);
    console.log(JSON.stringify({ evento: "wa_respuesta", resultado }));
  } catch (err) {
    console.error("Error al responder", err);
  }
};

export const config: Config = { path: "/api/responder", method: ["POST"], background: true };
