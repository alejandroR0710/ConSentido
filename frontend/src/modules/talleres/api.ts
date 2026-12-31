import { apiFetch } from "../../shared/api/client";
import type { FacturaOrden } from "../migao/api";

// "mixto" no es un método real en la base (ver backend shared/utils/pago-mixto.ts):
// es una comodidad de UI que el backend descompone en 1-2 movimientos ya con
// método puro al guardar el ingreso en Caja. `referenciaBanco` es opcional
// (ya no se pide) — mismo shape para el abono inicial (crearReserva) y el cobro del saldo
// final (cobrarSaldo), ver talleres.schema.ts::pagoSchema.
export type PagoInput =
  | { metodoPago: "efectivo" | "banco"; monto: number; referenciaBanco?: string }
  | { metodoPago: "mixto"; montoEfectivo: number; montoBanco: number; referenciaBanco?: string };

// Ver talleres.schema.ts::crearReservaSchema. `participantes` son solo
// nombres (string[]) al crear — el backend les asigna su propio id numérico
// (ver ReservaTallerDetalle.participantes) recién al leer el detalle.
export interface CrearReservaInput {
  fecha: string; // "YYYY-MM-DD"
  horaInicio: string; // "HH:MM"
  horaFin: string; // "HH:MM"
  cantidadPersonas: number;
  responsable: string;
  descripcion?: string;
  montoTotal: number;
  participantes: string[];
  abono: PagoInput;
}

export interface ReservaTaller {
  id: string;
  fecha: string;
  horaInicio: string;
  horaFin: string;
  responsable: string;
  cantidadPersonas: number;
  montoTotal: number;
  estado: "reservado" | "pagado" | "cerrado" | "cancelado";
}

// POST /talleres/reservas NO devuelve el shape camelCase de arriba: su
// service (talleres.service.ts::crearReserva) retorna la fila cruda de
// `RETURNING *` tal cual (talleres.repository.ts::ReservaTaller, raw
// snake_case), sin pasar por el mapResumen que sí usan listarReservas/
// obtenerReserva — mismo patrón de otros repos de este proyecto (migao,
// con_sentido) que devuelven la fila sin mapear. `monto_total` llega como
// string (NUMERIC del driver), igual que `precio` en Producto (migao/api.ts).
export interface ReservaTallerCreada {
  id: string;
  mesa_id: number;
  fecha: string;
  hora_inicio: string;
  hora_fin: string;
  cantidad_personas: number;
  responsable: string;
  descripcion: string | null;
  monto_total: string;
  estado: "reservado" | "pagado" | "cerrado";
  usuario_id: string;
  created_at: string;
  closed_at: string | null;
}

// Mismo shape que migao/api.ts (el ítem que se agrega a una orden) — ver
// backend talleres.schema.ts::itemConsumoSchema (Fix 2 de la revisión
// final): los endpoints de "abrir mesa"/"agregar consumo" son PROPIOS de
// `talleres`, no de Migao, por eso este tipo se declara acá en vez de
// importarlo de migao/api.ts.
export interface ItemConsumoInput {
  productoId: string;
  cantidad: number;
  precioUnitario: number;
  observaciones?: string;
}

export interface ReservaTallerDetalle extends ReservaTaller {
  descripcion: string | null;
  // No la usan las Tareas 7-9, pero sí el botón "Abrir mesa" de la Tarea 10
  // (ver talleres.service.ts::ReservaTallerDetalle) — el backend siempre la
  // manda en el JSON, aunque hoy nada acá la lea.
  mesaId: number;
  mesaNumero: string;
  mesaPiso: number;
  participantes: { id: number; nombre: string }[];
  saldoPagado: number;
  saldoPendiente: number;
  // null cuando Migao todavía no abrió una orden sobre la mesa del taller.
  ordenId: string | null;
  consumoActual: number | null;
}

export const talleresApi = {
  crearReserva: (input: CrearReservaInput) =>
    apiFetch<ReservaTallerCreada>("/talleres/reservas", { method: "POST", body: input }),
  // Sin rango, el backend trae todo (lo que necesita un calendario que pagina
  // en el cliente) — ver talleres.schema.ts::listarReservasQuerySchema.
  listarReservas: (rango?: { desde: string; hasta: string }) => {
    const params = new URLSearchParams();
    if (rango) {
      params.set("desde", rango.desde);
      params.set("hasta", rango.hasta);
    }
    const query = params.toString();
    return apiFetch<ReservaTaller[]>(`/talleres/reservas${query ? `?${query}` : ""}`);
  },
  obtenerReserva: (id: string) => apiFetch<ReservaTallerDetalle>(`/talleres/reservas/${id}`),
  cobrarSaldo: (id: string, input: PagoInput) =>
    apiFetch<void>(`/talleres/reservas/${id}/cobrar-saldo`, { method: "POST", body: input }),
  cerrarTaller: (id: string) => apiFetch<void>(`/talleres/reservas/${id}/cerrar`, { method: "POST" }),
  // El cliente avisó que ya no va — reversa cualquier abono/saldo ya cobrado
  // y libera la mesa dedicada (ver talleres.service.ts::cancelarReserva).
  cancelarReserva: (id: string) => apiFetch<void>(`/talleres/reservas/${id}/cancelar`, { method: "POST" }),
  // Editor de participantes del detalle (Tarea 10) — Task 3 solo los agregaba
  // al crear la reserva, esto cubre agregar/quitar uno después.
  agregarParticipante: (reservaId: string, nombre: string) =>
    apiFetch<{ id: number; nombre: string }>(`/talleres/reservas/${reservaId}/participantes`, {
      method: "POST",
      body: { nombre },
    }),
  eliminarParticipante: (reservaId: string, participanteId: number) =>
    apiFetch<{ eliminado: boolean }>(`/talleres/reservas/${reservaId}/participantes/${participanteId}`, {
      method: "DELETE",
    }),
  // Fix 2 (revisión final): endpoints PROPIOS de `talleres` para abrir la
  // mesa de la reserva y agregarle consumo — reemplazan las llamadas
  // directas a migaoApi.crearOrden/agregarItem que usaba DetalleReservaPage
  // antes de este fix (ver su comentario ahí). Internamente el backend llama
  // a la misma función de servicio de Migao, pero sin exigir sus permisos.
  abrirMesa: (reservaId: string, items: ItemConsumoInput[]) =>
    apiFetch<{ id: string; comensal_numero: number; alertasInventario: string[] }>(
      `/talleres/reservas/${reservaId}/abrir-mesa`,
      { method: "POST", body: { items } },
    ),
  agregarConsumo: (reservaId: string, item: ItemConsumoInput) =>
    apiFetch<{ id: string; alertasInventario: string[] }>(`/talleres/reservas/${reservaId}/consumo`, {
      method: "POST",
      body: item,
    }),
  // Factura de la reserva (abono + saldo) — misma forma normalizada
  // (FacturaOrden, ver migao/api.ts) que ya devuelven Con Sentido y Migao,
  // para reusar el mismo BotonFactura/ReciboImprimible.
  obtenerFactura: (reservaId: string) => apiFetch<FacturaOrden>(`/talleres/reservas/${reservaId}/factura`),
};
