import { apiFetch, apiFetchBlob } from "../../shared/api/client";

/**
 * Cliente de `GET /reportes/ventas-financieras` y su export a Excel —
 * pantalla propia del rol "Consulta financiera" (ver
 * backend/src/modules/reportes/reportes.routes.ts), separada a propósito del
 * resto del módulo Reportes: esas 7 rutas solo aceptan
 * `general.dashboard.analytics.ver`, que este rol no tiene.
 *
 * Tipos espejo manuales de `backend/src/modules/reportes/reportes.types.ts`
 * (mismo criterio que `../reportes/api.ts`, nunca un `import` cruzado de los
 * tipos del backend).
 */

export type Negocio = "con_sentido" | "migao" | "combinado";

export interface VentasFinancierasFiltros {
  desde: string;
  hasta: string;
  negocio: Negocio;
  metodo?: "efectivo" | "banco";
}

/** Fila de Con Sentido — igual forma que `VentasFila` de `../reportes/api.ts`. */
export interface VentasFilaDetalle {
  tipo: "detalle";
  /** A qué endpoint de factura pegarle (ver BotonFactura.tsx) — mismo `id`
   *  (venta_id) en ambos casos. */
  origen: "con_sentido" | "caja_manual";
  id: string;
  fecha: string;
  producto: string;
  cantidad: number;
  precio_unitario: number;
  subtotal: number;
  metodo_pago: "efectivo" | "banco" | "mixto" | null;
  area: string | null;
  consecutivo: string | null;
}

export interface VentasFilaSinDetalle {
  tipo: "sin_detalle";
  id: string;
  fecha: string;
  producto: string | null;
  cantidad: null;
  precio_unitario: null;
  subtotal: number;
  metodo_pago: "efectivo" | "banco";
  area: string | null;
  consecutivo: null;
  /** Reserva de Talleres dueña de este ingreso (abono o saldo), o `null`
   *  para cualquier otro ingreso sin detalle — ver reportes.types.ts. */
  reservaTallerId: string | null;
}

export type VentasFila = VentasFilaDetalle | VentasFilaSinDetalle;

export interface VentasPorDia {
  fecha: string;
  total: number;
}

export interface VentasTotalesReporte {
  total_general: number;
  total_efectivo: number;
  total_bancos: number;
}

export interface VentasReporte {
  filas: VentasFila[];
  porDia: VentasPorDia[];
  totales: VentasTotalesReporte;
}

/** Fila de Migao — una por orden cerrada, sin desglose de ítems (ver
 *  backend reportes.repository.ts::getVentasMigaoDetalle). */
export interface VentasMigaoFila {
  id: string;
  fecha: string;
  mesa_numero: number | null;
  cliente_nombre: string | null;
  mesero_nombre: string | null;
  metodo_pago: string | null;
  total: number;
  consecutivo: string | null;
}

export interface VentasMigaoReporte {
  filas: VentasMigaoFila[];
  porDia: VentasPorDia[];
  totales: VentasTotalesReporte;
}

/** Fila combinada — igual forma que `VentasCombinadaFila` de
 *  `reportes.types.ts`: la fila de Con Sentido o de Migao tal cual, con un
 *  `negocio` de más para saber cuál es y cómo renderizarla/pedir su factura. */
export type VentasCombinadaFila = ({ negocio: "con_sentido" } & VentasFila) | ({ negocio: "migao" } & VentasMigaoFila);

export interface VentasCombinadaReporte {
  filas: VentasCombinadaFila[];
  porDia: VentasPorDia[];
  totales: VentasTotalesReporte;
}

function buildQuery(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, value);
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export const reportesFinancierosApi = {
  obtenerConSentido: (filtros: Omit<VentasFinancierasFiltros, "negocio">) =>
    apiFetch<VentasReporte>(`/reportes/ventas-financieras${buildQuery({ ...filtros, negocio: "con_sentido" })}`),

  obtenerMigao: (filtros: Omit<VentasFinancierasFiltros, "negocio">) =>
    apiFetch<VentasMigaoReporte>(`/reportes/ventas-financieras${buildQuery({ ...filtros, negocio: "migao" })}`),

  obtenerCombinado: (filtros: Omit<VentasFinancierasFiltros, "negocio">) =>
    apiFetch<VentasCombinadaReporte>(`/reportes/ventas-financieras${buildQuery({ ...filtros, negocio: "combinado" })}`),

  exportar: (filtros: VentasFinancierasFiltros) =>
    apiFetchBlob(`/reportes/ventas-financieras/exportar${buildQuery({ ...filtros })}`),
};
