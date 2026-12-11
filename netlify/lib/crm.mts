// CRM de ventas de Cryonox: prospectos (los que llegan por WhatsApp, los de una lista de campaña cuando contestan y
// los que da de alta un vendedor), embudo por etapas,
// vendedor asignado por turno, datos para calificar (los llena la IA con el marcador PERFIL o el vendedor),
// calificación A/B/C, siguiente paso y bitácora.
//
// Todo vive en el mismo almacén de Netlify Blobs del chat:
//   crm/p/<id>    un prospecto completo (id "w…" si llegó por WhatsApp, "m…" si se dio de alta a mano)
//   crm/indice    resumen de todos los prospectos (lo que lee el embudo del panel)
//   crm/turno     a quién le toca el siguiente prospecto y quién está fuera de turno

import { almacen, ahoraMX, esperar, sumarDias, telefono10, type Origen, type Resultado, type Solicitud } from "./util.mts";
import { TIPOS } from "./agencia.mts";
import { leer as leerConversacion } from "./conversacion.mts";
import { esVendedor, nombreVendedor, VENDEDORES, type Quien } from "./vendedores.mts";

// ---------- Tipos ----------

export const ETAPAS = ["identificado", "contactado", "calificado", "cotizacion", "pedido", "ganado", "perdido"] as const;
export type Etapa = (typeof ETAPAS)[number];
export const NOMBRE_ETAPA: Record<Etapa, string> = {
  identificado: "Identificado",
  contactado: "Contactado",
  calificado: "Calificado",
  cotizacion: "Cotización",
  pedido: "Pedido",
  ganado: "Cliente",
  perdido: "Perdido",
};
const ORDEN: Record<Etapa, number> = { identificado: 0, contactado: 1, calificado: 2, cotizacion: 3, pedido: 4, ganado: 5, perdido: 5 };

export const FUENTES = ["whatsapp", "campana", "denue", "mrcar", "calle", "alianza", "referido", "otro"] as const;
export type Fuente = (typeof FUENTES)[number];

export const SEGMENTOS = ["", "flotilla", "taller", "agencia", "maquinaria", "particular"] as const;
export type Segmento = (typeof SEGMENTOS)[number];

export const PAGOS = ["", "contado", "credito"] as const;
export type Pago = (typeof PAGOS)[number];

export type Calificacion = "" | "A" | "B" | "C";

/**
 * Lo que hace falta para calificar al prospecto. Los nombres internos vienen del sistema de Hyundai; en Cryonox significan:
 *   modelo = presentación (garrafa, tambor, tote, granel, tótem) · unidades = litros de urea al mes ·
 *   flota = unidades diésel con SCR · flotaMarca = proveedor actual y precio que paga.
 * La IA los manda con nombres claros en el marcador PERFIL (ver perfilDesdeIA).
 */
export type Perfil = {
  segmento: Segmento;
  uso: string; // a qué se dedica (giro)
  modelo: string; // presentación que le conviene o pide
  unidades: number | null; // litros de urea al mes
  flota: number | null; // unidades diésel con SCR que tiene (0 = ninguna)
  flotaMarca: string; // proveedor actual de urea y lo que paga
  plazoMeses: number | null; // en cuántos meses piensa comprar (0 = este mes)
  plazoTexto: string; // cómo lo dijo ("esta semana", "cuando se le acabe")
  decisor: string; // quién decide la compra
  pago: Pago;
};
export const CAMPOS_PERFIL = ["segmento", "uso", "modelo", "unidades", "flota", "flotaMarca", "plazoMeses", "plazoTexto", "decisor", "pago"] as const;
type CampoPerfil = (typeof CAMPOS_PERFIL)[number];

export type Actividad = { ts: string; quien: string; texto: string };

export type Prospecto = {
  id: string;
  creado: string;
  actualizado: string;
  nombre: string;
  empresa: string;
  telefono: string; // 10 dígitos (o internacional sin +)
  waId: string; // número de WhatsApp si ya escribió o si se sabe
  correo: string;
  municipio: string;
  fuente: Fuente;
  origen?: Origen; // anuncio o publicación de donde llegó por WhatsApp
  nombreWA?: string; // nombre del perfil de WhatsApp (la IA lo cambia por el nombre real)
  etapa: Etapa;
  motivoPerdida: string;
  vendedor: string; // id del vendedor o "" (sin asignar)
  perfil: Perfil;
  perfilManual: CampoPerfil[]; // datos que corrigió un vendedor: la IA ya no los cambia
  calificacionManual: Calificacion; // "" = la calcula el sistema
  siguiente: { fecha: string; texto: string };
  folios: string[];
  actividad: Actividad[];
};

export type Resumen = {
  id: string;
  nombre: string;
  empresa: string;
  telefono: string;
  waId: string;
  fuente: Fuente;
  etapa: Etapa;
  vendedor: string;
  calificacion: Calificacion;
  segmento: Segmento;
  modelo: string;
  unidades: number | null;
  flota: number | null;
  pago: Pago;
  siguiente: { fecha: string; texto: string };
  folios: number;
  ultimo: string; // última actividad
  creado: string;
  actualizado: string;
};

const LLAVE_INDICE = "crm/indice";
const LLAVE_TURNO = "crm/turno";
export const llaveProspecto = (id: string) => `crm/p/${id}`;
export const ID_RE = /^[wm][0-9a-z]{4,30}$/;
const MAX_ACTIVIDAD = 200;

// ---------- Utilidades ----------

const corto = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
const entero = (v: unknown, max: number): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), max) : null;
};
const ahora = () => new Date().toISOString();
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

export function perfilVacio(): Perfil {
  return { segmento: "", uso: "", modelo: "", unidades: null, flota: null, flotaMarca: "", plazoMeses: null, plazoTexto: "", decisor: "", pago: "" };
}

/** Limpia los datos de calificación que llegan de la IA o del panel. Solo devuelve los campos presentes y válidos. */
export function validarPerfil(raw: any): Partial<Perfil> {
  const out: Partial<Perfil> = {};
  if (!raw || typeof raw !== "object") return out;
  if ((SEGMENTOS as readonly string[]).includes(raw.segmento)) out.segmento = raw.segmento;
  if ((PAGOS as readonly string[]).includes(raw.pago)) out.pago = raw.pago;
  for (const k of ["uso", "modelo", "flotaMarca", "plazoTexto", "decisor"] as const) {
    if (typeof raw[k] === "string") out[k] = corto(raw[k], k === "uso" ? 200 : 120);
  }
  for (const [k, max] of [["unidades", 1_000_000], ["flota", 5000], ["plazoMeses", 60]] as const) {
    if (raw[k] === null || raw[k] === "") out[k] = null;
    else if (raw[k] !== undefined) {
      const n = entero(raw[k], max);
      if (n !== null) out[k] = n;
    }
  }
  return out;
}

/** Datos del marcador PERFIL de la IA (nombres de urea) → campos del perfil. */
export function perfilDesdeIA(raw: any): Record<string, unknown> {
  if (!raw || typeof raw !== "object") return {};
  const { presentacion, litrosMes, unidadesDiesel, proveedorActual, giro, ...resto } = raw;
  const out: Record<string, unknown> = { ...resto };
  if (presentacion !== undefined) out.modelo = presentacion;
  if (litrosMes !== undefined) out.unidades = litrosMes;
  if (unidadesDiesel !== undefined) out.flota = unidadesDiesel;
  if (proveedorActual !== undefined) out.flotaMarca = proveedorActual;
  if (giro !== undefined) out.uso = giro;
  return out;
}

/**
 * Calificación del prospecto:
 *   A = consume 1,000 L al mes o más (o tiene 10 unidades diésel o más), compra este mes o el siguiente y se sabe quién decide.
 *   B = consume 200 L al mes o más (o tiene 3 unidades o más), o compra este mes o el siguiente (interés real, falta algo).
 *   C = consumo chico sin fecha de compra.
 *   "" = todavía no hay datos para calificar.
 */
export function calificar(p: Perfil): Calificacion {
  const hayDatos = p.unidades !== null || p.flota !== null || p.plazoMeses !== null || !!p.decisor || !!p.pago;
  if (!hayDatos) return "";
  const litros = p.unidades ?? 0;
  const flota = p.flota ?? 0;
  const grande = litros >= 1000 || flota >= 10;
  const mediano = litros >= 200 || flota >= 3;
  const pronto = p.plazoMeses !== null && p.plazoMeses <= 1;
  if (grande && pronto && p.decisor) return "A";
  if (mediano || pronto) return "B";
  return "C";
}

/** Hay datos suficientes para pasar a Calificado: cuánto consume al mes y, además, qué presentación o para cuándo. */
export const bienCalificado = (p: Perfil) => p.unidades !== null && (!!p.modelo || p.plazoMeses !== null);

export const calificacionDe = (p: Prospecto): Calificacion => p.calificacionManual || calificar(p.perfil);

export function resumen(p: Prospecto): Resumen {
  return {
    id: p.id,
    nombre: p.nombre,
    empresa: p.empresa,
    telefono: p.telefono,
    waId: p.waId,
    fuente: p.fuente,
    etapa: p.etapa,
    vendedor: p.vendedor,
    calificacion: calificacionDe(p),
    segmento: p.perfil.segmento,
    modelo: p.perfil.modelo,
    unidades: p.perfil.unidades,
    flota: p.perfil.flota,
    pago: p.perfil.pago,
    siguiente: p.siguiente,
    folios: p.folios.length,
    ultimo: p.actividad.at(-1)?.texto.slice(0, 140) || "",
    creado: p.creado,
    actualizado: p.actualizado,
  };
}

function anotar(p: Prospecto, quien: string, texto: string) {
  p.actividad.push({ ts: ahora(), quien, texto: texto.slice(0, 600) });
  if (p.actividad.length > MAX_ACTIVIDAD) p.actividad = p.actividad.slice(-MAX_ACTIVIDAD);
}

/** Avanza la etapa solo hacia adelante (las automáticas nunca regresan a un prospecto ni lo sacan de ganado o perdido). */
function avanzar(p: Prospecto, etapa: Etapa, quien: string, porque: string): boolean {
  if (p.etapa === "ganado" || p.etapa === "perdido") return false;
  if (ORDEN[etapa] <= ORDEN[p.etapa]) return false;
  p.etapa = etapa;
  anotar(p, quien, `Pasó a ${NOMBRE_ETAPA[etapa]}${porque ? ` (${porque})` : ""}.`);
  return true;
}

function nuevoId(prefijo: "w" | "m", telefono = ""): string {
  if (prefijo === "w" && /^\d{6,20}$/.test(telefono)) return `w${telefono}`;
  return `m${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, "0")}`;
}

function nuevo(datos: Partial<Prospecto> & { id: string; fuente: Fuente }): Prospecto {
  const t = ahora();
  return {
    creado: t,
    actualizado: t,
    nombre: "",
    empresa: "",
    telefono: "",
    waId: "",
    correo: "",
    municipio: "",
    etapa: "identificado",
    motivoPerdida: "",
    vendedor: "",
    perfil: perfilVacio(),
    perfilManual: [],
    calificacionManual: "",
    siguiente: { fecha: "", texto: "" },
    folios: [],
    actividad: [],
    ...datos,
  };
}

// ---------- Almacén ----------

type Store = ReturnType<typeof almacen>;

/** Lee, cambia y guarda un documento sin pisar escrituras simultáneas (ETag). `cambio` devuelve null para no guardar. */
async function escribir<T>(store: Store, llave: string, cambio: (actual: T | null) => T | null): Promise<T | null> {
  for (let intento = 0; intento < 10; intento++) {
    let leido = await store.getWithMetadata(llave, { type: "json" });
    let etag = leido?.etag;
    if (leido && !etag) {
      // El servidor local de pruebas no devuelve la ETag al leer: se toma del listado y se vuelve a leer.
      etag = (await store.list({ prefix: llave })).blobs.find((b) => b.key === llave)?.etag;
      leido = await store.getWithMetadata(llave, { type: "json" });
    }
    const previo = (leido?.data as T | undefined) ?? null;
    const siguiente = cambio(previo ? structuredClone(previo) : null);
    if (!siguiente) return null;
    const opciones = previo && etag ? { onlyIfMatch: etag } : { onlyIfNew: true as const };
    const { modified } = await store.setJSON(llave, siguiente, opciones);
    if (modified) return siguiente;
    await esperar(60 + Math.random() * 200);
  }
  throw new Error(`No se pudo guardar ${llave} (demasiadas escrituras simultáneas)`);
}

export async function leerProspecto(id: string): Promise<Prospecto | null> {
  if (!ID_RE.test(id)) return null;
  return ((await almacen().get(llaveProspecto(id), { type: "json" })) as Prospecto | null) ?? null;
}

export async function leerIndice(): Promise<Record<string, Resumen>> {
  const i = (await almacen().get(LLAVE_INDICE, { type: "json" }).catch(() => null)) as { items?: Record<string, Resumen> } | null;
  return i?.items || {};
}

async function indexar(r: Resumen): Promise<void> {
  await escribir<{ v: 1; items: Record<string, Resumen> }>(almacen(), LLAVE_INDICE, (i) => {
    i = i || { v: 1, items: {} };
    i.items[r.id] = r;
    return i;
  }).catch((err) => console.error("No se pudo actualizar el índice del CRM", err));
}

/** Guarda un prospecto nuevo. Devuelve false si ya existía ese id. */
async function guardarNuevo(p: Prospecto): Promise<boolean> {
  const { modified } = await almacen().setJSON(llaveProspecto(p.id), p, { onlyIfNew: true });
  if (modified) await indexar(resumen(p));
  return modified;
}

/** Cambia un prospecto sin pisar otras escrituras y actualiza el índice. */
export async function actualizarProspecto(id: string, cambio: (p: Prospecto) => Prospecto | null): Promise<Prospecto | null> {
  const p = await escribir<Prospecto>(almacen(), llaveProspecto(id), (x) => {
    if (!x) return null;
    const y = cambio(x);
    if (y) y.actualizado = ahora();
    return y;
  });
  if (p) await indexar(resumen(p));
  return p;
}

/** Prospecto que corresponde a un número (por WhatsApp o por teléfono dado de alta). */
export async function buscarPorTelefono(numero: string): Promise<Resumen | null> {
  const tel = telefono10(numero);
  if (!tel) return null;
  const items = Object.values(await leerIndice());
  return items.find((r) => r.waId === numero) || items.find((r) => r.telefono === tel || telefono10(r.waId) === tel) || null;
}

// ---------- Turno ----------

type Turno = { ultimo: string; fuera: string[] };

export async function leerTurno(): Promise<Turno> {
  const t = (await almacen().get(LLAVE_TURNO, { type: "json" }).catch(() => null)) as Turno | null;
  return { ultimo: t?.ultimo || "", fuera: Array.isArray(t?.fuera) ? t!.fuera : [] };
}

/** A quién le toca después de `ultimo`, saltando a quien está fuera de turno ("" si nadie está en turno). */
export function quienSigue(t: Turno): string {
  const ids = VENDEDORES.map((v) => v.id as string);
  const i = ids.indexOf(t.ultimo);
  for (let k = 1; k <= ids.length; k++) {
    const c = ids[(i + k + ids.length) % ids.length];
    if (!t.fuera.includes(c)) return c;
  }
  return "";
}

/** Toma el siguiente vendedor del turno y lo deja como el último asignado. */
export async function tomarTurno(): Promise<string> {
  let elegido = "";
  await escribir<Turno>(almacen(), LLAVE_TURNO, (t) => {
    t = t || { ultimo: "", fuera: [] };
    elegido = quienSigue(t);
    if (!elegido) return null;
    t.ultimo = elegido;
    return t;
  });
  return elegido;
}

export async function cambiarTurno(id: string, enTurno: boolean): Promise<Turno> {
  const t = await escribir<Turno>(almacen(), LLAVE_TURNO, (x) => {
    x = x || { ultimo: "", fuera: [] };
    x.fuera = x.fuera.filter((f) => f !== id && esVendedor(f));
    if (!enTurno) x.fuera.push(id);
    return x;
  });
  return t || (await leerTurno());
}

// ---------- Desde WhatsApp ----------

/** Lo que decía la lista de la campaña sobre este número (persona, empresa, municipio); se guarda al mandarle la plantilla. */
export type ContactoCampana = { campana?: string; nombre?: string; empresa?: string; municipio?: string };

/** Para la IA: de qué empresa es un contacto de campaña que todavía no está en el embudo. */
export function contextoDeLista(c: ContactoCampana): string | undefined {
  const partes = [c.nombre && `nombre: ${c.nombre}`, c.empresa && `empresa: ${c.empresa}`, c.municipio && `municipio: ${c.municipio}`].filter(Boolean);
  return partes.length ? `Datos del prospecto ya registrados (de la lista de la campaña): ${partes.join("; ")}.` : undefined;
}

export type DesdeWhatsApp = {
  waId: string;
  nombrePerfil: string;
  origen?: Origen;
  perfil?: Partial<Perfil> & { nombre?: string; empresa?: string; municipio?: string };
  sol?: Solicitud | null;
  idConocido?: string; // id del prospecto guardado en la conversación
  lista?: ContactoCampana | null; // se le mandó una campaña: datos que traía la lista
};

/** Aplica a un prospecto lo que pasó en la conversación: datos de calificación, solicitud y avance de etapa. */
function aplicarWhatsApp(p: Prospecto, d: DesdeWhatsApp): void {
  const IA = "IA";
  if (!p.waId) p.waId = d.waId;
  if (!p.telefono) p.telefono = telefono10(d.waId);
  if (!p.origen && d.origen && d.origen.tipo !== "organico") p.origen = d.origen;

  // Nombre y empresa: la IA solo llena lo que falta o cambia el nombre del perfil de WhatsApp por el real.
  const nombre = corto(d.sol?.nombre || d.perfil?.nombre, 80);
  const empresa = corto(d.sol?.empresa || d.perfil?.empresa, 100);
  if (nombre && (!p.nombre || p.nombre === p.nombreWA) && nombre !== p.nombre) p.nombre = nombre;
  if (empresa && !p.empresa) p.empresa = empresa;
  const municipio = corto(d.perfil?.municipio, 80);
  if (municipio && !p.municipio) {
    p.municipio = municipio;
    anotar(p, IA, `Municipio: ${municipio}.`);
  }

  const perfil = validarPerfil(d.perfil);
  const cambiados: string[] = [];
  for (const k of CAMPOS_PERFIL) {
    if (!(k in perfil) || p.perfilManual.includes(k)) continue;
    const v = perfil[k];
    if (v === null || v === "" || v === p.perfil[k]) continue;
    (p.perfil as any)[k] = v;
    cambiados.push(k);
  }
  if (cambiados.length) anotar(p, IA, `Datos de la conversación: ${describirPerfil(p.perfil, cambiados)}.`);

  if (d.sol) {
    if (!p.folios.includes(d.sol.folio)) p.folios.push(d.sol.folio);
    const cuando = d.sol.fecha ? ` el ${d.sol.fecha} a las ${d.sol.hora}` : "";
    anotar(p, IA, `Solicitud ${d.sol.folio}: ${TIPOS[d.sol.tipo].texto}${cuando}${d.sol.interes ? ` · ${d.sol.interes}` : ""}${d.sol.cotizado ? ` · ${d.sol.cotizado}` : ""}.`);
    // Si estaba perdido y vuelve a pedir algo, se reabre.
    if (p.etapa === "perdido") {
      p.etapa = "contactado";
      anotar(p, IA, "Volvió a escribir con una solicitud: se reabre en Contactado.");
    }
  }

  avanzar(p, "contactado", IA, "escribió por WhatsApp");
  if (bienCalificado(p.perfil) || d.sol?.tipo === "cotizacion" || d.sol?.tipo === "totem")
    avanzar(p, "calificado", IA, d.sol ? `pidió ${TIPOS[d.sol.tipo].texto.toLowerCase()}, ${d.sol.folio}` : "ya se sabe cuánto consume y qué presentación o para cuándo");
  if (d.sol?.tipo === "pedido") avanzar(p, "pedido", IA, `hizo un pedido, ${d.sol.folio}`);
}

const ETIQUETA: Record<CampoPerfil, string> = {
  segmento: "segmento",
  uso: "giro",
  modelo: "presentación",
  unidades: "litros al mes",
  flota: "unidades diésel",
  flotaMarca: "proveedor actual",
  plazoMeses: "compra en (meses)",
  plazoTexto: "cuándo compra",
  decisor: "decide",
  pago: "pago",
};
function describirPerfil(p: Perfil, campos: readonly string[]): string {
  return campos.map((k) => `${ETIQUETA[k as CampoPerfil]}: ${(p as any)[k]}`).join(" · ");
}

/**
 * Conversación de ventas por WhatsApp → prospecto. Si no existe, lo crea en Contactado y lo asigna por turno.
 * Quien contesta una campaña entra aquí (la lista ya no se da de alta al crearla), con los datos que traía la lista.
 * Devuelve el prospecto, si es nuevo y a quién quedó asignado. Nunca lanza error al chat: quien llama lo protege.
 */
export async function desdeWhatsApp(d: DesdeWhatsApp): Promise<{ prospecto: Prospecto; nuevo: boolean; asignado?: boolean }> {
  let id = d.idConocido && ID_RE.test(d.idConocido) ? d.idConocido : (await buscarPorTelefono(d.waId))?.id;
  if (id) {
    // Ya estaba en el embudo (alguien lo dio de alta o lo pasó antes) sin vendedor: al contestar se asigna por turno.
    const previo = await leerProspecto(id);
    const vendedor = previo && !previo.vendedor ? await tomarTurno() : "";
    const p = await actualizarProspecto(id, (x) => {
      if (vendedor && !x.vendedor) {
        x.vendedor = vendedor;
        anotar(x, "IA", `Contestó por WhatsApp: asignado por turno a ${nombreVendedor(vendedor)}.`);
      }
      aplicarWhatsApp(x, d);
      return x;
    });
    if (p) return { prospecto: p, nuevo: false, asignado: !!vendedor && p.vendedor === vendedor };
  }

  const vendedor = await tomarTurno();
  // Si se le mandó una campaña, entra como «Lista de campaña» y con la persona, empresa y municipio de la lista.
  const lista = d.lista || null;
  const p = nuevo({ id: nuevoId("w", telefono10(d.waId)), fuente: lista ? "campana" : "whatsapp", waId: d.waId, telefono: telefono10(d.waId), vendedor });
  p.nombre = p.nombreWA = corto(d.nombrePerfil, 80) || "Cliente de WhatsApp";
  if (lista) {
    const persona = corto(lista.nombre, 80);
    if (persona) p.nombre = persona;
    else if (lista.empresa && p.nombre === "Cliente de WhatsApp") p.nombre = p.nombreWA = "";
    if (lista.empresa) p.empresa = corto(lista.empresa, 100);
    if (lista.municipio) p.municipio = corto(lista.municipio, 80);
  }
  const llego =
    (d.origen?.tipo === "anuncio" ? `por un anuncio${d.origen.titulo ? ` («${d.origen.titulo}»)` : ""}` : "por WhatsApp") +
    (lista ? `: contestó la campaña${lista.campana ? ` «${lista.campana}»` : ""}` : "");
  anotar(p, "IA", `Llegó ${llego}. ${vendedor ? `Asignado por turno a ${nombreVendedor(vendedor)}.` : "Sin asignar: nadie está en turno."}`);
  aplicarWhatsApp(p, d);
  if (await guardarNuevo(p)) return { prospecto: p, nuevo: true };
  // Ya existía con ese id (otra ejecución lo acaba de crear): se actualiza.
  const otro = await actualizarProspecto(p.id, (x) => {
    aplicarWhatsApp(x, d);
    return x;
  });
  if (!otro) throw new Error("No se pudo guardar el prospecto");
  return { prospecto: otro, nuevo: false };
}

// ---------- Campañas ----------

export type FilaCampana = { telefono: string; nombre: string; empresa: string; municipio: string };

/** Lo único que dejaba en la bitácora el alta de una lista o el envío de una campaña (ninguna nota del equipo ni de la IA). */
const notaDeCampana = (a: Actividad) => a.quien === "Campaña" || /^Agregado de la lista de la campaña/.test(a.texto);

/** Entró por la lista de una campaña y nadie lo ha tocado: sin vendedor, sin folios, sin siguiente paso, sin datos y solo con notas de la campaña. */
function soloDeCampana(p: Prospecto): boolean {
  return (
    p.fuente === "campana" &&
    !p.vendedor &&
    (p.etapa === "identificado" || p.etapa === "contactado") &&
    !p.folios.length &&
    !p.siguiente.fecha &&
    !p.siguiente.texto &&
    !p.correo &&
    !p.origen &&
    !p.perfilManual.length &&
    !p.calificacionManual &&
    JSON.stringify(p.perfil) === JSON.stringify(perfilVacio()) &&
    p.actividad.every(notaDeCampana)
  );
}

/**
 * Saca del embudo a los que entraron solo por la lista de una campaña y siguen intactos (las campañas ya no dan de alta su lista).
 * Tampoco saca a quien ya contestó por WhatsApp, aunque no haya quedado asignado. Con `aplicar` en false solo cuenta.
 * No toca conversaciones ni campañas: si después contestan, vuelven a entrar.
 */
export async function quitarListaDeCampana(aplicar: boolean): Promise<{ cuantos: number }> {
  const indice = await leerIndice();
  const candidatos = Object.values(indice).filter(
    (r) => r.fuente === "campana" && !r.vendedor && (r.etapa === "identificado" || r.etapa === "contactado") && !r.folios && !r.siguiente?.fecha,
  );
  const store = almacen();
  const fuera: string[] = [];
  for (let k = 0; k < candidatos.length; k += 20) {
    const lote = await Promise.all(
      candidatos.slice(k, k + 20).map(async (r) => {
        const p = await leerProspecto(r.id);
        if (!p || !soloDeCampana(p)) return null;
        const conv = p.waId ? await leerConversacion(p.waId).catch(() => null) : null;
        return conv?.mensajes.some((m) => m.rol === "cliente") ? null : p.id;
      }),
    );
    for (const id of lote) if (id) fuera.push(id);
  }
  if (!aplicar || !fuera.length) return { cuantos: fuera.length };
  for (let k = 0; k < fuera.length; k += 20) await Promise.all(fuera.slice(k, k + 20).map((id) => store.delete(llaveProspecto(id))));
  await escribir<{ v: 1; items: Record<string, Resumen> }>(store, LLAVE_INDICE, (x) => {
    if (!x) return x;
    for (const id of fuera) delete x.items[id];
    return x;
  });
  return { cuantos: fuera.length };
}

/** Se le mandó la plantilla de una campaña a alguien que ya estaba en el embudo: pasa a Contactado y queda anotado. Si no está, no lo crea. */
export async function alEnviarCampana(telefono: string, waId: string, campana: string): Promise<string | null> {
  const r = await buscarPorTelefono(telefono);
  if (!r) return null;
  const p = await actualizarProspecto(r.id, (x) => {
    x.waId = waId;
    if (!x.telefono) x.telefono = telefono10(waId);
    anotar(x, "Campaña", `Se le mandó el mensaje de presentación (campaña «${campana}»).`);
    avanzar(x, "contactado", "Campaña", "");
    return x;
  });
  return p?.id || null;
}

/** Contestó «No me interesa» o pidió baja: si ya estaba en el embudo pasa a Perdido (si no era ya cliente). Si no estaba, no entra. */
export async function alBajaCampana(waId: string): Promise<void> {
  const r = await buscarPorTelefono(waId);
  if (!r) return;
  await actualizarProspecto(r.id, (p) => {
    if (p.etapa === "ganado" || p.etapa === "perdido") {
      anotar(p, "IA", "Pidió no recibir más mensajes de promoción.");
      return p;
    }
    cerrar(p, "perdido", "IA", "contestó «No me interesa»", "No le interesa (campaña)");
    return p;
  });
}

/** El equipo eligió el resultado de una solicitud en el panel: se refleja en la etapa del prospecto. */
export async function alResultado(sol: Solicitud, resultado: Resultado, quien: Quien): Promise<void> {
  if (!resultado || sol.area !== "ventas") return;
  const r = await buscarPorTelefono(sol.waId);
  if (!r) return;
  await actualizarProspecto(r.id, (p) => {
    const etiqueta = `resultado de ${sol.folio}`;
    if (resultado === "venta") cerrar(p, "ganado", quien.nombre, etiqueta);
    else if (resultado === "sin_interes") cerrar(p, "perdido", quien.nombre, etiqueta, "Sin interés");
    else if (resultado === "cotizacion") avanzar(p, "cotizacion", quien.nombre, etiqueta);
    return p;
  });
}

/** El equipo marcó una conversación como vendida o sin interés: se refleja en el prospecto, si existe. */
export async function alMarcar(waId: string, estado: string, quien: Quien): Promise<void> {
  if (estado !== "vendido" && estado !== "sin_interes") return;
  const r = await buscarPorTelefono(waId);
  if (!r) return;
  await actualizarProspecto(r.id, (p) => {
    if (estado === "vendido") cerrar(p, "ganado", quien.nombre, "marcado vendido en la conversación");
    else cerrar(p, "perdido", quien.nombre, "marcado sin interés en la conversación", "Sin interés");
    return p;
  });
}

function cerrar(p: Prospecto, etapa: "ganado" | "perdido", quien: string, porque: string, motivo = "") {
  if (p.etapa === etapa) return;
  p.etapa = etapa;
  if (etapa === "perdido") p.motivoPerdida = p.motivoPerdida || motivo;
  anotar(p, quien, `Pasó a ${NOMBRE_ETAPA[etapa]} (${porque}).`);
}

// ---------- Panel ----------

export type RespuestaCRM = { status: number; data: Record<string, unknown> };
const ok = (data: Record<string, unknown>): RespuestaCRM => ({ status: 200, data: { ok: true, ...data } });
const error = (status: number, msg: string): RespuestaCRM => ({ status, data: { error: msg } });

export async function vistaCRM(quien: Quien): Promise<Record<string, unknown>> {
  const [indice, turno] = await Promise.all([leerIndice(), leerTurno()]);
  return {
    yo: quien,
    prospectos: Object.values(indice).sort((a, b) => (a.actualizado < b.actualizado ? 1 : -1)),
    vendedores: VENDEDORES.map((v) => ({ ...v, enTurno: !turno.fuera.includes(v.id) })),
    siguienteTurno: quienSigue(turno),
    hoy: ahoraMX().fecha,
  };
}

/** Datos de contacto que se pueden dar de alta o corregir desde el panel. */
function validarDatos(raw: any): Partial<Pick<Prospecto, "nombre" | "empresa" | "telefono" | "correo" | "municipio" | "fuente">> {
  const out: Partial<Pick<Prospecto, "nombre" | "empresa" | "telefono" | "correo" | "municipio" | "fuente">> = {};
  if (!raw || typeof raw !== "object") return out;
  if (typeof raw.nombre === "string") out.nombre = corto(raw.nombre, 80);
  if (typeof raw.empresa === "string") out.empresa = corto(raw.empresa, 100);
  if (typeof raw.telefono === "string") out.telefono = telefono10(raw.telefono).slice(0, 15);
  if (typeof raw.correo === "string") out.correo = corto(raw.correo, 120);
  if (typeof raw.municipio === "string") out.municipio = corto(raw.municipio, 80);
  if ((FUENTES as readonly string[]).includes(raw.fuente)) out.fuente = raw.fuente;
  return out;
}

/**
 * Acciones del CRM desde el panel. Devuelve el prospecto cambiado y, si cambió de vendedor, a quién avisar.
 * `avisarA` lo manda el panel por push (aquí no se envía nada).
 */
export async function accionCRM(body: Record<string, any>, quien: Quien): Promise<RespuestaCRM & { avisarA?: { vendedor: string; prospecto: Prospecto } }> {
  const accion = body.accion;

  if (accion === "turno") {
    if (!esVendedor(body.vendedor)) return error(400, "Vendedor inválido");
    const t = await cambiarTurno(body.vendedor, body.enTurno !== false);
    return ok({ vendedores: VENDEDORES.map((v) => ({ ...v, enTurno: !t.fuera.includes(v.id) })), siguienteTurno: quienSigue(t) });
  }

  if (accion === "prospecto-alta") {
    const datos = validarDatos(body.datos);
    if (!datos.nombre && !datos.empresa) return error(400, "Escribe el nombre o la empresa");
    if (datos.telefono && datos.telefono.length < 10) return error(400, "El teléfono debe tener 10 dígitos");
    if (datos.telefono) {
      const ya = await buscarPorTelefono(datos.telefono);
      if (ya) return { status: 409, data: { error: `Ya existe con ese teléfono: ${ya.nombre || ya.empresa}${ya.vendedor ? ` (${nombreVendedor(ya.vendedor, true)})` : ""}`, id: ya.id } };
    }
    let vendedor = "";
    if (body.vendedor === "turno") vendedor = await tomarTurno();
    else if (esVendedor(body.vendedor)) vendedor = body.vendedor;
    else if (body.vendedor === undefined && quien.vendedor) vendedor = quien.id;
    const p = nuevo({ id: nuevoId("m"), fuente: datos.fuente || "otro", ...datos, nombre: datos.nombre || "", vendedor });
    if (datos.telefono && datos.telefono.length === 10) p.waId = `52${datos.telefono}`;
    const perfil = validarPerfil(body.perfil);
    p.perfil = { ...p.perfil, ...perfil };
    p.perfilManual = Object.keys(perfil) as CampoPerfil[];
    anotar(p, quien.nombre, `Lo dio de alta${vendedor ? ` y lo asignó a ${nombreVendedor(vendedor)}` : " sin asignar"}.`);
    const nota = corto(body.nota, 1000);
    if (nota) anotar(p, quien.nombre, nota);
    if (!(await guardarNuevo(p))) return error(500, "No se pudo guardar; intenta de nuevo");
    return { ...ok({ prospecto: p, calificacionAuto: calificar(p.perfil) }), ...(vendedor && vendedor !== quien.id ? { avisarA: { vendedor, prospecto: p } } : {}) };
  }

  if (accion === "prospecto-editar") {
    const id = String(body.id || "");
    if (!ID_RE.test(id)) return error(400, "Prospecto inválido");
    if (body.etapa !== undefined && !(ETAPAS as readonly string[]).includes(body.etapa)) return error(400, "Etapa inválida");
    if (body.vendedor !== undefined && body.vendedor !== "" && !esVendedor(body.vendedor)) return error(400, "Vendedor inválido");
    if (body.calificacion !== undefined && !["", "A", "B", "C"].includes(body.calificacion)) return error(400, "Calificación inválida");
    if (body.siguiente !== undefined && body.siguiente.fecha && !FECHA_RE.test(body.siguiente.fecha)) return error(400, "Fecha inválida");
    const datos = validarDatos(body.datos);
    if (datos.telefono && datos.telefono.length < 10) return error(400, "El teléfono debe tener 10 dígitos");
    let nuevoVendedor = "";
    const p = await actualizarProspecto(id, (x) => {
      const yo = quien.nombre;
      const cambios: string[] = [];
      for (const k of Object.keys(datos) as (keyof typeof datos)[]) {
        if (datos[k] !== undefined && datos[k] !== x[k]) {
          (x as any)[k] = datos[k];
          cambios.push(k === "telefono" ? "teléfono" : k);
        }
      }
      if (datos.telefono && !x.waId) x.waId = `52${datos.telefono}`;
      if (cambios.length) anotar(x, yo, `Corrigió ${cambios.join(", ")}.`);

      const perfil = validarPerfil(body.perfil);
      const camposP = (Object.keys(perfil) as CampoPerfil[]).filter((k) => perfil[k] !== x.perfil[k]);
      if (camposP.length) {
        for (const k of camposP) (x.perfil as any)[k] = perfil[k];
        x.perfilManual = [...new Set([...x.perfilManual, ...camposP])];
        anotar(x, yo, `Datos: ${describirPerfil(x.perfil, camposP)}.`);
      }

      if (body.calificacion !== undefined && body.calificacion !== x.calificacionManual) {
        x.calificacionManual = body.calificacion;
        anotar(x, yo, body.calificacion ? `Calificación fijada en ${body.calificacion}.` : "Calificación automática.");
      }

      if (body.etapa !== undefined && body.etapa !== x.etapa) {
        x.etapa = body.etapa;
        if (body.etapa === "perdido") x.motivoPerdida = corto(body.motivoPerdida, 200) || x.motivoPerdida;
        else x.motivoPerdida = "";
        anotar(x, yo, `Pasó a ${NOMBRE_ETAPA[x.etapa]}${x.etapa === "perdido" && x.motivoPerdida ? ` · motivo: ${x.motivoPerdida}` : ""}.`);
      }

      if (body.vendedor !== undefined && body.vendedor !== x.vendedor) {
        x.vendedor = body.vendedor;
        nuevoVendedor = body.vendedor;
        anotar(x, yo, body.vendedor ? `Lo pasó a ${nombreVendedor(body.vendedor)}.` : "Lo dejó sin asignar.");
      }

      if (body.siguiente !== undefined) {
        const s = { fecha: corto(body.siguiente.fecha, 10), texto: corto(body.siguiente.texto, 200) };
        if (s.fecha !== x.siguiente.fecha || s.texto !== x.siguiente.texto) {
          x.siguiente = s;
          anotar(x, yo, s.fecha || s.texto ? `Siguiente paso${s.fecha ? ` el ${s.fecha}` : ""}: ${s.texto || "(sin descripción)"}.` : "Quitó el siguiente paso.");
        }
      }

      const nota = corto(body.nota, 1000);
      if (nota) anotar(x, yo, nota);
      return x;
    });
    if (!p) return error(404, "No existe el prospecto");
    return {
      ...ok({ prospecto: p, calificacionAuto: calificar(p.perfil) }),
      ...(nuevoVendedor && nuevoVendedor !== quien.id ? { avisarA: { vendedor: nuevoVendedor, prospecto: p } } : {}),
    };
  }

  if (accion === "crm-importar") {
    const r = await importarSolicitudes(quien);
    return ok(r);
  }

  return error(400, "Petición inválida");
}

/**
 * Trae al CRM los prospectos de ventas de las solicitudes de los últimos 90 días (para arrancar con lo que ya hay).
 * No avisa a nadie. Si el prospecto ya existe, solo agrega los folios que le falten.
 */
export async function importarSolicitudes(quien: Quien): Promise<{ creados: number; actualizados: number }> {
  const store = almacen();
  const desde = sumarDias(ahoraMX().fecha, -90);
  const llaves = (await store.list({ prefix: "sol/" })).blobs.map((b) => b.key).filter((k) => k.slice(4, 14) >= desde);
  const sols: Solicitud[] = [];
  for (let i = 0; i < llaves.length; i += 10) {
    const lote = await Promise.all(llaves.slice(i, i + 10).map((k) => store.get(k, { type: "json" }).catch(() => null)));
    for (const s of lote) if (s && (s as Solicitud).area === "ventas" && (s as Solicitud).waId) sols.push(s as Solicitud);
  }
  const porNumero = new Map<string, Solicitud[]>();
  for (const s of sols.sort((a, b) => (a.creado < b.creado ? -1 : 1))) {
    const tel = telefono10(s.waId);
    porNumero.set(tel, [...(porNumero.get(tel) || []), s]);
  }
  let creados = 0;
  let actualizados = 0;
  for (const [tel, lista] of porNumero) {
    const ultima = lista.at(-1)!;
    const ya = await buscarPorTelefono(ultima.waId);
    const aplicar = (p: Prospecto) => {
      for (const s of lista) {
        if (!p.folios.includes(s.folio)) p.folios.push(s.folio);
        if (s.nombre && (!p.nombre || p.nombre === p.nombreWA)) p.nombre = s.nombre;
        if (s.empresa && !p.empresa) p.empresa = s.empresa;
        if (!p.origen && s.origen?.tipo !== "organico") p.origen = s.origen;
      }
      const res = lista.map((s) => s.resultado);
      if (res.includes("venta")) p.etapa = "ganado";
      else if (res.includes("cotizacion")) p.etapa = p.etapa === "ganado" ? p.etapa : "cotizacion";
      else if (lista.some((s) => s.tipo === "pedido")) avanzar(p, "pedido", quien.nombre, "importado");
      else if (res.includes("sin_interes")) p.etapa = p.etapa === "identificado" || p.etapa === "contactado" ? "perdido" : p.etapa;
      else avanzar(p, "calificado", quien.nombre, "importado");
      if (p.etapa === "perdido" && !p.motivoPerdida) p.motivoPerdida = "Sin interés";
    };
    if (ya) {
      const antes = (await leerProspecto(ya.id))?.folios.length ?? 0;
      const p = await actualizarProspecto(ya.id, (x) => {
        const n = x.folios.length;
        aplicar(x);
        return x.folios.length > n ? x : null;
      });
      if (p && p.folios.length > antes) actualizados++;
      continue;
    }
    const vendedor = await tomarTurno();
    const p = nuevo({ id: nuevoId("w", tel), fuente: "whatsapp", waId: ultima.waId, telefono: tel, vendedor, etapa: "contactado", creado: lista[0].creado });
    p.nombre = ultima.nombre;
    aplicar(p);
    anotar(p, quien.nombre, `Importado de las solicitudes del WhatsApp (${lista.map((s) => s.folio).join(", ")}). ${vendedor ? `Asignado por turno a ${nombreVendedor(vendedor)}.` : "Sin asignar."}`);
    if (await guardarNuevo(p)) creados++;
  }
  return { creados, actualizados };
}

/** Texto corto de los datos ya registrados, para que la IA no vuelva a preguntar lo que ya sabe. */
export function contextoPerfil(p: Prospecto): string {
  const f = p.perfil;
  const partes: string[] = [];
  if (p.nombre && p.nombre !== p.nombreWA) partes.push(`nombre: ${p.nombre}`);
  if (p.empresa) partes.push(`empresa: ${p.empresa}`);
  if (p.municipio) partes.push(`municipio: ${p.municipio}`);
  if (f.segmento) partes.push(`segmento: ${f.segmento}`);
  if (f.uso) partes.push(`giro: ${f.uso}`);
  if (f.flota !== null) partes.push(`unidades diésel: ${f.flota}`);
  if (f.unidades !== null) partes.push(`consumo: ${f.unidades.toLocaleString("es-MX")} L al mes`);
  if (f.modelo) partes.push(`presentación: ${f.modelo}`);
  if (f.flotaMarca) partes.push(`proveedor actual: ${f.flotaMarca}`);
  if (f.plazoMeses !== null || f.plazoTexto) partes.push(`compra: ${f.plazoTexto || `en ${f.plazoMeses} meses`}`);
  if (f.decisor) partes.push(`decide: ${f.decisor}`);
  if (f.pago) partes.push(`pago: ${f.pago}`);
  const faltan = [
    f.flota === null && !f.segmento && "a qué se dedica y cuántas unidades diésel tiene",
    f.unidades === null && "cuánta urea usa al mes",
    !f.modelo && "qué presentación le conviene",
    !p.municipio && "en qué municipio está (para la entrega)",
    !f.decisor && "quién decide la compra",
  ].filter(Boolean);
  return (
    (partes.length ? `Datos del prospecto ya registrados: ${partes.join("; ")}.` : "Todavía no hay datos del prospecto registrados.") +
    (faltan.length ? ` Faltan (pregúntalos poco a poco, sin interrogar, solo si vienen al caso): ${faltan.join(", ")}.` : "")
  );
}
