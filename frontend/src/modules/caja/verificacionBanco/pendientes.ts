import { apiFetch } from "../../../shared/api/client";
import type { MetodoPagoValor } from "../../../shared/components/SelectorMetodoPago";
import type { EstadoVerificacion, PagoMismoMonto, PendienteVista, TipoPendiente } from "./tipos";

const BASE = "/caja/cobros-pendientes";

const refrescar = () => window.dispatchEvent(new Event("verificacion-banco:revisar"));

async function conRefresco<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } finally {
    refrescar();
  }
}

/** Parte del cobro que va por banco: mixto → su monto banco; banco → todo; efectivo → 0. */
export function montoBancoDe(pago: MetodoPagoValor, total: number): number {
  if (pago.metodoPago === "mixto") return pago.montoBanco;
  return pago.metodoPago === "banco" ? total : 0;
}

export const crearPendiente = (input: {
  tipo: TipoPendiente;
  referenciaId?: string;
  payload: unknown;
  montoBanco: number;
  clave: string;
}) => conRefresco(apiFetch<PendienteVista>(BASE, { method: "POST", body: input }));

export const misPendientes = () => apiFetch<PendienteVista[]>(`${BASE}/mios`);

export const elegirPagoPendiente = (id: number, pagoId: number) =>
  conRefresco(apiFetch<PendienteVista>(`${BASE}/${id}/elegir-pago`, { method: "POST", body: { pagoId } }));

export const aprobarPendiente = (id: number, motivo: string) =>
  conRefresco(apiFetch<PendienteVista>(`${BASE}/${id}/aprobar`, { method: "POST", body: { motivo } }));

export const reintentarPendiente = (id: number) =>
  conRefresco(apiFetch<PendienteVista>(`${BASE}/${id}/reintentar`, { method: "POST", body: {} }));

export const cancelarPendiente = (id: number, motivo?: string) =>
  conRefresco(apiFetch<PendienteVista>(`${BASE}/${id}/cancelar`, { method: "POST", body: motivo ? { motivo } : {} }));

export const pagosMismoMonto = (movimientoId: number) =>
  apiFetch<PagoMismoMonto[]>(`${BASE}/pagos-mismo-monto?movimientoId=${movimientoId}`);

export const cambiarPagoDeCobro = (movimientoId: number, pagoId: number) =>
  conRefresco(apiFetch<EstadoVerificacion>(`${BASE}/cambiar-pago`, { method: "POST", body: { movimientoId, pagoId } }));

/** Clave de idempotencia de un formulario de cobro (se genera una vez y se reusa en los reintentos). */
export function nuevaClavePendiente(): string {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
