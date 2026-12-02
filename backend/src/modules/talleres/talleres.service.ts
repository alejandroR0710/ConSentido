import { randomUUID } from "crypto";
import { pool } from "../../shared/db/pool";
import { Errors } from "../../shared/utils/app-error";
import * as cajaRepo from "../general/caja/caja.repository";
import * as cajaService from "../general/caja/caja.service";
import * as migaoService from "../migao/migao.service";
import * as repo from "./talleres.repository";
import { ReservaTaller, ReservaTallerRow } from "./talleres.repository";
import { CobrarSaldoInput, CrearReservaInput } from "./talleres.schema";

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

/**
 * Cobra el saldo restante de una reserva — el segundo (y último) pago, tras
 * el abono inicial de crearReserva. Mismo patrón: ingreso real en Caja
 * (misma referenciaEntidad/moduloOrigenSlug que el abono, así ambos
 * movimientos quedan bajo la misma referencia_id para obtenerReserva) dentro
 * de una transacción manual, igual que crearReserva (no existe un helper
 * withTransaction en el proyecto).
 *
 * El monto se valida contra `saldoPendiente` ya calculado por obtenerReserva
 * (que suma los movimientos reales de Caja, incluido un abono mixto
 * partido en 2 filas) — no se re-deriva aquí. Tolerancia de 0.01 para
 * redondeos de punto flotante, en ambos sentidos: no se acepta pagar de más,
 * y el estado solo pasa a 'pagado' cuando el pago cierra de verdad el
 * pendiente (un pago parcial, que este diseño no soporta, no debe marcar
 * 'pagado' por error).
 */
export async function cobrarSaldo(reservaId: string, input: CobrarSaldoInput, usuarioId: string): Promise<void> {
  const reserva = await obtenerReserva(reservaId);
  if (reserva.estado === "cerrado") throw Errors.conflict("Este taller ya está cerrado");

  const montoPago = input.metodoPago === "mixto" ? input.montoEfectivo + input.montoBanco : input.monto;
  if (montoPago > reserva.saldoPendiente + 0.01) {
    throw Errors.badRequest(`El saldo pendiente es ${reserva.saldoPendiente}, no ${montoPago}`);
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await cajaService.registrarIngreso(
      {
        moduloOrigenSlug: "anticipos_talleres",
        referenciaEntidad: "reserva_taller",
        referenciaId: reservaId,
        motivo: `Saldo final taller: ${reserva.responsable}`,
        ...input,
      },
      usuarioId,
      client,
    );

    const quedaCompleto = montoPago >= reserva.saldoPendiente - 0.01;
    if (quedaCompleto) await repo.actualizarEstado(reservaId, "pagado", client);

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Pesos (string DECIMAL del driver o number) → centavos enteros. Todo el
 *  reparto de cerrarTaller se hace en centavos para que la suma se conserve
 *  exacta (sin errores de punto flotante que creen o pierdan un centavo). */
function aCentavos(valor: string | number): number {
  return Math.round(Number(valor) * 100);
}

/** Día calendario (hora Bogotá) de un movimiento — mismo criterio que
 *  caja.service.ts::anularMovimientosPorReferencia para la auditoría. */
function fechaBogota(createdAt: Date | string): string {
  return new Date(createdAt).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}

/**
 * Liquida un taller ya pagado: cierra la orden de su mesa en Migao (sin
 * cobro, la plata ya entró por Caja) y reparte lo cobrado (abono + saldo,
 * hoy en el área anticipos_talleres) entre Migao (lo que se consumió en la
 * mesa) y Talleres (el resto, ya reconocido como ingreso).
 *
 * Reparto, del pago más reciente al más antiguo (el saldo final antes que el
 * abono), con `restante = consumo`:
 *  - restante ya en 0 → el movimiento solo cambia de área a 'talleres'.
 *  - si no, se descuenta `deducible = min(restante, monto)`:
 *      · si queda algo para Talleres, se actualiza el monto y pasa a 'talleres';
 *      · si no queda nada, se BORRA (monto > 0 es un CHECK de la tabla), con
 *        la auditoría 'anulado' insertada ANTES del DELETE (mismo orden que
 *        caja.service.ts::anularMovimientosPorReferencia);
 *      · y se inserta un movimiento nuevo de 'migao' por `deducible`, en el
 *        mismo turno, método y fecha que el original (insertMovimientoDerivado).
 * Cada movimiento de un turno conserva su total exacto (todo en centavos):
 * los cierres de turno ya hechos no cambian en efectivo/banco, solo en el
 * desglose por área — aun así se recalculan después del COMMIT, como pide
 * el patrón de Caja para cualquier edición retroactiva.
 *
 * Todo (lecturas para validar incluidas) corre en una sola transacción con
 * la reserva y sus movimientos bloqueados (FOR UPDATE): si el consumo supera
 * lo pagado, o cualquier paso falla, no se toca nada.
 */
export async function cerrarTaller(reservaId: string, usuarioId: string): Promise<void> {
  // Validación rápida, fuera de la transacción (404 / estados obvios).
  const reserva = await obtenerReserva(reservaId);
  if (reserva.estado === "cerrado") throw Errors.conflict("Este taller ya está cerrado");
  if (reserva.estado !== "pagado") throw Errors.conflict("El saldo debe estar pagado por completo antes de cerrar");

  const turnosTocados = new Set<string>();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Re-validar con la fila bloqueada: otro cierre/cobro concurrente pudo
    // cambiar el estado entre la lectura de arriba y este punto.
    const estado = await repo.bloquearReserva(reservaId, client);
    if (estado === "cerrado") throw Errors.conflict("Este taller ya está cerrado");
    if (estado !== "pagado") throw Errors.conflict("El saldo debe estar pagado por completo antes de cerrar");

    // Un slug inexistente haría que el COALESCE de actualizarMovimiento deje
    // el área vieja en silencio (o que el INSERT quede sin área): mejor fallar.
    for (const slug of ["talleres", "migao"]) {
      if ((await cajaRepo.getModuloIdPorSlug(slug, client)) === null) {
        throw new Error(`No existe el módulo '${slug}' en la tabla modulos`);
      }
    }

    const orden = await migaoService.obtenerOrdenActivaDeMesa(reserva.mesaId, client);
    const consumoCentavos = orden ? aCentavos(await migaoService.calcularTotalConsumoOrden(orden.id, client)) : 0;

    // Ya ordenados del más reciente al más antiguo y bloqueados.
    const movimientos = await cajaRepo.listMovimientosPorReferenciaParaActualizar(client, "reserva_taller", reservaId);
    // Hoy solo existen ingresos bajo esta referencia (abono + saldo). Un
    // egreso cambiaría qué significa "lo pagado" y el reparto no lo contempla:
    // se rechaza en vez de adivinar.
    if (movimientos.some((m: { tipo: string }) => m.tipo !== "ingreso")) {
      throw Errors.conflict("Este taller tiene movimientos de Caja que no son ingresos; no se puede liquidar automáticamente");
    }
    const totalPagadoCentavos = movimientos.reduce((acc: number, m: { monto: string }) => acc + aCentavos(m.monto), 0);

    if (consumoCentavos > totalPagadoCentavos) {
      throw Errors.conflict(
        `El consumo de la mesa ($${consumoCentavos / 100}) supera lo pagado por el taller ($${totalPagadoCentavos / 100}). Cobra la diferencia antes de cerrar.`,
      );
    }

    const motivoMigao = `Consumo de mesa — taller ${reserva.responsable}`;
    const nota = `Liquidación del taller ${reserva.responsable} (reserva ${reservaId})`;
    let restanteCentavos = consumoCentavos;

    for (const mov of movimientos) {
      const montoCentavos = aCentavos(mov.monto);
      const fecha = fechaBogota(mov.created_at);
      turnosTocados.add(String(mov.turno_id));

      if (restanteCentavos <= 0) {
        // Nada que descontar: el anticipo pasa entero a ingreso de Talleres.
        const actualizado = await cajaRepo.actualizarMovimiento(mov.id, { moduloOrigenSlug: "talleres" }, client);
        await cajaRepo.insertEdicionHistorial(
          { movimientoId: mov.id, fecha, accion: "editado", datosAntes: mov, datosDespues: actualizado, nota, usuarioId },
          client,
        );
        continue;
      }

      const deducibleCentavos = Math.min(restanteCentavos, montoCentavos);
      const leftoverCentavos = montoCentavos - deducibleCentavos;

      if (leftoverCentavos > 0) {
        const actualizado = await cajaRepo.actualizarMovimiento(
          mov.id,
          { monto: leftoverCentavos / 100, moduloOrigenSlug: "talleres" },
          client,
        );
        await cajaRepo.insertEdicionHistorial(
          { movimientoId: mov.id, fecha, accion: "editado", datosAntes: mov, datosDespues: actualizado, nota, usuarioId },
          client,
        );
      } else {
        // Consumido entero: auditoría ANTES del DELETE (ver anularMovimientosPorReferencia).
        await cajaRepo.insertEdicionHistorial(
          {
            movimientoId: mov.id,
            fecha,
            accion: "anulado",
            datosAntes: mov,
            datosDespues: { estado: "repartido_a_migao", referencia_entidad: "reserva_taller", referencia_id: reservaId },
            nota,
            usuarioId,
          },
          client,
        );
        await cajaRepo.borrarMovimiento(client, mov.id);
      }

      const nuevo = await cajaRepo.insertMovimientoDerivado(client, mov, {
        monto: deducibleCentavos / 100,
        moduloOrigenSlug: "migao",
        motivo: motivoMigao,
      });
      await cajaRepo.insertEdicionHistorial(
        { movimientoId: nuevo.id, fecha, accion: "creado", datosAntes: null, datosDespues: nuevo, nota, usuarioId },
        client,
      );

      restanteCentavos -= deducibleCentavos;
    }

    // Invariante: con consumo <= pagado, el reparto siempre cubre todo el consumo.
    if (restanteCentavos !== 0) {
      throw new Error(`Reparto incompleto al cerrar el taller ${reservaId}: quedaron ${restanteCentavos} centavos`);
    }

    if (orden) await migaoService.cerrarOrdenSinCobro(orden.id, usuarioId, client);
    await repo.actualizarEstado(reservaId, "cerrado", client);

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  // Fuera de la transacción, nunca dentro (mismo cuidado que anularVenta).
  await cajaService.recalcularCierresSiEstanCerrados([...turnosTocados]);
}

/**
 * Agrega un participante a una reserva ya existente (Tarea 10: la Tarea 3
 * solo los agregaba al crear). Sin restricción de estado — es solo
 * informativo (no mueve dinero), así que se permite incluso sobre un taller
 * ya 'pagado' o 'cerrado'.
 */
export async function agregarParticipante(reservaId: string, nombre: string): Promise<{ id: number; nombre: string }> {
  const row = await repo.getReservaById(reservaId);
  if (!row) throw Errors.notFound("Reserva de taller no encontrada");
  return repo.agregarParticipante(reservaId, nombre);
}

/** Contraparte de agregarParticipante — mismo criterio sin restricción de estado. */
export async function eliminarParticipante(reservaId: string, participanteId: number): Promise<void> {
  const eliminado = await repo.eliminarParticipante(reservaId, participanteId);
  if (!eliminado) throw Errors.notFound("Participante no encontrado");
}

export interface ReservaTallerResumen {
  id: string;
  fecha: string;
  horaInicio: string;
  horaFin: string;
  responsable: string;
  cantidadPersonas: number;
  montoTotal: number;
  estado: ReservaTaller["estado"];
}

export interface ReservaTallerDetalle extends ReservaTallerResumen {
  descripcion: string | null;
  // mesaId no lo necesita el frontend (Tareas 7-9 lo ignoran en el JSON),
  // pero sí talleres.service.ts::cerrarTaller (Tarea 6) y el botón "Abrir
  // mesa" (Tarea 10) — se mantiene en el objeto de servicio.
  mesaId: number;
  mesaNumero: string;
  mesaPiso: number;
  participantes: { id: number; nombre: string }[];
  saldoPagado: number;
  saldoPendiente: number;
  // null cuando Migao todavía no abrió una orden sobre la mesa del taller
  // (caso normal hasta que exista la Tarea 10) — le dice al frontend que
  // debe mostrar "Abrir mesa" en vez de un consumo.
  ordenId: string | null;
  consumoActual: number | null;
}

function mapResumen(row: ReservaTallerRow): ReservaTallerResumen {
  return {
    id: row.id,
    fecha: row.fecha,
    horaInicio: row.hora_inicio,
    horaFin: row.hora_fin,
    responsable: row.responsable,
    cantidadPersonas: row.cantidad_personas,
    montoTotal: Number(row.monto_total),
    estado: row.estado,
  };
}

/** Listado para el calendario/tabla de talleres (Tareas 7-9). */
export async function listarReservas(rango?: { desde: string; hasta: string }): Promise<ReservaTallerResumen[]> {
  const rows = await repo.listReservas(rango);
  return rows.map(mapResumen);
}

/**
 * Detalle de una reserva: participantes, saldo pendiente contra lo que ya
 * entró a Caja como abono/saldo (`listMovimientosPorReferencia`, importado
 * directo de caja.repository.ts para no reabrir la lógica de cierre de
 * turno de caja.service.ts), y el consumo de la mesa si Migao ya le abrió
 * una orden encima.
 */
export async function obtenerReserva(id: string): Promise<ReservaTallerDetalle> {
  const row = await repo.getReservaById(id);
  if (!row) throw Errors.notFound("Reserva de taller no encontrada");

  const [participantes, movimientos, ordenActiva] = await Promise.all([
    repo.listParticipantes(row.id),
    cajaRepo.listMovimientosPorReferencia("reserva_taller", row.id),
    migaoService.obtenerOrdenActivaDeMesa(row.mesa_id),
  ]);

  // Solo los 'ingreso' cuentan como pagado: aunque hoy la única forma de
  // llegar aquí es el abono inicial de crearReserva, este filtro es el
  // mismo que usa pedidos.repository.ts::sumIngresosPorAreaDePedido para no
  // contar de más si algún día un saldo cobrado de más se revierte con un
  // 'egreso' bajo la misma referencia.
  const saldoPagado = movimientos
    .filter((m: { tipo: string; monto: string }) => m.tipo === "ingreso")
    .reduce((acc: number, m: { monto: string }) => acc + Number(m.monto), 0);

  const ordenId = ordenActiva ? ordenActiva.id : null;
  const consumoActual = ordenActiva ? await migaoService.calcularTotalConsumoOrden(ordenActiva.id) : null;

  return {
    ...mapResumen(row),
    descripcion: row.descripcion,
    mesaId: row.mesa_id,
    mesaNumero: row.mesa_numero,
    mesaPiso: row.mesa_piso,
    participantes,
    saldoPagado,
    saldoPendiente: Number(row.monto_total) - saldoPagado,
    ordenId,
    consumoActual,
  };
}
