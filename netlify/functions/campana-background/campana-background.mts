// Función en segundo plano (hasta 15 minutos): manda una campaña de plantillas.
// La arranca el panel con una clave interna; nadie más puede llamarla. Si se acaba el tiempo y quedan
// contactos pendientes, se vuelve a arrancar sola. Nunca lanza error (Netlify la reintentaría).

import type { Config } from "@netlify/functions";
import { dispararCampana, enviarCampana, ID_CAMP_RE } from "../../lib/campanas.mts";
import { secretoInterno } from "../../lib/util.mts";

export default async (req: Request) => {
  try {
    if (req.method !== "POST") return;
    const secreto = await secretoInterno();
    if (req.headers.get("x-clave-interna") !== secreto) {
      console.warn("Llamada a /api/campana sin clave interna");
      return;
    }
    const { id } = (await req.json().catch(() => ({}))) as { id?: string };
    if (typeof id !== "string" || !ID_CAMP_RE.test(id)) return;
    const origen = new URL(req.url).origin;
    const resultado = await enviarCampana(id, origen);
    console.log(JSON.stringify({ evento: "wa_campana", id, resultado }));
    if (resultado === "seguir") await dispararCampana(origen, secreto, id);
  } catch (err) {
    console.error("Error al mandar la campaña", err);
  }
};

export const config: Config = { path: "/api/campana", method: ["POST"], background: true };
