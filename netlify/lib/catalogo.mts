// Lo que la IA sabe de la urea que distribuye Cryonox y la lista de precios por volumen.
// Cryonox no menciona la marca del fabricante: el producto se presenta como la urea de Cryonox.
// Edita este archivo cuando cambien los precios o las presentaciones, y vuelve a publicar.
// Todo lo que no esté aquí, la IA no lo afirma: lo pasa al asesor.

/** Información general del producto y del servicio (sin precios). */
export const CATALOGO = `- *Producto:* urea automotriz (DEF, Diesel Exhaust Fluid) que distribuye Cryonox: solución de urea de alta pureza al 32.5 % en agua desmineralizada, para motores diésel con sistema SCR (reducción catalítica selectiva), que reduce las emisiones de óxidos de nitrógeno (NOx). Es el mismo tipo de producto que en Europa se vende como AdBlue® (marca registrada de la VDA alemana); la de Cryonox es equivalente, no es la marca AdBlue.
- *Calidad:* cuenta con licencia API, cumple la norma ISO 22241 y DIN 70070. Hecha en México. Si piden el número de licencia, la ficha técnica, el certificado de análisis o quién la fabrica, un asesor se los comparte: no menciones marcas de fabricante.
- *Para quién:* flotillas y transportistas, talleres mecánicos, agencias de vehículos, maquinaria agrícola o de construcción con SCR, y particulares con camioneta o camión diésel.
- *Presentaciones:*
  - *Garrafa de 20 L:* para talleres, pickups y unidades sueltas. Se carga a mano y se guarda en poco espacio.
  - *Tambor de 200 L:* para talleres de diésel y flotillas chicas. Se despacha con bomba de tambor.
  - *Tote de 1,000 L:* para patios y flotillas medianas. Contenedor retornable con válvula para despachar directo.
  - *Granel desde 1,000 L:* para flotillas grandes con tanque de almacenamiento propio. Es el precio por litro más bajo.
- *Precio por volumen:* cada presentación tiene tres escalones según lo que el cliente consume al mes; mientras más consume, menos paga por litro. Con el mismo volumen, la presentación más grande siempre sale más barata por litro.
- *Tote retornable:* al recargar, el cliente entrega su tote vacío en buenas condiciones y se lleva uno lleno. Si compra seguido, se le puede dejar un tote en consignación; las condiciones las confirma el asesor.
- *Tótem en consignación:* para consumo continuo, Cryonox instala un tótem (punto de despacho) en el patio o taller del cliente. Las condiciones (consumo mínimo, contrato) las confirma el asesor.
- *Entrega:* la urea se entrega en las instalaciones de Cryonox en San Pedro Cholula (Blvd. Forjadores, en las mismas instalaciones de Mr. Car Forjadores y Hyundai Camiones Puebla), de lunes a viernes de 8:00 a 19:00. También se le puede llevar al cliente, previa confirmación de ubicación y cantidad: el asesor revisa si es viable y su costo. Zona habitual: Puebla capital, San Andrés Cholula, San Pedro Cholula, Cuautlancingo, Coronango y Amozoc.
- *Formas de pago:* tarjeta, transferencia o efectivo. Los datos para pagar los da el asesor al confirmar el pedido. Crédito: solo si el asesor lo autoriza.
- *Factura:* sí se factura. Se necesita la constancia de situación fiscal (foto o PDF) o estos datos: RFC, razón social exacta, código postal fiscal, régimen fiscal, uso del CFDI y correo para recibirla.
- *Cuánto se consume (referencia general):* un motor diésel con SCR gasta de urea alrededor del 2 al 3 % de lo que gasta de diésel en carretera y del 3 al 5 % en ciudad, reparto o maquinaria. Varía con el motor y el uso; el manual del vehículo es la referencia.
- *Cuidados (referencia general):* guardarla bajo techo, sin sol directo y en su envase cerrado; con calor prolongado pierde calidad más rápido, y se congela alrededor de -11 °C (al descongelarse se puede usar). No se debe mezclar con agua de la llave, diésel ni otros líquidos, ni rellenar envases sucios: la contaminación daña el sistema SCR.`;

/** IVA que se suma a los precios de lista. */
export const IVA = 0.16;

type Escalon = { rango: string; desde: number; precio: number }; // desde: cantidad mínima del escalón; precio sin IVA por unidad (o por litro en granel)
type Presentacion = { nombre: string; unidad: string; litros: number; escalones: Escalon[] };

/**
 * Lista de precios sin IVA por presentación y escalón de consumo mensual (escalera del 21 de noviembre de 2026).
 * La IA da estos precios y calcula totales. Si un precio queda en 0, la IA no lo da: lo confirma el asesor.
 */
export const PRECIOS: { vigencia: string; notas: string; presentaciones: Presentacion[] } = {
  vigencia: "noviembre de 2026",
  notas: "Precios en pesos mexicanos, sin IVA (se suma 16 %). No incluyen la entrega a domicilio.",
  presentaciones: [
    {
      nombre: "Garrafa 20 L",
      unidad: "garrafa",
      litros: 20,
      escalones: [
        { rango: "1 a 9 garrafas al mes", desde: 1, precio: 706 },
        { rango: "10 a 49 garrafas al mes", desde: 10, precio: 618 },
        { rango: "50 o más garrafas al mes", desde: 50, precio: 547 },
      ],
    },
    {
      nombre: "Tambor 200 L",
      unidad: "tambor",
      litros: 200,
      escalones: [
        { rango: "1 a 2 tambores al mes", desde: 1, precio: 4416 },
        { rango: "3 a 9 tambores al mes", desde: 3, precio: 4071 },
        { rango: "10 o más tambores al mes", desde: 10, precio: 3726 },
      ],
    },
    {
      nombre: "Tote 1,000 L",
      unidad: "tote",
      litros: 1000,
      escalones: [
        { rango: "1 tote al mes", desde: 1, precio: 17491 },
        { rango: "2 a 4 totes al mes", desde: 2, precio: 15990 },
        { rango: "5 o más totes al mes", desde: 5, precio: 15080 },
      ],
    },
    {
      nombre: "Granel (desde 1,000 L)",
      unidad: "litro",
      litros: 1,
      escalones: [
        { rango: "1,000 a 2,999 L al mes", desde: 1000, precio: 14.95 },
        { rango: "3,000 a 9,999 L al mes", desde: 3000, precio: 14.09 },
        { rango: "10,000 L o más al mes", desde: 10000, precio: 13.51 },
      ],
    },
  ],
};

/** ¿Hay al menos un precio capturado? */
export const hayPrecios = () => PRECIOS.presentaciones.some((p) => p.escalones.some((e) => e.precio > 0));

const centavos = (n: number) => Math.round(n * 100) / 100;

/** $4,071 · $818.96 · $14.95 */
export function pesos(n: number): string {
  const v = centavos(n);
  return "$" + v.toLocaleString("es-MX", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
}

export const conIva = (n: number) => centavos(n * (1 + IVA));

/** Precio y totales de una cantidad, con el escalón que le corresponde (null si no hay precio o no llega al mínimo). */
export function cotizar(p: Presentacion, cantidad: number): { precio: number; subtotal: number; total: number } | null {
  const e = [...p.escalones].reverse().find((x) => cantidad >= x.desde);
  if (!e || !(e.precio > 0)) return null;
  const subtotal = centavos(e.precio * cantidad);
  return { precio: e.precio, subtotal, total: conIva(subtotal) };
}

/** Totales ya calculados para las cantidades más comunes, para que la IA no haga cuentas. */
export function tablaTotales(): string {
  const cantidades: Record<string, number[]> = {
    garrafa: [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100],
    tambor: [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20],
    tote: [1, 2, 3, 4, 5, 6, 8, 10],
    litro: [1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000, 10000, 15000, 20000],
  };
  return PRECIOS.presentaciones
    .map((p) => {
      const fila = (cantidades[p.unidad] || [])
        .map((n) => {
          const c = cotizar(p, n);
          return c ? `${n.toLocaleString("es-MX")} = ${pesos(c.subtotal)} + IVA (${pesos(c.total)})` : "";
        })
        .filter(Boolean)
        .join(" · ");
      return fila ? `- ${p.nombre}: ${fila}` : "";
    })
    .filter(Boolean)
    .join("\n");
}
