// Webhook de WhatsApp (Meta, 360dialog o Kapso).
// GET: verificación del webhook en el panel de Meta (hub.challenge).
// POST: revisa la firma, guarda los mensajes del cliente y los del asesor (desde la app WhatsApp
// Business, en modo coexistencia), y arranca la respuesta de la IA en segundo plano.
// Contesta rápido con 200 para que Meta no reintente.
//
// Variables de entorno: ver netlify/lib/whatsapp.mts. Además:
//   IA_PAUSA_HORAS  horas que la IA se queda callada en un chat después de que escribe un asesor (por defecto 12)
//   IA_AUTO_SEG     segundos tras el mensaje del cliente en que un mensaje de la app cuenta como respuesta automática (10)

import type { Config, Context } from "@netlify/functions";
import { alContestar, alEstadoMensaje, darDeBaja, esNoMeInteresa } from "../../lib/campanas.mts";
import { actualizar, agregarCliente, nueva, pausada, WAID_RE, type MensajeWA } from "../../lib/conversacion.mts";
import { dispararRespuesta, secretoInterno, waIdUnico, type Origen } from "../../lib/util.mts";
import { firmaValida } from "../../lib/whatsapp.mts";

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);

  if (req.method === "GET") {
    const esperado = Netlify.env.get("WA_VERIFY_TOKEN");
    const challenge = url.searchParams.get("hub.challenge");
    if (url.searchParams.get("hub.mode") === "subscribe" && esperado && url.searchParams.get("hub.verify_token") === esperado && challenge) {
      return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
    }
    return new Response("Prohibido", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Método no permitido", { status: 405 });

  const cuerpo = Buffer.from(await req.arrayBuffer());
  if (!firmaValida(req.headers, cuerpo, url)) {
    // Diagnóstico sin datos sensibles: qué encabezados de firma llegaron y el largo de las claves configuradas.
    const firmas = ["x-hub-signature-256", "x-webhook-signature", "x-clave-webhook"].filter((h) => req.headers.has(h));
    console.warn(
      `Webhook con firma no válida · encabezados: ${firmas.join(", ") || "ninguno"} · ` +
        `largo WA_WEBHOOK_SECRET: ${(Netlify.env.get("WA_WEBHOOK_SECRET") || "").trim().length} · ` +
        `largo WA_APP_SECRET: ${(Netlify.env.get("WA_APP_SECRET") || "").trim().length} · evento: ${req.headers.get("x-webhook-event") || "-"}`,
    );
    return new Response("Firma no válida", { status: 401 });
  }

  let body: any;
  try {
    body = JSON.parse(cuerpo.toString("utf8"));
  } catch {
    return new Response("ok", { status: 200 });
  }

  const miNumero = (Netlify.env.get("WA_PHONE_NUMBER_ID") || "").trim();
  const disparos: { waId: string; id: string }[] = [];
  const eventoKapso = req.headers.get("x-webhook-event") || "";

  try {
    // Formato de eventos de Kapso (whatsapp.message.received / .sent), sueltos o en lote.
    if (eventoKapso.startsWith("whatsapp.") || body?.batch === true || (body?.message && body?.phone_number_id)) {
      const items = body?.batch === true && Array.isArray(body.data) ? body.data : [body];
      const evento = eventoKapso || String(body?.type || "");
      for (const item of items) {
        if (miNumero && item?.phone_number_id && String(item.phone_number_id) !== miNumero) continue;
        const m = item?.message;
        if (!m?.id) continue;
        const origen = m.kapso?.origin;
        // Mensajes viejos que Kapso importa al conectar el número: no se guardan ni se contestan.
        if (origen === "history_sync") continue;
        const contacto = digitos(m.from || m.to || item?.conversation?.phone_number);
        const st = /\.(delivered|read|failed)$/.exec(evento);
        if (st) {
          const e = m.kapso?.error || m.error || m.errors?.[0];
          await alEstadoMensaje(String(m.id), st[1], e ? String(e.title || e.message || e).slice(0, 200) : "", digitos(m.to || item?.conversation?.phone_number));
          continue;
        }
        if (evento.endsWith(".received") || m.kapso?.direction === "inbound") {
          const v = {
            contacts: [{ wa_id: contacto, profile: { name: item?.conversation?.contact_name || "" } }],
            messages: [{ ...m, from: digitos(m.from || item?.conversation?.phone_number) }],
          };
          disparos.push(...(await guardarEntrantes(v)));
        } else if ((evento.endsWith(".sent") || m.kapso?.direction === "outbound") && origen === "business_app") {
          await guardarEcos([{ ...m, to: digitos(m.to || item?.conversation?.phone_number) }]);
        }
      }
    }

    for (const entry of body?.entry || []) {
      for (const ch of entry?.changes || []) {
        const v = ch?.value || {};
        const numero = v?.metadata?.phone_number_id;
        if (miNumero && numero && String(numero) !== miNumero) continue;
        if (Array.isArray(v.messages)) disparos.push(...(await guardarEntrantes(v)));
        if (Array.isArray(v.message_echoes)) await guardarEcos(v.message_echoes);
        for (const s of v.statuses || []) {
          const e = s?.errors?.[0];
          const detalle = e ? String(e.error_data?.details || e.title || e.message || "").slice(0, 200) : "";
          if (s?.status === "failed") console.warn("WhatsApp no entregó un mensaje", s.recipient_id, JSON.stringify(s.errors || []).slice(0, 300));
          if (s?.id) await alEstadoMensaje(String(s.id), String(s.status || ""), detalle, String(s.recipient_id || ""));
        }
      }
    }
  } catch (err) {
    // Se registra y se contesta 200 de todos modos: si Meta reintenta, los mensajes repetidos se ignoran.
    console.error("Error al procesar el webhook", err);
  }

  if (disparos.length) {
    const secreto = await secretoInterno();
    await Promise.all(disparos.map((d) => dispararRespuesta(url.origin, secreto, d)));
  }
  return new Response("ok", { status: 200 });
};

export const config: Config = { path: "/api/whatsapp", method: ["GET", "POST"] };

const MAX_ANTIGUEDAD_MS = 2 * 3600 * 1000;

const iso = (ts: unknown) => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString();
};
const digitos = (v: unknown) => waIdUnico(v);

/** Texto legible de cualquier tipo de mensaje de WhatsApp. */
export function describir(m: any): Pick<MensajeWA, "texto" | "tipo" | "mediaId" | "mime"> {
  const tipo = String(m?.type || "desconocido");
  const pie = (c: unknown) => (typeof c === "string" && c.trim() ? `: ${c.trim()}` : "");
  switch (tipo) {
    case "text":
      return { tipo, texto: String(m.text?.body ?? "") };
    case "image":
      return { tipo, texto: `[Imagen${pie(m.image?.caption)}]`, mediaId: m.image?.id, mime: m.image?.mime_type };
    case "document":
      return {
        tipo,
        texto: `[Documento${m.document?.filename ? ` "${m.document.filename}"` : ""}${pie(m.document?.caption)}]`,
        mediaId: m.document?.id,
        mime: m.document?.mime_type,
      };
    case "audio": {
      // Kapso transcribe las notas de voz; con Meta directo no hay transcripción.
      const t = typeof m.kapso?.transcript?.text === "string" ? m.kapso.transcript.text.trim() : "";
      if (t) return { tipo, texto: `[Nota de voz transcrita]: ${t}` };
      return { tipo, texto: m.audio?.voice ? "[Nota de voz. No se puede escuchar.]" : "[Audio. No se puede escuchar.]" };
    }
    case "video":
      return { tipo, texto: `[Video${pie(m.video?.caption)}. No se puede ver.]` };
    case "sticker":
      return { tipo, texto: "[Sticker]" };
    case "location": {
      const l = m.location || {};
      const lugar = [l.name, l.address].filter(Boolean).join(", ");
      return { tipo, texto: `[Ubicación${lugar ? `: ${lugar}` : ""} (${l.latitude}, ${l.longitude})]` };
    }
    case "contacts": {
      const c = (m.contacts || [])
        .map((x: any) => [x?.name?.formatted_name, (x?.phones || []).map((p: any) => p?.phone).join(" ")].filter(Boolean).join(" "))
        .join("; ");
      return { tipo, texto: `[Contacto compartido${c ? `: ${c}` : ""}]` };
    }
    case "interactive": {
      const r = m.interactive?.button_reply || m.interactive?.list_reply || {};
      return { tipo, texto: String(r.title || r.description || "[Respuesta de botón]") };
    }
    case "button":
      return { tipo, texto: String(m.button?.text || "[Respuesta de botón]") };
    case "reaction":
      return { tipo, texto: m.reaction?.emoji ? `[Reaccionó con ${m.reaction.emoji}]` : "[Quitó una reacción]" };
    default:
      return { tipo, texto: "[Mensaje que no se puede leer en este canal]" };
  }
}

function origenDe(ref: any): Origen | undefined {
  if (!ref || typeof ref !== "object") return undefined;
  return {
    tipo: ref.source_type === "ad" ? "anuncio" : "publicacion",
    titulo: typeof ref.headline === "string" ? ref.headline.slice(0, 200) : undefined,
    texto: typeof ref.body === "string" ? ref.body.slice(0, 400) : undefined,
    sourceId: ref.source_id ? String(ref.source_id) : undefined,
    url: typeof ref.source_url === "string" ? ref.source_url.slice(0, 300) : undefined,
    ctwaClid: ref.ctwa_clid ? String(ref.ctwa_clid).slice(0, 200) : undefined,
  };
}

/** Guarda los mensajes del cliente. Devuelve qué conversaciones hay que contestar. */
/** Horas que la IA se pausa en un chat cuando contesta un vendedor desde la app. */
const horasPausa = () => Math.min(Math.max(Number(Netlify.env.get("IA_PAUSA_HORAS") || 12), 0), 720);
/** Un mensaje de la app a estos segundos del mensaje del cliente es una respuesta automática (0 = no se detecta). */
const segundosAuto = () => Math.min(Math.max(Number(Netlify.env.get("IA_AUTO_SEG") ?? 10), 0), 120);

async function guardarEntrantes(v: any): Promise<{ waId: string; id: string }[]> {
  const nombres = new Map<string, string>();
  for (const c of v.contacts || []) if (c?.wa_id) nombres.set(digitos(c.wa_id), String(c?.profile?.name || "").slice(0, 80));

  const grupos = new Map<string, { nuevos: MensajeWA[]; origen?: Origen }>();
  for (const m of v.messages) {
    const waId = digitos(m?.from);
    if (!WAID_RE.test(waId) || !m?.id) continue;
    if (m.type === "system") continue;
    const g = grupos.get(waId) || { nuevos: [] };
    g.nuevos.push({ id: String(m.id), rol: "cliente", ts: iso(m.timestamp), ...describir(m) });
    const o = origenDe(m.referral);
    if (o) g.origen = o;
    grupos.set(waId, g);
  }

  const disparos: { waId: string; id: string }[] = [];
  for (const [waId, g] of grupos) {
    let contestar = false;
    let baja = false;
    const conv = await actualizar(waId, (c) => {
      contestar = false;
      baja = false;
      c = c || nueva(waId);
      const vistos = new Set(c.mensajes.map((x) => x.id).filter(Boolean));
      // El mismo mensaje llega por los dos webhooks (eventos de Kapso y reenvío de Meta): se reconoce por su id
      // y, por si acaso, por el mismo texto del cliente con la misma hora.
      const igual = (x: MensajeWA) =>
        c!.mensajes.some((y) => y.rol === "cliente" && y.texto === x.texto && Math.abs(Date.parse(y.ts) - Date.parse(x.ts)) <= 3000);
      const agregar = g.nuevos.filter((x) => !vistos.has(x.id) && !igual(x));
      const nombre = nombres.get(waId);
      const otroOrigen = !!g.origen && JSON.stringify(g.origen) !== JSON.stringify(c.origen);
      if (!agregar.length && (!nombre || nombre === c.nombre) && !otroOrigen) return null;
      if (nombre) c.nombre = nombre;
      if (g.origen) c.origen = g.origen;
      // Se guardan en orden de llegada (los de un mismo envío, por hora): así la IA sabe qué falta contestar.
      // La excepción es la respuesta automática que llegó antes que el mensaje que contesta: queda después.
      agregar.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
      // «No me interesa» de la campaña: se da de baja y la IA no contesta (se calcula antes de agregarlo).
      const ultimoNuevo = agregar[agregar.length - 1];
      baja = !!ultimoNuevo && esNoMeInteresa(ultimoNuevo, c);
      for (const x of agregar) {
        const autos = agregarCliente(c, x, segundosAuto(), horasPausa());
        if (autos) console.log(JSON.stringify({ evento: "wa_respuesta_automatica_adelantada", mensajes: autos }));
      }
      const limite = new Date(Date.now() - MAX_ANTIGUEDAD_MS).toISOString();
      for (const x of agregar) {
        if (x.tipo === "reaction") continue;
        // Un mensaje de hace más de 2 horas (reintento tardío o importación) se guarda, pero la IA no lo contesta.
        if (x.ts < limite) continue;
        if (!c.ultimoClienteTs || x.ts >= c.ultimoClienteTs) {
          c.ultimoCliente = x.id;
          c.ultimoClienteTs = x.ts;
          contestar = true;
        }
      }
      return c;
    });
    if (!conv) continue;
    if (baja) {
      await darDeBaja(waId, "Contestó «No me interesa»");
      continue;
    }
    await alContestar(conv);
    if (contestar && conv.ultimoCliente) disparos.push({ waId, id: conv.ultimoCliente });
  }
  return disparos;
}

/**
 * Mensajes que salieron desde la app WhatsApp Business: se guardan y la IA se pausa en ese chat.
 * Excepción: si sale a los pocos segundos del mensaje del cliente y nadie había tomado el chat, es una
 * respuesta automática (la del anuncio o la de la app), no un vendedor: se guarda y la IA sigue.
 */
async function guardarEcos(ecos: any[]): Promise<void> {
  const horas = horasPausa();
  const autoSeg = segundosAuto();
  for (const e of ecos) {
    const waId = digitos(e?.to);
    if (!WAID_RE.test(waId) || !e?.id) continue;
    const msg: MensajeWA = { id: String(e.id), rol: "asesor", ts: iso(e.timestamp), ...describir(e) };
    await actualizar(waId, (c) => {
      c = c || nueva(waId);
      if (c.enviadosIA.includes(msg.id!) || c.mensajes.some((x) => x.id === msg.id)) return null;
      const tras = c.ultimoClienteTs ? Date.parse(msg.ts) - Date.parse(c.ultimoClienteTs) : NaN;
      const auto = autoSeg > 0 && !pausada(c) && tras >= -5000 && tras <= autoSeg * 1000;
      c.mensajes.push(auto ? { ...msg, auto: true } : msg);
      if (auto) {
        console.log(JSON.stringify({ evento: "wa_respuesta_automatica", segundos: Math.round(tras / 1000) }));
        return c;
      }
      if (horas > 0) {
        const hasta = new Date(Date.now() + horas * 3600 * 1000).toISOString();
        if (!(c.pausa?.motivo === "panel" && c.pausa.hasta > hasta)) c.pausa = { hasta, motivo: "asesor" };
      }
      return c;
    });
  }
}
