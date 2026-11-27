// Aviso por correo (Gmail) al equipo cuando la IA registra una solicitud.
//
// Variables de entorno:
//   GMAIL_USER           cuenta Gmail que envía
//   GMAIL_APP_PASSWORD   contraseña de aplicación de esa cuenta (no la contraseña normal)
//   AVISOS_VENTAS        correos que reciben los prospectos (cotización, pedido, tótem), separados por coma
//   AVISOS_COPIA         correos que reciben copia de todo
// Si no hay correos de ventas, el aviso va a AVISOS_COPIA.

import nodemailer from "nodemailer";
import { AGENCIA, AREAS, TIPOS } from "./agencia.mts";
import { fechaLarga, telefonoBonito, type Solicitud } from "./util.mts";
import { nombreVendedor } from "./vendedores.mts";

type Transporte = { sendMail: (msg: Record<string, unknown>) => Promise<unknown> };

const lista = (v: string | undefined) =>
  (v || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);


export function destinatarios(s: Pick<Solicitud, "area">): { para: string[]; copia: string[] } {
  const copia = lista(Netlify.env.get("AVISOS_COPIA"));
  let para = lista(Netlify.env.get(AREAS[s.area].env));
  if (!para.length) para = lista(Netlify.env.get("AVISOS_VENTAS"));
  if (!para.length) return { para: copia, copia: [] };
  return { para, copia: copia.filter((c) => !para.includes(c)) };
}

export function armarCorreo(s: Solicitud, panelUrl: string) {
  const area = AREAS[s.area].nombre;
  const cuando = s.fecha ? `${fechaLarga(s.fecha)}, ${s.hora} h` : "";
  const origen =
    s.origen.tipo === "anuncio" ? `Anuncio${s.origen.titulo ? `: ${s.origen.titulo}` : ""}` : s.origen.tipo === "publicacion" ? "Publicación" : "WhatsApp directo";
  const asunto = [`WhatsApp IA · ${TIPOS[s.tipo].texto} · ${area}`, cuando, s.interes, s.nombre, s.folio]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 200);

  const filas: [string, string][] = [
    ["Folio", s.folio],
    ["Tipo", TIPOS[s.tipo].texto],
    ["Área", area],
  ];
  if (cuando) filas.push(["Cuándo lo quiere", cuando]);
  filas.push(["Cliente", s.nombre]);
  if (s.empresa) filas.push(["Empresa", s.empresa]);
  filas.push(["WhatsApp", telefonoBonito(s.waId)]);
  if (s.interes) filas.push(["Le interesa", s.interes]);
  if (s.unidad) filas.push(["Entrega", s.unidad]);
  if (s.cotizado) filas.push(["Precio que se le dio", s.cotizado]);
  if (s.pago) filas.push(["Forma de pago", s.pago]);
  if (s.factura) filas.push(["Factura", s.factura]);
  if (s.resumen) filas.push(["Resumen", s.resumen]);
  filas.push(["Llegó por", origen]);
  if (s.vendedor) filas.push(["Vendedor asignado", nombreVendedor(s.vendedor)]);

  const panel = `${panelUrl}#folio=${encodeURIComponent(s.folio)}`;

  const texto =
    `Nuevo prospecto desde el WhatsApp de ${AGENCIA.nombre} (lo atendió la IA; falta que un asesor le dé seguimiento).\n\n` +
    filas.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\nContestarle desde el panel: ${panel}\n`;

  const html = `<!doctype html><html><body style="margin:0;background:#EEF2F6;font-family:Arial,Helvetica,sans-serif;color:#0A1A2B">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EEF2F6;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #D3DDE7">
<tr><td style="background:#091724;padding:18px 22px;border-bottom:4px solid #7CC8F2">
<div style="font-size:15px;font-weight:bold;letter-spacing:2px;color:#F9FDFE">${esc(AGENCIA.nombre.toUpperCase())}</div>
<div style="font-family:Consolas,monospace;font-size:11px;letter-spacing:2px;color:#BDCFE1;margin-top:10px">WHATSAPP IA · ${esc(area.toUpperCase())}</div>
<div style="font-size:22px;font-weight:bold;color:#F9FDFE;margin-top:6px">${esc(TIPOS[s.tipo].texto)}${cuando ? ` · ${esc(cuando)}` : ""}</div>
<div style="font-size:13px;color:#BDCFE1;margin-top:6px">Pendiente de seguimiento por un asesor</div>
</td></tr>
<tr><td style="padding:18px 22px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;line-height:1.45">
${filas
  .map(
    ([k, v]) =>
      `<tr><td style="padding:7px 0;color:#4D6074;width:38%;vertical-align:top;border-bottom:1px solid #E6EDF3">${esc(k)}</td><td style="padding:7px 0;font-weight:bold;vertical-align:top;border-bottom:1px solid #E6EDF3">${esc(v)}</td></tr>`,
  )
  .join("\n")}
</table>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:20px"><tr>
<td style="background:#091724;border-radius:8px"><a href="${esc(panel)}" style="display:inline-block;padding:12px 18px;color:#F9FDFE;font-weight:bold;font-size:14px;text-decoration:none">Contestar desde el panel</a></td>
</tr></table>
<p style="font-size:12px;color:#4D6074;margin:16px 0 0">El número de Cryonox funciona solo por la API: contesta desde el panel. Al escribirle tú, la IA deja de responder en ese chat por unas horas.</p>
</td></tr></table>
</td></tr></table></body></html>`;

  return { asunto, texto, html };
}

/** ¿Se manda correo por cada prospecto? Apagado salvo que AVISOS_CORREO sea "si" (el push siempre sale). */
export const correoPorProspecto = () => /^(si|sí|true|1)$/i.test((Netlify.env.get("AVISOS_CORREO") || "").trim());

/** Envía el aviso. Nunca lanza error: devuelve si se envió y, si no, por qué. */
export async function enviarAviso(
  s: Solicitud,
  panelUrl: string,
  transporte?: Transporte,
): Promise<{ enviado: boolean; detalle?: string }> {
  const pass = (Netlify.env.get("GMAIL_APP_PASSWORD") || "").replace(/\s+/g, "");
  const user = (Netlify.env.get("GMAIL_USER") || "").trim();
  const { para, copia } = destinatarios(s);
  if (!para.length) return { enviado: false, detalle: "Sin destinatarios configurados" };
  if (!transporte && (!user || !pass)) return { enviado: false, detalle: "Correo sin configurar" };

  const t = transporte ?? nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
  const { asunto, texto, html } = armarCorreo(s, panelUrl);
  try {
    await t.sendMail({
      from: `"WhatsApp IA · ${AGENCIA.nombre}" <${user}>`,
      to: para.join(", "),
      cc: copia.length ? copia.join(", ") : undefined,
      subject: asunto,
      text: texto,
      html,
    });
    return { enviado: true };
  } catch (err) {
    console.error("No se pudo enviar el aviso por correo", err);
    const msg = String((err as Error)?.message || err);
    if (/\b535\b|BadCredentials|Username and Password not accepted/i.test(msg)) {
      return {
        enviado: false,
        detalle: `Gmail rechazó el usuario o la contraseña de aplicación. La contraseña tiene que ser de la misma cuenta que GMAIL_USER (${user}).`,
      };
    }
    return { enviado: false, detalle: msg.slice(0, 200) };
  }
}
