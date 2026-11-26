// Vendedores de Cryonox y acceso al panel.
//
// Cada vendedor entra al panel con su propia clave y recibe por turno los prospectos que llegan
// por WhatsApp. Para agregar o quitar a alguien: edita VENDEDORES y su clave en CLAVES_VENDEDORES.
//
// Variables de entorno:
//   PANEL_PASSWORD      clave general del panel (entra como "Equipo": ve todo, no tiene prospectos propios)
//   CLAVES_VENDEDORES   una clave por vendedor: "yared:clave1,ricardo:clave2" (sin comas en las claves)

import { createHash, timingSafeEqual } from "node:crypto";

export const VENDEDORES = [
  { id: "yared", nombre: "Yared Del Castillo", corto: "Yared" },
  { id: "ricardo", nombre: "Ricardo Del Castillo", corto: "Ricardo" },
] as const;

export type VendedorId = (typeof VENDEDORES)[number]["id"];

/** Quién está usando el panel. "equipo" = la clave general (PANEL_PASSWORD). */
export type Quien = { id: string; nombre: string; vendedor: boolean };

export const EQUIPO: Quien = { id: "equipo", nombre: "Equipo", vendedor: false };

export function esVendedor(id: unknown): id is VendedorId {
  return VENDEDORES.some((v) => v.id === id);
}

export function nombreVendedor(id: string | undefined, corto = false): string {
  const v = VENDEDORES.find((x) => x.id === id);
  return v ? (corto ? v.corto : v.nombre) : "";
}

/** Claves de CLAVES_VENDEDORES ("id:clave,id:clave"); ignora vendedores que no están en la lista. */
export function clavesVendedores(): Map<string, VendedorId> {
  const out = new Map<string, VendedorId>();
  for (const par of (Netlify.env.get("CLAVES_VENDEDORES") || "").split(",")) {
    const i = par.indexOf(":");
    if (i < 1) continue;
    const id = par.slice(0, i).trim().toLowerCase();
    const clave = par.slice(i + 1).trim();
    if (esVendedor(id) && clave) out.set(clave, id);
  }
  return out;
}

const igual = (a: string, b: string) => {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
};

/** Identifica a quien manda la petición por su clave (encabezado Authorization: Bearer …). */
export function identificar(header: string | null, panelPassword: string): Quien | null {
  const dado = (header || "").replace(/^Bearer\s+/i, "");
  if (!dado) return null;
  let quien: Quien | null = null;
  // Se comparan todas las claves (sin salir antes) para que el tiempo de respuesta no delate cuál coincidió.
  if (igual(dado, panelPassword)) quien = EQUIPO;
  for (const [clave, id] of clavesVendedores()) {
    if (igual(dado, clave) && !quien) quien = { id, nombre: nombreVendedor(id), vendedor: true };
  }
  return quien;
}
