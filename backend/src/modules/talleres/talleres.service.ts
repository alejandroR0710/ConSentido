import { randomUUID } from "crypto";
import { pool } from "../../shared/db/pool";
import { Errors } from "../../shared/utils/app-error";
import * as cajaRepo from "../general/caja/caja.repository";
import * as cajaService from "../general/caja/caja.service";
import * as migaoService from "../migao/migao.service";
import * as repo from "./talleres.repository";
import { ReservaTaller, ReservaTallerDetalleRow, ReservaTallerRow } from "./talleres.repository";
import { AbrirMesaInput, AgregarConsumoInput, CobrarSaldoInput, CrearReservaInput } from "./talleres.schema";

/**
 * Crea una reserva de taller en una sola transacción: la mesa dedicada (ver
 * migaoService.crearMesaParaReservaTaller, Tarea 2), la fila de la reserva,
 * sus participantes y el abono inicial como ingreso real en Caja. Si
 * cualquier paso falla (p. ej. no hay turno de caja abierto, lo valida
 * cajaService.registrarIngreso), todo se revierte — incluida la mesa que se
 * acababa de crear — para no dejar una mesa de taller huérfana sin reserva.
 *
 * Fix 1 (revisión final): un abono que cubre el total exacto del taller
 * (centavos exactos, sin tolerancia — es dinero real, no un pago humano
 * comparado contra un saldo) deja la reserva en 'pagado' desde ya, en la
 * misma transacción. Sin esto, 'reservado' se quedaría así para siempre: ni
 * cobrarSaldo (saldoPendiente ya sería 0 o negativo) ni cerrarTaller (exige
 * 'pagado') tendrían forma de avanzarla — y si además se abría una mesa, eso
 * bloqueaba cajaService.cerrarTurno indefinidamente. Un abono MAYOR al total
 * se rechaza de entrada, antes de tocar nada.
 */
export async function crearReserva(input: CrearReservaInput, usuarioId: string): Promise<ReservaTaller> {
  const montoAbono = input.abono.metodoPago === "mixto" ? input.abono.montoEfectivo + input.abono.montoBanco : input.abono.monto;
  const montoTotalCentavos = aCentavos(input.montoTotal);
  const montoAbonoCentavos = aCentavos(montoAbono);
  if (montoAbonoCentavos > montoTotalCentavos) {
    throw Errors.badRequest(
      `El abono (${montoAbono}) no puede ser mayor al monto total del taller (${input.montoTotal})`,
    );
  }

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

    if (montoAbonoCentavos === montoTotalCentavos) {
      await repo.actualizarEstado(reserva.id, "pagado", client);
      reserva.estado = "pagado";
    }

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
 * Fix 3 (revisión final): a diferencia de la primera versión, el saldo
 * pendiente se recalcula DENTRO de la transacción, con la fila de la reserva
 * bloqueada (`repo.bloquearReserva`, el mismo mecanismo que ya usa
 * cerrarTaller) — sin esto, dos peticiones casi simultáneas (doble clic, dos
 * pestañas) podían leer el mismo `saldoPendiente` desde fuera de cualquier
 * transacción y las dos pasar el chequeo de sobrepago, cobrando de más.
 * Tolerancia de 1 centavo para redondeos de punto flotante del número que
 * llega del formulario, en ambos sentidos: no se acepta pagar de más, y el
 * estado solo pasa a 'pagado' cuando el pago cierra de verdad el pendiente
 * (un pago parcial, que este diseño no soporta, no debe marcar 'pagado' por
 * error).
 */
export async function cobrarSaldo(reservaId: string, input: CobrarSaldoInput, usuarioId: string): Promise<void> {
  const montoPago = input.metodoPago === "mixto" ? input.montoEfectivo + input.montoBanco : input.monto;
  const montoPagoCentavos = aCentavos(montoPago);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const row = await repo.getReservaById(reservaId);
    if (!row) throw Errors.notFound("Reserva de taller no encontrada");

    // Bloquea la fila: una segunda petición concurrente para esta misma
    // reserva espera aquí a que esta transacción termine, en vez de validar
    // contra un saldoPendiente ya obsoleto.
    const estado = await repo.bloquearReserva(reservaId, client);
    if (estado === "cerrado") throw Errors.conflict("Este taller ya está cerrado");

    const movimientos = await cajaRepo.listMovimientosPorReferenciaParaActualizar(client, "reserva_taller", reservaId);
    const saldoPagadoCentavos = movimientos
      .filter((m: { tipo: string }) => m.tipo === "ingreso")
      .reduce((acc: number, m: { monto: string }) => acc + aCentavos(m.monto), 0);
    const saldoPendienteCentavos = aCentavos(row.monto_total) - saldoPagadoCentavos;

    if (montoPagoCentavos > saldoPendienteCentavos + 1) {
      throw Errors.badRequest(`El saldo pendiente es ${saldoPendienteCentavos / 100}, no ${montoPago}`);
    }

    await cajaService.registrarIngreso(
      {
        moduloOrigenSlug: "anticipos_talleres",
        referenciaEntidad: "reserva_taller",
        referenciaId: reservaId,
        motivo: `Saldo final taller: ${row.responsable}`,
        ...input,
      },
      usuarioId,
      client,
    );

    const quedaCompleto = montoPagoCentavos >= saldoPendienteCentavos - 1;
    if (quedaCompleto) await repo.actualizarEstado(reservaId, "pagado", client);

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Factura imprimible de una reserva de taller — mismo formato normalizado
 * que con_sentido.service.ts::obtenerFacturaVenta/migao.service.ts::
 * obtenerFacturaOrden (mesa/mesero/comensal quedan null, acá no aplican)
 * para reusar el mismo componente de impresión del frontend (BotonFactura/
 * ReciboImprimible). Se genera perezosamente (repo.getOrCrearFactura) la
 * primera vez que alguien la pide — igual que Con Sentido, no hace falta
 * backfillear ninguna reserva vieja con una migración de datos.
 *
 * Una reserva 'reservado' sin ningún pago todavía (abono en $0, caso
 * teórico) no tiene nada que facturar — mismo criterio que
 * con_sentido.service.ts::obtenerFacturaVenta con una venta 'pendiente'.
 * Una reserva 'cancelado' tampoco: cancelarReserva ya revirtió el dinero
 * cobrado, no hubo una venta real.
 */
export async function obtenerFactura(reservaId: string) {
  const row = await repo.getReservaById(reservaId);
  if (!row) throw Errors.notFound("Reserva de taller no encontrada");
  if (row.estado === "cancelado") {
    throw Errors.conflict("Esta reserva fue cancelada — no tiene factura");
  }

  const [participantes, movimientos] = await Promise.all([
    repo.listParticipantes(reservaId),
    cajaRepo.listMovimientosPorReferencia("reserva_taller", reservaId),
  ]);
  const pagos = movimientos
    .filter((m: { tipo: string }) => m.tipo === "ingreso")
    .map((m: { metodo_pago: string; monto: string }) => ({
      metodoPago: m.metodo_pago,
      monto: Number(m.monto),
      referencia: null as string | null,
    }));
  if (pagos.length === 0) {
    throw Errors.conflict("Esta reserva todavía no tiene ningún pago registrado — no tiene factura todavía");
  }

  const monto = Number(row.monto_total);
  const factura = await repo.getOrCrearFactura({ reservaTallerId: reservaId, subtotal: monto, total: monto });

  const descripcionParticipantes = participantes.length ? ` — ${participantes.map((p) => p.nombre).join(", ")}` : "";

  return {
    numeroFactura: factura.numero as string,
    fecha: row.created_at,
    mesaNumero: null,
    mesaPiso: null,
    meseroNombre: null,
    comensalNumero: null,
    descripcion: `Taller/Experiencia de ${row.responsable} — ${row.cantidad_personas} persona(s)${descripcionParticipantes}`,
    items: [
      {
        productoNombre: `Taller/Experiencia — ${row.responsable}`,
        cantidad: 1,
        precioUnitario: monto,
        subtotal: monto,
      },
    ],
    subtotal: monto,
    descuentoPorcentaje: 0,
    descuentoMonto: 0,
    total: monto,
    pagos,
    propina: null,
  };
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
      // Fix 4 (revisión final): el mensaje anterior decía "cobra la
      // diferencia antes de cerrar", pero eso ya no es posible por esta UI —
      // con el taller en 'pagado', cobrarSaldo rechaza cualquier pago
      // adicional (saldoPendiente es 0). La única salida real hoy es ajustar
      // el consumo en la orden de Migao (o una corrección manual), nunca un
      // cobro adicional desde acá.
      throw Errors.conflict(
        `El consumo de la mesa ($${consumoCentavos / 100}) supera lo pagado por el taller ($${totalPagadoCentavos / 100}). ` +
          `El taller ya está pagado por completo, así que esto no se resuelve cobrando un saldo adicional — hay que quitar ` +
          `o ajustar el consumo excedente directamente en la orden de Migao (o hacer una corrección manual) antes de poder cerrar este taller.`,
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
    // Fix 2 (revisión final): además del estado de la reserva, deja una
    // señal a nivel de base de datos (mesas.activo) de que esta mesa quedó
    // permanentemente liquidada — capa extra sobre el chequeo de `estado`
    // (ver validarMesaUsable) para que reabrirla quede bloqueada de dos
    // formas independientes.
    await migaoService.desactivarMesa(reserva.mesaId, client);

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
 * Cancela una reserva — el cliente avisa que ya no va. Reversa cualquier
 * plata que ya hubiera entrado (abono y/o saldo bajo referencia_entidad =
 * 'reserva_taller') con el mismo mecanismo de anulación que usa el resto de
 * Caja (cajaService.anularMovimientosPorReferencia: la auditoría se inserta
 * antes del DELETE, igual que anularVenta), libera la mesa dedicada (mismo
 * desactivarMesa que cerrarTaller) y marca la reserva 'cancelado'.
 *
 * Solo se puede cancelar antes de 'cerrado' (un taller cerrado ya liquidó su
 * plata entre Talleres y Migao — cancelarlo después no tiene sentido) y solo
 * si su mesa no tiene consumo real ya registrado: si ya se consumió algo, no
 * es una cancelación limpia (esa plata ya es de Migao) — hay que resolverlo
 * cerrando el taller, no cancelándolo.
 */
export async function cancelarReserva(reservaId: string, usuarioId: string): Promise<void> {
  // Chequeo rápido fuera de la transacción (404 / estado obvio), mismo
  // patrón que cerrarTaller.
  const reserva = await obtenerReserva(reservaId);
  if (reserva.estado === "cerrado") throw Errors.conflict("Este taller ya está cerrado — no se puede cancelar");
  if (reserva.estado === "cancelado") throw Errors.conflict("Esta reserva ya está cancelada");

  let turnosTocados: string[] = [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Re-validar con la fila bloqueada: otro cierre/cobro/cancelación
    // concurrente pudo cambiar el estado entre la lectura de arriba y este punto.
    const estado = await repo.bloquearReserva(reservaId, client);
    if (estado === null) throw Errors.notFound("Reserva de taller no encontrada");
    if (estado === "cerrado") throw Errors.conflict("Este taller ya está cerrado — no se puede cancelar");
    if (estado === "cancelado") throw Errors.conflict("Esta reserva ya está cancelada");

    const orden = await migaoService.obtenerOrdenActivaDeMesa(reserva.mesaId, client);
    if (orden) {
      const consumoCentavos = aCentavos(await migaoService.calcularTotalConsumoOrden(orden.id, client));
      if (consumoCentavos > 0) {
        throw Errors.conflict(
          "La mesa de este taller ya tiene consumo registrado — no se puede cancelar así; cierra el taller en vez de cancelarlo.",
        );
      }
    }

    turnosTocados = await cajaService.anularMovimientosPorReferencia(
      client,
      "reserva_taller",
      reservaId,
      `Cancelación de la reserva del taller ${reserva.responsable}`,
      usuarioId,
    );

    // La orden (si Migao ya la abrió) no tiene consumo real a estas alturas
    // (se validó arriba) — se cierra sin cobro, igual que cerrarTaller, para
    // no dejarla abierta huérfana.
    if (orden) await migaoService.cerrarOrdenSinCobro(orden.id, usuarioId, client);
    await migaoService.desactivarMesa(reserva.mesaId, client);
    await repo.actualizarEstado(reservaId, "cancelado", client);

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  // Fuera de la transacción, nunca dentro (mismo cuidado que anularVenta/cerrarTaller).
  await cajaService.recalcularCierresSiEstanCerrados(turnosTocados);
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
  //
  // Fix 5 (revisión final): sumado en centavos enteros (mismo patrón que ya
  // usa cerrarTaller, Tarea 6) en vez de sumar floats de los DECIMAL-como-
  // string del driver, para no acumular un residuo de punto flotante.
  const saldoPagadoCentavos = movimientos
    .filter((m: { tipo: string; monto: string }) => m.tipo === "ingreso")
    .reduce((acc: number, m: { monto: string }) => acc + aCentavos(m.monto), 0);
  const saldoPagado = saldoPagadoCentavos / 100;
  const saldoPendiente = (aCentavos(row.monto_total) - saldoPagadoCentavos) / 100;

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
    saldoPendiente,
    ordenId,
    consumoActual,
  };
}

/** Hoy (fecha calendario, hora Bogotá) en formato 'YYYY-MM-DD' — mismo
 *  criterio de zona horaria que fechaBogota, pero sin partir de un
 *  created_at: usado por la compuerta de fecha de abrirMesa/agregarConsumo
 *  (Fix 2 de la revisión final). Comparar dos strings 'YYYY-MM-DD' con `<`
 *  da el mismo orden que compararlos como fechas reales. */
function hoyBogota(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}

/**
 * Valida que la mesa de esta reserva pueda usarse HOY — Fix 2 de la revisión
 * final, las dos guardas que el diseño pedía y que ningún endpoint
 * aplicaba todavía:
 *  - un taller ya 'cerrado' no reabre su mesa (quedaría una orden nueva que
 *    ningún camino de la UI puede volver a liquidar: cerrarTaller exige
 *    'pagado', y el cobro normal de Migao la rechaza por ser mesa de
 *    taller).
 *  - la mesa de un taller está inactiva hasta el día de la reserva (la
 *    especificación original, nunca antes aplicada en código).
 */
function validarMesaUsable(row: ReservaTallerDetalleRow): void {
  if (row.estado === "cerrado") {
    throw Errors.conflict("Este taller ya está cerrado — su mesa no se puede volver a abrir");
  }
  const hoy = hoyBogota();
  if (hoy < row.fecha) {
    throw Errors.conflict(`La mesa de este taller se activa el día de la reserva (${row.fecha}); hoy es ${hoy}`);
  }
}

/**
 * Abre la mesa dedicada de un taller en Migao — endpoint PROPIO de
 * `talleres` (Fix 2 de la revisión final) que llama DIRECTO a
 * migaoService.crearOrden, la misma función de servicio detrás de
 * POST /migao/ordenes (ver migao.controller.ts::crearOrdenController), pero
 * sin pasar por esa ruta HTTP ni por su permiso `migao.ordenes.crear`: así
 * un cajero con solo permisos `talleres.*` puede abrir la mesa de un taller
 * aunque no tenga (o no debiera necesitar) permisos de Migao. La mesa ya
 * existe (se creó junto con la reserva, ver crearReserva) — crearOrden la
 * resuelve por número/piso y solo le cuelga la orden encima.
 */
export async function abrirMesa(reservaId: string, input: AbrirMesaInput, usuarioId: string, rolIds: number[]) {
  const row = await repo.getReservaById(reservaId);
  if (!row) throw Errors.notFound("Reserva de taller no encontrada");
  validarMesaUsable(row);
  return migaoService.crearOrden(usuarioId, rolIds, {
    mesaNumero: row.mesa_numero,
    piso: row.mesa_piso,
    numeroPersonas: row.cantidad_personas,
    items: input.items,
  });
}

/**
 * Agrega un producto a la orden ya abierta de la mesa de un taller —
 * endpoint PROPIO de `talleres` (Fix 2), mismo motivo que abrirMesa: llama
 * DIRECTO a migaoService.agregarItem, la función de servicio detrás de
 * POST /migao/ordenes/:id/items, sin exigir el permiso `migao.ordenes.
 * agregar_item`.
 */
export async function agregarConsumo(reservaId: string, input: AgregarConsumoInput, usuarioId: string) {
  const row = await repo.getReservaById(reservaId);
  if (!row) throw Errors.notFound("Reserva de taller no encontrada");
  validarMesaUsable(row);
  const orden = await migaoService.obtenerOrdenActivaDeMesa(row.mesa_id);
  if (!orden) throw Errors.conflict("Esta mesa todavía no tiene una orden abierta — ábrela primero");
  return migaoService.agregarItem(orden.id, input, usuarioId);
}
