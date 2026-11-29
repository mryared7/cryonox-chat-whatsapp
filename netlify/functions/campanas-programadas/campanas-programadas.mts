// Función programada: cada 5 minutos arranca las campañas cuya hora de envío programada ya llegó.

import type { Config, Context } from "@netlify/functions";
import { lanzarProgramadas } from "../../lib/campanas.mts";
import { secretoInterno } from "../../lib/util.mts";

export default async (_req: Request, context: Context) => {
  const sitio = (Netlify.env.get("URL") || context.site?.url || "").replace(/\/$/, "");
  if (!sitio) {
    console.error("No se sabe la dirección del sitio para arrancar campañas programadas");
    return;
  }
  try {
    const ids = await lanzarProgramadas(sitio, await secretoInterno());
    if (ids.length) console.log(JSON.stringify({ evento: "campana_programada_arrancada", ids }));
  } catch (err) {
    console.error("No se pudieron revisar las campañas programadas", err);
  }
};

export const config: Config = { schedule: "*/5 * * * *" };
