// Conexión con WhatsApp. Funciona con la Cloud API de Meta directa o a través de un proveedor
// que maneje la coexistencia con la app WhatsApp Business (360dialog o Kapso). Los tres usan el
// mismo formato de mensajes y webhooks de Meta; cambian la dirección, la clave y la firma.
//
// Variables de entorno:
//   WA_PROVEEDOR        "meta" (por defecto), "360dialog" o "kapso"
//   WA_TOKEN            meta: token permanente de usuario del sistema · 360dialog: D360-API-KEY · kapso: X-API-Key
//   WA_PHONE_NUMBER_ID  identificador del número (meta y kapso; en 360dialog es opcional)
//   WA_APP_SECRET       meta: clave secreta de la app (para revisar la firma X-Hub-Signature-256)
//   WA_WEBHOOK_SECRET   360dialog y kapso: clave que tú eliges para la firma o encabezado del webhook
//   WA_VERIFY_TOKEN     meta: texto que tú eliges para verificar el webhook en el panel de Meta
//   WA_GRAPH_VERSION    opcional, por defecto v24.0

import { createHmac, timingSafeEqual } from "node:crypto";
import { esperar } from "./util.mts";

type Proveedor = "meta" | "360dialog" | "kapso";

export function proveedor(): Proveedor {
  const p = (Netlify.env.get("WA_PROVEEDOR") || "meta").trim().toLowerCase();
  return p === "360dialog" || p === "kapso" ? p : "meta";
}

function version(): string {
  return Netlify.env.get("WA_GRAPH_VERSION") || "v24.0";
}

function phoneId(): string {
  return (Netlify.env.get("WA_PHONE_NUMBER_ID") || "").trim();
}

function base(): string {
  switch (proveedor()) {
    case "360dialog":
      return "https://waba-v2.360dialog.io";
    case "kapso":
      return `https://api.kapso.ai/meta/whatsapp/${version()}`;
    default:
      return `https://graph.facebook.com/${version()}`;
  }
}

function autorizacion(): Record<string, string> {
  const token = (Netlify.env.get("WA_TOKEN") || "").trim();
  switch (proveedor()) {
    case "360dialog":
      return { "D360-API-KEY": token };
    case "kapso":
      return { "X-API-Key": token };
    default:
      return { authorization: `Bearer ${token}` };
  }
}

function urlMensajes(): string {
  return proveedor() === "360dialog" ? `${base()}/messages` : `${base()}/${phoneId()}/messages`;
}

export function configurado(): { ok: boolean; falta: string[] } {
  const falta: string[] = [];
  if (!Netlify.env.get("WA_TOKEN")) falta.push("WA_TOKEN");
  if (proveedor() !== "360dialog" && !phoneId()) falta.push("WA_PHONE_NUMBER_ID");
  if (proveedor() === "meta" && !Netlify.env.get("WA_APP_SECRET")) falta.push("WA_APP_SECRET");
  if (proveedor() !== "meta" && !Netlify.env.get("WA_WEBHOOK_SECRET")) falta.push("WA_WEBHOOK_SECRET");
  return { ok: falta.length === 0, falta };
}

function iguales(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Revisa que el webhook venga de Meta o del proveedor:
 * - Meta: X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(cuerpo, WA_APP_SECRET)
 * - Kapso: X-Webhook-Signature = HMAC-SHA256(cuerpo, WA_WEBHOOK_SECRET) en hexadecimal
 * - 360dialog: encabezado X-Clave-Webhook (o ?clave= en la URL) igual a WA_WEBHOOK_SECRET
 */
export function firmaValida(headers: Headers, cuerpo: Buffer, url: URL): boolean {
  const appSecret = (Netlify.env.get("WA_APP_SECRET") || "").trim();
  const secreto = (Netlify.env.get("WA_WEBHOOK_SECRET") || "").trim();

  const hub = headers.get("x-hub-signature-256");
  if (hub && appSecret) {
    const esperada = "sha256=" + createHmac("sha256", appSecret).update(cuerpo).digest("hex");
    if (iguales(hub.trim().toLowerCase(), esperada)) return true;
  }
  if (!secreto) return false;
  const kapso = headers.get("x-webhook-signature");
  if (kapso) {
    const esperada = createHmac("sha256", secreto).update(cuerpo).digest("hex");
    if (iguales(kapso.trim().toLowerCase(), esperada)) return true;
  }
  const clave = headers.get("x-clave-webhook") || url.searchParams.get("clave") || "";
  return clave.length > 0 && iguales(clave, secreto);
}

async function llamar(url: string, init: RequestInit, intentos = 2): Promise<Response> {
  let ultimo: Response | null = null;
  for (let i = 0; i < intentos; i++) {
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) });
      if (r.status !== 429 && r.status < 500) return r;
      ultimo = r;
    } catch (err) {
      if (i === intentos - 1) throw err;
    }
    await esperar(1500 * (i + 1));
  }
  return ultimo!;
}

/** Manda un mensaje de texto. Devuelve el id del mensaje (wamid) o el error. */
export async function enviarTexto(to: string, cuerpo: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const r = await llamar(urlMensajes(), {
      method: "POST",
      headers: { ...autorizacion(), "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { preview_url: false, body: cuerpo },
      }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = j?.error || j?.meta || j;
      return { ok: false, error: `${r.status} ${JSON.stringify(e).slice(0, 300)}` };
    }
    return { ok: true, id: String(j?.messages?.[0]?.id || "") };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message || err).slice(0, 300) };
  }
}

export type EnvioPlantilla =
  | { ok: true; id: string; waId: string }
  | { ok: false; error: string; codigo?: number; detener?: boolean };

/**
 * Manda una plantilla aprobada (mensaje que inicia la conversación o que sale fuera de la ventana de 24 h).
 * Devuelve el id del mensaje y el número de WhatsApp tal como lo registra Meta (wa_id), que puede ser
 * distinto del que se escribió (p. ej. 52… contra 521… en México). `detener` = el error no es del número
 * sino de la plantilla o de la cuenta: no tiene caso seguir mandando.
 */
export async function enviarPlantilla(
  to: string,
  p: { nombre: string; idioma: string; imagen?: string; variables: string[] },
): Promise<EnvioPlantilla> {
  const components: Record<string, unknown>[] = [];
  if (p.imagen) components.push({ type: "header", parameters: [{ type: "image", image: { link: p.imagen } }] });
  if (p.variables.length) components.push({ type: "body", parameters: p.variables.map((text) => ({ type: "text", text })) });
  try {
    const r = await llamar(urlMensajes(), {
      method: "POST",
      headers: { ...autorizacion(), "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "template",
        template: { name: p.nombre, language: { code: p.idioma }, ...(components.length ? { components } : {}) },
      }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = j?.error || j?.meta || j;
      const codigo = Number(e?.code) || undefined;
      const titulo = String(e?.error_data?.details || e?.message || e?.title || "").slice(0, 200);
      // 132000-132016: la plantilla no existe, no está aprobada o sus parámetros no cuadran. 401/403: clave.
      // 131031: cuenta bloqueada. 131042: problema de pago. 130429/131056/131048: límite o spam.
      const detener =
        r.status === 401 || r.status === 403 || (codigo !== undefined && ((codigo >= 132000 && codigo <= 132016) || [131031, 131042, 131048, 131056, 130429, 190].includes(codigo)));
      return { ok: false, error: `${r.status}${codigo ? ` · ${codigo}` : ""} ${titulo || JSON.stringify(e).slice(0, 200)}`.trim(), codigo, detener };
    }
    return { ok: true, id: String(j?.messages?.[0]?.id || ""), waId: String(j?.contacts?.[0]?.wa_id || to).replace(/\D/g, "") || to };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message || err).slice(0, 300) };
  }
}

/** Manda un PDF por enlace (WhatsApp lo descarga de esa dirección). */
export async function enviarDocumento(
  to: string,
  link: string,
  archivo: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const r = await llamar(urlMensajes(), {
      method: "POST",
      headers: { ...autorizacion(), "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "document", document: { link, filename: archivo } }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: `${r.status} ${JSON.stringify(j?.error || j?.meta || j).slice(0, 300)}` };
    return { ok: true, id: String(j?.messages?.[0]?.id || "") };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message || err).slice(0, 300) };
  }
}

/** Marca el mensaje como leído y muestra "escribiendo…" (dura hasta 25 s o hasta que se responde). */
export async function marcarLeido(messageId: string, escribiendo = true): Promise<void> {
  try {
    const r = await fetch(urlMensajes(), {
      method: "POST",
      headers: { ...autorizacion(), "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        ...(escribiendo ? { typing_indicator: { type: "text" } } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.warn("No se pudo marcar como leído", r.status, (await r.text().catch(() => "")).slice(0, 200));
  } catch (err) {
    console.warn("No se pudo marcar como leído", String(err).slice(0, 200));
  }
}

const MAX_BYTES = 4_500_000;

/** Descarga una imagen o documento que mandó el cliente. Devuelve null si no se pudo o es muy grande. */
export async function descargarMedia(mediaId: string): Promise<{ mime: string; datos: Buffer } | null> {
  try {
    const p = proveedor();
    const info = await fetch(
      p === "kapso" ? `${base()}/${mediaId}?phone_number_id=${encodeURIComponent(phoneId())}` : `${base()}/${mediaId}`,
      { headers: autorizacion(), signal: AbortSignal.timeout(10000) },
    );
    if (!info.ok) throw new Error(`info ${info.status}`);
    const j: any = await info.json();
    const mime = String(j?.mime_type || "");
    if (Number(j?.file_size) > MAX_BYTES) return null;
    let url = String(j?.download_url || j?.url || "");
    if (!url) throw new Error("sin url");
    let headers: Record<string, string> = autorizacion();
    if (p === "360dialog") url = url.replace(/^https:\/\/lookaside\.fbsbx\.com/, "https://waba-v2.360dialog.io");
    if (p === "kapso" && j?.download_url) headers = {};
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`descarga ${r.status}`);
    const datos = Buffer.from(await r.arrayBuffer());
    if (datos.length > MAX_BYTES) return null;
    return { mime: mime || r.headers.get("content-type") || "", datos };
  } catch (err) {
    console.warn("No se pudo descargar el archivo", mediaId, String(err).slice(0, 200));
    return null;
  }
}

/**
 * Convierte el texto de Claude al formato de WhatsApp: **negritas** → *negritas*,
 * sin encabezados de Markdown, y lo parte si pasa del límite de 4,096 caracteres.
 */
export function formatoWhatsApp(texto: string): string[] {
  const limpio = texto
    .replace(/\r\n/g, "\n")
    .replace(/\*\*([^*\n]+?)\*\*/g, "*$1*")
    .replace(/__([^_\n]+?)__/g, "_$1_")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/^\s*[•·]\s+/gm, "- ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const partes: string[] = [];
  let resto = limpio;
  while (resto.length > 3800) {
    let corte = resto.lastIndexOf("\n\n", 3800);
    if (corte < 1500) corte = resto.lastIndexOf("\n", 3800);
    if (corte < 1500) corte = 3800;
    partes.push(resto.slice(0, corte).trim());
    resto = resto.slice(corte).trim();
  }
  if (resto) partes.push(resto);
  return partes;
}
