import { PoolClient } from "../../shared/db/pool";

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
  estado: "reservado" | "pagado" | "cerrado";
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

export async function agregarParticipante(reservaId: string, nombre: string, client: PoolClient): Promise<void> {
  await client.query(`INSERT INTO talleres_reserva_participantes (reserva_id, nombre) VALUES ($1, $2)`, [
    reservaId,
    nombre,
  ]);
}
