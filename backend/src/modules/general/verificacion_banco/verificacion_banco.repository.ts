import { PoolClient, pool } from "../../../shared/db/pool";
import { claveExclusion, type FilaBanco, type PagoLibre } from "./emparejamiento";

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

/**
 * Venta del e-commerce pagada con Wompi: id de la transacción ('' si no vino); NULL si no es de Wompi
 * (venta del POS o transferencia directa del e-commerce, que sí llega a Bancolombia).
 */
const COL_WOMPI = `(SELECT IF(JSON_TYPE(JSON_EXTRACT(ev.payload, '$.wompiTransactionId')) = 'STRING',
                               JSON_UNQUOTE(JSON_EXTRACT(ev.payload, '$.wompiTransactionId')), '')
                      FROM ecommerce_ventas_pendientes ev
                     WHERE mc.referencia_entidad = 'ecommerce_ventas' AND ev.venta_id = mc.referencia_id
                       AND JSON_UNQUOTE(JSON_EXTRACT(ev.payload, '$.paymentMethod')) = 'WOMPI'
                     LIMIT 1) AS wompi`;

export async function listarFilasBanco(desde: Date): Promise<FilaBanco[]> {
  const r = await pool.query(
    `SELECT mc.id, mc.monto, mc.created_at, m.slug AS modulo_slug,
            mc.referencia_entidad, mc.referencia_id, mc.usuario_id,
            v.pago_id, (vm.movimiento_caja_id IS NOT NULL) AS manual, ${COL_WOMPI}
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
    // Pagada con Wompi en el e-commerce: el dinero queda en Wompi (no llega correo de Bancolombia), así
    // que cuenta como verificada y no se busca su pago.
    manual: Boolean(Number(f.manual)) || f.wompi != null,
    wompi: f.wompi ?? null,
  }));
}

/** Pagos con saldo libre con fecha_pago >= desde. */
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
        AND NOT EXISTS (SELECT 1 FROM cobros_pendientes_banco cp
                         WHERE cp.pago_id = p.id AND cp.estado <> 'cancelado')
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
  filas: FilaBanco[],
  usuarioId: string | null,
): Promise<void> {
  for (const f of filas) {
    await client.query(
      `INSERT INTO pagos_bancolombia_vinculos
         (pago_id, movimiento_caja_id, monto, ref_entidad, ref_id, cobro_creado_en, creado_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [pagoId, f.id, f.monto, f.refEntidad, f.refId, f.createdAt, usuarioId],
    );
  }
}

/** Exclusiones (desvinculado a mano) de los movimientos dados. */
export async function listarExclusiones(movimientoIds: number[]): Promise<Set<string>> {
  if (movimientoIds.length === 0) return new Set();
  const r = await pool.query(
    `SELECT movimiento_caja_id, pago_id FROM pagos_bancolombia_exclusiones WHERE movimiento_caja_id = ANY($1)`,
    [movimientoIds],
  );
  return new Set(r.rows.map((e: any) => claveExclusion(Number(e.movimiento_caja_id), Number(e.pago_id))));
}

/** Marca cada movimiento × pago como excluido del emparejamiento automático. */
export async function excluirPares(client: PoolClient, movimientoIds: number[], pagoIds: number[]): Promise<void> {
  for (const m of movimientoIds) {
    for (const p of pagoIds) {
      await client.query(
        `INSERT IGNORE INTO pagos_bancolombia_exclusiones (movimiento_caja_id, pago_id) VALUES ($1, $2)`,
        [m, p],
      );
    }
  }
}

/** Vincular a mano levanta la exclusión de ese pago para esos movimientos. */
export async function borrarExclusiones(client: PoolClient, movimientoIds: number[], pagoId: number): Promise<void> {
  if (movimientoIds.length === 0) return;
  await client.query(
    `DELETE FROM pagos_bancolombia_exclusiones WHERE movimiento_caja_id = ANY($1) AND pago_id = $2`,
    [movimientoIds, pagoId],
  );
}

/** Borra el vínculo de los cobros (el pago vuelve a quedar libre); devuelve los pagos que tenían. */
export async function borrarVinculoDeCobro(client: PoolClient, movimientoIds: number[]): Promise<number[]> {
  if (movimientoIds.length === 0) return [];
  const r = await client.query(
    `SELECT DISTINCT pago_id FROM pagos_bancolombia_vinculos WHERE movimiento_caja_id = ANY($1)`,
    [movimientoIds],
  );
  await client.query(`DELETE FROM pagos_bancolombia_vinculos WHERE movimiento_caja_id = ANY($1)`, [movimientoIds]);
  return r.rows.map((v: any) => Number(v.pago_id));
}

/** Vínculos cuyo movimiento fue borrado (ON DELETE SET NULL). */
export async function vinculosHuerfanos(): Promise<
  {
    id: number;
    pagoId: number;
    monto: number;
    refEntidad: string | null;
    refId: string | null;
    cobroCreadoEn: Date | null;
  }[]
> {
  const r = await pool.query(
    `SELECT id, pago_id, monto, ref_entidad, ref_id, cobro_creado_en
       FROM pagos_bancolombia_vinculos WHERE movimiento_caja_id IS NULL ORDER BY id`,
  );
  return r.rows.map((v: any) => ({
    id: Number(v.id),
    pagoId: Number(v.pago_id),
    monto: Number(v.monto),
    refEntidad: v.ref_entidad ?? null,
    refId: v.ref_id ?? null,
    cobroCreadoEn: v.cobro_creado_en ?? null,
  }));
}

/**
 * Pasa un vínculo huérfano a una fila hermana sin vínculo (misma referencia y hora de creación:
 * cerrarTaller borra la fila y crea una derivada). La hora se compara con margen de 1 ms porque
 * mysql2 trunca DATETIME(6) a milisegundos. true si encontró hermana.
 */
export async function reasignarVinculoAHermana(
  vinculoId: number,
  refEntidad: string,
  refId: string,
  cobroCreadoEn: Date,
): Promise<boolean> {
  const h = await pool.query(
    `SELECT mc.id FROM movimientos_caja mc
      WHERE mc.tipo = 'ingreso' AND mc.metodo_pago = 'banco'
        AND mc.referencia_entidad = $1 AND mc.referencia_id = $2
        AND mc.created_at >= $3 AND mc.created_at < $3 + INTERVAL 1000 MICROSECOND
        AND NOT EXISTS (SELECT 1 FROM pagos_bancolombia_vinculos v WHERE v.movimiento_caja_id = mc.id)
      ORDER BY mc.id LIMIT 1`,
    [refEntidad, refId, cobroCreadoEn],
  );
  if (h.rows.length === 0) return false;
  const r = await pool.query(
    `UPDATE pagos_bancolombia_vinculos SET movimiento_caja_id = $1 WHERE id = $2 AND movimiento_caja_id IS NULL`,
    [Number(h.rows[0].id), vinculoId],
  );
  return r.rowCount > 0;
}

/** Deja rastro en auditoria (sin usuario: lo hace el sistema) antes de borrar vínculos huérfanos. */
export async function auditarVinculosBorrados(pagoId: number, detalle: Record<string, unknown>): Promise<void> {
  await pool.query(
    `INSERT INTO auditoria (usuario_id, modulo_id, accion, entidad, entidad_id, detalle, ip)
     VALUES (NULL, NULL, 'vinculo_banco_huerfano_borrado', 'pagos_bancolombia', $1, $2, NULL)`,
    [String(pagoId), JSON.stringify(detalle)],
  );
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

export async function descartarPago(
  pagoId: number,
  usuarioId: string,
  motivo: string,
  client: Pick<PoolClient, "query"> = pool,
): Promise<void> {
  await client.query(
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
): Promise<{ id: number; pagador: string; fechaPago: Date; monto: number }[]> {
  if (ids.length === 0) return [];
  const r = await pool.query(`SELECT id, pagador, fecha_pago, monto FROM pagos_bancolombia WHERE id = ANY($1)`, [ids]);
  return r.rows.map((p: any) => ({
    id: Number(p.id),
    pagador: p.pagador,
    fechaPago: p.fecha_pago,
    monto: Number(p.monto),
  }));
}

/** Detalle de los movimientos para los avisos: área, nota, quién lo registró y la mesa (Migao). */
export async function detallesDeMovimientos(
  ids: number[],
): Promise<Map<number, { modulo: string | null; motivo: string | null; usuario: string | null; mesa: string | null }>> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Map();
  const r = await pool.query(
    `SELECT mc.id, mo.nombre AS modulo, mc.motivo, u.nombre AS usuario, me.numero AS mesa_numero, o.nombre AS orden_nombre
       FROM movimientos_caja mc
       LEFT JOIN modulos mo ON mo.id = mc.modulo_origen_id
       LEFT JOIN usuarios u ON u.id = mc.usuario_id
       LEFT JOIN ventas v ON mc.referencia_entidad = 'ventas' AND v.id = mc.referencia_id
       LEFT JOIN ordenes o ON o.id = v.orden_id
       LEFT JOIN mesas me ON me.id = o.mesa_id
      WHERE mc.id = ANY($1)`,
    [unicos],
  );
  return new Map(
    r.rows.map((f: any) => [
      Number(f.id),
      {
        modulo: f.modulo ?? null,
        motivo: f.motivo ? String(f.motivo).slice(0, 120) : null,
        usuario: f.usuario ?? null,
        mesa: f.mesa_numero != null ? `Mesa ${f.mesa_numero}` : f.orden_nombre ? String(f.orden_nombre) : null,
      },
    ]),
  );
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

/** Todas las filas de banco-ingreso de los cobros a los que pertenecen los movimientos dados. */
export async function filasDeCobros(client: PoolClient, movimientoIds: number[]): Promise<FilaBanco[]> {
  if (movimientoIds.length === 0) return [];
  const semillas = await client.query(
    `SELECT id, referencia_entidad, referencia_id, created_at FROM movimientos_caja
      WHERE id = ANY($1) AND tipo = 'ingreso' AND metodo_pago = 'banco'`,
    [movimientoIds],
  );
  const ids = new Set<number>();
  for (const s of semillas.rows) {
    ids.add(Number(s.id));
    if (s.referencia_entidad && s.referencia_id) {
      const hermanas = await client.query(
        `SELECT id FROM movimientos_caja
          WHERE tipo = 'ingreso' AND metodo_pago = 'banco'
            AND referencia_entidad = $1 AND referencia_id = $2
            AND created_at >= $3 AND created_at < $3 + INTERVAL 1000 MICROSECOND`,
        [s.referencia_entidad, s.referencia_id, s.created_at],
      );
      for (const h of hermanas.rows) ids.add(Number(h.id));
    }
  }
  if (ids.size === 0) return [];
  const r = await client.query(
    `SELECT mc.id, mc.monto, mc.created_at, m.slug AS modulo_slug,
            mc.referencia_entidad, mc.referencia_id, mc.usuario_id,
            v.pago_id, (vm.movimiento_caja_id IS NOT NULL) AS manual, ${COL_WOMPI}
       FROM movimientos_caja mc
       LEFT JOIN modulos m ON m.id = mc.modulo_origen_id
       LEFT JOIN pagos_bancolombia_vinculos v ON v.movimiento_caja_id = mc.id
       LEFT JOIN verificacion_banco_manual vm ON vm.movimiento_caja_id = mc.id
      WHERE mc.id = ANY($1)
      ORDER BY mc.created_at, mc.id`,
    [[...ids]],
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
    // Pagada con Wompi en el e-commerce: el dinero queda en Wompi (no llega correo de Bancolombia), así
    // que cuenta como verificada y no se busca su pago.
    manual: Boolean(Number(f.manual)) || f.wompi != null,
    wompi: f.wompi ?? null,
  }));
}

/** Bloquea la fila del pago y devuelve su saldo libre (monto - vínculos con movimiento). */
export async function saldoDePagoBloqueado(
  client: PoolClient,
  pagoId: number,
): Promise<{ descartado: boolean; saldo: number } | null> {
  const p = await client.query(`SELECT monto, descartado FROM pagos_bancolombia WHERE id = $1 FOR UPDATE`, [pagoId]);
  if (p.rows.length === 0) return null;
  const s = await client.query(
    `SELECT COALESCE(SUM(monto), 0) AS usado FROM pagos_bancolombia_vinculos
      WHERE pago_id = $1 AND movimiento_caja_id IS NOT NULL`,
    [pagoId],
  );
  const centavos = (n: unknown) => Math.round(Number(n) * 100);
  return {
    descartado: Boolean(Number(p.rows[0].descartado)),
    saldo: (centavos(p.rows[0].monto) - centavos(s.rows[0].usado)) / 100,
  };
}

export async function nombreDeUsuario(usuarioId: string): Promise<string> {
  const r = await pool.query(`SELECT nombre FROM usuarios WHERE id = $1`, [usuarioId]);
  return r.rows[0]?.nombre ?? "Un usuario";
}

/** Hora actual de la base (las filas de movimientos_caja se fechan con el reloj de MySQL). */
export async function ahoraDb(): Promise<Date> {
  const r = await pool.query(`SELECT CURRENT_TIMESTAMP(6) AS ahora`);
  return r.rows[0].ahora;
}

/** Filas de banco-ingreso creadas por el usuario desde `desde` (las del registro diferido de un pendiente). */
export async function movimientosBancoDeUsuarioDesde(usuarioId: string, desde: Date): Promise<FilaBanco[]> {
  const r = await pool.query(
    `SELECT mc.id, mc.monto, mc.created_at, m.slug AS modulo_slug,
            mc.referencia_entidad, mc.referencia_id, mc.usuario_id,
            v.pago_id, (vm.movimiento_caja_id IS NOT NULL) AS manual, ${COL_WOMPI}
       FROM movimientos_caja mc
       LEFT JOIN modulos m ON m.id = mc.modulo_origen_id
       LEFT JOIN pagos_bancolombia_vinculos v ON v.movimiento_caja_id = mc.id
       LEFT JOIN verificacion_banco_manual vm ON vm.movimiento_caja_id = mc.id
      WHERE mc.tipo = 'ingreso' AND mc.metodo_pago = 'banco'
        AND mc.usuario_id = $1 AND mc.created_at >= $2
      ORDER BY mc.created_at, mc.id`,
    [usuarioId, desde],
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
    // Pagada con Wompi en el e-commerce: el dinero queda en Wompi (no llega correo de Bancolombia), así
    // que cuenta como verificada y no se busca su pago.
    manual: Boolean(Number(f.manual)) || f.wompi != null,
    wompi: f.wompi ?? null,
  }));
}

/** Datos de los pagos con FOR UPDATE (en orden de id, para no cruzar bloqueos). */
export async function pagosBloqueados(
  client: PoolClient,
  ids: number[],
): Promise<Map<number, { id: number; pagador: string; monto: number; fechaPago: Date; descartado: boolean }>> {
  const res = new Map<number, { id: number; pagador: string; monto: number; fechaPago: Date; descartado: boolean }>();
  for (const id of [...new Set(ids)].sort((a, b) => a - b)) {
    const r = await client.query(
      `SELECT id, pagador, monto, fecha_pago, descartado FROM pagos_bancolombia WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const p = r.rows[0];
    if (p) {
      res.set(id, {
        id,
        pagador: p.pagador,
        monto: Number(p.monto),
        fechaPago: p.fecha_pago,
        descartado: Boolean(Number(p.descartado)),
      });
    }
  }
  return res;
}

/** Movimientos (con vínculo vivo) amarrados al pago. */
export async function movimientosDePago(client: Pick<PoolClient, "query">, pagoId: number): Promise<number[]> {
  const r = await client.query(
    `SELECT movimiento_caja_id FROM pagos_bancolombia_vinculos
      WHERE pago_id = $1 AND movimiento_caja_id IS NOT NULL ORDER BY movimiento_caja_id`,
    [pagoId],
  );
  return r.rows.map((v: any) => Number(v.movimiento_caja_id));
}

/**
 * Pagos no descartados con el monto (centavos exactos o, si el monto tiene centavos, su redondeo a pesos:
 * la transferencia llega en pesos enteros) y fecha_pago >= desde, con los movimientos a los que están
 * amarrados y si los aparta un cobro pendiente no cancelado.
 */
export async function pagosDeMontoDesde(
  monto: number,
  desde: Date,
): Promise<{ id: number; pagador: string; fechaPago: Date; movimientoIds: number[]; apartado: boolean }[]> {
  const r = await pool.query(
    `SELECT p.id, p.pagador, p.fecha_pago,
            EXISTS (SELECT 1 FROM cobros_pendientes_banco cp
                     WHERE cp.pago_id = p.id AND cp.estado <> 'cancelado') AS apartado
       FROM pagos_bancolombia p
      WHERE p.descartado = 0 AND p.fecha_pago >= $1 AND ROUND(p.monto * 100) IN ($2, $3)
      ORDER BY p.fecha_pago, p.id`,
    [desde, Math.round(monto * 100), Math.round(monto * 100) % 100 !== 0 ? Math.round(monto) * 100 : Math.round(monto * 100)],
  );
  const res = [];
  for (const p of r.rows) {
    const id = Number(p.id);
    res.push({
      id,
      pagador: p.pagador,
      fechaPago: p.fecha_pago,
      movimientoIds: await movimientosDePago(pool, id),
      apartado: Boolean(Number(p.apartado)),
    });
  }
  return res;
}

/** Deja rastro en auditoria a nombre del usuario dado (acciones automáticas, sin request). */
export async function auditar(
  usuarioId: string | null,
  accion: string,
  entidad: string,
  entidadId: string,
  detalle: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO auditoria (usuario_id, modulo_id, accion, entidad, entidad_id, detalle, ip)
     VALUES ($1, NULL, $2, $3, $4, $5, NULL)`,
    [usuarioId, accion, entidad, entidadId, JSON.stringify(detalle)],
  );
}

export async function nombresDeUsuarios(ids: string[]): Promise<Map<string, string>> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Map();
  const r = await pool.query(`SELECT id, nombre FROM usuarios WHERE id = ANY($1)`, [unicos]);
  return new Map(r.rows.map((u: any) => [u.id as string, u.nombre as string]));
}

/** De los movimientos dados, los que ya tienen pago vinculado o verificación manual. */
export async function movimientosResueltos(ids: number[]): Promise<Set<number>> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Set();
  const r = await pool.query(
    `SELECT movimiento_caja_id AS id FROM pagos_bancolombia_vinculos WHERE movimiento_caja_id = ANY($1)
     UNION
     SELECT movimiento_caja_id AS id FROM verificacion_banco_manual WHERE movimiento_caja_id = ANY($1)`,
    [unicos],
  );
  return new Set(r.rows.map((f: any) => Number(f.id)));
}
