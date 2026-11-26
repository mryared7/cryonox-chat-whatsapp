// Avisos push al celular del equipo (Web Push, desde el panel instalado en la pantalla de inicio).
// Las claves VAPID se generan solas la primera vez y se guardan; opcionalmente se fijan con
// VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY y VAPID_SUBJECT.

import { createHash } from "node:crypto";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { AREAS, TIPOS, type Area } from "./agencia.mts";
import { almacen, fechaLarga, type Solicitud } from "./util.mts";
import { nombreVendedor } from "./vendedores.mts";

const LLAVE_VAPID = "config/vapid";
const TODAS: Area[] = ["ventas"];

type Claves = { publicKey: string; privateKey: string };
export type Suscripcion = { endpoint: string; keys: { p256dh: string; auth: string } };
export type Dispositivo = {
  suscripcion: Suscripcion;
  areas: Area[];
  nombre: string;
  vendedor?: string; // vendedor que activó los avisos en este celular: recibe además los prospectos que le asignan
  creado: string;
  actualizado: string;
};
export type Contenido = { title: string; body: string; url: string; tag: string };

export async function clavesVapid(): Promise<Claves> {
  const pub = Netlify.env.get("VAPID_PUBLIC_KEY");
  const priv = Netlify.env.get("VAPID_PRIVATE_KEY");
  if (pub && priv) return { publicKey: pub, privateKey: priv };
  const store = almacen();
  const guardadas = (await store.get(LLAVE_VAPID, { type: "json" })) as Claves | null;
  if (guardadas?.publicKey && guardadas.privateKey) return guardadas;
  const nuevas = generateVAPIDKeys();
  const { modified } = await store.setJSON(LLAVE_VAPID, nuevas, { onlyIfNew: true });
  if (modified) return nuevas;
  return (await store.get(LLAVE_VAPID, { type: "json" })) as Claves;
}

export function llaveDispositivo(endpoint: string): string {
  return `push/${createHash("sha256").update(endpoint).digest("hex").slice(0, 40)}`;
}

export function validarSuscripcion(s: any): Suscripcion | null {
  if (!s || typeof s.endpoint !== "string" || s.endpoint.length > 1000) return null;
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const p256dh = s.keys?.p256dh;
  const auth = s.keys?.auth;
  const b64 = /^[A-Za-z0-9_\-+/=]+$/;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (!b64.test(p256dh) || !b64.test(auth) || p256dh.length > 200 || auth.length > 100) return null;
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

export function validarAreas(v: unknown): Area[] {
  const arr = Array.isArray(v) ? v : [];
  const out = TODAS.filter((a) => arr.includes(a));
  return out.length ? out : [...TODAS];
}

export function contenidoPush(sol: Solicitud, sitio: string): Contenido {
  const partes: string[] = [];
  if (sol.fecha) partes.push(`${fechaLarga(sol.fecha)}, ${sol.hora} h`);
  if (sol.interes) partes.push(sol.interes);
  partes.push(sol.empresa ? `${sol.nombre} (${sol.empresa})` : sol.nombre);
  if (!sol.fecha && sol.resumen) partes.push(sol.resumen);
  const para = sol.vendedor ? nombreVendedor(sol.vendedor, true) : "";
  return {
    title: `${TIPOS[sol.tipo].texto} · ${para ? `le toca a ${para}` : AREAS[sol.area].nombre}`,
    body: partes.join(" · ").slice(0, 200),
    url: `${sitio}/panel#folio=${encodeURIComponent(sol.folio)}`,
    tag: sol.folio,
  };
}

/** Aviso al vendedor al que le asignan un prospecto (por turno o desde el panel). */
export function contenidoAsignacion(
  p: { id: string; nombre: string; empresa: string; perfil: { modelo: string; unidades: number | null }; fuente: string },
  sitio: string,
  porQuien = "",
): Contenido {
  const partes = [p.empresa ? `${p.nombre || p.empresa} (${p.empresa})` : p.nombre];
  if (p.perfil.modelo || p.perfil.unidades) partes.push([p.perfil.modelo, p.perfil.unidades ? `${p.perfil.unidades} u.` : ""].filter(Boolean).join(", "));
  partes.push(p.fuente === "whatsapp" ? "llegó por WhatsApp" : porQuien ? `te lo pasó ${porQuien}` : "");
  return {
    title: porQuien ? "Te asignaron un prospecto · Cryonox" : "Te tocó un prospecto · Cryonox",
    body: partes.filter(Boolean).join(" · ").slice(0, 200),
    url: `${sitio}/panel#prospecto=${encodeURIComponent(p.id)}`,
    tag: `p-${p.id}`,
  };
}

type Envio = { enviados: number; fallidos: number; dispositivos: number };

/** Manda la notificación a los celulares del vendedor (los que activó con su clave). Nunca lanza error. */
export function enviarPushVendedor(vendedor: string, contenido: Contenido, sitio: string): Promise<Envio> {
  return enviarA((d) => d.vendedor === vendedor, contenido, sitio);
}

/** Manda la notificación a los celulares suscritos a esa área. Nunca lanza error. */
export function enviarPush(area: Area | null, contenido: Contenido, sitio: string, soloLlave?: string): Promise<Envio> {
  return enviarA((d) => !!soloLlave || !area || (d.areas || TODAS).includes(area), contenido, sitio, soloLlave);
}

async function enviarA(elegir: (d: Dispositivo) => boolean, contenido: Contenido, sitio: string, soloLlave?: string): Promise<Envio> {
  const res: Envio = { enviados: 0, fallidos: 0, dispositivos: 0 };
  try {
    const store = almacen();
    const llaves = soloLlave ? [soloLlave] : (await store.list({ prefix: "push/" })).blobs.map((b) => b.key);
    if (!llaves.length) return res;
    const vapid = await clavesVapid();
    const subject = Netlify.env.get("VAPID_SUBJECT") || (sitio.startsWith("https://") ? sitio : "mailto:ventas@cryonox.mx");
    const payload = JSON.stringify(contenido);
    await Promise.all(
      llaves.map(async (llave) => {
        const d = (await store.get(llave, { type: "json" }).catch(() => null)) as Dispositivo | null;
        if (!d?.suscripcion) return;
        if (!elegir(d)) return;
        res.dispositivos++;
        try {
          await sendNotification(d.suscripcion, payload, {
            vapidDetails: { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
            TTL: 6 * 3600,
            urgency: "high",
            timeout: 8000,
          });
          res.enviados++;
        } catch (err: any) {
          res.fallidos++;
          const code = err?.statusCode;
          if (code === 404 || code === 410) await store.delete(llave).catch(() => {});
          else console.error("No se pudo enviar el push", code, String(err?.body || err?.message || err).slice(0, 200));
        }
      }),
    );
  } catch (err) {
    console.error("Error al enviar avisos push", err);
  }
  return res;
}
