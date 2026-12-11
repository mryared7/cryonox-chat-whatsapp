// API del panel privado (/panel): solicitudes, conversaciones de WhatsApp, pausar la IA por chat,
// interruptor general de la IA, resultado de cada prospecto, marcas de seguimiento por conversación, avisos push
// y el CRM de ventas (embudo, vendedores y turno).
// Protegido con la clave general PANEL_PASSWORD o la clave de cada vendedor (CLAVES_VENDEDORES); usa claves largas.

import type { Config, Context } from "@netlify/functions";
import { correoPorProspecto, enviarAviso } from "../../lib/aviso.mts";
import {
  crearCampana,
  dispararCampana,
  eliminarCampana,
  enviadosHoy,
  esClave,
  ID_CAMP_RE,
  idiomaPlantilla,
  imagenPlantilla,
  leerCampana,
  limiteDiario,
  listarCampanas,
  mandarPlantilla,
  nombrePlantilla,
  PLANTILLAS,
  ponerEstado,
  programarCampana,
  quitarBaja,
  registrarWamid,
  resumenCampana,
} from "../../lib/campanas.mts";
import { MODELO_DEFAULT } from "../../lib/claude.mts";
import {
  archivarCorreo,
  buzonCorreo,
  contestarCorreo,
  correoConfigurado,
  dispararRevisionCorreo,
  leerEstadoCorreo,
  listarCorreos,
  marcarCorreo,
  marcarImportante,
  programarSeguimiento,
  quitarAutomatico,
} from "../../lib/correo.mts";
import { actualizar, leer, nueva, pendientes, resumen, WAID_RE } from "../../lib/conversacion.mts";
import { accionCRM, alMarcar, alResultado, calificar, ID_RE, leerProspecto, quitarListaDeCampana, vistaCRM } from "../../lib/crm.mts";
import { conversacionesSinResponder, esperandoDesde } from "../../lib/pantalla.mts";
import {
  clavesVapid,
  contenidoAsignacion,
  enviarPush,
  enviarPushVendedor,
  llaveDispositivo,
  validarAreas,
  validarSuscripcion,
  type Dispositivo,
} from "../../lib/push.mts";
import { ahoraMX, almacen, dispararRespuesta, iaActiva, secretoInterno, sumarDias, telefono10, type Resultado, type Solicitud } from "../../lib/util.mts";
import { clavesVendedores, identificar } from "../../lib/vendedores.mts";
import { configurado, enviarTexto, formatoWhatsApp, proveedor } from "../../lib/whatsapp.mts";

const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const LLAVE_SOL_RE = /^sol\/\d{4}-\d{2}-\d{2}\/C-\d{4}-\d{4}$/;
const RESULTADOS: Resultado[] = ["", "cotizacion", "venta", "sin_interes"];

/** Marca de seguimiento que pone el equipo en una conversación (blob marca/<waId>). */
type Marca = { importante: boolean; estado: "" | "interes" | "sin_interes" | "vendido"; nota: string; actualizado: string };
const ESTADOS_MARCA: Marca["estado"][] = ["", "interes", "sin_interes", "vendido"];
const llaveMarca = (waId: string) => `marca/${waId}`;

/** WhatsApp solo deja escribir texto libre hasta 24 h después del último mensaje del cliente. */
const VENTANA_MS = 24 * 3600 * 1000;
function ventanaHasta(c: { ultimoClienteTs?: string; mensajes: { rol: string; ts: string }[] }): string {
  const ultimo = c.ultimoClienteTs || [...c.mensajes].reverse().find((m) => m.rol === "cliente")?.ts || "";
  const t = Date.parse(ultimo);
  return Number.isFinite(t) && t + VENTANA_MS > Date.now() ? new Date(t + VENTANA_MS).toISOString() : "";
}
/** Horas que la IA se calla en un chat cuando escribe un asesor desde el panel. */
const horasPausa = () => Math.min(Math.max(Number(Netlify.env.get("IA_PAUSA_HORAS") || 12), 0), 720);

export default async (req: Request, context: Context) => {
  const pass = Netlify.env.get("PANEL_PASSWORD");
  if (!pass) return json({ error: "Falta configurar PANEL_PASSWORD en Netlify" }, 503);
  const quien = identificar(req.headers.get("authorization"), pass);
  if (!quien) return json({ error: "Contraseña incorrecta" }, 401);

  const store = almacen();
  const url = new URL(req.url);
  const sitio = context.site?.url || url.origin;

  try {
    if (req.method === "POST") {
      const body = ((await req.json().catch(() => null)) || {}) as Record<string, any>;
      const accion = body.accion;

      // ----- Correos del buzón de ventas -----
      if (accion === "correo-estado") {
        const uid = Number(body.uid);
        const estado = body.estado === "atendido" ? "atendido" : body.estado === "pendiente" ? "pendiente" : null;
        if (!estado) return json({ error: "Estado inválido" }, 400);
        const correo = await marcarCorreo(uid, estado, quien.nombre);
        if (!correo) return json({ error: "No existe el correo" }, 404);
        return json({ ok: true, correo });
      }
      if (accion === "correo-no-auto") {
        const correo = await quitarAutomatico(Number(body.uid));
        if (!correo) return json({ error: "No existe el correo" }, 404);
        return json({ ok: true, correo });
      }
      if (accion === "correo-importante") {
        const correo = await marcarImportante(Number(body.uid), body.importante === true);
        if (!correo) return json({ error: "No existe el correo" }, 404);
        return json({ ok: true, correo });
      }
      if (accion === "correo-archivar") {
        const correo = await archivarCorreo(Number(body.uid), body.archivar === true, quien.nombre);
        if (!correo) return json({ error: "No existe el correo" }, 404);
        return json({ ok: true, correo });
      }
      if (accion === "correo-seguimiento") {
        const fecha = body.fecha === null || body.fecha === undefined ? null : String(body.fecha);
        const r = await programarSeguimiento(Number(body.uid), fecha, String(body.nota || ""), quien.nombre);
        if (!r.correo) return json({ error: r.error }, r.status || 400);
        return json({ ok: true, correo: r.correo });
      }
      if (accion === "correo-contestar") {
        const r = await contestarCorreo(Number(body.uid), body, quien);
        if (!r.correo) return json({ error: r.error }, r.status || 400);
        return json({ ok: true, correo: r.correo, ...(r.aviso ? { aviso: r.aviso } : {}) });
      }
      if (accion === "correo-revisar") {
        if (!correoConfigurado()) return json({ error: "Falta configurar CORREO_API_TOKEN en Netlify" }, 400);
        const ok = await dispararRevisionCorreo(url.origin, await secretoInterno());
        return ok ? json({ ok: true }) : json({ error: "No se pudo arrancar la revisión" }, 502);
      }

      // ----- Avisos push -----
      if (accion === "push-alta") {
        const sus = validarSuscripcion(body.suscripcion);
        if (!sus) return json({ error: "Suscripción inválida" }, 400);
        const llave = llaveDispositivo(sus.endpoint);
        const previo = (await store.get(llave, { type: "json" }).catch(() => null)) as Dispositivo | null;
        const ahora = new Date().toISOString();
        const disp: Dispositivo = {
          suscripcion: sus,
          areas: validarAreas(body.areas),
          nombre: typeof body.nombre === "string" ? body.nombre.slice(0, 60) : "",
          // Con la clave de un vendedor, este celular recibe además los prospectos que le asignan.
          ...(quien.vendedor ? { vendedor: quien.id } : previo?.vendedor ? { vendedor: previo.vendedor } : {}),
          creado: previo?.creado || ahora,
          actualizado: ahora,
        };
        await store.setJSON(llave, disp);
        return json({ ok: true, areas: disp.areas });
      }
      if (accion === "push-baja" || accion === "push-prueba") {
        if (typeof body.endpoint !== "string" || !body.endpoint) return json({ error: "Falta el dispositivo" }, 400);
        const llave = llaveDispositivo(body.endpoint);
        if (accion === "push-baja") {
          await store.delete(llave);
          return json({ ok: true });
        }
        const r = await enviarPush(
          null,
          { title: "Avisos activados · Cryonox", body: "Así te llegará cada prospecto nuevo del WhatsApp.", url: `${sitio}/panel`, tag: "prueba" },
          sitio,
          llave,
        );
        if (!r.dispositivos) return json({ error: "Este celular no está registrado; vuelve a activar los avisos" }, 404);
        if (!r.enviados) return json({ error: "El servicio de avisos rechazó el envío; desactiva y vuelve a activar" }, 502);
        return json({ ok: true });
      }

      // ----- CRM: prospectos, embudo y turno de los vendedores -----
      if (["turno", "prospecto-alta", "prospecto-editar", "crm-importar"].includes(accion)) {
        const r = await accionCRM(body, quien);
        if (r.avisarA) await enviarPushVendedor(r.avisarA.vendedor, contenidoAsignacion(r.avisarA.prospecto, sitio, quien.nombre), sitio);
        return json(r.data, r.status);
      }

      // ----- Escribirle al cliente desde el panel (el número de Cryonox no tiene la app) -----
      if (accion === "enviar-mensaje") {
        const waId = String(body.waId || "");
        if (!WAID_RE.test(waId)) return json({ error: "Número inválido" }, 400);
        const texto = typeof body.texto === "string" ? body.texto.replace(/\r\n/g, "\n").trim().slice(0, 3800) : "";
        if (!texto) return json({ error: "Escribe el mensaje" }, 400);
        const previa = await leer(waId);
        if (!previa) return json({ error: "No existe la conversación" }, 404);
        if (!ventanaHasta(previa)) {
          return json({ error: "Pasaron más de 24 horas desde el último mensaje del cliente: WhatsApp solo deja mandarle una plantilla.", ventanaCerrada: true }, 409);
        }
        const enviados: { id: string; texto: string }[] = [];
        for (const parte of formatoWhatsApp(texto)) {
          const r = await enviarTexto(waId, parte);
          if (!r.ok) {
            if (!enviados.length) return json({ error: `WhatsApp no aceptó el mensaje: ${r.error}` }, 502);
            break;
          }
          enviados.push({ id: r.id, texto: parte });
        }
        const ahora = new Date().toISOString();
        const horas = horasPausa();
        const conv = await actualizar(waId, (c) => {
          c = c || nueva(waId);
          for (const e of enviados) c.mensajes.push({ id: e.id, rol: "asesor", texto: e.texto, ts: ahora, quien: quien.nombre, estado: "enviado" });
          c.atendidoHasta = ahora;
          if (horas > 0) {
            const hasta = new Date(Date.now() + horas * 3600 * 1000).toISOString();
            if (!(c.pausa?.motivo === "panel" && c.pausa.hasta > hasta)) c.pausa = { hasta, motivo: "asesor" };
          }
          return c;
        });
        for (const e of enviados) await registrarWamid(e.id, { waId });
        return json({ ok: true, pausa: conv?.pausa || null });
      }

      // ----- Mandar la plantilla de presentación a un número (ventana cerrada, prueba o prospecto nuevo) -----
      if (accion === "enviar-plantilla" || accion === "campana-prueba") {
        const tel = telefono10(String(body.telefono || body.waId || ""));
        if (tel.length < 10) return json({ error: "Escribe un teléfono de 10 dígitos" }, 400);
        if (!esClave(body.plantilla)) return json({ error: "Elige la plantilla" }, 400);
        const valor = typeof body.valor === "string" ? body.valor : "";
        const r = await mandarPlantilla(tel, body.plantilla, valor, sitio, { nombre: valor, quien: quien.nombre });
        if (!r.ok) return json({ error: `WhatsApp no aceptó la plantilla: ${r.error}` }, 502);
        return json({ ok: true, waId: r.waId });
      }

      if (accion === "baja-quitar") {
        const waId = String(body.waId || "");
        if (!WAID_RE.test(waId)) return json({ error: "Número inválido" }, 400);
        await quitarBaja(waId);
        return json({ ok: true });
      }

      // ----- Campañas -----
      // Limpieza: saca del embudo a los que solo entraron por la lista de una campaña y nadie ha tocado. Sin `aplicar` solo cuenta.
      if (accion === "campana-limpiar-embudo") {
        if (quien.vendedor) return json({ error: "Solo dirección puede sacar las listas del embudo (entra con la clave general)" }, 403);
        return json({ ok: true, ...(await quitarListaDeCampana(body.aplicar === true)), aplicado: body.aplicar === true });
      }
      if (accion === "campana-crear") {
        const r = await crearCampana(body, quien);
        if (!r.ok) return json({ error: r.error }, 400);
        return json({ ok: true, campana: resumenCampana(r.campana), descartadas: r.descartadas, prospectosNuevos: r.prospectosNuevos });
      }
      if (accion === "campana-programar") {
        const id = String(body.id || "");
        if (!ID_CAMP_RE.test(id)) return json({ error: "Campaña inválida" }, 400);
        const r = await programarCampana(id, body.cuando === null || body.cuando === "" ? null : String(body.cuando || ""), quien.nombre);
        if (!r.ok) return json({ error: r.error }, r.status);
        return json({ ok: true, campana: resumenCampana(r.campana) });
      }
      if (["campana-enviar", "campana-pausar", "campana-eliminar"].includes(accion)) {
        const id = String(body.id || "");
        if (!ID_CAMP_RE.test(id)) return json({ error: "Campaña inválida" }, 400);
        if (accion === "campana-eliminar") {
          if (!(await eliminarCampana(id))) return json({ error: "No se puede borrar mientras se está mandando" }, 409);
          return json({ ok: true });
        }
        if (accion === "campana-pausar") {
          const c = await ponerEstado(id, "pausada", `La pausó ${quien.nombre}.`);
          if (!c) return json({ error: "No existe la campaña" }, 404);
          return json({ ok: true, campana: resumenCampana(c) });
        }
        const wa = configurado();
        if (!wa.ok) return json({ error: `Falta configurar en Netlify: ${wa.falta.join(", ")}` }, 503);
        const c = await ponerEstado(id, "enviando");
        if (!c) return json({ error: "No existe la campaña" }, 404);
        if (c.estado === "enviando") {
          const ok = await dispararCampana(url.origin, await secretoInterno(), id);
          if (!ok) {
            await ponerEstado(id, "pausada", "No se pudo arrancar el envío; vuelve a intentar.");
            return json({ error: "No se pudo arrancar el envío; vuelve a intentar" }, 502);
          }
        }
        return json({ ok: true, campana: resumenCampana(c) });
      }

      // ----- Interruptor general de la IA -----
      if (accion === "ia") {
        await store.setJSON("config/ia", { activa: body.activa !== false, cambiado: new Date().toISOString() });
        return json({ ok: true, iaActiva: await iaActiva() });
      }

      // ----- Pausar o reanudar la IA en un chat -----
      if (accion === "pausar" || accion === "reanudar") {
        const waId = String(body.waId || "");
        if (!WAID_RE.test(waId)) return json({ error: "Número inválido" }, 400);
        const conv = await actualizar(waId, (c) => {
          if (!c) return null;
          if (accion === "reanudar") delete c.pausa;
          else c.pausa = { hasta: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(), motivo: "panel" };
          return c;
        });
        if (!conv) return json({ error: "No existe la conversación" }, 404);
        // Al reanudar, si el cliente quedó esperando respuesta (dentro de la ventana de 24 h de WhatsApp), la IA le contesta.
        let contestara = false;
        const espera = pendientes(conv).filter((m) => m.tipo !== "reaction");
        const reciente = !!conv.ultimoClienteTs && Date.now() - Date.parse(conv.ultimoClienteTs) < 23 * 3600 * 1000;
        if (accion === "reanudar" && espera.length && reciente && conv.ultimoCliente && (await iaActiva())) {
          contestara = await dispararRespuesta(url.origin, await secretoInterno(), { waId, id: conv.ultimoCliente });
        }
        return json({ ok: true, pausa: conv.pausa || null, contestara });
      }

      // ----- Marcar atendido: lo que el cliente escribió hasta ahora ya no cuenta como "sin responder" -----
      if (accion === "atendido") {
        const waId = String(body.waId || "");
        if (!WAID_RE.test(waId)) return json({ error: "Número inválido" }, 400);
        const conv = await actualizar(waId, (c) => {
          if (!c) return null;
          c.atendidoHasta = new Date().toISOString();
          return c;
        });
        if (!conv) return json({ error: "No existe la conversación" }, 404);
        return json({ ok: true, atendidoHasta: conv.atendidoHasta, esperaDesde: esperandoDesde(conv) });
      }

      // ----- Área de una conversación (el equipo la fija a mano; vacía = la vuelve a detectar la IA) -----
      if (accion === "area") {
        const waId = String(body.waId || "");
        if (!WAID_RE.test(waId)) return json({ error: "Número inválido" }, 400);
        if (!["", "ventas"].includes(body.area)) return json({ error: "Área inválida" }, 400);
        const conv = await actualizar(waId, (c) => {
          if (!c) return null;
          if (body.area) {
            c.area = body.area;
            c.areaManual = true;
          } else {
            delete c.area;
            delete c.areaManual;
          }
          return c;
        });
        if (!conv) return json({ error: "No existe la conversación" }, 404);
        return json({ ok: true, area: conv.area || "", areaManual: !!conv.areaManual });
      }

      // ----- Marcar una conversación: importante, estado del cliente y nota -----
      if (accion === "marcar") {
        const waId = String(body.waId || "");
        if (!WAID_RE.test(waId)) return json({ error: "Número inválido" }, 400);
        if (body.estado !== undefined && !ESTADOS_MARCA.includes(body.estado)) return json({ error: "Estado inválido" }, 400);
        if (!(await leer(waId))) return json({ error: "No existe la conversación" }, 404);
        const previa = ((await store.get(llaveMarca(waId), { type: "json" })) as Marca | null) || { importante: false, estado: "", nota: "", actualizado: "" };
        const marca: Marca = {
          importante: typeof body.importante === "boolean" ? body.importante : previa.importante,
          estado: body.estado !== undefined ? body.estado : previa.estado,
          nota: typeof body.nota === "string" ? body.nota.replace(/\s+/g, " ").trim().slice(0, 500) : previa.nota,
          actualizado: new Date().toISOString(),
        };
        if (!marca.importante && !marca.estado && !marca.nota) {
          await store.delete(llaveMarca(waId));
          return json({ ok: true, marca: null });
        }
        await store.setJSON(llaveMarca(waId), marca);
        if (marca.estado !== previa.estado) await alMarcar(waId, marca.estado, quien).catch((err) => console.error("No se pudo reflejar en el CRM", err));
        return json({ ok: true, marca });
      }

      // ----- Solicitudes -----
      if (!body.llave || !LLAVE_SOL_RE.test(body.llave)) return json({ error: "Petición inválida" }, 400);
      const sol = (await store.get(body.llave, { type: "json" })) as Solicitud | null;
      if (!sol) return json({ error: "No existe la solicitud" }, 404);

      if (accion === "reenviar-aviso") {
        sol.aviso = await enviarAviso(sol, `${sitio}/panel`);
      } else if (accion === "estado") {
        sol.estado = body.estado === "atendida" ? "atendida" : "pendiente";
        if (sol.estado === "atendida") sol.atendida = new Date().toISOString();
        else delete sol.atendida;
      } else if (accion === "resultado") {
        if (!RESULTADOS.includes(body.resultado)) return json({ error: "Resultado inválido" }, 400);
        sol.resultado = body.resultado;
        if (sol.resultado && sol.estado !== "atendida") {
          sol.estado = "atendida";
          sol.atendida = new Date().toISOString();
        }
      } else {
        return json({ error: "Petición inválida" }, 400);
      }
      await store.setJSON(body.llave, sol);
      if (accion === "resultado") await alResultado(sol, sol.resultado, quien).catch((err) => console.error("No se pudo reflejar en el CRM", err));
      return json({ ok: true, solicitud: { ...sol, llave: body.llave } });
    }

    const vista = url.searchParams.get("vista");

    if (vista === "estado") {
      const wa = configurado();
      const correo = !!(Netlify.env.get("GMAIL_USER") && Netlify.env.get("GMAIL_APP_PASSWORD"));
      return json({
        iaActiva: await iaActiva(),
        whatsapp: { proveedor: proveedor(), ...wa },
        claude: { ok: !!Netlify.env.get("ANTHROPIC_API_KEY"), modelo: Netlify.env.get("CLAUDE_MODEL") || MODELO_DEFAULT },
        correo,
        correoPorProspecto: correoPorProspecto(),
        webhook: `${sitio}/api/whatsapp`,
        yo: quien,
        clavesVendedores: clavesVendedores().size,
      });
    }

    if (vista === "correos") {
      return json({
        configurado: correoConfigurado(),
        buzon: buzonCorreo(),
        estado: await leerEstadoCorreo(),
        correos: await listarCorreos(100),
      });
    }

    if (vista === "push") {
      const { publicKey } = await clavesVapid();
      const { blobs } = await store.list({ prefix: "push/" });
      return json({ publicKey, dispositivos: blobs.length });
    }

    if (vista === "solicitudes") {
      const dias = Math.min(Math.max(Number(url.searchParams.get("dias")) || 30, 1), 120);
      const desde = sumarDias(ahoraMX().fecha, -dias);
      const { blobs } = await store.list({ prefix: "sol/" });
      const llaves = blobs.map((b) => b.key).filter((k) => k.slice(4, 14) >= desde);
      const items = await leerVarios(store, llaves);
      const solicitudes = items
        .map(([llave, s]) => ({ ...(s as Solicitud), llave }))
        .sort((a, b) => (a.creado < b.creado ? 1 : -1));
      return json({ solicitudes });
    }

    if (vista === "conversaciones") {
      const fecha = url.searchParams.get("fecha") || ahoraMX().fecha;
      if (!FECHA_RE.test(fecha)) return json({ error: "Fecha inválida" }, 400);
      const { blobs } = await store.list({ prefix: `idx/${fecha}/` });
      const items = await leerVarios(
        store,
        blobs.map((b) => b.key),
      );
      const conversaciones = items.map(([, c]) => c as Record<string, any>).sort((a, b) => (a.actualizado < b.actualizado ? 1 : -1));
      const marcas = await marcasDe(store, conversaciones.map((c) => String(c.waId)));
      for (const c of conversaciones) c.marca = marcas.get(String(c.waId)) || null;
      await completarAreas(store, conversaciones);
      return json({ fecha, conversaciones });
    }

    // Clientes esperando respuesta (hoy y ayer): la misma regla que las pantallas del escritorio.
    if (vista === "sinresponder") {
      const conversaciones: Record<string, any>[] = await conversacionesSinResponder();
      const marcas = await marcasDe(store, conversaciones.map((c) => String(c.waId)));
      for (const c of conversaciones) c.marca = marcas.get(String(c.waId)) || null;
      await completarAreas(store, conversaciones);
      return json({ conversaciones });
    }

    // Todas las conversaciones marcadas (de cualquier día), con su resumen más reciente.
    if (vista === "marcadas") {
      const { blobs } = await store.list({ prefix: "marca/" });
      const items = await leerVarios(store, blobs.map((b) => b.key));
      const conversaciones: Record<string, unknown>[] = [];
      for (let i = 0; i < items.length; i += 10) {
        const lote = items.slice(i, i + 10);
        const convs = await Promise.all(lote.map(([k]) => leer(k.slice(6)).catch(() => null)));
        lote.forEach(([, marca], j) => {
          const c = convs[j];
          if (c) conversaciones.push({ ...resumen(c), marca });
        });
      }
      await completarAreas(store, conversaciones);
      return json({ conversaciones });
    }

    if (vista === "crm") return json(await vistaCRM(quien));

    if (vista === "campanas") {
      return json({
        campanas: await listarCampanas(),
        limiteDia: limiteDiario(),
        enviadosHoy: await enviadosHoy(),
        plantillas: (Object.keys(PLANTILLAS) as (keyof typeof PLANTILLAS)[]).map((k) => ({
          clave: k,
          titulo: PLANTILLAS[k].titulo,
          nombre: nombrePlantilla(k),
          variable: PLANTILLAS[k].variable,
          ejemplo: PLANTILLAS[k].texto(k === "contacto" ? "Juan" : "Transportes del Valle"),
        })),
        idioma: idiomaPlantilla(),
        imagen: imagenPlantilla(sitio),
      });
    }

    if (vista === "campana") {
      const id = url.searchParams.get("id") || "";
      if (!ID_CAMP_RE.test(id)) return json({ error: "Campaña inválida" }, 400);
      const c = await leerCampana(id);
      if (!c) return json({ error: "No existe la campaña" }, 404);
      return json({ campana: { ...resumenCampana(c), destinatarios: c.destinatarios } });
    }

    if (vista === "prospecto") {
      const id = url.searchParams.get("id") || "";
      if (!ID_RE.test(id)) return json({ error: "Prospecto inválido" }, 400);
      const prospecto = await leerProspecto(id);
      if (!prospecto) return json({ error: "No existe el prospecto" }, 404);
      return json({ prospecto, calificacionAuto: calificar(prospecto.perfil) });
    }

    if (vista === "conversacion") {
      const waId = url.searchParams.get("waId") || "";
      if (!WAID_RE.test(waId)) return json({ error: "Número inválido" }, 400);
      const c = await leer(waId);
      if (!c) return json({ error: "No existe la conversación" }, 404);
      const { enviadosIA, uso, atendiendo, ...resto } = c;
      const marca = await store.get(llaveMarca(waId), { type: "json" }).catch(() => null);
      const conversacion: Record<string, unknown> = { ...resto, marca: marca || null, esperaDesde: esperandoDesde(c), ventanaHasta: ventanaHasta(c) };
      await completarAreas(store, [conversacion]);
      return json({ conversacion });
    }

    return json({ error: "Vista desconocida" }, 400);
  } catch (err) {
    console.error("Error del panel", err);
    return json({ error: "Error al leer o guardar los datos" }, 500);
  }
};

export const config: Config = {
  path: "/api/panel",
  method: ["GET", "POST"],
  rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ["ip", "domain"] },
};

/**
 * Conversaciones anteriores al marcador AREA: si no tienen área pero sí folios, se toma el área de
 * su solicitud más reciente (solo para mostrar; no se guarda).
 */
async function completarAreas(store: ReturnType<typeof almacen>, lista: Record<string, any>[]): Promise<void> {
  const faltan = lista.filter((c) => !c.area && Array.isArray(c.folios) && c.folios.length);
  if (!faltan.length) return;
  const { blobs } = await store.list({ prefix: "sol/" });
  const porFolio = new Map(blobs.map((b) => [b.key.split("/")[2], b.key]));
  const llaves = [...new Set(faltan.map((c) => porFolio.get(String(c.folios.at(-1)))).filter(Boolean) as string[])];
  const sols = new Map((await leerVarios(store, llaves)).map(([k, s]) => [k.split("/")[2], s as Solicitud]));
  for (const c of faltan) {
    const area = sols.get(String(c.folios.at(-1)))?.area;
    if (area) c.area = area;
  }
}

/** Marcas de las conversaciones indicadas (solo lee las que existen). */
async function marcasDe(store: ReturnType<typeof almacen>, waIds: string[]): Promise<Map<string, unknown>> {
  const { blobs } = await store.list({ prefix: "marca/" });
  const existentes = new Set(blobs.map((b) => b.key));
  const llaves = waIds.map(llaveMarca).filter((k) => existentes.has(k));
  return new Map((await leerVarios(store, llaves)).map(([k, v]) => [k.slice(6), v]));
}

async function leerVarios(store: ReturnType<typeof almacen>, llaves: string[]): Promise<[string, unknown][]> {
  const out: [string, unknown][] = [];
  for (let i = 0; i < llaves.length; i += 10) {
    const lote = llaves.slice(i, i + 10);
    const datos = await Promise.all(lote.map((k) => store.get(k, { type: "json" }).catch(() => null)));
    lote.forEach((k, j) => {
      if (datos[j]) out.push([k, datos[j]]);
    });
  }
  return out;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
