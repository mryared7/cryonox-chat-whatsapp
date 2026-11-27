// Llamada a la API de Claude y armado del historial a partir de la conversación de WhatsApp.
//
// Variables de entorno:
//   ANTHROPIC_API_KEY  (obligatoria)
//   CLAUDE_MODEL       (opcional) por defecto claude-opus-5-5; más barato: claude-sonnet-5-5
//   CLAUDE_MAX_TOKENS  (opcional) tope de salida por respuesta, contando lo que el modelo piensa (por defecto 4000)

import type { Conversacion, MensajeWA } from "./conversacion.mts";
import { esperar } from "./util.mts";
import { sumarGasto } from "./gasto.mts";

const URL_API = "https://api.anthropic.com/v1/messages";
export const MODELO_DEFAULT = "claude-opus-5-5";
// El tope cuenta también lo que el modelo piensa antes de contestar (un cálculo de consumo puede usar
// cientos de tokens). Si aun así se corta, se vuelve a pedir una vez con el doble.
const maxTokens = () => Math.min(Math.max(Math.round(Number(Netlify.env.get("CLAUDE_MAX_TOKENS") || 4000)) || 4000, 1000), 16000);
const MAX_TURNOS = 40;

type Bloque =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } };

export type MensajeClaude = { role: "user" | "assistant"; content: string | Bloque[] };

export type Adjunto = { mime: string; datos: Buffer };

export const IMAGENES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
export const ADJUNTABLES = [...IMAGENES, "application/pdf"];

/** Texto del mensaje tal como lo ve Claude. */
function textoDe(m: MensajeWA): string {
  if (m.auto) return `[Respuesta automática que WhatsApp ya le mandó al cliente; no la escribió nadie de la agencia. No la repitas y contesta lo que el cliente preguntó]: ${m.texto}`;
  if (m.rol === "asesor") return `[Mensaje de un asesor de Cryonox]: ${m.texto}`;
  if (m.tipo === "plantilla") return `[Mensaje de presentación que Cryonox le mandó a esta persona por campaña (plantilla de WhatsApp con imagen y botones)]: ${m.texto}`;
  if (m.rol === "ia") {
    const reg = m.reg
      ? m.reg.ok
        ? `\n<<REG {"ok":true,"folio":"${m.reg.folio}"}>>`
        : `\n<<REG {"ok":false,"motivo":"${m.reg.motivo || "error"}"}>>`
      : "";
    return m.texto + reg;
  }
  return m.texto;
}

/**
 * Historial para Claude: cliente → user; IA y asesor → assistant. Junta mensajes seguidos del mismo
 * lado y, si la conversación la empezó la agencia, agrega una línea inicial del cliente.
 * Solo se mandan los archivos (imágenes o PDF) de los mensajes que se van a contestar.
 */
export function armarHistorial(c: Conversacion, adjuntos: Map<string, Adjunto>): MensajeClaude[] {
  const recientes = c.mensajes.filter((m) => m.tipo !== "reaction" || m.rol !== "cliente").slice(-MAX_TURNOS);
  const turnos: { role: "user" | "assistant"; bloques: Bloque[] }[] = [];
  for (const m of recientes) {
    const role = m.rol === "cliente" || m.auto ? "user" : "assistant";
    const bloques: Bloque[] = [];
    const adj = m.id ? adjuntos.get(m.id) : undefined;
    if (adj && role === "user") {
      const data = adj.datos.toString("base64");
      if (IMAGENES.includes(adj.mime)) bloques.push({ type: "image", source: { type: "base64", media_type: adj.mime, data } });
      else if (adj.mime === "application/pdf") bloques.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data } });
    }
    bloques.push({ type: "text", text: textoDe(m) || "(mensaje vacío)" });
    const ultimo = turnos[turnos.length - 1];
    if (ultimo && ultimo.role === role) ultimo.bloques.push(...bloques);
    else turnos.push({ role, bloques });
  }
  if (turnos[0]?.role === "assistant") {
    turnos.unshift({ role: "user", bloques: [{ type: "text", text: "(La conversación la inició la agencia.)" }] });
  }
  return turnos.map((t) => {
    // Unir textos seguidos en uno solo, separados por salto de línea.
    const out: Bloque[] = [];
    for (const b of t.bloques) {
      const prev = out[out.length - 1];
      if (b.type === "text" && prev?.type === "text") prev.text += "\n" + b.text;
      else out.push(b.type === "text" ? { ...b } : b);
    }
    const soloTexto = out.length === 1 && out[0].type === "text";
    return { role: t.role, content: soloTexto ? (out[0] as { text: string }).text : out };
  });
}

const pausaReintento = () => Number(Netlify.env.get("CLAUDE_REINTENTO_MS") || 3000);

export type RespuestaClaude = { texto: string; uso: Record<string, unknown>; stop: string };

/** Pide la respuesta a Claude. Reintenta una vez si la API está saturada. */
export async function pedirRespuesta(
  sistemaFijo: string,
  sistemaVariable: string,
  mensajes: MensajeClaude[],
): Promise<RespuestaClaude> {
  const apiKey = Netlify.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new Error("Falta la variable de entorno ANTHROPIC_API_KEY");
  const model = Netlify.env.get("CLAUDE_MODEL") || MODELO_DEFAULT;
  const system: { type: "text"; text: string; cache_control?: { type: "ephemeral" } }[] = [
    { type: "text", text: sistemaFijo, cache_control: { type: "ephemeral" } },
  ];
  if (sistemaVariable.trim()) system.push({ type: "text", text: sistemaVariable }); // la API no acepta bloques vacíos
  const tope = maxTokens();
  const r1 = await llamar(apiKey, { model, max_tokens: tope, system, messages: mensajes });
  if (r1.stop !== "max_tokens") return r1;
  console.warn(JSON.stringify({ evento: "wa_cortada", max_tokens: tope }));
  const r2 = await llamar(apiKey, { model, max_tokens: Math.min(tope * 2, 32000), system, messages: mensajes });
  return r2;
}

async function llamar(apiKey: string, peticion: Record<string, unknown>): Promise<RespuestaClaude> {
  const cuerpo = JSON.stringify(peticion);
  const model = String(peticion.model);
  let ultimoError = "";
  for (let intento = 0; intento < 3; intento++) {
    let r: Response;
    try {
      r = await fetch(URL_API, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: cuerpo,
        signal: AbortSignal.timeout(90000),
      });
    } catch (err) {
      ultimoError = `red: ${String((err as Error)?.message || err)}`;
      await esperar(pausaReintento() * (intento + 1));
      continue;
    }
    if (r.ok) {
      const j: any = await r.json();
      const texto = (j?.content || [])
        .filter((b: any) => b?.type === "text")
        .map((b: any) => b.text)
        .join("")
        .trim();
      const uso = { model, ...(j?.usage || {}) };
      console.log(JSON.stringify({ evento: "wa_uso", stop: j?.stop_reason, ...uso }));
      await sumarGasto(uso); // para las pantallas StickS3; nunca lanza error
      return { texto, uso, stop: String(j?.stop_reason || "") };
    }
    ultimoError = `${r.status} ${(await r.text().catch(() => "")).slice(0, 300)}`;
    if (r.status !== 429 && r.status !== 529 && r.status < 500) break;
    await esperar(pausaReintento() * (intento + 1));
  }
  throw new Error(`Error de la API de Claude: ${ultimoError}`);
}
