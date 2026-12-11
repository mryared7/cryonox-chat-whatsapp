// La IA contesta un mensaje de WhatsApp: espera unos segundos por si el cliente manda varios
// mensajes seguidos, arma el historial, pide la respuesta a Claude, registra solicitudes,
// manda la respuesta y avisa al equipo.
//
// Variables de entorno (opcionales):
//   IA_ESPERA_SEG   segundos para juntar mensajes seguidos del cliente (por defecto 4)
//   IA_RESPUESTA_SEG  segundos mínimos entre el mensaje del cliente y la respuesta, para un ritmo natural (15)

import { AGENCIA } from "./agencia.mts";
import { contactoDeCampana, darDeBaja } from "./campanas.mts";
import { correoPorProspecto, enviarAviso } from "./aviso.mts";
import { ADJUNTABLES, armarHistorial, pedirRespuesta, type Adjunto, type MensajeClaude } from "./claude.mts";
import { actualizar, leer, nueva, pausada, pendientes, type Conversacion } from "./conversacion.mts";
import { buscarPorTelefono, contextoDeLista, contextoPerfil, desdeWhatsApp, leerProspecto, perfilDesdeIA, type Prospecto } from "./crm.mts";
import { contextoDinamico, SYSTEM_PROMPT } from "./prompt.mts";
import { contenidoAsignacion, contenidoPush, enviarPush, enviarPushVendedor } from "./push.mts";
import {
  almacen,
  esperar,
  guardarSolicitud,
  iaActiva,
  llaveSolicitud,
  marcadores,
  nuevoFolio,
  sinMarcadores,
  telefono10,
  validarSolicitud,
  type Solicitud,
} from "./util.mts";
import { descargarMedia, enviarTexto, formatoWhatsApp, marcarLeido } from "./whatsapp.mts";

type Registro = { ok: true; folio: string; sol: Solicitud } | { ok: false; motivo: string };

export const RESPALDO = `Gracias por escribir a ${AGENCIA.nombre}. En este momento no puedo responderle; un asesor le escribe en breve por este mismo chat.`;

export async function responder(
  waId: string,
  id: string,
  sitio: string,
  opciones: { esperaMs?: number; minimoMs?: number } = {},
): Promise<string> {
  const espera = opciones.esperaMs ?? Math.min(Math.max(Number(Netlify.env.get("IA_ESPERA_SEG") || 4), 0), 20) * 1000;
  if (espera) await esperar(espera);

  const previa = await leer(waId);
  if (!previa || previa.ultimoCliente !== id) return "hay-mensaje-mas-nuevo";
  if (!(await iaActiva())) return "ia-apagada";
  if (pausada(previa)) return "pausada";
  if (!pendientes(previa).some((m) => m.tipo !== "reaction")) return "sin-pendientes";

  // Reclamar el mensaje para que dos ejecuciones no contesten lo mismo.
  let reclamado = false;
  const conv = await actualizar(waId, (c) => {
    if (!c || c.ultimoCliente !== id || c.atendiendo === id) return null;
    c.atendiendo = id;
    reclamado = true;
    return c;
  });
  if (!reclamado || !conv) return "ya-atendido";

  await marcarLeido(id, true);

  // Imágenes y PDF de los mensajes que se van a contestar.
  const adjuntos = new Map<string, Adjunto>();
  for (const m of pendientes(conv)) {
    if (m.id && m.mediaId && ADJUNTABLES.includes(m.mime || "")) {
      const a = await descargarMedia(m.mediaId);
      if (a) adjuntos.set(m.id, { mime: ADJUNTABLES.includes(a.mime) ? a.mime : m.mime!, datos: a.datos });
    }
  }

  // Datos del prospecto que ya están en el CRM, para que la IA no vuelva a preguntarlos.
  // Si la conversación todavía no está ligada, se busca por teléfono (alguien pudo haberlo pasado al embudo antes).
  const idProspecto = conv.prospecto || (await buscarPorTelefono(waId).catch(() => null))?.id;
  const prospectoActual = idProspecto ? await leerProspecto(idProspecto).catch(() => null) : null;
  // Contacto de campaña que todavía no está en el embudo: la IA sabe de qué empresa es por la lista.
  const deLista = prospectoActual ? null : await contactoDeCampana(conv).catch(() => null);

  const ahora = new Date();
  const variable = contextoDinamico(ahora, {
    waId,
    nombrePerfil: conv.nombre,
    origen: conv.origen,
    huboAsesor: conv.mensajes.some((m) => m.rol === "asesor" && !m.auto),
    folios: conv.folios,
    primerMensaje: !conv.mensajes.some((m) => m.rol !== "cliente" && !m.auto),
    campana: conv.mensajes.some((m) => m.tipo === "plantilla"),
    perfil: prospectoActual ? contextoPerfil(prospectoActual) : deLista ? contextoDeLista(deLista) : undefined,
  });
  let historial: MensajeClaude[] = armarHistorial(conv, adjuntos);

  let texto: string;
  let uso: Record<string, unknown>;
  try {
    ({ texto, uso } = await pedirRespuesta(SYSTEM_PROMPT, variable, historial));
  } catch (err) {
    console.error("La IA no pudo responder", err);
    await respaldo(conv, sitio);
    return "error-ia";
  }

  let reg = await registrar(texto, conv);
  if (reg && !reg.ok) {
    // Un segundo intento con el motivo, para que la IA corrija o pida el dato.
    console.warn("Solicitud no válida:", reg.motivo);
    historial = [
      ...historial,
      { role: "assistant", content: texto },
      {
        role: "user",
        content: `[Sistema] La solicitud no se registró: ${reg.motivo}. Corrige el dato o pídeselo a la persona, sin mencionar al sistema. Si corriges, vuelve a escribir el marcador.`,
      },
    ];
    try {
      const segundo = await pedirRespuesta(SYSTEM_PROMPT, variable, historial);
      texto = segundo.texto;
      uso = segundo.uso;
      reg = await registrar(texto, conv);
    } catch (err) {
      console.error("Falló el segundo intento", err);
    }
  }

  // Ritmo natural: la respuesta no sale antes de IA_RESPUESTA_SEG segundos desde el mensaje del cliente.
  const minimo = opciones.minimoMs ?? Math.min(Math.max(Number(Netlify.env.get("IA_RESPUESTA_SEG") ?? 15), 0), 25) * 1000;
  const enviadoCliente = Date.parse(conv.ultimoClienteTs || "");
  if (minimo > 0 && Number.isFinite(enviadoCliente)) {
    const falta = enviadoCliente + minimo - Date.now();
    if (falta > 0) await esperar(Math.min(falta, 25_000));
  }

  // Si mientras tanto llegó otro mensaje o contestó un asesor, esta respuesta ya no sirve
  // (salvo que haya registrado una solicitud: esa sí se confirma).
  const actual = await leer(waId);
  if (!reg?.ok && (!actual || actual.ultimoCliente !== id || pausada(actual))) return "descartada";

  let salida = sinMarcadores(texto);
  if (reg?.ok) salida = `${salida || "Listo, paso sus datos a un asesor; le escribe por este mismo WhatsApp."}\n\n*Folio:* ${reg.folio}`;
  if (!salida) {
    console.warn("La IA devolvió una respuesta vacía");
    return "vacia";
  }

  const ids: string[] = [];
  for (const parte of formatoWhatsApp(salida)) {
    const r = await enviarTexto(waId, parte);
    if (r.ok) ids.push(r.id);
    else console.error("No se pudo mandar el mensaje por WhatsApp", r.error);
  }

  // CRM: cada conversación que atiende la IA es un prospecto; la primera vez se asigna por turno a un vendedor.
  // Quien contesta una campaña entra aquí, con los datos que traía la lista.
  const perfilIA = marcadores(texto, "PERFIL").reduce((a, x) => (x && typeof x === "object" ? { ...a, ...perfilDesdeIA(x) } : a), {});
  const solVentas = reg?.ok ? reg.sol : null;
  let crm: { prospecto: Prospecto; nuevo: boolean; asignado?: boolean } | null = null;
  // Quien pide que ya no le escriban y todavía no está en el embudo no entra por eso (solo se da de baja de campañas).
  const idEnEmbudo = actual?.prospecto || conv.prospecto || prospectoActual?.id;
  const soloBaja = !!reg?.ok && PIDE_BAJA.test(reg.sol.resumen) && !idEnEmbudo;
  try {
    if (!soloBaja) crm = await desdeWhatsApp({
      waId,
      nombrePerfil: actual?.nombre || conv.nombre,
      origen: actual?.origen || conv.origen,
      perfil: perfilIA,
      sol: solVentas,
      idConocido: idEnEmbudo,
      lista: deLista,
    });
  } catch (err) {
    console.error("No se pudo actualizar el CRM", err);
  }

  await actualizar(waId, (c) => {
    c = c || nueva(waId);
    if (crm) c.prospecto = crm.prospecto.id;
    c.mensajes.push({
      id: ids[0],
      rol: "ia",
      texto: salida,
      ts: new Date().toISOString(),
      ...(reg ? { reg: reg.ok ? { ok: true, folio: reg.folio } : { ok: false, motivo: reg.motivo } } : {}),
      ...(ids.length ? {} : { tipo: "no-enviado" }),
    });
    c.enviadosIA.push(...ids.filter(Boolean));
    if (reg?.ok) c.folios.push(reg.folio);
    c.area = "ventas";
    c.uso = uso;
    return c;
  });

  if (reg?.ok) {
    if (solVentas && crm?.prospecto.vendedor) reg.sol.vendedor = crm.prospecto.vendedor;
    await avisar(reg.sol, sitio);
    // Si pidió que ya no le escriban, no vuelve a recibir campañas (la IA ya se lo confirmó).
    if (PIDE_BAJA.test(reg.sol.resumen)) await darDeBaja(waId, "Pidió baja en la conversación", false);
  } else if ((crm?.nuevo || crm?.asignado) && crm.prospecto.vendedor) {
    // Prospecto nuevo sin solicitud todavía: aviso solo al vendedor que le tocó (con solicitud, el aviso del área ya dice a quién le toca).
    await enviarPushVendedor(crm.prospecto.vendedor, contenidoAsignacion(crm.prospecto, sitio), sitio);
  }
  return ids.length ? "respondido" : "no-enviado";
}

/** La IA anota así en el resumen de la solicitud que la persona pidió no recibir más mensajes. */
const PIDE_BAJA = /pidi[oó] baja/i;

/** Si el texto trae un marcador SOLICITUD válido, guarda la solicitud. */
async function registrar(texto: string, conv: Conversacion): Promise<Registro | null> {
  const raw = marcadores(texto, "SOLICITUD")[0];
  if (!raw) return /<<SOLICITUD/.test(texto) ? { ok: false, motivo: "el marcador no es JSON válido" } : null;
  const v = validarSolicitud(raw);
  if (!v.ok) return { ok: false, motivo: v.motivo };
  const sol: Solicitud = {
    ...v.datos,
    folio: nuevoFolio(),
    creado: new Date().toISOString(),
    estado: "pendiente",
    resultado: "",
    telefono: telefono10(conv.waId),
    waId: conv.waId,
    origen: conv.origen || { tipo: "organico" },
  };
  try {
    await guardarSolicitud(sol);
    return { ok: true, folio: sol.folio, sol };
  } catch (err) {
    console.error("No se pudo guardar la solicitud", err);
    return { ok: false, motivo: "no se pudo guardar" };
  }
}

/** Push (y correo, si está encendido) al área que corresponde; guarda el resultado en la solicitud. */
export async function avisar(sol: Solicitud, sitio: string, { correo = correoPorProspecto() } = {}): Promise<void> {
  const [aviso, push] = await Promise.all([
    correo ? enviarAviso(sol, `${sitio}/panel`) : Promise.resolve(undefined),
    enviarPush(sol.area, contenidoPush(sol, sitio), sitio),
  ]);
  if (aviso) sol.aviso = aviso;
  sol.push = push;
  await almacen()
    .setJSON(llaveSolicitud(sol), sol)
    .catch((err) => console.error("No se pudo guardar el resultado del aviso", err));
}

/** Cuando Claude no responde: mensaje de respaldo (máximo uno cada 6 h) y aviso al equipo. */
async function respaldo(conv: Conversacion, sitio: string): Promise<void> {
  const hace6h = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
  if (conv.avisoFalla && conv.avisoFalla > hace6h) return;
  const r = await enviarTexto(conv.waId, RESPALDO);
  const sol: Solicitud = {
    tipo: "humano",
    area: "ventas",
    nombre: conv.nombre || "Cliente de WhatsApp",
    empresa: "",
    interes: "",
    unidad: "",
    fecha: "",
    hora: "",
    resumen: "La IA no pudo responder (falla de la API de Claude). Revisa la conversación y contéstale desde el panel.",
    folio: nuevoFolio(),
    creado: new Date().toISOString(),
    estado: "pendiente",
    resultado: "",
    telefono: telefono10(conv.waId),
    waId: conv.waId,
    origen: conv.origen || { tipo: "organico" },
  };
  await guardarSolicitud(sol).catch((err) => console.error("No se pudo guardar la solicitud de respaldo", err));
  await actualizar(conv.waId, (c) => {
    c = c || nueva(conv.waId);
    c.avisoFalla = new Date().toISOString();
    if (r.ok) {
      c.mensajes.push({ id: r.id, rol: "ia", texto: RESPALDO, ts: new Date().toISOString(), reg: { ok: true, folio: sol.folio } });
      c.enviadosIA.push(r.id);
    }
    c.folios.push(sol.folio);
    return c;
  }).catch((err) => console.error("No se pudo guardar el respaldo", err));
  await avisar(sol, sitio, { correo: true }); // una falla de la IA sí se avisa también por correo
}
