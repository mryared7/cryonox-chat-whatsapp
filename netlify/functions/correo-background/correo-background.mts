// Función en segundo plano (hasta 15 minutos): revisa el buzón de ventas, avisa de los correos nuevos y
// de los seguimientos que ya vencieron.
// La arrancan la función programada /correo-revisar y el botón «Revisar ahora» del panel, con la clave
// interna; nadie más puede llamarla. Nunca lanza error (Netlify la reintentaría).

import type { Config } from "@netlify/functions";
import { correoConfigurado, revisarCorreo, revisarSeguimientos } from "../../lib/correo.mts";
import { secretoInterno } from "../../lib/util.mts";

export default async (req: Request) => {
  try {
    if (req.method !== "POST") return;
    if (req.headers.get("x-clave-interna") !== (await secretoInterno())) {
      console.warn("Llamada a /api/correo sin clave interna");
      return;
    }
    if (!correoConfigurado()) return;
    const sitio = new URL(req.url).origin;
    try {
      const r = await revisarCorreo(sitio);
      if (r.nuevos || r.primeraVez) console.log(JSON.stringify({ evento: "correo_revision", ...r }));
    } catch (err) {
      console.error("Error al revisar el correo", err);
    }
    // Los seguimientos se avisan aunque el buzón no responda.
    await revisarSeguimientos(sitio);
  } catch (err) {
    console.error("Error al revisar el correo", err);
  }
};

export const config: Config = { path: "/api/correo", method: ["POST"], background: true };
