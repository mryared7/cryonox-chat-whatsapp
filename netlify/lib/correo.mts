// Avisos de correo: revisa el buzón de ventas (Hostinger) y avisa al equipo cuando llega un correo.
// No contesta nada: guarda el correo, le pide a la IA un resumen de una línea y manda un push.
//
// Variables de entorno:
//   CORREO_API_TOKEN  (obligatoria) token de la API de correo de Hostinger (Agentic Mail → API access)
//   CORREO_BUZON      (opcional) buzón que se vigila; por defecto ventas@cryonox.mx
//
// Cada 2 minutos la función programada /correo-revisar arranca /api/correo (segundo plano), que lee la
// Bandeja de entrada y procesa los correos con UID mayor al último visto. Solo lee: deja los correos
// como no leídos si así estaban, no los mueve ni los borra.

import { pedirRespuesta } from "./claude.mts";
import { enviarPush, type Contenido } from "./push.mts";
import { almacen, escribirJSON } from "./util.mts";

const API = "https://api.mail.hostinger.com/api/v1";
const CARPETA = "INBOX";
const LLAVE_ESTADO = "correo/estado";
const LLAVE_SEGUIMIENTOS = "correo/seguimientos"; // { uid: fecha ISO } de los seguimientos que faltan por avisar
const PREFIJO = "correo/m/";
const MAX_POR_VUELTA = 20;

export const buzonCorreo = () => (Netlify.env.get("CORREO_BUZON") || "ventas@cryonox.mx").trim().toLowerCase();
export const correoConfigurado = () => !!Netlify.env.get("CORREO_API_TOKEN");

export type EstadoCorreo = {
  ultimoUid: number;
  buzonId?: string;
  buzon?: string;
  revisado: string; // última revisión correcta
  error?: string; // último error (se borra en la siguiente revisión correcta)
  errorTs?: string;
};

export type TipoCorreo = "precio" | "pedido" | "interes" | "duda" | "no_interes" | "acuse" | "automatico" | "otro";
export const TIPOS_CORREO: Record<TipoCorreo, string> = {
  precio: "Pide precio",
  pedido: "Quiere comprar",
  interes: "Le interesa",
  duda: "Tiene una duda",
  no_interes: "No le interesa",
  acuse: "Acuse de recibo",
  automatico: "Automático",
  otro: "Otro",
};

export type Correo = {
  uid: number;
  recibido: string; // fecha del correo (ISO)
  de: { nombre: string; correo: string };
  asunto: string;
  respuesta: boolean; // contesta a un correo nuestro (In-Reply-To o "Re:")
  automatico: boolean; // fuera de la oficina, rebote, boletín (no avisa ni cuenta como pendiente)
  interno: boolean; // de una cuenta del mismo dominio
  adjuntos: number;
  extracto: string; // lo que escribió, sin el historial citado
  resumen: string; // una línea de la IA
  tipo: TipoCorreo;
  estado: "pendiente" | "atendido";
  atendido?: string;
  atendidoPor?: string;
  push?: { enviados: number; fallidos: number; dispositivos: number };
  importante?: boolean;
  archivado?: string; // se quitó de las listas del panel (el correo sigue en el buzón)
  archivadoPor?: string;
  seguimiento?: Seguimiento;
  respuestas?: Respuesta[]; // lo que se le contestó desde el panel
};

export type Respuesta = { fecha: string; por: string; asunto: string; texto: string; cc?: string[] };

export type Seguimiento = {
  fecha: string; // cuándo avisar (ISO)
  nota?: string;
  por: string;
  avisado?: string; // cuándo se avisó; desde entonces el correo vuelve a pendientes
  push?: { enviados: number; fallidos: number; dispositivos: number };
};

const llaveCorreo = (uid: number) => `${PREFIJO}${String(uid).padStart(10, "0")}`;

// ---------- API de Hostinger ----------

async function api(ruta: string, opciones: { method?: string; body?: unknown } = {}): Promise<any> {
  const token = Netlify.env.get("CORREO_API_TOKEN");
  if (!token) throw new Error("Falta CORREO_API_TOKEN");
  const r = await fetch(`${API}${ruta}`, {
    method: opciones.method || "GET",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(opciones.body ? { "content-type": "application/json" } : {}),
    },
    body: opciones.body ? JSON.stringify(opciones.body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 204) return null;
  const j: any = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`API de correo ${r.status}: ${j?.code || ""} ${j?.error || ""}`.trim());
  return j;
}

/** ID del buzón que se vigila (de los que puede ver el token). */
async function idBuzon(): Promise<string> {
  const j = await api("/me");
  const buzones: { resourceId: string; address: string }[] = j?.data?.mailboxes || [];
  const b = buzones.find((x) => String(x.address).toLowerCase() === buzonCorreo());
  if (!b) {
    const hay = buzones.map((x) => x.address).join(", ") || "ninguno";
    throw new Error(`El token no tiene acceso a ${buzonCorreo()} (buzones del token: ${hay})`);
  }
  return b.resourceId;
}

const rutaCarpeta = (buzonId: string) => `/mailboxes/${encodeURIComponent(buzonId)}/folders/${encodeURIComponent(CARPETA)}/messages`;

// ---------- Limpieza y clasificación ----------

/** Lo que escribió la persona, sin el correo citado ni la firma larga. */
export function limpiarCuerpo(texto: string, html = ""): string {
  let t = (texto || "").replace(/\r\n?/g, "\n");
  if (!t.trim() && html) {
    t = html
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }
  const cortes = [
    /^\s*(El|On)\s.{4,240}?(escribi[oó]|wrote)\s*:?\s*$/im,
    /^\s*-{2,}\s*(Mensaje original|Original Message|Forwarded message|Mensaje reenviado)/im,
    /^\s*(De|From)\s*:\s.+\n\s*(Enviado|Sent|Fecha|Date|Para|To)\s*:/im,
    /^\s*_{8,}\s*$/m,
  ];
  let fin = t.length;
  for (const re of cortes) {
    const m = re.exec(t);
    if (m && m.index < fin) fin = m.index;
  }
  t = t.slice(0, fin);
  t = t
    .split("\n")
    .filter((l) => !/^\s*>/.test(l))
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return t.slice(0, 2000);
}

const RE_REMITENTE_AUTO = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|noresponder|no-?responder|notificaciones?|notifications?|bounces?|alerts?)([+.@-]|$)/i;
const RE_ASUNTO_AUTO =
  /(respuesta autom[aá]tica|automatic reply|auto[- ]?reply|autoreply|out of (the )?office|fuera de (la )?oficina|ausente|undeliverable|undelivered|no se (pudo|puede) entregar|no entregado|delivery status notification|mail delivery (failed|subsystem)|returned mail|failure notice|delivery failure)/i;

export function esAutomatico(de: string, asunto: string): boolean {
  return RE_REMITENTE_AUTO.test(de.split("@")[0] || "") || RE_ASUNTO_AUTO.test(asunto);
}

const dominio = (correo: string) => (correo.split("@")[1] || "").toLowerCase();

// ---------- Resumen con IA ----------

const SISTEMA_RESUMEN = `Eres parte del equipo de ventas de Cryonox, distribuidor de urea automotriz (DEF) en Puebla. Cryonox prospecta empresas por correo. Te paso un correo que llegó al buzón de ventas. No lo contestas: solo dices en una línea qué dice o qué pide, para que el vendedor sepa si debe atenderlo ya.

Responde solo con JSON en una línea, sin texto antes ni después:
{"resumen":"…","tipo":"…"}

- "resumen": máximo 140 caracteres, en español, directo: qué pide o qué dice y cualquier dato útil (cantidad, presentación, consumo, ciudad, plazo, teléfono). Ejemplo: "Pide precio de 4 tambores al mes para 6 tractos; quiere factura." Sin saludos.
- "tipo": "precio" (pide precio o cotización), "pedido" (quiere comprar o pide entrega), "interes" (le interesa, pide información o llamada), "duda" (pregunta técnica o de condiciones), "no_interes" (no le interesa o pide que no le escriban), "acuse" (la empresa confirma que recibió el correo, que lo turnó o canalizó a un área, o que abrió un folio o ticket, aunque sea un mensaje automático de su sistema), "automatico" (solo fuera de la oficina o vacaciones, rebote o buzón inexistente o lleno, boletín o publicidad: nada que diga qué pasó con el correo de Cryonox) u "otro".
- Si dudas entre "acuse" y "automatico", elige "acuse": es mejor que el vendedor lo vea.`;

export async function resumirCorreo(c: Pick<Correo, "de" | "asunto" | "extracto" | "adjuntos">): Promise<{ resumen: string; tipo: TipoCorreo } | null> {
  if (!Netlify.env.get("ANTHROPIC_API_KEY")) return null;
  const texto = [
    `De: ${c.de.nombre ? `${c.de.nombre} <${c.de.correo}>` : c.de.correo}`,
    `Asunto: ${c.asunto || "(sin asunto)"}`,
    c.adjuntos ? `Adjuntos: ${c.adjuntos}` : "",
    "",
    c.extracto || "(sin texto)",
  ]
    .filter((l, i) => l || i === 3)
    .join("\n");
  const { texto: salida } = await pedirRespuesta(SISTEMA_RESUMEN, "", [{ role: "user", content: texto }]);
  const m = salida.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    const tipo = (Object.keys(TIPOS_CORREO) as TipoCorreo[]).includes(j.tipo) ? (j.tipo as TipoCorreo) : "otro";
    const resumen = typeof j.resumen === "string" ? j.resumen.replace(/\s+/g, " ").trim().slice(0, 200) : "";
    return { resumen, tipo };
  } catch {
    return null;
  }
}

// ---------- Aviso ----------

export function contenidoPushCorreo(c: Correo, sitio: string): Contenido {
  const quien = c.de.nombre || c.de.correo;
  const partes = [c.resumen || c.asunto || "(sin asunto)"];
  if (c.resumen && c.asunto) partes.push(`Asunto: ${c.asunto}`);
  return {
    title: `${c.tipo === "acuse" ? "Acuse de recibo" : c.respuesta ? "Contestó por correo" : "Correo nuevo"}: ${quien}`.slice(0, 80),
    body: partes.join(" · ").slice(0, 200),
    url: `${sitio}/panel#correo=${c.uid}`,
    tag: `correo-${c.uid}`,
  };
}

// ---------- Revisión ----------

type Dependencias = {
  push?: (contenido: Contenido, sitio: string) => Promise<{ enviados: number; fallidos: number; dispositivos: number }>;
};

/**
 * Revisa la Bandeja de entrada y procesa los correos nuevos. La primera vez solo toma como punto de
 * partida el último correo (no avisa de los viejos). Devuelve cuántos correos nuevos procesó.
 */
export async function revisarCorreo(sitio: string, deps: Dependencias = {}): Promise<{ nuevos: number; primeraVez?: boolean }> {
  const push = deps.push || ((contenido, s) => enviarPush("ventas", contenido, s));
  const store = almacen();
  const previo = (await store.get(LLAVE_ESTADO, { type: "json" }).catch(() => null)) as EstadoCorreo | null;
  try {
    const buzonId = previo?.buzonId && previo.buzon === buzonCorreo() ? previo.buzonId : await idBuzon();
    const lista = await api(`${rutaCarpeta(buzonId)}?sort=-uid&perPage=${MAX_POR_VUELTA + 10}`);
    const mensajes: any[] = Array.isArray(lista?.data) ? lista.data : [];
    const maxUid = mensajes.reduce((m, x) => Math.max(m, Number(x.uid) || 0), 0);

    // Se reclaman los UID nuevos con escritura condicional: si dos revisiones coinciden, solo una avisa.
    let reclamados: any[] = [];
    let primeraVez = false;
    await escribirJSON<EstadoCorreo>(LLAVE_ESTADO, (act) => {
      const base = act && act.buzon === buzonCorreo() ? act.ultimoUid : null;
      primeraVez = base === null;
      // Sin punto de partida, o la carpeta se reinició (UID menores): empieza desde el último correo.
      const desde = base === null || maxUid < base ? maxUid : base;
      reclamados =
        base === null || maxUid < base
          ? []
          : mensajes
              .filter((x) => Number(x.uid) > desde)
              .sort((a, b) => Number(a.uid) - Number(b.uid))
              .slice(0, MAX_POR_VUELTA);
      const ultimo = reclamados.length ? Number(reclamados[reclamados.length - 1].uid) : desde;
      return { ultimoUid: ultimo, buzonId, buzon: buzonCorreo(), revisado: new Date().toISOString() };
    });

    for (const m of reclamados) {
      await procesar(buzonId, m, sitio, push).catch((err) => console.error("No se pudo procesar el correo", m?.uid, err));
    }
    return { nuevos: reclamados.length, ...(primeraVez ? { primeraVez } : {}) };
  } catch (err) {
    const error = String((err as Error)?.message || err).slice(0, 300);
    console.error("No se pudo revisar el correo", error);
    // Sin estado previo no se fija punto de partida: la primera revisión correcta lo pone.
    await escribirJSON<EstadoCorreo>(LLAVE_ESTADO, (act) => ({ ...(act || ({ revisado: "" } as EstadoCorreo)), error, errorTs: new Date().toISOString() })).catch(
      () => null,
    );
    throw err;
  }
}

async function procesar(buzonId: string, m: any, sitio: string, push: NonNullable<Dependencias["push"]>): Promise<void> {
  const uid = Number(m.uid);
  const de = { nombre: String(m.from?.name || "").trim().slice(0, 120), correo: String(m.from?.address || "").trim().toLowerCase().slice(0, 200) };
  const asunto = String(m.subject || "").replace(/\s+/g, " ").trim().slice(0, 240);
  const respuesta = !!m.inReplyTo || /^\s*(re|rv|aw|r)\s*:/i.test(asunto);
  const interno = !!de.correo && dominio(de.correo) === dominio(buzonCorreo());
  let automatico = esAutomatico(de.correo, asunto);

  // Texto del correo. Leerlo puede marcarlo como leído: si no estaba leído, se le regresa la marca.
  let extracto = "";
  try {
    const t = await api(`${rutaCarpeta(buzonId)}/${uid}/text`);
    extracto = limpiarCuerpo(String(t?.data?.text || ""), String(t?.data?.html || ""));
  } catch (err) {
    console.error("No se pudo leer el texto del correo", uid, String(err).slice(0, 200));
  }
  if (m.unseen) {
    await api(`${rutaCarpeta(buzonId)}/${uid}`, { method: "PATCH", body: { removeFlags: ["\\Seen"] } }).catch((err) =>
      console.error("No se pudo dejar el correo como no leído", uid, String(err).slice(0, 200)),
    );
  }

  const correo: Correo = {
    uid,
    recibido: Number.isFinite(Date.parse(m.date)) ? new Date(m.date).toISOString() : new Date().toISOString(),
    de,
    asunto,
    respuesta,
    automatico,
    interno,
    adjuntos: Array.isArray(m.attachments) ? m.attachments.length : 0,
    extracto,
    resumen: "",
    tipo: automatico ? "automatico" : "otro",
    estado: automatico || interno ? "atendido" : "pendiente",
  };

  if (!automatico && !interno) {
    const r = await resumirCorreo(correo).catch((err) => {
      console.error("No se pudo resumir el correo", uid, String(err).slice(0, 200));
      return null;
    });
    if (r) {
      correo.resumen = r.resumen;
      correo.tipo = r.tipo;
      if (r.tipo === "automatico") {
        automatico = true;
        correo.automatico = true;
        correo.estado = "atendido";
      }
    }
  }

  const store = almacen();
  await store.setJSON(llaveCorreo(uid), correo);
  console.log(JSON.stringify({ evento: "correo_nuevo", uid, respuesta, automatico, interno, tipo: correo.tipo }));

  if (!automatico && !interno) {
    correo.push = await push(contenidoPushCorreo(correo, sitio), sitio);
    await store.setJSON(llaveCorreo(uid), correo).catch(() => null);
  }
}

// ---------- Panel ----------

export async function leerEstadoCorreo(): Promise<EstadoCorreo | null> {
  return (await almacen().get(LLAVE_ESTADO, { type: "json" }).catch(() => null)) as EstadoCorreo | null;
}

/** Los correos más recientes (por UID, de más nuevo a más viejo). */
export async function listarCorreos(max = 100): Promise<Correo[]> {
  const store = almacen();
  const { blobs } = await store.list({ prefix: PREFIJO });
  const llaves = blobs
    .map((b) => b.key)
    .sort()
    .reverse()
    .slice(0, max);
  const out: Correo[] = [];
  for (let i = 0; i < llaves.length; i += 20) {
    const lote = await Promise.all(llaves.slice(i, i + 20).map((k) => store.get(k, { type: "json" }).catch(() => null)));
    for (const c of lote) if (c) out.push(c as Correo);
  }
  return out;
}

export async function marcarCorreo(uid: number, estado: Correo["estado"], quien: string): Promise<Correo | null> {
  if (!Number.isInteger(uid) || uid < 1) return null;
  return escribirJSON<Correo>(llaveCorreo(uid), (c) => {
    if (!c) return null;
    c.estado = estado;
    if (estado === "atendido") {
      c.atendido = new Date().toISOString();
      c.atendidoPor = quien;
      if (c.seguimiento?.avisado) delete c.seguimiento; // el seguimiento ya se hizo
    } else {
      delete c.atendido;
      delete c.atendidoPor;
    }
    return c;
  });
}

/** Para cuando la IA marcó como automático un correo que sí hay que atender: lo pasa a pendientes. */
export async function quitarAutomatico(uid: number): Promise<Correo | null> {
  if (!Number.isInteger(uid) || uid < 1) return null;
  return escribirJSON<Correo>(llaveCorreo(uid), (c) => {
    if (!c) return null;
    c.automatico = false;
    if (c.tipo === "automatico") c.tipo = "otro";
    c.estado = "pendiente";
    delete c.atendido;
    delete c.atendidoPor;
    return c;
  });
}

export async function marcarImportante(uid: number, importante: boolean): Promise<Correo | null> {
  if (!Number.isInteger(uid) || uid < 1) return null;
  return escribirJSON<Correo>(llaveCorreo(uid), (c) => {
    if (!c) return null;
    if (importante) c.importante = true;
    else delete c.importante;
    return c;
  });
}

/** Archivar quita el correo de las listas del panel; no lo borra ni lo mueve en el buzón. */
export async function archivarCorreo(uid: number, archivar: boolean, quien: string): Promise<Correo | null> {
  if (!Number.isInteger(uid) || uid < 1) return null;
  return escribirJSON<Correo>(llaveCorreo(uid), (c) => {
    if (!c) return null;
    if (archivar) {
      c.archivado = new Date().toISOString();
      c.archivadoPor = quien;
    } else {
      delete c.archivado;
      delete c.archivadoPor;
    }
    return c;
  });
}

const MAX_DIAS_SEGUIMIENTO = 365;

/**
 * Programa (o quita, con fecha null) un seguimiento. Mientras espera, el correo sale de pendientes;
 * a la hora indicada vuelve a pendientes (aunque esté archivado) y se avisa con un push.
 */
export async function programarSeguimiento(
  uid: number,
  fecha: string | null,
  nota: string,
  quien: string,
  ahora = new Date(),
): Promise<{ correo?: Correo; error?: string; status?: number }> {
  if (!Number.isInteger(uid) || uid < 1) return { error: "No existe el correo", status: 404 };
  const store = almacen();
  const actual = (await store.get(llaveCorreo(uid), { type: "json" }).catch(() => null)) as Correo | null;
  if (!actual) return { error: "No existe el correo", status: 404 };

  let cuando: Date | null = null;
  if (fecha !== null) {
    cuando = new Date(String(fecha));
    if (isNaN(cuando.getTime())) return { error: "Fecha inválida", status: 400 };
    if (cuando.getTime() < ahora.getTime() + 60_000) return { error: "Elige una fecha y hora en el futuro", status: 400 };
    if (cuando.getTime() > ahora.getTime() + MAX_DIAS_SEGUIMIENTO * 86_400_000) return { error: "El seguimiento puede ser hasta dentro de un año", status: 400 };
  }
  const iso = cuando ? cuando.toISOString() : null;

  // Primero el índice (si falla lo demás, la revisión ignora la entrada que no cuadra con el correo).
  await escribirJSON<Record<string, string>>(LLAVE_SEGUIMIENTOS, (idx) => {
    const n = { ...(idx || {}) };
    if (iso) n[uid] = iso;
    else delete n[uid];
    return n;
  });
  const correo = await escribirJSON<Correo>(llaveCorreo(uid), (c) => {
    if (!c) return null;
    if (iso) {
      const limpia = String(nota || "").replace(/\s+/g, " ").trim().slice(0, 200);
      c.seguimiento = { fecha: iso, por: quien, ...(limpia ? { nota: limpia } : {}) };
      // Si se le da seguimiento, no es un correo automático (así vuelve a pendientes a la fecha).
      if (c.automatico) {
        c.automatico = false;
        if (c.tipo === "automatico") c.tipo = "otro";
      }
      c.estado = "atendido"; // en espera hasta la fecha
      c.atendido = ahora.toISOString();
      c.atendidoPor = quien;
    } else delete c.seguimiento;
    return c;
  });
  return correo ? { correo } : { error: "No existe el correo", status: 404 };
}

export function contenidoPushSeguimiento(c: Correo, sitio: string): Contenido {
  const quien = c.de.nombre || c.de.correo;
  const partes = [c.seguimiento?.nota, c.resumen || c.asunto || "(sin asunto)"].filter(Boolean) as string[];
  return {
    title: `Seguimiento: ${quien}`.slice(0, 80),
    body: partes.join(" · ").slice(0, 200),
    url: `${sitio}/panel#correo=${c.uid}`,
    tag: `correo-seg-${c.uid}`,
  };
}

/** Avisa de los seguimientos que ya vencieron. Cada uno se avisa una sola vez. */
export async function revisarSeguimientos(sitio: string, deps: Dependencias = {}, ahora = new Date()): Promise<{ avisados: number }> {
  const push = deps.push || ((contenido, s) => enviarPush("ventas", contenido, s));
  const store = almacen();
  const idx = ((await store.get(LLAVE_SEGUIMIENTOS, { type: "json" }).catch(() => null)) || {}) as Record<string, string>;
  const vence = (f: string) => Date.parse(f) <= ahora.getTime();
  if (!Object.values(idx).some(vence)) return { avisados: 0 };

  // Se sacan del índice con escritura condicional: si dos revisiones coinciden, solo una avisa.
  let reclamados: [string, string][] = [];
  await escribirJSON<Record<string, string>>(LLAVE_SEGUIMIENTOS, (act) => {
    const n = { ...(act || {}) };
    reclamados = Object.entries(n).filter(([, f]) => vence(f));
    for (const [u] of reclamados) delete n[u];
    return n;
  });

  let avisados = 0;
  for (const [u, f] of reclamados) {
    const uid = Number(u);
    try {
      const c = await escribirJSON<Correo>(llaveCorreo(uid), (x) => {
        if (!x || !x.seguimiento || x.seguimiento.fecha !== f || x.seguimiento.avisado) return null;
        x.seguimiento.avisado = ahora.toISOString();
        x.estado = "pendiente";
        delete x.atendido;
        delete x.atendidoPor;
        delete x.archivado;
        delete x.archivadoPor;
        return x;
      });
      if (!c) continue;
      avisados++;
      console.log(JSON.stringify({ evento: "correo_seguimiento", uid }));
      const envio = await push(contenidoPushSeguimiento(c, sitio), sitio);
      await escribirJSON<Correo>(llaveCorreo(uid), (x) => {
        if (!x?.seguimiento || x.seguimiento.fecha !== f) return null;
        x.seguimiento.push = envio;
        return x;
      }).catch(() => null);
    } catch (err) {
      console.error("No se pudo avisar el seguimiento", uid, String(err).slice(0, 200));
    }
  }
  return { avisados };
}

// ---------- Contestar desde el panel ----------

const RE_CORREO = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;

function citarOriginal(c: Correo): string {
  if (!c.extracto) return "";
  const fecha = new Intl.DateTimeFormat("es-MX", {
    timeZone: "America/Mexico_City",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(c.recibido));
  const quien = c.de.nombre ? `${c.de.nombre} <${c.de.correo}>` : c.de.correo;
  const lineas = c.extracto.split("\n").map((l) => `> ${l}`.trimEnd());
  return `\n\nEl ${fecha}, ${quien} escribió:\n${lineas.join("\n")}`;
}

/**
 * Manda la respuesta desde el buzón de ventas (queda copia en Enviados) como respuesta al correo
 * original, lo marca atendido y, si se pide, programa un seguimiento.
 */
export async function contestarCorreo(
  uid: number,
  datos: { texto?: unknown; asunto?: unknown; cc?: unknown; seguimiento?: unknown },
  quien: { nombre: string; vendedor?: boolean },
  ahora = new Date(),
): Promise<{ correo?: Correo; error?: string; status?: number; aviso?: string }> {
  if (!correoConfigurado()) return { error: "Falta configurar CORREO_API_TOKEN en Netlify", status: 400 };
  if (!Number.isInteger(uid) || uid < 1) return { error: "No existe el correo", status: 404 };
  const store = almacen();
  const c = (await store.get(llaveCorreo(uid), { type: "json" }).catch(() => null)) as Correo | null;
  if (!c) return { error: "No existe el correo", status: 404 };
  if (!c.de.correo || !RE_CORREO.test(c.de.correo)) return { error: "El correo no trae una dirección para contestar", status: 400 };

  const texto = String(datos.texto ?? "").replace(/\r\n?/g, "\n").trim();
  if (!texto) return { error: "Escribe la respuesta", status: 400 };
  if (texto.length > 20000) return { error: "La respuesta es demasiado larga", status: 400 };
  const asuntoBase = /^\s*(re|rv)\s*:/i.test(c.asunto) ? c.asunto : `Re: ${c.asunto || ""}`.trim();
  const asunto = (String(datos.asunto ?? "").replace(/\s+/g, " ").trim() || asuntoBase).slice(0, 240);
  const ccDado = Array.isArray(datos.cc) ? datos.cc : String(datos.cc ?? "").split(/[,;\s]+/);
  const cc = [...new Set(ccDado.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
  const ccMal = cc.filter((x) => !RE_CORREO.test(x));
  if (ccMal.length) return { error: `Revisa la copia: ${ccMal.join(", ")}`.slice(0, 200), status: 400 };
  if (cc.length > 10) return { error: "Máximo 10 correos en copia", status: 400 };

  let buzonId: string;
  try {
    const est = await leerEstadoCorreo();
    buzonId = est?.buzonId && est.buzon === buzonCorreo() ? est.buzonId : await idBuzon();
  } catch (err) {
    return { error: String((err as Error)?.message || err).slice(0, 300), status: 502 };
  }
  const envio = {
    to: [c.de.correo],
    ...(cc.length ? { cc } : {}),
    subject: asunto,
    text: texto + citarOriginal(c),
    displayName: quien.vendedor ? `${quien.nombre} · Cryonox` : "Cryonox",
  };
  const ruta = `/mailboxes/${encodeURIComponent(buzonId)}/send`;
  try {
    await api(ruta, { method: "POST", body: { ...envio, inReplyTo: { uid, folder: CARPETA } } });
  } catch (err) {
    const m = String((err as Error)?.message || err);
    // Si el original ya no está en la Bandeja (lo movieron), se manda igual, sin ligarlo.
    if (!/\b404\b|NOT_FOUND/.test(m)) return { error: `No se pudo enviar: ${m}`.slice(0, 300), status: 502 };
    try {
      await api(ruta, { method: "POST", body: envio });
    } catch (err2) {
      return { error: `No se pudo enviar: ${String((err2 as Error)?.message || err2)}`.slice(0, 300), status: 502 };
    }
  }
  console.log(JSON.stringify({ evento: "correo_enviado", uid, cc: cc.length }));

  const fecha = ahora.toISOString();
  let correo = await escribirJSON<Correo>(llaveCorreo(uid), (x) => {
    if (!x) return null;
    x.respuestas = [...(x.respuestas || []), { fecha, por: quien.nombre, asunto, texto: texto.slice(0, 4000), ...(cc.length ? { cc } : {}) }].slice(-20);
    x.estado = "atendido";
    x.atendido = fecha;
    x.atendidoPor = quien.nombre;
    if (x.automatico) {
      x.automatico = false;
      if (x.tipo === "automatico") x.tipo = "otro";
    }
    if (x.seguimiento?.avisado) delete x.seguimiento;
    return x;
  });
  let aviso: string | undefined;
  if (datos.seguimiento) {
    const r = await programarSeguimiento(uid, String(datos.seguimiento), "", quien.nombre, ahora);
    if (r.correo) correo = r.correo;
    else aviso = `Se envió, pero no se pudo poner el seguimiento: ${r.error}`;
  }
  return correo ? { correo, ...(aviso ? { aviso } : {}) } : { error: "Se envió, pero no se encontró el correo", status: 500 };
}

/** Arranca la revisión en segundo plano (responde 202 al instante). */
export async function dispararRevisionCorreo(origen: string, secreto: string): Promise<boolean> {
  try {
    const r = await fetch(`${origen}/api/correo`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-clave-interna": secreto },
      body: "{}",
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.error("No se pudo arrancar la revisión del correo", r.status);
    return r.ok;
  } catch (err) {
    console.error("No se pudo arrancar la revisión del correo", String(err).slice(0, 200));
    return false;
  }
}
