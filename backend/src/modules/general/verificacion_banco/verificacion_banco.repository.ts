import { PoolClient, pool } from "../../../shared/db/pool";
import type { FilaBanco, PagoLibre } from "./emparejamiento";

export async function guardarPagos(
  pagos: { gmailId: string; pagador: string; monto: number; cuenta: string; fechaPago: string }[],
): Promise<number> {
  let insertados = 0;
  for (const p of pagos) {
    const r = await pool.query(
      `INSERT IGNORE INTO pagos_bancolombia (gmail_id, pagador, monto, cuenta_ultimos4, fecha_pago)
       VALUES ($1, $2, $3, $4, $5)`,
      [p.gmailId, p.pagador, p.monto, p.cuenta, p.fechaPago],
    );
    insertados += r.rowCount;
  }
  return insertados;
}

export async function guardarNoReconocidos(
  items: { gmailId: string; asunto: string; extracto: string; motivo: string }[],
): Promise<void> {
  for (const i of items) {
    await pool.query(
      `INSERT IGNORE INTO pagos_bancolombia_no_reconocidos (gmail_id, asunto, extracto, motivo)
       VALUES ($1, $2, $3, $4)`,
      [i.gmailId, i.asunto.slice(0, 200), i.extracto.slice(0, 400), i.motivo.slice(0, 40)],
    );
  }
}

export async function registrarLatido(): Promise<void> {
  await pool.query(`UPDATE verificacion_banco_estado SET ultimo_latido = CURRENT_TIMESTAMP(6) WHERE id = 1`);
}

export async function obtenerUltimoLatido(): Promise<Date | null> {
  const r = await pool.query(`SELECT ultimo_latido FROM verificacion_banco_estado WHERE id = 1`);
  return r.rows[0]?.ultimo_latido ?? null;
}

export async function listarFilasBanco(desde: Date): Promise<FilaBanco[]> {
  const r = await pool.query(
    `SELECT mc.id, mc.monto, mc.created_at, m.slug AS modulo_slug,
            mc.referencia_entidad, mc.referencia_id, mc.usuario_id,
            v.pago_id, (vm.movimiento_caja_id IS NOT NULL) AS manual
       FROM movimientos_caja mc
       LEFT JOIN modulos m ON m.id = mc.modulo_origen_id
       LEFT JOIN pagos_bancolombia_vinculos v ON v.movimiento_caja_id = mc.id
       LEFT JOIN verificacion_banco_manual vm ON vm.movimiento_caja_id = mc.id
      WHERE mc.tipo = 'ingreso' AND mc.metodo_pago = 'banco' AND mc.created_at >= $1
      ORDER BY mc.created_at, mc.id`,
    [desde],
  );
  return r.rows.map((f: any) => ({
    id: Number(f.id),
    monto: Number(f.monto),
    createdAt: f.created_at,
    moduloSlug: f.modulo_slug ?? null,
    refEntidad: f.referencia_entidad ?? null,
    refId: f.referencia_id ?? null,
    usuarioId: f.usuario_id ?? null,
    pagoId: f.pago_id != null ? Number(f.pago_id) : null,
    manual: Boolean(Number(f.manual)),
  }));
}

export async function listarPagosLibres(
  desde: Date,
): Promise<(PagoLibre & { pagador: string; cuenta: string })[]> {
  const r = await pool.query(
    `SELECT p.id, p.pagador, p.cuenta_ultimos4, p.fecha_pago,
            p.monto - COALESCE(SUM(v.monto), 0) AS saldo
       FROM pagos_bancolombia p
       LEFT JOIN pagos_bancolombia_vinculos v
              ON v.pago_id = p.id AND v.movimiento_caja_id IS NOT NULL
      WHERE p.descartado = 0 AND p.fecha_pago >= $1
      GROUP BY p.id, p.pagador, p.cuenta_ultimos4, p.fecha_pago, p.monto
     HAVING p.monto - COALESCE(SUM(v.monto), 0) > 0
      ORDER BY p.fecha_pago, p.id`,
    [desde],
  );
  return r.rows.map((p: any) => ({
    id: Number(p.id),
    saldo: Number(p.saldo),
    fechaPago: p.fecha_pago,
    pagador: p.pagador,
    cuenta: p.cuenta_ultimos4,
  }));
}

export async function crearVinculos(
  client: PoolClient,
  pagoId: number,
  filas: { movimientoId: number; monto: number; refEntidad: string | null; refId: string | null }[],
  usuarioId: string | null,
): Promise<void> {
  for (const f of filas) {
    await client.query(
      `INSERT INTO pagos_bancolombia_vinculos (pago_id, movimiento_caja_id, monto, ref_entidad, ref_id, creado_por)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [pagoId, f.movimientoId, f.monto, f.refEntidad, f.refId, usuarioId],
    );
  }
}

/** Borra el vínculo de los cobros (el pago vuelve a quedar libre). */
export async function borrarVinculoDeCobro(client: PoolClient, movimientoIds: number[]): Promise<void> {
  if (movimientoIds.length === 0) return;
  await client.query(`DELETE FROM pagos_bancolombia_vinculos WHERE movimiento_caja_id = ANY($1)`, [movimientoIds]);
}

/** Vínculos cuyo movimiento fue borrado (ON DELETE SET NULL). */
export async function vinculosHuerfanos(): Promise<
  { id: number; pagoId: number; monto: number; refEntidad: string | null; refId: string | null }[]
> {
  const r = await pool.query(
    `SELECT id, pago_id, monto, ref_entidad, ref_id
       FROM pagos_bancolombia_vinculos WHERE movimiento_caja_id IS NULL ORDER BY id`,
  );
  return r.rows.map((v: any) => ({
    id: Number(v.id),
    pagoId: Number(v.pago_id),
    monto: Number(v.monto),
    refEntidad: v.ref_entidad ?? null,
    refId: v.ref_id ?? null,
  }));
}

export async function borrarVinculos(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  await pool.query(`DELETE FROM pagos_bancolombia_vinculos WHERE id = ANY($1)`, [ids]);
}

export async function marcarManual(
  client: PoolClient,
  movimientoIds: number[],
  usuarioId: string,
  motivo: string,
): Promise<void> {
  for (const id of movimientoIds) {
    await client.query(
      `INSERT IGNORE INTO verificacion_banco_manual (movimiento_caja_id, usuario_id, motivo)
       VALUES ($1, $2, $3)`,
      [id, usuarioId, motivo.slice(0, 200)],
    );
  }
}

export async function descartarPago(pagoId: number, usuarioId: string, motivo: string): Promise<void> {
  await pool.query(
    `UPDATE pagos_bancolombia SET descartado = 1, motivo_descarte = $2, descartado_por = $3 WHERE id = $1`,
    [pagoId, motivo.slice(0, 200), usuarioId],
  );
}

export async function listarNoReconocidos(): Promise<
  { gmailId: string; asunto: string; extracto: string; motivo: string; recibidoEn: Date }[]
> {
  const r = await pool.query(
    `SELECT gmail_id, asunto, extracto, motivo, recibido_en
       FROM pagos_bancolombia_no_reconocidos WHERE revisado = 0 ORDER BY recibido_en DESC`,
  );
  return r.rows.map((n: any) => ({
    gmailId: n.gmail_id,
    asunto: n.asunto ?? "",
    extracto: n.extracto ?? "",
    motivo: n.motivo,
    recibidoEn: n.recibido_en,
  }));
}

/** true si la alerta era nueva (avisar una sola vez). */
export async function marcarAlerta(clave: string): Promise<boolean> {
  const r = await pool.query(`INSERT IGNORE INTO verificacion_banco_alertas (clave) VALUES ($1)`, [clave]);
  return r.rowCount > 0;
}

export async function obtenerPagos(
  ids: number[],
): Promise<{ id: number; pagador: string; fechaPago: Date }[]> {
  if (ids.length === 0) return [];
  const r = await pool.query(`SELECT id, pagador, fecha_pago FROM pagos_bancolombia WHERE id = ANY($1)`, [ids]);
  return r.rows.map((p: any) => ({ id: Number(p.id), pagador: p.pagador, fechaPago: p.fecha_pago }));
}

/** Inicio del turno abierto (null si no hay turno abierto). */
export async function inicioTurnoAbierto(): Promise<Date | null> {
  const r = await pool.query(`SELECT abierto_en FROM turnos_caja WHERE estado = 'abierto' LIMIT 1`);
  return r.rows[0]?.abierto_en ?? null;
}

export async function obtenerMontosPagos(ids: number[]): Promise<{ id: number; monto: number }[]> {
  if (ids.length === 0) return [];
  const r = await pool.query(`SELECT id, monto FROM pagos_bancolombia WHERE id = ANY($1)`, [ids]);
  return r.rows.map((p: any) => ({ id: Number(p.id), monto: Number(p.monto) }));
}
