import { Pool, PoolClient, pool } from "../../shared/db/pool";

type Executor = Pool | PoolClient;

export interface ReservaTaller {
  id: string;
  mesa_id: number;
  fecha: string;
  hora_inicio: string;
  hora_fin: string;
  cantidad_personas: number;
  responsable: string;
  descripcion: string | null;
  monto_total: string;
  estado: "reservado" | "pagado" | "cerrado" | "cancelado";
  usuario_id: string;
  created_at: string;
  closed_at: string | null;
}

/**
 * Inserta la reserva — siempre dentro de la transacción de
 * talleres.service.ts::crearReserva (junto con la mesa dedicada, los
 * participantes y el abono inicial en Caja), nunca suelta.
 */
export async function crearReserva(
  input: {
    mesaId: number;
    fecha: string;
    horaInicio: string;
    horaFin: string;
    cantidadPersonas: number;
    responsable: string;
    descripcion?: string;
    montoTotal: number;
    usuarioId: string;
  },
  client: PoolClient,
): Promise<ReservaTaller> {
  const result = await client.query<ReservaTaller>(
    `INSERT INTO talleres_reservas
       (mesa_id, fecha, hora_inicio, hora_fin, cantidad_personas, responsable, descripcion, monto_total, estado, usuario_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'reservado', $9)
     RETURNING *`,
    [
      input.mesaId,
      input.fecha,
      input.horaInicio,
      input.horaFin,
      input.cantidadPersonas,
      input.responsable,
      input.descripcion ?? null,
      input.montoTotal,
      input.usuarioId,
    ],
  );
  return result.rows[0];
}

/**
 * `executor` por defecto es `pool` (fuera de transacción): además de
 * crearReserva (Tarea 3, que sí pasa el `client` de su propia transacción),
 * la Tarea 10 la usa suelta para agregar un participante a una reserva ya
 * existente, sin necesitar abrir una transacción para un solo INSERT.
 */
export async function agregarParticipante(
  reservaId: string,
  nombre: string,
  executor: Executor = pool,
): Promise<{ id: number; nombre: string }> {
  const result = await executor.query<{ id: string; nombre: string }>(
    `INSERT INTO talleres_reserva_participantes (reserva_id, nombre) VALUES ($1, $2) RETURNING id, nombre`,
    [reservaId, nombre],
  );
  return { id: Number(result.rows[0].id), nombre: result.rows[0].nombre };
}

/** Quita un participante de una reserva — Tarea 10 (editor de participantes
 *  del detalle). Filtra también por `reservaId` (no solo por `id`) para que
 *  no se pueda borrar por error el participante de OTRA reserva adivinando
 *  su id numérico. */
export async function eliminarParticipante(reservaId: string, participanteId: number): Promise<boolean> {
  const result = await pool.query(
    `DELETE FROM talleres_reserva_participantes WHERE id = $1 AND reserva_id = $2`,
    [participanteId, reservaId],
  );
  return result.rowCount > 0;
}

export interface ReservaTallerRow extends ReservaTaller {
  mesa_numero: string;
}

export interface ReservaTallerDetalleRow extends ReservaTallerRow {
  mesa_piso: number;
}

/**
 * Lectura para el calendario/tabla (Tareas 7-9). El join a mesas solo
 * expone mesa_numero por si el frontend la necesita; fecha/hora ya salen
 * de talleres_reservas.
 */
export async function listReservas(rango?: { desde: string; hasta: string }): Promise<ReservaTallerRow[]> {
  const where = rango ? "WHERE r.fecha BETWEEN $1 AND $2" : "";
  const params = rango ? [rango.desde, rango.hasta] : [];
  const result = await pool.query<ReservaTallerRow>(
    `SELECT r.*, m.numero AS mesa_numero
       FROM talleres_reservas r
       JOIN mesas m ON m.id = r.mesa_id
       ${where}
      ORDER BY r.fecha ASC, r.hora_inicio ASC`,
    params,
  );
  return result.rows;
}

/**
 * Detalle de una reserva puntual — agrega mesa_piso (el listado no lo
 * necesita) para que talleres.service.ts::obtenerReserva pueda devolver
 * mesaNumero/mesaPiso (Tarea 10, botón "Abrir mesa").
 */
export async function getReservaById(id: string): Promise<ReservaTallerDetalleRow | null> {
  const result = await pool.query<ReservaTallerDetalleRow>(
    `SELECT r.*, m.numero AS mesa_numero, m.piso AS mesa_piso
       FROM talleres_reservas r
       JOIN mesas m ON m.id = r.mesa_id
      WHERE r.id = $1`,
    [id],
  );
  return result.rowCount ? result.rows[0] : null;
}

/**
 * Usado por talleres.service.ts::cobrarSaldo (Tarea 5) dentro de la misma
 * transacción que el ingreso de Caja: el saldo final solo flipa el estado a
 * 'pagado' cuando de verdad cierra el pendiente (ver 0.01 de tolerancia en
 * el servicio). También lo usa cerrarTaller (Tarea 6) para pasar a 'cerrado',
 * dentro de la transacción de la liquidación.
 */
export async function actualizarEstado(
  reservaId: string,
  estado: "reservado" | "pagado" | "cerrado" | "cancelado",
  client: PoolClient,
): Promise<void> {
  // closed_at marca cuándo la reserva dejó de estar activa — al cerrar
  // (Tarea 6, cerrarTaller) o al cancelar (talleres.service.ts::cancelarReserva).
  await client.query(
    `UPDATE talleres_reservas
        SET estado = $2,
            closed_at = CASE WHEN $2 IN ('cerrado', 'cancelado') THEN now() ELSE closed_at END
      WHERE id = $1`,
    [reservaId, estado],
  );
}

/** Estado de la reserva leído con FOR UPDATE dentro de la transacción de
 *  cerrarTaller: dos cierres simultáneos de la misma reserva quedan en fila
 *  y el segundo ve 'cerrado' en vez de repartir la plata dos veces. */
export async function bloquearReserva(
  reservaId: string,
  client: PoolClient,
): Promise<ReservaTaller["estado"] | null> {
  const result = await client.query<{ estado: ReservaTaller["estado"] }>(
    `SELECT estado FROM talleres_reservas WHERE id = $1 FOR UPDATE`,
    [reservaId],
  );
  return result.rowCount ? result.rows[0].estado : null;
}

/** Get-or-create idempotente de la factura de una reserva de taller — mismo
 *  patrón que con_sentido.repository.ts::getOrCrearFactura / migao.repository.ts::
 *  getOrCrearFactura, comparte la misma facturas_numero_seq (un solo número
 *  de factura corriendo para todo el negocio). El índice único en
 *  reserva_taller_id (ver 2026-12-31_factura_taller.sql) blinda contra doble
 *  clic/pestañas simultáneas pidiendo la factura a la vez. */
export async function getOrCrearFactura(
  params: { reservaTallerId: string; subtotal: number; total: number },
  executor: Executor = pool,
) {
  const insert = await executor.query(
    `INSERT INTO facturas (reserva_taller_id, numero, tipo, subtotal, total)
     VALUES ($1, 'F-' || lpad(nextval('facturas_numero_seq'), 6, '0'), 'factura', $2, $3)
     ON CONFLICT (reserva_taller_id) WHERE reserva_taller_id IS NOT NULL DO NOTHING
     RETURNING *`,
    [params.reservaTallerId, params.subtotal, params.total],
  );
  if (insert.rowCount) return insert.rows[0];

  const existente = await executor.query(`SELECT * FROM facturas WHERE reserva_taller_id = $1`, [params.reservaTallerId]);
  return existente.rows[0];
}

export async function listParticipantes(reservaId: string): Promise<{ id: number; nombre: string }[]> {
  // id es BIGINT: con bigNumberStrings=true (ver pool.ts) el driver lo
  // devuelve como string pese al tipo declarado — se castea para que el
  // valor real cumpla lo que promete la firma.
  const result = await pool.query<{ id: string; nombre: string }>(
    `SELECT id, nombre FROM talleres_reserva_participantes WHERE reserva_id = $1 ORDER BY created_at ASC`,
    [reservaId],
  );
  return result.rows.map((row) => ({ id: Number(row.id), nombre: row.nombre }));
}
