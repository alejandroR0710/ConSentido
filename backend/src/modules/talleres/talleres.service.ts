import { randomUUID } from "crypto";
import { pool } from "../../shared/db/pool";
import * as cajaService from "../general/caja/caja.service";
import * as migaoService from "../migao/migao.service";
import * as repo from "./talleres.repository";
import { ReservaTaller } from "./talleres.repository";
import { CrearReservaInput } from "./talleres.schema";

/**
 * Crea una reserva de taller en una sola transacción: la mesa dedicada (ver
 * migaoService.crearMesaParaReservaTaller, Tarea 2), la fila de la reserva,
 * sus participantes y el abono inicial como ingreso real en Caja. Si
 * cualquier paso falla (p. ej. no hay turno de caja abierto, lo valida
 * cajaService.registrarIngreso), todo se revierte — incluida la mesa que se
 * acababa de crear — para no dejar una mesa de taller huérfana sin reserva.
 */
export async function crearReserva(input: CrearReservaInput, usuarioId: string): Promise<ReservaTaller> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // mesas.numero es VARCHAR(10): "TLR-" (4) + 6 hex en mayúsculas = 10
    // exactos. Con 8 (el ejemplo original del plan) se pasaba del límite y
    // el INSERT fallaba con ER_DATA_TOO_LONG — hallazgo de la verificación
    // en runtime de esta misma tarea.
    const mesa = await migaoService.crearMesaParaReservaTaller(
      { numero: `TLR-${randomUUID().slice(0, 6).toUpperCase()}`, capacidad: input.cantidadPersonas },
      client,
    );

    const reserva = await repo.crearReserva(
      {
        mesaId: mesa.id,
        fecha: input.fecha,
        horaInicio: input.horaInicio,
        horaFin: input.horaFin,
        cantidadPersonas: input.cantidadPersonas,
        responsable: input.responsable,
        descripcion: input.descripcion,
        montoTotal: input.montoTotal,
        usuarioId,
      },
      client,
    );

    for (const nombre of input.participantes) {
      await repo.agregarParticipante(reserva.id, nombre, client);
    }

    // El abono queda como ingreso real de Caja (área anticipos_talleres),
    // ligado a la reserva — mismo patrón que Migao al cerrar una orden
    // (ver migao.service.ts::cerrarOrden).
    await cajaService.registrarIngreso(
      {
        moduloOrigenSlug: "anticipos_talleres",
        referenciaEntidad: "reserva_taller",
        referenciaId: reserva.id,
        motivo: `Abono taller: ${input.responsable}`,
        ...input.abono,
      },
      usuarioId,
      client,
    );

    await client.query("COMMIT");
    return reserva;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
