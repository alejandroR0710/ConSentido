import { ApiError, apiFetch } from "../../../shared/api/client";
import type { MetodoPagoValor } from "../../../shared/components/SelectorMetodoPago";
import type { EstadoPendiente, EstadoVerificacion, PagoMismoMonto, PendienteVista, TipoPendiente } from "./tipos";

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
  extra?: { cotizacionId?: string };
}) => conRefresco(apiFetch<PendienteVista>(BASE, { method: "POST", body: input }));

/** `activa`: la verificación está encendida (si no, los cobros se registran normal). */
/** `revisar`: con un cobro propio esperando, el servidor pide a Gmail revisar antes de responder. */
export const misPendientes = (revisar = false) =>
  apiFetch<{ activa: boolean; pendientes: PendienteVista[] }>(`${BASE}/mios${revisar ? "?revisar=1" : ""}`);

export const elegirPagoPendiente = (id: number, pagoId: number) =>
  conRefresco(apiFetch<PendienteVista>(`${BASE}/${id}/elegir-pago`, { method: "POST", body: { pagoId } }));

export const aprobarPendiente = (id: number, motivo: string) =>
  conRefresco(apiFetch<PendienteVista>(`${BASE}/${id}/aprobar`, { method: "POST", body: { motivo } }));

export const reintentarPendiente = (id: number) =>
  conRefresco(apiFetch<PendienteVista>(`${BASE}/${id}/reintentar`, { method: "POST", body: {} }));

export const cancelarPendiente = (id: number, motivo?: string) =>
  conRefresco(apiFetch<PendienteVista>(`${BASE}/${id}/cancelar`, { method: "POST", body: motivo ? { motivo } : {} }));

/** Pagos libres del mismo valor que el pendiente (su ventana y las últimas 24 h), para elegir a mano. */
export const pagosDelPendiente = (id: number) =>
  apiFetch<{ id: number; pagador: string; fechaPago: string }[]>(`${BASE}/${id}/pagos-24h`);

export const pagosMismoMonto = (movimientoId: number) =>
  apiFetch<PagoMismoMonto[]>(`${BASE}/pagos-mismo-monto?movimientoId=${movimientoId}`);

export const cambiarPagoDeCobro = (movimientoId: number, pagoId: number) =>
  conRefresco(apiFetch<EstadoVerificacion>(`${BASE}/cambiar-pago`, { method: "POST", body: { movimientoId, pagoId } }));

/** Clave de idempotencia de un formulario de cobro (se genera una vez y se reusa en los reintentos). */
export function nuevaClavePendiente(): string {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Claves de idempotencia por cobro: una por `llave` (formulario, o cuenta/parte + acción en Migao) que se
 * reusa en los reintentos del MISMO cobro y se renueva si el cobro cambió (monto/pago) o si el intento
 * anterior ya no sirve (cancelado).
 */
export function crearClavero() {
  const m = new Map<string, { clave: string; huella: string }>();
  return {
    obtener(llave: string, huella: string): string {
      const e = m.get(llave);
      if (e && e.huella === huella) return e.clave;
      const clave = nuevaClavePendiente();
      m.set(llave, { clave, huella });
      return clave;
    },
    soltar(llave: string) {
      m.delete(llave);
    },
  };
}
export type Clavero = ReturnType<typeof crearClavero>;

export const AVISO_YA_REGISTRADO = "Este cobro ya quedó registrado o en revisión; mira la barra";

/** El pendiente devuelto ya no está esperando: se registró o quedó en revisión (no se vuelve a mandar). */
export const yaRegistradoORevision = (estado: EstadoPendiente) => estado === "registrado" || estado === "revisar";

/**
 * `crearPendiente` con la clave del clavero; `huella` identifica el contenido del cobro (por defecto, todo el cuerpo).
 * Si la misma clave ya quedó registrada o en revisión se devuelve tal cual (el llamador muestra
 * AVISO_YA_REGISTRADO) y la clave se conserva: un reintento devuelve el mismo cobro, nunca uno nuevo.
 * Solo un `cancelado` suelta la clave sin haber quedado hecho.
 */
export async function crearPendienteConClavero(
  clavero: Clavero,
  llave: string,
  input: Omit<Parameters<typeof crearPendiente>[0], "clave">,
  huella?: string,
): Promise<PendienteVista> {
  const clave = clavero.obtener(llave, huella ?? JSON.stringify([input.tipo, input.referenciaId, input.payload, input.montoBanco]));
  try {
    const r = await crearPendiente({ ...input, clave });
    if (r.estado === "cancelado") {
      clavero.soltar(llave);
      throw new ApiError("CONFLICT", "Ese cobro fue cancelado; vuelve a intentarlo");
    }
    if (!yaRegistradoORevision(r.estado)) clavero.soltar(llave);
    return r;
  } catch (err) {
    if (err instanceof ApiError && /cancelado/i.test(err.message)) clavero.soltar(llave);
    throw err;
  }
}
