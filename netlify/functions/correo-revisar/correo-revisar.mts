// Función programada: cada 2 minutos arranca la revisión del buzón de ventas (/api/correo).
// Si no está configurado CORREO_API_TOKEN, no hace nada.

import type { Config, Context } from "@netlify/functions";
import { correoConfigurado, dispararRevisionCorreo } from "../../lib/correo.mts";
import { secretoInterno } from "../../lib/util.mts";

export default async (_req: Request, context: Context) => {
  if (!correoConfigurado()) return;
  const sitio = (Netlify.env.get("URL") || context.site?.url || "").replace(/\/$/, "");
  if (!sitio) {
    console.error("No se sabe la dirección del sitio para revisar el correo");
    return;
  }
  await dispararRevisionCorreo(sitio, await secretoInterno());
};

export const config: Config = { schedule: "*/2 * * * *" };
