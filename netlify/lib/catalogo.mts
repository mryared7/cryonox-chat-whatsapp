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
- *Precio por volumen:* cada presentación tiene tres escalones según lo que el cliente consume al mes; mientras más consume, menos paga por litro. Escalones: garrafa 1 a 9, 10 a 49 y 50 o más garrafas al mes; tambor 1 a 2, 3 a 9 y 10 o más tambores al mes; tote 1, 2 a 4 y 5 o más totes al mes; granel 1,000 a 2,999 L, 3,000 a 9,999 L y 10,000 L o más al mes.
- *Tótem en consignación:* para consumo continuo, Cryonox instala un tótem (punto de despacho) en el patio o taller del cliente. Las condiciones (consumo mínimo, contrato) las confirma el asesor.
- *Entrega:* se puede recoger en el local de San Pedro Cholula, de lunes a viernes de 8:00 a 19:00, o se entrega en Puebla capital y municipios cercanos (San Andrés Cholula, San Pedro Cholula, Cuautlancingo, Coronango y Amozoc), sujeto a ubicación y cantidad. Fuera de esas zonas, el asesor confirma.
- *Factura:* sí se factura; el asesor pide los datos fiscales al confirmar el pedido.
- *Cuánto se consume (referencia general):* un motor diésel con SCR gasta de urea alrededor del 3 al 5 % de lo que gasta de diésel (por ejemplo, unos 3 a 5 litros de urea por cada 100 litros de diésel). Varía con el motor y el uso; el manual del vehículo es la referencia.
- *Cuidados (referencia general):* guardarla bajo techo, sin sol directo y en su envase cerrado; con calor prolongado pierde calidad más rápido, y se congela alrededor de -11 °C (al descongelarse se puede usar). No se debe mezclar con agua de la llave, diésel ni otros líquidos, ni rellenar envases sucios: la contaminación daña el sistema SCR.`;

/**
 * Lista de precios por presentación y escalón (precio por unidad de esa presentación o por litro en granel).
 * Mientras todos los precios estén vacíos, la IA no da precios: explica los escalones y pasa la cotización al asesor.
 */
export const PRECIOS: {
  vigencia: string; // p. ej. "diciembre de 2026"
  notas: string; // p. ej. "Precios con IVA incluido. Entrega a domicilio sin costo desde 10 garrafas."
  presentaciones: { nombre: string; unidad: string; escalones: { rango: string; precio: string }[] }[];
} = {
  vigencia: "",
  notas: "",
  presentaciones: [
    {
      nombre: "Garrafa 20 L",
      unidad: "por garrafa",
      escalones: [
        { rango: "1 a 9 garrafas al mes", precio: "" },
        { rango: "10 a 49 garrafas al mes", precio: "" },
        { rango: "50 o más garrafas al mes", precio: "" },
      ],
    },
    {
      nombre: "Tambor 200 L",
      unidad: "por tambor",
      escalones: [
        { rango: "1 a 2 tambores al mes", precio: "" },
        { rango: "3 a 9 tambores al mes", precio: "" },
        { rango: "10 o más tambores al mes", precio: "" },
      ],
    },
    {
      nombre: "Tote 1,000 L",
      unidad: "por tote",
      escalones: [
        { rango: "1 tote al mes", precio: "" },
        { rango: "2 a 4 totes al mes", precio: "" },
        { rango: "5 o más totes al mes", precio: "" },
      ],
    },
    {
      nombre: "Granel (desde 1,000 L)",
      unidad: "por litro",
      escalones: [
        { rango: "1,000 a 2,999 L al mes", precio: "" },
        { rango: "3,000 a 9,999 L al mes", precio: "" },
        { rango: "10,000 L o más al mes", precio: "" },
      ],
    },
  ],
};

/** ¿Hay al menos un precio capturado? */
export const hayPrecios = () => PRECIOS.presentaciones.some((p) => p.escalones.some((e) => e.precio.trim()));
