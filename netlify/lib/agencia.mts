// Datos de Cryonox que usan las instrucciones de la IA, la validación de solicitudes y los avisos.
// Cuando cambie un dato (horario, teléfono, zonas de entrega), se cambia aquí y se vuelve a publicar.

export const AGENCIA = {
  nombre: "Cryonox",
  marca: "urea automotriz Polar Blue DEF",
  direccion: "Blvd. Forjadores #1006, Col. Ampliación Momoxpan, San Pedro Cholula, Puebla, C.P. 72760",
  telefono: "221 422 7863",
  correo: "ventas@cryonox.mx",
  sitio: "cryonox.mx",
  // Zonas donde se entrega a domicilio (sujeto a ubicación y cantidad). Fuera de ellas, el asesor confirma.
  zonasEntrega: ["Puebla capital", "San Andrés Cholula", "San Pedro Cholula", "Cuautlancingo", "Coronango", "Amozoc"],
  // Horario de atención y de recolección en el local. Mientras horarioConfirmado sea false, la IA no lo dice.
  horarioConfirmado: true,
  horario: {
    // 1 = lunes … 6 = sábado. Cada día: [abre, cierra] en hora de Puebla.
    1: ["08:00", "19:00"],
    2: ["08:00", "19:00"],
    3: ["08:00", "19:00"],
    4: ["08:00", "19:00"],
    5: ["08:00", "19:00"],
  } as Record<number, [string, string]>,
};

// Cryonox tiene una sola área: ventas (cotizaciones, pedidos, tótem en consignación y campañas).
export type Area = "ventas";

export const AREAS: Record<Area, { nombre: string; env: string }> = {
  ventas: { nombre: "Ventas", env: "AVISOS_VENTAS" },
};

export const TIPOS = {
  cotizacion: { texto: "Cotización", area: "ventas" },
  pedido: { texto: "Pedido", area: "ventas" },
  totem: { texto: "Tótem en consignación", area: "ventas" },
  humano: { texto: "Hablar con un asesor", area: "" },
} as const;

export type Tipo = keyof typeof TIPOS;

/** Texto del horario para las instrucciones, p. ej. "lunes a viernes de 09:00 a 18:00 h". */
export function textoHorario(): string {
  const nombres = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  const grupos: { dias: number[]; rango: string }[] = [];
  for (let d = 1; d <= 7; d++) {
    const dia = d % 7;
    const h = AGENCIA.horario[dia];
    if (!h) continue;
    const rango = `de ${h[0]} a ${h[1]} h`;
    const ultimo = grupos[grupos.length - 1];
    const prev = ultimo?.dias[ultimo.dias.length - 1];
    if (ultimo && ultimo.rango === rango && prev !== undefined && (prev + 1) % 7 === dia) ultimo.dias.push(dia);
    else grupos.push({ dias: [dia], rango });
  }
  return grupos
    .map((g) =>
      g.dias.length > 2
        ? `${nombres[g.dias[0]]} a ${nombres[g.dias[g.dias.length - 1]]} ${g.rango}`
        : `${g.dias.map((d) => nombres[d]).join(" y ")} ${g.rango}`,
    )
    .join("; ");
}
