# WhatsApp con IA · Cryonox

Sistema del WhatsApp de Cryonox (urea automotriz DEF, Puebla), hecho a partir del de Hyundai Camiones Puebla. Corre en Netlify y se conecta a WhatsApp a través de Kapso.

- **IA que contesta las 24 horas** (API de Claude, Opus 5.5 por defecto): resuelve dudas de la urea, califica al prospecto (giro, unidades diésel, litros al mes, presentación, municipio) y registra con folio las **cotizaciones**, los **pedidos**, el interés en un **tótem en consignación** y a quien quiere **hablar con un asesor**.
- **Campañas:** se pega la lista de prospectos (de Excel), el sistema manda la plantilla de presentación con imagen, en lotes y con límite diario, y sigue cada envío: enviado, entregado, leído, contestó, baja o falló. Quien toca «Quiero precios» lo atiende la IA; quien toca «No me interesa» queda dado de baja y ya no recibe campañas.
- **Contestar desde el panel:** el número de Cryonox está conectado a Kapso solo por la API (sin la app de WhatsApp Business), así que el equipo escribe desde el panel. Si pasaron más de 24 horas desde el último mensaje del cliente, WhatsApp solo deja mandarle la plantilla, y el panel lo indica.
- **Embudo (CRM):** cada conversación es un prospecto, se asigna por turno (Yared → Ricardo) cuando contesta y avanza por etapas: Identificado → Contactado → Calificado → Cotización → Pedido → Cliente / Perdido.
- **Las listas de campaña no llenan el embudo:** crear una campaña o mandar la plantilla no da de alta a nadie. Entra quien contesta (texto o «Quiero precios»), como «Lista de campaña» y con la persona, empresa y municipio que traía la lista; quien toca «No me interesa» o pide baja no entra. En Campañas, «Sacar listas del embudo» (solo con la clave general) quita a los que entraron por una lista antes de este cambio y siguen intactos.
- **Avisos push** al celular de cada vendedor (y correo solo si la IA falla).
- **Campañas programadas:** en cada campaña, «Programar» deja el envío para una fecha y hora; una función revisa cada 5 minutos y la arranca sola.
- **Correos:** revisa el buzón ventas@cryonox.mx cada 2 minutos; cuando un prospecto contesta (o escribe), manda un push con un resumen de una línea hecho por la IA y lo muestra en la pestaña Correos. No contesta correos ni los marca como leídos; los automáticos (fuera de la oficina, rebotes) y los internos no avisan.

## Qué hay en esta carpeta

| Archivo | Para qué sirve |
|---|---|
| `netlify/lib/prompt.mts` | **Las instrucciones de la IA.** Cómo habla, qué pregunta y cuándo pasa con un asesor. |
| `netlify/lib/catalogo.mts` | **Lo que sabe de la urea, condiciones de venta y la lista de precios por escalón (sin IVA).** La IA da estos precios, calcula consumo y totales (los más comunes ya van calculados). Un precio en 0 no lo da: lo confirma el asesor. |
| `netlify/lib/agencia.mts` | Dirección, teléfono, horario, zonas de entrega y tipos de solicitud. |
| `netlify/lib/campanas.mts` | **Las campañas:** texto de las dos plantillas, envío por lotes, límite diario, avisos de entrega, respuestas y bajas. |
| `netlify/lib/vendedores.mts` | Los vendedores (Yared y Ricardo) y la entrada al panel con la clave de cada uno. |
| `netlify/lib/crm.mts` | El embudo: prospectos, etapas, turno, calificación A/B/C y bitácora. |
| `netlify/functions/whatsapp/` | Webhook de WhatsApp (mensajes, botones y avisos de entrega). |
| `netlify/functions/responder-background/` | La IA contesta (en segundo plano). |
| `netlify/functions/campana-background/` | Manda una campaña (en segundo plano; se vuelve a arrancar sola si la lista es larga). |
| `netlify/functions/panel/` | La parte del servidor del panel (protegida con contraseña). |
| `public/panel.html` | El panel del equipo. Se instala en el celular como app. |
| `public/img/whatsapp-urea.jpg` | Imagen del encabezado de la plantilla (2400 × 1256). |
| `public/privacidad.html` | Aviso de privacidad del WhatsApp. Que lo revise quien lleve lo legal (falta la razón social). |
| `tests/` | Pruebas con WhatsApp y Claude simulados (no gastan API) y un servidor local del panel con datos de ejemplo. |

## Puesta en marcha

### 1. Plantillas en Kapso (Meta las aprueba)
Crea las dos plantillas en Kapso con estos datos. El texto debe ser **igual** al de `netlify/lib/campanas.mts` (así la IA sabe exactamente qué se le dijo al prospecto).

| | Contacto | Empresa |
|---|---|---|
| Nombre | `cryonox_presentacion_urea_contacto` | `cryonox_presentacion_urea_empresa` |
| Variable `{{1}}` | Nombre de la persona (ejemplo: Juan) | Nombre de la empresa (ejemplo: Transportes del Valle) |

Las dos: categoría **Marketing**, idioma **Español (México)**, encabezado **Imagen** (sube `public/img/whatsapp-urea.jpg` como ejemplo), pie `Cryonox · cryonox.mx` y dos botones de respuesta rápida: **Quiero precios** y **No me interesa** (escritos así: el sistema reconoce «No me interesa» para dar de baja).

Si Meta las aprueba con otro nombre o idioma, pon `PLANTILLA_CONTACTO`, `PLANTILLA_EMPRESA` o `PLANTILLA_IDIOMA` en Netlify.

### 2. Clave de la API de Claude
En la Claude Console crea una clave para Cryonox y ponle un límite de gasto mensual.

### 3. Netlify
Crea un proyecto desde este repositorio (Add new project → Import an existing project → GitHub → `cryonox-chat-whatsapp`). Netlify detecta la carpeta `public`, las funciones y el almacenamiento (Netlify Blobs).

### 4. Variables de entorno
En Netlify → Project configuration → Environment variables, con alcance *Functions*:

| Variable | Valor |
|---|---|
| `ANTHROPIC_API_KEY` | Clave del paso 2 (secreta). |
| `PANEL_PASSWORD` | Contraseña general del panel (entra como "Equipo"). Que sea larga. |
| `CLAVES_VENDEDORES` | Una clave por vendedor: `yared:clave1,ricardo:clave2` (secreta, claves largas y sin comas). |
| `WA_PROVEEDOR` | `kapso` |
| `WA_TOKEN` | La API key de Kapso (secreta). |
| `WA_PHONE_NUMBER_ID` | El Phone number ID del número de Cryonox en Kapso. |
| `WA_WEBHOOK_SECRET` | Una clave larga que tú inventas; la misma va en los webhooks de Kapso (secreta). |
| `AVISOS_VENTAS` | Correos que reciben los avisos, separados por coma (solo se usan si la IA falla, o con `AVISOS_CORREO=si`). |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Cuenta Gmail que manda esos correos y su contraseña de aplicación (secreta). Opcional. |
| `AVISOS_COPIA` | Copia de todo (p. ej. `mryared7@gmail.com`). Opcional. |
| `CAMPANA_LIMITE_DIA` | Opcional. Plantillas por día como máximo (por defecto 200). Meta limita a los números nuevos a unas 250 conversaciones nuevas al día; sube el límite cuando Meta suba el tuyo. |
| `CAMPANA_PAUSA_MS` | Opcional. Milisegundos entre un envío y otro (por defecto 1500). |
| `PLANTILLA_IMAGEN` | Opcional. Dirección de la imagen del encabezado (por defecto `https://TU-PROYECTO.netlify.app/img/whatsapp-urea.jpg`). |
| `CLAUDE_MODEL` | Opcional. Por defecto `claude-opus-5-5`; más barato: `claude-sonnet-5-5`. |
| `CLAUDE_MAX_TOKENS` | Opcional. Tope de salida por respuesta, contando lo que el modelo piensa (por defecto 4000). Si una respuesta se corta, se vuelve a pedir con el doble. |
| `IA_PAUSA_HORAS` | Opcional. Horas que la IA se calla en un chat cuando un asesor escribe desde el panel (por defecto 12). |
| `IA_RESPUESTA_SEG` | Opcional. Segundos mínimos antes de que conteste la IA (por defecto 15). |
| `IA_ACTIVA` | Opcional. `false` apaga la IA sin entrar al panel. |
| `CORREO_API_TOKEN` | Para los avisos de correo: token de la API de correo de Hostinger (hPanel → Correos → cryonox.mx → Agentic Mail → API access), con acceso al buzón de ventas (secreto). Sin él, la pestaña Correos dice qué falta. |
| `CORREO_BUZON` | Opcional. Buzón que se vigila (por defecto `ventas@cryonox.mx`). |

Después: Deploys → Trigger deploy. Al entrar al panel, un recuadro amarillo dice qué variable falta.

### 5. Webhooks en Kapso
La dirección es `https://TU-PROYECTO.netlify.app/api/whatsapp` (también aparece en el panel). En el número, agrega dos webhooks con esa misma dirección y la misma clave secreta (`WA_WEBHOOK_SECRET`):
1. **Eventos de Kapso** con `whatsapp.message.received`, `whatsapp.message.delivered`, `whatsapp.message.read` y `whatsapp.message.failed`. Kapso además transcribe las notas de voz y la IA contesta a la transcripción.
2. **Tipo `meta`** (reenvío crudo de Meta). Trae los avisos de entrega y el anuncio de donde llegó la persona. Lo que llega por los dos webhooks se guarda una sola vez.

### 6. Probar
1. En el panel → **Campañas → Probar la plantilla**, mándatela a tu celular. Toca «Quiero precios»: la IA debe contestar en unos segundos.
2. Escribe una pregunta y pide una cotización; revisa que llegue el aviso push y que aparezca en **Solicitudes**.
3. Contesta desde el panel (Conversaciones → abre el chat → escribe) y revisa que la IA se calle en ese chat.
4. Toca «No me interesa» en otra prueba y revisa que quede como baja.

## Campañas

1. **Nueva campaña:** copia de Excel las columnas Nombre, Empresa, Teléfono y Municipio (con encabezados) y pégalas. El panel muestra cuántos contactos son válidos y cómo empieza el mensaje de cada uno. Plantilla automática: con el nombre de la persona si lo hay; si no, con el de la empresa.
2. Al crearla, cada contacto queda en el **Embudo** (Identificado, sin vendedor).
3. **Enviar:** sale uno cada 1.5 segundos en segundo plano, hasta el límite diario; lo que falte queda en pausa y se reanuda al día siguiente con «Reanudar envío». Si WhatsApp rechaza la plantilla (no aprobada, nombre distinto, cuenta sin pago), la campaña se pausa sola y dice por qué.
4. **No se repite:** a quien ya recibió la presentación en otra campaña no se le vuelve a mandar (salvo que marques la casilla), y a quien se dio de baja nunca.
5. **Seguimiento:** cada contacto pasa por enviado → entregado → leído → contestó. Al contestar, se asigna por turno a un vendedor y le llega el aviso.

Cada plantilla de marketing tiene costo en WhatsApp; la cuenta necesita un método de pago en Meta.

## Correos

- La función programada `correo-revisar` corre cada 2 minutos y arranca `/api/correo` (segundo plano), que lee la Bandeja de entrada por la API de correo de Hostinger. La primera vez solo toma el último correo como punto de partida: no avisa de los que ya estaban.
- Por cada correo nuevo de fuera: quita el historial citado, la IA lo resume en una línea y lo clasifica (pide precio, quiere comprar, le interesa, duda, no le interesa), se guarda y llega el push. Si el correo no estaba leído, se queda como no leído.
- En el panel, pestaña **Correos**: pendientes, importantes, seguimiento, todos, automáticos y archivados. «Marcar atendido» lo quita de pendientes. «Revisar ahora» no espera los 2 minutos.
- «Contestar» abre un formulario en la tarjeta (asunto, copia, texto con la firma y seguimiento opcional) y manda la respuesta desde ventas@cryonox.mx con la API de Hostinger (`POST /mailboxes/{id}/send` con `inReplyTo`, así queda en la misma conversación y con copia en Enviados). El remitente se ve como «Nombre del vendedor · Cryonox» (o «Cryonox» con la clave de equipo). Al enviarla, el correo queda atendido y se guarda lo que se contestó. «Abrir en mi app de correo» sigue disponible. El token necesita permiso para enviar (SMTP).
- La estrella marca un correo como importante (sale primero). «Archivar» lo quita de las listas del panel, pero no lo borra del buzón; se recupera en Archivados.
- «Seguimiento» programa un recordatorio (mañana, en 3 días, en 1 o 2 semanas, o fecha y hora) con una nota. Mientras espera, el correo sale de pendientes; a la hora indicada vuelve a pendientes (aunque esté archivado) y llega un push «Seguimiento: …». Lo revisa la misma función de cada 2 minutos.
- Los acuses de recibo de empresas («recibimos su correo, se turnó al área…») sí avisan. Si la IA marca como automático uno que no lo es, «No es automático» lo pasa a pendientes.

## Cambiar lo que sabe la IA

- **Precios:** cambia `precio` (sin IVA) y `desde` en cada escalón de `PRECIOS` en `netlify/lib/catalogo.mts`, y `vigencia`. Los precios con IVA, por litro y los totales se calculan solos. Vigentes: escalera del 21 de noviembre de 2026.
- **Producto, entrega y cuidados:** `CATALOGO` en el mismo archivo.
- **Horario y zonas de entrega:** `netlify/lib/agencia.mts`.
- **Forma de hablar y reglas:** `netlify/lib/prompt.mts`.
- **Texto de las plantillas:** `netlify/lib/campanas.mts` (si cambias el texto en Meta, cámbialo también aquí).
- **Vendedores:** `VENDEDORES` en `netlify/lib/vendedores.mts` y su clave en `CLAVES_VENDEDORES`.

Cada cambio que se sube a GitHub se publica solo.

## Pruebas locales (no gastan API)

```bash
npm install
npx tsc -p .                                              # revisa tipos
node --experimental-strip-types tests/test-flujo.mts      # flujo completo, campañas y panel
node --experimental-strip-types tests/test-pantalla.mts   # /api/stick (pantallas de escritorio)
node --experimental-strip-types tests/test-gasto.mts      # gasto de la IA
node --experimental-strip-types tests/test-correo.mts     # avisos de correo (API de Hostinger simulada)
node --experimental-strip-types tests/dev-server.mts 8788 # panel con datos de ejemplo (contraseña: demo)
```

Realizado por DVS Consultoría y Tecnología.
