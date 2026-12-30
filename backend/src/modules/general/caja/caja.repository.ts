import { Pool, PoolClient, pool } from "../../../shared/db/pool";

/** Permite que otros módulos (ej. Migao al cerrar una orden) registren el ingreso
 *  dentro de su misma transacción, en vez de una escritura separada e inconsistente. */
type Executor = Pool | PoolClient;

export interface TurnoCaja {
  id: string;
  cajeroId: string;
  montoInicialEfectivo: string;
  montoInicialBanco: string;
  montoFinalDeclaradoEfectivo: string | null;
  montoFinalCalculadoEfectivo: string | null;
  diferenciaEfectivo: string | null;
  montoFinalCalculadoBanco: string | null;
  estado: "abierto" | "cerrado";
  abiertoEn: string;
  cerradoEn: string | null;
}

function mapTurno(row: any): TurnoCaja {
  return {
    id: row.id,
    cajeroId: row.cajero_id,
    montoInicialEfectivo: row.monto_inicial_efectivo,
    montoInicialBanco: row.monto_inicial_banco,
    montoFinalDeclaradoEfectivo: row.monto_final_declarado_efectivo,
    montoFinalCalculadoEfectivo: row.monto_final_calculado_efectivo,
    diferenciaEfectivo: row.diferencia_efectivo,
    montoFinalCalculadoBanco: row.monto_final_calculado_banco,
    estado: row.estado,
    abiertoEn: row.abierto_en,
    cerradoEn: row.cerrado_en,
  };
}

/** Solo puede existir un turno abierto para todo el negocio a la vez. */
export async function findTurnoAbierto(executor: Executor = pool): Promise<TurnoCaja | null> {
  const result = await executor.query(`SELECT * FROM turnos_caja WHERE estado = 'abierto' LIMIT 1`);
  return result.rowCount ? mapTurno(result.rows[0]) : null;
}

export async function getTurnoById(turnoId: string): Promise<TurnoCaja | null> {
  const result = await pool.query(`SELECT * FROM turnos_caja WHERE id = $1`, [turnoId]);
  return result.rowCount ? mapTurno(result.rows[0]) : null;
}

export async function crearTurno(
  cajeroId: string,
  montoInicialEfectivo: number,
  montoInicialBanco: number,
): Promise<TurnoCaja> {
  const result = await pool.query(
    `INSERT INTO turnos_caja (cajero_id, monto_inicial_efectivo, monto_inicial_banco)
     VALUES ($1, $2, $3) RETURNING *`,
    [cajeroId, montoInicialEfectivo, montoInicialBanco],
  );
  return mapTurno(result.rows[0]);
}

export async function cerrarTurno(
  turnoId: string,
  montoFinalDeclaradoEfectivo: number,
  montoFinalCalculadoEfectivo: number,
  montoFinalCalculadoBanco: number,
): Promise<TurnoCaja> {
  const diferenciaEfectivo = montoFinalDeclaradoEfectivo - montoFinalCalculadoEfectivo;
  const result = await pool.query(
    `UPDATE turnos_caja
        SET estado = 'cerrado',
            monto_final_declarado_efectivo = $2,
            monto_final_calculado_efectivo = $3,
            diferencia_efectivo = $4,
            monto_final_calculado_banco = $5,
            cerrado_en = now()
      WHERE id = $1
      RETURNING *`,
    [turnoId, montoFinalDeclaradoEfectivo, montoFinalCalculadoEfectivo, diferenciaEfectivo, montoFinalCalculadoBanco],
  );
  return mapTurno(result.rows[0]);
}

export interface SumaPorMetodo {
  ingresosEfectivo: number;
  egresosEfectivo: number;
  ingresosBanco: number;
  egresosBanco: number;
}

/** Nunca incluye egresos de Bolsillo: esos no deben afectar el cuadre de
 *  efectivo/banco de NINGÚN turno (ver insertEgreso::esBolsillo) — solo
 *  restan del Acumulado Total, que se calcula aparte, directo contra
 *  movimientos_caja completo sin este filtro. */
export async function sumMovimientosPorTurno(turnoId: string): Promise<SumaPorMetodo> {
  const result = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN tipo = 'ingreso' AND metodo_pago = 'efectivo' THEN monto END), 0) AS ingresos_efectivo,
       COALESCE(SUM(CASE WHEN tipo = 'egreso'  AND metodo_pago = 'efectivo' THEN monto END), 0) AS egresos_efectivo,
       COALESCE(SUM(CASE WHEN tipo = 'ingreso' AND metodo_pago = 'banco' THEN monto END), 0)    AS ingresos_banco,
       COALESCE(SUM(CASE WHEN tipo = 'egreso'  AND metodo_pago = 'banco' THEN monto END), 0)    AS egresos_banco
     FROM movimientos_caja
     WHERE turno_id = $1 AND es_bolsillo = false`,
    [turnoId],
  );
  const row = result.rows[0];
  return {
    ingresosEfectivo: Number(row.ingresos_efectivo),
    egresosEfectivo: Number(row.egresos_efectivo),
    ingresosBanco: Number(row.ingresos_banco),
    egresosBanco: Number(row.egresos_banco),
  };
}

export interface IngresoPorArea {
  slug: string;
  nombre: string;
  total: number;
}

/** Cuánto entró por cada área (módulo de origen) dentro de un turno — para la
 *  tabla de desglose al cerrar. LEFT JOIN desde `modulos` para que las áreas
 *  sin movimientos en ese turno igual aparezcan, en 0. */
export async function sumIngresosPorModuloTurno(turnoId: string): Promise<IngresoPorArea[]> {
  const result = await pool.query(
    `SELECT m.slug, m.nombre, COALESCE(SUM(mc.monto), 0) AS total
       FROM modulos m
       LEFT JOIN movimientos_caja mc
              ON mc.modulo_origen_id = m.id AND mc.turno_id = $1 AND mc.tipo = 'ingreso'
      GROUP BY m.id, m.slug, m.nombre
      ORDER BY m.nombre`,
    [turnoId],
  );
  return result.rows.map((row) => ({ slug: row.slug, nombre: row.nombre, total: Number(row.total) }));
}

export interface MovimientoCaja {
  id: number;
  turnoId: string;
  tipo: "ingreso" | "egreso";
  moduloOrigenId: number | null;
  categoriaGastoId: number | null;
  referenciaEntidad: string | null;
  referenciaId: string | null;
  monto: string;
  metodoPago: string;
  motivo: string | null;
  usuarioId: string;
  referenciaBanco: string | null;
}

export async function getMovimientoById(movimientoId: number): Promise<MovimientoCaja | null> {
  const result = await pool.query(
    `SELECT id, turno_id, tipo, modulo_origen_id, categoria_gasto_id, referencia_entidad, referencia_id,
            monto, metodo_pago, motivo, usuario_id, referencia_banco
       FROM movimientos_caja
      WHERE id = $1`,
    [movimientoId],
  );
  if (!result.rowCount) return null;
  const row = result.rows[0];
  return {
    id: row.id,
    turnoId: row.turno_id,
    tipo: row.tipo,
    moduloOrigenId: row.modulo_origen_id,
    categoriaGastoId: row.categoria_gasto_id,
    referenciaEntidad: row.referencia_entidad,
    referenciaId: row.referencia_id,
    monto: row.monto,
    metodoPago: row.metodo_pago,
    motivo: row.motivo,
    usuarioId: row.usuario_id,
    referenciaBanco: row.referencia_banco,
  };
}

/** Corrige el método de pago de un movimiento ya registrado (ej. el cajero marcó
 *  "efectivo" en vez de "banco" al cobrar). Si el movimiento viene de una venta
 *  (orden de Migao cerrada), también corrige el `pagos.metodo_pago` asociado
 *  para que ambos registros sigan contando la misma historia. `moduloOrigenSlug`
 *  es opcional (COALESCE): corrige de qué área viene el ingreso, sin afectarlo
 *  si no se manda. `referenciaBanco` solo queda guardada si el método final es 'banco'. */
export async function actualizarMetodoPagoMovimiento(
  client: PoolClient,
  movimientoId: number,
  metodoPago: string,
  moduloOrigenSlug?: string,
  referenciaBanco?: string,
) {
  const result = await client.query(
    `UPDATE movimientos_caja
        SET metodo_pago = $2,
            modulo_origen_id = COALESCE((SELECT id FROM modulos WHERE slug = $3), modulo_origen_id),
            referencia_banco = $4
      WHERE id = $1
      RETURNING *`,
    [movimientoId, metodoPago, moduloOrigenSlug ?? null, metodoPago === "banco" ? (referenciaBanco ?? null) : null],
  );
  return result.rows[0];
}

export async function actualizarMetodoPagoPagoPorVenta(client: PoolClient, ventaId: string, metodoPago: string) {
  await client.query(`UPDATE pagos SET metodo_pago = $2 WHERE venta_id = $1`, [ventaId, metodoPago]);
}

export async function borrarMovimiento(client: PoolClient, movimientoId: number) {
  await client.query(`DELETE FROM movimientos_caja WHERE id = $1`, [movimientoId]);
}

/**
 * Anular venta (Root/Super Root, cualquier día): un pago dividido en mixto
 * puede generar 2 filas en movimientos_caja con el mismo referencia_id, así
 * que estas funciones operan sobre TODAS las que compartan esa referencia,
 * no sobre un movimiento suelto.
 */
export async function listMovimientosPorReferencia(referenciaEntidad: string, referenciaId: string) {
  const result = await pool.query(
    `SELECT * FROM movimientos_caja WHERE referencia_entidad = $1 AND referencia_id = $2`,
    [referenciaEntidad, referenciaId],
  );
  return result.rows;
}

/** Igual que listMovimientosPorReferencia, pero dentro de una transacción y
 *  con FOR UPDATE: bloquea las filas para que nadie las edite/anule mientras
 *  quien llama las reparte (talleres.service.ts::cerrarTaller). Ordenadas
 *  del más reciente al más antiguo (desempate por id). Igual que el resto
 *  del módulo, devuelve las filas crudas: `id` (BIGINT) y `monto` (DECIMAL)
 *  llegan como string desde el driver. */
export async function listMovimientosPorReferenciaParaActualizar(
  client: PoolClient,
  referenciaEntidad: string,
  referenciaId: string,
) {
  const result = await client.query(
    `SELECT * FROM movimientos_caja
      WHERE referencia_entidad = $1 AND referencia_id = $2
      ORDER BY created_at DESC, id DESC
      FOR UPDATE`,
    [referenciaEntidad, referenciaId],
  );
  return result.rows;
}

/** id de un módulo por su slug, o null si no existe — para validar un slug
 *  ANTES de usarlo en un UPDATE con COALESCE (que lo ignoraría en silencio). */
export async function getModuloIdPorSlug(slug: string, executor: Executor = pool): Promise<number | null> {
  const result = await executor.query(`SELECT id FROM modulos WHERE slug = $1`, [slug]);
  return result.rowCount ? Number(result.rows[0].id) : null;
}

/** Cambia monto y/o área de un movimiento dentro de una transacción en
 *  curso (a diferencia de actualizarMovimientoHistorico, que va por `pool`).
 *  COALESCE: solo cambia lo que viene definido. `monto` nunca puede ser 0
 *  (CHECK monto > 0): si lo que queda es 0, quien llama debe borrar la fila
 *  en vez de actualizarla. `movimientoId` acepta el string crudo del BIGINT. */
export async function actualizarMovimiento(
  movimientoId: number | string,
  cambios: { monto?: number; moduloOrigenSlug?: string },
  client: PoolClient,
) {
  const result = await client.query(
    `UPDATE movimientos_caja
        SET monto = COALESCE($2, monto),
            modulo_origen_id = COALESCE((SELECT id FROM modulos WHERE slug = $3), modulo_origen_id)
      WHERE id = $1
      RETURNING *`,
    [movimientoId, cambios.monto ?? null, cambios.moduloOrigenSlug ?? null],
  );
  return result.rows[0];
}

/** Inserta un movimiento "hermano" de uno existente: mismo turno, tipo,
 *  método, referencia, usuario, marca de mixto, referencia bancaria y FECHA
 *  (`created_at` del original, no now()) — solo cambian monto, área y
 *  motivo. Usado al repartir un pago entre áreas (cerrarTaller): la plata
 *  entró en ese momento y por ese medio, solo se reasigna a quién le toca. */
export async function insertMovimientoDerivado(
  client: PoolClient,
  original: Record<string, any>,
  params: { monto: number; moduloOrigenSlug: string; motivo: string },
) {
  const result = await client.query(
    `INSERT INTO movimientos_caja
       (turno_id, tipo, modulo_origen_id, referencia_entidad, referencia_id, monto, metodo_pago, motivo, usuario_id,
        es_pago_mixto, referencia_banco, created_at)
     VALUES ($1, $2, (SELECT id FROM modulos WHERE slug = $3), $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      original.turno_id,
      original.tipo,
      params.moduloOrigenSlug,
      original.referencia_entidad,
      original.referencia_id,
      params.monto,
      original.metodo_pago,
      params.motivo,
      original.usuario_id,
      Boolean(original.es_pago_mixto),
      original.referencia_banco ?? null,
      original.created_at,
    ],
  );
  return result.rows[0];
}

export async function borrarMovimientosPorReferencia(
  client: PoolClient,
  referenciaEntidad: string,
  referenciaId: string,
) {
  await client.query(`DELETE FROM movimientos_caja WHERE referencia_entidad = $1 AND referencia_id = $2`, [
    referenciaEntidad,
    referenciaId,
  ]);
}

/** Venta genérica (Migao y otros módulos que usan `ventas`/`pagos`) — ya
 *  tenía el estado 'anulada' en el schema, nunca se había usado. */
export async function anularVentaGenerica(client: PoolClient, ventaId: string) {
  const result = await client.query(
    `UPDATE ventas SET estado = 'anulada' WHERE id = $1 AND estado != 'anulada' RETURNING *`,
    [ventaId],
  );
  return result.rows[0] ?? null;
}

/** Venta de Con Sentido (con_sentido_ventas no usa `pagos`, el ingreso vive
 *  directo en movimientos_caja). */
export async function anularVentaConSentido(client: PoolClient, ventaId: string) {
  const result = await client.query(
    `UPDATE con_sentido_ventas SET estado = 'anulada' WHERE id = $1 AND estado != 'anulada' RETURNING *`,
    [ventaId],
  );
  return result.rows[0] ?? null;
}

/** Recrea un movimiento con los mismos datos del original pero método/monto
 *  distintos — usado al convertir un pago simple en "mixto" (una línea se
 *  actualiza in-place, la otra se inserta con esta función). Si se manda
 *  `moduloOrigenSlug`, reemplaza el área original (misma corrección que
 *  actualizarMetodoPagoMovimiento, pero acá es un INSERT nuevo, no un UPDATE). */
export async function duplicarMovimientoConOtroMetodo(
  client: PoolClient,
  original: MovimientoCaja,
  metodoPago: string,
  monto: number,
  moduloOrigenSlug?: string,
  referenciaBanco?: string,
) {
  const result = await client.query(
    `INSERT INTO movimientos_caja
       (turno_id, tipo, modulo_origen_id, categoria_gasto_id, referencia_entidad, referencia_id, monto, metodo_pago, motivo, usuario_id,
        referencia_banco)
     VALUES ($1, $2, COALESCE((SELECT id FROM modulos WHERE slug = $11), $3), $4, $5, $6, $7, $8, $9, $10, $12)
     RETURNING *`,
    [
      original.turnoId,
      original.tipo,
      original.moduloOrigenId,
      original.categoriaGastoId,
      original.referenciaEntidad,
      original.referenciaId,
      monto,
      metodoPago,
      original.motivo,
      original.usuarioId,
      moduloOrigenSlug ?? null,
      metodoPago === "banco" ? (referenciaBanco ?? null) : null,
    ],
  );
  return result.rows[0];
}

export interface PagoVenta {
  id: string;
  ordenId: string | null;
  ventaId: string;
  metodoPago: string;
  monto: string;
  referencia: string | null;
  usuarioId: string;
}

export async function listPagosPorVenta(client: PoolClient, ventaId: string): Promise<PagoVenta[]> {
  const result = await client.query(
    `SELECT id, orden_id, venta_id, metodo_pago, monto, referencia, usuario_id FROM pagos WHERE venta_id = $1`,
    [ventaId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    ordenId: row.orden_id,
    ventaId: row.venta_id,
    metodoPago: row.metodo_pago,
    monto: row.monto,
    referencia: row.referencia,
    usuarioId: row.usuario_id,
  }));
}

export async function borrarPago(client: PoolClient, pagoId: string) {
  await client.query(`DELETE FROM pagos WHERE id = $1`, [pagoId]);
}

export async function crearPagoParaVenta(
  client: PoolClient,
  params: {
    ordenId: string | null;
    ventaId: string;
    metodoPago: string;
    monto: number;
    referencia: string | null;
    usuarioId: string;
    // Solo tiene sentido cuando metodoPago = 'efectivo' — mismo criterio que
    // migao.repository.ts::crearPago (vuelto se calcula acá mismo).
    montoRecibidoEfectivo?: number;
  },
) {
  const vueltoEfectivo = params.montoRecibidoEfectivo != null ? params.montoRecibidoEfectivo - params.monto : null;
  await client.query(
    `INSERT INTO pagos
       (orden_id, venta_id, metodo_pago, monto, referencia, usuario_id, monto_recibido_efectivo, vuelto_efectivo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      params.ordenId,
      params.ventaId,
      params.metodoPago,
      params.monto,
      params.referencia,
      params.usuarioId,
      params.montoRecibidoEfectivo ?? null,
      vueltoEfectivo,
    ],
  );
}

/**
 * Venta "genérica" creada directo desde Caja General (sin orden/pedido
 * detrás) — la usa el ingreso manual con factura (ver
 * caja.service.ts::registrarIngreso). `moduloOrigenSlug` decide en qué
 * módulo cuenta, el mismo que ya elige el cajero al registrar cualquier
 * ingreso.
 */
export async function crearVentaManual(
  client: PoolClient,
  params: {
    moduloOrigenSlug: string;
    usuarioId: string;
    subtotal: number;
    descuento: number;
    descuentoPorcentaje: number;
    total: number;
  },
) {
  const result = await client.query(
    `INSERT INTO ventas (modulo_id, usuario_id, subtotal, descuento, descuento_porcentaje, total)
     VALUES ((SELECT id FROM modulos WHERE slug = $1), $2, $3, $4, $5, $6)
     RETURNING *`,
    [params.moduloOrigenSlug, params.usuarioId, params.subtotal, params.descuento, params.descuentoPorcentaje, params.total],
  );
  return result.rows[0];
}

/** Ítems libres (nombre en vez de producto_id — ver caja_ingreso_items en
 *  schema.sql) del ingreso manual, modo "Agregar productos". */
export interface IngresoItemFila {
  nombre: string;
  cantidad: number;
  precioUnitario: number;
  // De qué área es este ítem — ver caja.service.ts::registrarIngresoManual,
  // que la usa para repartir el pago entre áreas (descomponerPorAreaYMetodo).
  moduloOrigenSlug: string;
  // Producto del catálogo elegido en el autocompletar (null = texto libre):
  // si se anula el ingreso, se devuelve su stock (ver anularVenta).
  productoId: string | null;
  // Por qué quedó en stock negativo (solo en ese caso).
  observacionInventario: string | null;
}

export async function crearIngresoItems(client: PoolClient, ventaId: string, items: IngresoItemFila[]) {
  for (const item of items) {
    await client.query(
      `INSERT INTO caja_ingreso_items
         (venta_id, producto_id, nombre, cantidad, precio_unitario, observacion_inventario, modulo_origen_id)
       VALUES ($1, $2, $3, $4, $5, $6, (SELECT id FROM modulos WHERE slug = $7))`,
      [
        ventaId,
        item.productoId,
        item.nombre,
        item.cantidad,
        item.precioUnitario,
        item.observacionInventario,
        item.moduloOrigenSlug,
      ],
    );
  }
}

/**
 * Productos a devolver al inventario al anular una venta: la cantidad vendida
 * de cada línea ligada a un producto. Los ingresos de Caja anteriores a
 * 2026-10-02 no guardaban el producto y no devuelven nada.
 */
export async function listarStockADevolver(
  client: PoolClient,
  referenciaEntidad: string,
  ventaId: string,
): Promise<{ productoId: string; cantidad: number }[]> {
  let sql: string;
  if (referenciaEntidad === "con_sentido_ventas") {
    sql = `SELECT producto_id, cantidad
             FROM con_sentido_venta_items WHERE venta_id = $1 AND producto_id IS NOT NULL`;
  } else if (referenciaEntidad === "caja_ventas") {
    sql = `SELECT producto_id, cantidad
             FROM caja_ingreso_items WHERE venta_id = $1 AND producto_id IS NOT NULL`;
  } else {
    return [];
  }
  const result = await client.query(sql, [ventaId]);
  return result.rows
    .map((r) => ({ productoId: r.producto_id as string, cantidad: Number(r.cantidad) }))
    .filter((r) => r.cantidad > 0);
}

/** Get-or-create idempotente — mismo criterio que
 *  migao.repository.ts::getOrCrearFactura: la primera vez que se pide se le
 *  asigna el siguiente número de facturas_numero_seq (nunca se reutiliza);
 *  reimprimir después siempre devuelve la misma fila. */
export async function getOrCrearFacturaVenta(
  params: { ventaId: string; subtotal: number; total: number },
  executor: Executor = pool,
) {
  const insert = await executor.query(
    `INSERT INTO facturas (venta_id, numero, tipo, subtotal, total)
     VALUES ($1, 'F-' || lpad(nextval('facturas_numero_seq'), 6, '0'), 'factura', $2, $3)
     ON CONFLICT (venta_id) WHERE venta_id IS NOT NULL DO NOTHING
     RETURNING *`,
    [params.ventaId, params.subtotal, params.total],
  );
  if (insert.rowCount) return insert.rows[0];

  const existente = await executor.query(`SELECT * FROM facturas WHERE venta_id = $1`, [params.ventaId]);
  return existente.rows[0];
}

/** Detalle completo para (re)imprimir la factura de un ingreso manual de
 *  Caja General — a diferencia de Migao/Con Sentido, los ítems (si los hay)
 *  viven en caja_ingreso_items, no en venta_items (no hay catálogo detrás,
 *  el nombre de cada línea es libre). */
export async function getVentaManualParaFactura(ventaId: string) {
  const ventaResult = await pool.query(
    `SELECT v.*, m.slug AS modulo_origen_slug, u.nombre AS usuario_nombre
       FROM ventas v
       LEFT JOIN modulos m ON m.id = v.modulo_id
       LEFT JOIN usuarios u ON u.id = v.usuario_id
      WHERE v.id = $1`,
    [ventaId],
  );
  if (!ventaResult.rowCount) return null;
  const venta = ventaResult.rows[0];

  const [items, pagos, movimiento] = await Promise.all([
    // SKU del producto del catálogo elegido en el autocompletar. Los ingresos
    // anteriores a 2026-10-02 no guardaban producto_id: para esos se busca un
    // producto de Con Sentido con el mismo nombre (el autocompletar copia el
    // nombre tal cual). Solo para imprimir — no se enlaza la línea, porque al
    // anular se devolvería stock que esas ventas nunca descontaron.
    pool.query(
      `SELECT i.nombre, i.cantidad, i.precio_unitario, i.subtotal,
              COALESCE(
                p.sku,
                (SELECT pn.sku
                   FROM productos pn
                   JOIN modulos mn ON mn.id = pn.modulo_id
                  WHERE i.producto_id IS NULL AND mn.slug = 'con_sentido'
                    AND pn.nombre = i.nombre AND pn.sku IS NOT NULL
                  ORDER BY pn.activo DESC
                  LIMIT 1)
              ) AS sku
         FROM caja_ingreso_items i
         LEFT JOIN productos p ON p.id = i.producto_id
        WHERE i.venta_id = $1
        ORDER BY i.id`,
      [ventaId],
    ),
    pool.query(`SELECT metodo_pago, monto, referencia FROM pagos WHERE venta_id = $1 ORDER BY created_at`, [ventaId]),
    // El motivo escrito al registrar el ingreso vive en su movimiento de Caja
    // (un pago mixto son 2 movimientos con el mismo motivo).
    pool.query(
      `SELECT motivo FROM movimientos_caja
        WHERE referencia_entidad = 'caja_ventas' AND referencia_id = $1 AND motivo IS NOT NULL
        ORDER BY id LIMIT 1`,
      [ventaId],
    ),
  ]);

  return { venta, items: items.rows, pagos: pagos.rows, motivo: (movimiento.rows[0]?.motivo as string | undefined) ?? null };
}

/** Borra permanentemente los egresos del turno indicado (solo ese turno, no
 *  todo el historial). Se usa al reiniciar Caja: a diferencia del resto del
 *  reset (que nunca borra nada), Super Root pidió explícitamente que los
 *  egresos sí desaparezcan del todo, no solo que dejen de contar para el saldo. */
export async function borrarEgresosDelTurno(turnoId: string) {
  const result = await pool.query(`DELETE FROM movimientos_caja WHERE turno_id = $1 AND tipo = 'egreso'`, [turnoId]);
  return result.rowCount ?? 0;
}

// Junta la factura de la venta que originó el movimiento (si la hay) — desde
// que Migao/Con Sentido generan la factura apenas se cobra (no solo al
// imprimirla), esto casi siempre trae el número; sirve para ubicar rápido de
// qué venta se trata si llega un reclamo, sin tener que abrir cada una.
// 'caja_ventas': ingreso manual armado directo en Caja General (ver
// caja.service.ts::registrarIngreso) — usa la misma tabla `ventas` que
// Migao pero un referencia_entidad DISTINTO a propósito, para no confundir
// esta venta (sin orden_id, sin venta_items reales) con una venta de Migao
// al decidir a qué endpoint de factura pegarle (ver frontend BotonFactura).
const JOIN_FACTURA_POR_MOVIMIENTO = `
       LEFT JOIN facturas f ON
         (mc.referencia_entidad = 'ventas' AND f.venta_id = mc.referencia_id) OR
         (mc.referencia_entidad = 'caja_ventas' AND f.venta_id = mc.referencia_id) OR
         (mc.referencia_entidad = 'con_sentido_ventas' AND f.con_sentido_venta_id = mc.referencia_id)
`;

// Proveedor (a quién se le hace el egreso) y quién lo registró — faltaban en
// listMovimientosPorTurno/listMovimientosDelDia (spec 2026-12-08: el
// comprobante de un egreso de Bolsillo no mostraba el proveedor aunque
// BolsilloModal.tsx sí lo captura) a pesar de que listEgresosBolsillo más
// abajo ya los traía para OTRA pantalla (el detalle del Acumulado Total).
const JOIN_PROVEEDOR_USUARIO_POR_MOVIMIENTO = `
       LEFT JOIN proveedores p ON p.id = mc.proveedor_id
       LEFT JOIN usuarios u ON u.id = mc.usuario_id
`;

// Pago de Bancolombia vinculado al movimiento (verificación de transferencias): quién pagó y cuándo.
// movimiento_caja_id es UNIQUE en los vínculos, así que no duplica filas.
const JOIN_PAGO_BANCO_POR_MOVIMIENTO = `
       LEFT JOIN pagos_bancolombia_vinculos pbv ON pbv.movimiento_caja_id = mc.id
       LEFT JOIN pagos_bancolombia pb ON pb.id = pbv.pago_id
       LEFT JOIN verificacion_banco_manual vbm ON vbm.movimiento_caja_id = mc.id
`;
const COLS_PAGO_BANCO = `pb.pagador AS banco_pagador, pb.monto AS banco_pago_monto, pb.fecha_pago AS banco_fecha_pago,
            pb.cuenta_ultimos4 AS banco_cuenta, (vbm.movimiento_caja_id IS NOT NULL) AS banco_verificado_manual,
            (SELECT IF(JSON_TYPE(JSON_EXTRACT(ev.payload, '$.wompiTransactionId')) = 'STRING',
                       JSON_UNQUOTE(JSON_EXTRACT(ev.payload, '$.wompiTransactionId')), '')
               FROM ecommerce_ventas_pendientes ev
              WHERE mc.referencia_entidad = 'ecommerce_ventas' AND ev.venta_id = mc.referencia_id
                AND JSON_UNQUOTE(JSON_EXTRACT(ev.payload, '$.paymentMethod')) = 'WOMPI'
              LIMIT 1) AS banco_wompi`;

export async function listMovimientosPorTurno(turnoId: string) {
  const result = await pool.query(
    `SELECT mc.*, m.slug AS modulo_origen_slug, cg.nombre AS categoria_gasto_nombre, f.numero AS numero_factura,
            p.nombre AS proveedor_nombre, u.nombre AS usuario_nombre, ${COLS_PAGO_BANCO}
       FROM movimientos_caja mc
       LEFT JOIN modulos m ON m.id = mc.modulo_origen_id
       LEFT JOIN categorias_gasto cg ON cg.id = mc.categoria_gasto_id
       ${JOIN_FACTURA_POR_MOVIMIENTO}
       ${JOIN_PROVEEDOR_USUARIO_POR_MOVIMIENTO}
       ${JOIN_PAGO_BANCO_POR_MOVIMIENTO}
      WHERE mc.turno_id = $1
      ORDER BY mc.created_at DESC`,
    [turnoId],
  );
  return result.rows;
}

export async function insertIngreso(
  executor: Executor,
  params: {
    turnoId: string;
    moduloOrigenSlug: string;
    monto: number;
    metodoPago: string;
    motivo?: string;
    referenciaEntidad?: string;
    referenciaId?: string;
    usuarioId: string;
    montoSinDescuento?: number;
    descuentoPorcentaje?: number;
    // true en LAS DOS líneas de un pago mixto (nunca en un pago puro) — solo
    // para mostrarlo así en los historiales, metodoPago sigue puro y todos
    // los cálculos existentes lo siguen usando tal cual.
    esPagoMixto?: boolean;
    // Últimos 4 del ID de la transferencia — solo en líneas 'banco' (ver exigirReferenciaBanco).
    referenciaBanco?: string;
  },
) {
  const result = await executor.query(
    `INSERT INTO movimientos_caja
       (turno_id, tipo, modulo_origen_id, referencia_entidad, referencia_id, monto, metodo_pago, motivo, usuario_id,
        monto_sin_descuento, descuento_porcentaje, es_pago_mixto, referencia_banco)
     VALUES ($1, 'ingreso', (SELECT id FROM modulos WHERE slug = $2), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      params.turnoId,
      params.moduloOrigenSlug,
      params.referenciaEntidad ?? null,
      params.referenciaId ?? null,
      params.monto,
      params.metodoPago,
      params.motivo ?? null,
      params.usuarioId,
      params.montoSinDescuento ?? null,
      params.descuentoPorcentaje ?? null,
      params.esPagoMixto ?? false,
      params.metodoPago === "banco" ? (params.referenciaBanco ?? null) : null,
    ],
  );
  return result.rows[0];
}

export async function insertEgreso(
  executor: Executor,
  params: {
    turnoId: string;
    categoriaGastoId: number;
    monto: number;
    metodoPago: string;
    motivo: string;
    usuarioId: string;
    proveedorId?: string;
    moduloOrigenSlug?: string;
    referenciaEntidad?: string;
    referenciaId?: string;
    // "Bolsillo" (ver caja.service.ts::registrarBolsillo): queda en
    // movimientos_caja del turno activo igual que cualquier egreso (se ve
    // en Movimientos del turno), pero sumMovimientosPorTurno lo excluye del
    // cuadre de efectivo/banco — solo resta del Acumulado Total.
    esBolsillo?: boolean;
  },
) {
  const result = await executor.query(
    `INSERT INTO movimientos_caja
       (turno_id, tipo, categoria_gasto_id, monto, metodo_pago, motivo, usuario_id, proveedor_id, modulo_origen_id,
        referencia_entidad, referencia_id, es_bolsillo)
     VALUES ($1, 'egreso', $2, $3, $4, $5, $6, $7, (SELECT id FROM modulos WHERE slug = $8), $9, $10, $11)
     RETURNING *`,
    [
      params.turnoId,
      params.categoriaGastoId,
      params.monto,
      params.metodoPago,
      params.motivo,
      params.usuarioId,
      params.proveedorId || null,
      params.moduloOrigenSlug ?? null,
      params.referenciaEntidad ?? null,
      params.referenciaId ?? null,
      params.esBolsillo ?? false,
    ],
  );
  return result.rows[0];
}

/** Egreso contra el ACUMULADO TOTAL histórico (no un turno ni un día) —
 *  vive aparte de movimientos_caja, nunca exige turno abierto. */
export async function insertEgresoAcumulado(
  executor: Executor,
  params: {
    categoriaGastoId: number;
    proveedorId?: string;
    monto: number;
    metodoPago: string;
    motivo: string;
    usuarioId: string;
    referenciaEntidad?: string;
    referenciaId?: string;
  },
) {
  const result = await executor.query(
    `INSERT INTO caja_egresos_acumulado
       (categoria_gasto_id, proveedor_id, monto, metodo_pago, motivo, usuario_id, referencia_entidad, referencia_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [
      params.categoriaGastoId,
      params.proveedorId || null,
      params.monto,
      params.metodoPago,
      params.motivo,
      params.usuarioId,
      params.referenciaEntidad ?? null,
      params.referenciaId ?? null,
    ],
  );
  return result.rows[0];
}

/** Borra las filas de `caja_egresos_acumulado` con esa referencia — usado al
 *  anular un vale cuya fuente fue "acumulado" (esa tabla no tiene su propia
 *  auditoría de ediciones como sí tiene `movimientos_caja`, así que esto
 *  borra directo; el registro del vale mismo documenta qué pasó). */
export async function borrarEgresosAcumuladoPorReferencia(
  client: PoolClient,
  referenciaEntidad: string,
  referenciaId: string,
) {
  await client.query(
    `DELETE FROM caja_egresos_acumulado WHERE referencia_entidad = $1 AND referencia_id = $2`,
    [referenciaEntidad, referenciaId],
  );
}

/** Ingresos y egresos brutos de TODA la vida de movimientos_caja (sin
 *  filtrar por turno ni fecha, desde la primera venta/movimiento que exista)
 *  — la base del "acumulado total histórico"; el service resta encima el
 *  SUM de caja_egresos_acumulado por método para el neto. */
export async function getAcumuladoMovimientosCaja() {
  const result = await pool.query(
    `SELECT
       COALESCE(SUM(CASE WHEN tipo = 'ingreso' AND metodo_pago = 'efectivo' THEN monto END), 0) AS ingresos_efectivo,
       COALESCE(SUM(CASE WHEN tipo = 'egreso' AND metodo_pago = 'efectivo' THEN monto END), 0) AS egresos_efectivo,
       COALESCE(SUM(CASE WHEN tipo = 'ingreso' AND metodo_pago = 'banco' THEN monto END), 0) AS ingresos_banco,
       COALESCE(SUM(CASE WHEN tipo = 'egreso' AND metodo_pago = 'banco' THEN monto END), 0) AS egresos_banco
     FROM movimientos_caja`,
  );
  return result.rows[0];
}

export async function listEgresosAcumulado() {
  const result = await pool.query(
    `SELECT e.id, e.monto, e.metodo_pago, e.motivo, e.created_at,
            cg.nombre AS categoria_nombre, p.nombre AS proveedor_nombre, u.nombre AS usuario_nombre
       FROM caja_egresos_acumulado e
       JOIN categorias_gasto cg ON cg.id = e.categoria_gasto_id
       LEFT JOIN proveedores p ON p.id = e.proveedor_id
       LEFT JOIN usuarios u ON u.id = e.usuario_id
      ORDER BY e.created_at DESC
      LIMIT 500`,
  );
  return result.rows;
}

/** Egresos de "Bolsillo" (ver insertEgreso::esBolsillo) — mismo shape que
 *  listEgresosAcumulado para poder mostrarlos juntos en el detalle del
 *  Acumulado Total (obtenerAcumuladoTotal): ambos restan de ahí, solo que
 *  Bolsillo vive en movimientos_caja (queda atado a un turno) en vez de en
 *  caja_egresos_acumulado. */
export async function listEgresosBolsillo() {
  const result = await pool.query(
    `SELECT mc.id, mc.monto, mc.metodo_pago, mc.motivo, mc.created_at,
            cg.nombre AS categoria_nombre, p.nombre AS proveedor_nombre, u.nombre AS usuario_nombre
       FROM movimientos_caja mc
       JOIN categorias_gasto cg ON cg.id = mc.categoria_gasto_id
       LEFT JOIN proveedores p ON p.id = mc.proveedor_id
       LEFT JOIN usuarios u ON u.id = mc.usuario_id
      WHERE mc.es_bolsillo = true
      ORDER BY mc.created_at DESC
      LIMIT 500`,
  );
  return result.rows;
}

/** Alta retroactiva de un ingreso/egreso en un día ya cerrado — a diferencia
 *  de insertIngreso/insertEgreso, fija `created_at` explícito (mediodía Bogotá
 *  de ese día) en vez de `now()`, para que caiga en el día correcto en todas
 *  las consultas por día ya existentes. */
export async function insertMovimientoHistorico(params: {
  turnoId: string;
  tipo: "ingreso" | "egreso";
  moduloOrigenSlug?: string;
  categoriaGastoId?: number;
  proveedorId?: string;
  monto: number;
  metodoPago: string;
  motivo?: string;
  usuarioId: string;
  createdAt: Date;
}) {
  const result = await pool.query(
    `INSERT INTO movimientos_caja
       (turno_id, tipo, modulo_origen_id, categoria_gasto_id, proveedor_id, monto, metodo_pago, motivo, usuario_id, created_at)
     VALUES ($1, $2, (SELECT id FROM modulos WHERE slug = $3), $4, $5, $6, $7, $8, $9, $10)
     RETURNING *`,
    [
      params.turnoId,
      params.tipo,
      params.moduloOrigenSlug ?? null,
      params.categoriaGastoId ?? null,
      params.proveedorId ?? null,
      params.monto,
      params.metodoPago,
      params.motivo ?? null,
      params.usuarioId,
      params.createdAt,
    ],
  );
  return result.rows[0];
}

/** Corrige monto/método/motivo/módulo-o-categoría de un movimiento ya
 *  registrado (a diferencia de actualizarMetodoPagoMovimiento, que solo toca
 *  el método y exige turno abierto) — pensado para movimientos de un turno
 *  YA cerrado. COALESCE: solo cambia los campos que vienen definidos. */
export async function actualizarMovimientoHistorico(
  movimientoId: number,
  cambios: {
    monto?: number;
    metodoPago?: string;
    motivo?: string;
    moduloOrigenSlug?: string;
    categoriaGastoId?: number;
    proveedorId?: string;
  },
) {
  const result = await pool.query(
    `UPDATE movimientos_caja
        SET monto = COALESCE($2, monto),
            metodo_pago = COALESCE($3, metodo_pago),
            motivo = COALESCE($4, motivo),
            modulo_origen_id = COALESCE((SELECT id FROM modulos WHERE slug = $5), modulo_origen_id),
            categoria_gasto_id = COALESCE($6, categoria_gasto_id),
            proveedor_id = COALESCE($7, proveedor_id)
      WHERE id = $1
      RETURNING *`,
    [
      movimientoId,
      cambios.monto ?? null,
      cambios.metodoPago ?? null,
      cambios.motivo ?? null,
      cambios.moduloOrigenSlug ?? null,
      cambios.categoriaGastoId ?? null,
      cambios.proveedorId ?? null,
    ],
  );
  return result.rows[0];
}

export interface EdicionHistorialCaja {
  id: number;
  movimientoId: number | null;
  fecha: string;
  accion: "creado" | "editado" | "anulado";
  datosAntes: unknown;
  datosDespues: unknown;
  nota: string;
  usuarioId: string;
  usuarioNombre: string | null;
  createdAt: string;
}

export async function insertEdicionHistorial(
  params: {
    movimientoId: number;
    fecha: string;
    accion: "creado" | "editado" | "anulado";
    datosAntes: unknown;
    datosDespues: unknown;
    nota: string;
    usuarioId: string;
  },
  // Acepta un `client` de una transacción en curso — usar `pool` (una conexión
  // aparte) mientras esa transacción todavía tiene sin comitear un DELETE/UPDATE
  // sobre la fila referenciada (movimientos_caja.id) causa un deadlock: esta
  // conexión espera el lock de la fila, la otra espera a que esta termine para
  // poder hacer COMMIT (ver anularVenta en caja.service.ts, donde se descubrió).
  executor: Executor = pool,
) {
  await executor.query(
    `INSERT INTO movimientos_caja_ediciones
       (movimiento_id, fecha, accion, datos_antes, datos_despues, nota, usuario_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      params.movimientoId,
      params.fecha,
      params.accion,
      params.datosAntes === null ? null : JSON.stringify(params.datosAntes),
      JSON.stringify(params.datosDespues),
      params.nota,
      params.usuarioId,
    ],
  );
}

export async function listEdicionesDelDia(fecha: string): Promise<EdicionHistorialCaja[]> {
  const result = await pool.query(
    `SELECT e.*, u.nombre AS usuario_nombre
       FROM movimientos_caja_ediciones e
       LEFT JOIN usuarios u ON u.id = e.usuario_id
      WHERE e.fecha = $1
      ORDER BY e.created_at ASC`,
    [fecha],
  );
  return result.rows.map((row) => ({
    id: row.id,
    movimientoId: row.movimiento_id,
    fecha: row.fecha,
    accion: row.accion,
    datosAntes: row.datos_antes,
    datosDespues: row.datos_despues,
    nota: row.nota,
    usuarioId: row.usuario_id,
    usuarioNombre: row.usuario_nombre,
    createdAt: row.created_at,
  }));
}

/** Un renglón por día con movimientos en el año dado — base para el resumen
 *  día/semana/mes y la grilla tipo calendario del historial de Caja. Se agrupa
 *  por la fecha del movimiento, no por turno (un turno puede quedar abierto de
 *  un día para otro, pero cada movimiento ya tiene su propio timestamp real). */
/** Turnos que arrancaron ese día calendario (mismo criterio DATE_FORMAT que
 *  getHistorialDiario, para que "ese día" signifique lo mismo en toda Caja). */
export async function listTurnosPorFecha(fecha: string): Promise<TurnoCaja[]> {
  const result = await pool.query(
    `SELECT * FROM turnos_caja WHERE DATE_FORMAT(abierto_en, '%Y-%m-%d') = $1 ORDER BY abierto_en ASC`,
    [fecha],
  );
  return result.rows.map(mapTurno);
}

/** El único turno cerrado que arrancó ese día calendario — o null si hay 0 o
 *  más de uno (ambos casos son ambiguos para saber a qué turno atribuir un
 *  ajuste retroactivo, así que el service los rechaza con un mensaje claro
 *  en vez de adivinar). */
export async function getTurnoCerradoUnicoDelDia(fecha: string): Promise<TurnoCaja | null> {
  const turnos = await listTurnosPorFecha(fecha);
  if (turnos.length !== 1 || turnos[0].estado !== "cerrado") return null;
  return turnos[0];
}

/** Recalcula el cierre de un turno YA cerrado (tras agregar/editar un
 *  movimiento retroactivo) sin tocar estado/cerrado_en/declarado — misma
 *  fórmula que el cierre normal (ver caja.service.ts::cerrarTurno). */
export async function actualizarCierreCalculado(
  turnoId: string,
  montoFinalCalculadoEfectivo: number,
  montoFinalCalculadoBanco: number,
  diferenciaEfectivo: number,
): Promise<TurnoCaja> {
  const result = await pool.query(
    `UPDATE turnos_caja
        SET monto_final_calculado_efectivo = $2,
            monto_final_calculado_banco = $3,
            diferencia_efectivo = $4
      WHERE id = $1
      RETURNING *`,
    [turnoId, montoFinalCalculadoEfectivo, montoFinalCalculadoBanco, diferenciaEfectivo],
  );
  return mapTurno(result.rows[0]);
}

/** Detalle completo (no solo la suma) de los movimientos de un día calendario
 *  — para que el historial muestre de qué es cada ingreso/egreso, no solo el
 *  total. Mismo criterio de fecha (DATE_FORMAT sobre created_at) que el resto del
 *  historial, y mismos JOINs que listMovimientosPorTurno para traer el origen
 *  legible (módulo o categoría de gasto). */
export async function listMovimientosDelDia(fecha: string) {
  const result = await pool.query(
    `SELECT mc.*, m.slug AS modulo_origen_slug, cg.nombre AS categoria_gasto_nombre, f.numero AS numero_factura,
            p.nombre AS proveedor_nombre, u.nombre AS usuario_nombre, ${COLS_PAGO_BANCO}
       FROM movimientos_caja mc
       LEFT JOIN modulos m ON m.id = mc.modulo_origen_id
       LEFT JOIN categorias_gasto cg ON cg.id = mc.categoria_gasto_id
       ${JOIN_FACTURA_POR_MOVIMIENTO}
       ${JOIN_PROVEEDOR_USUARIO_POR_MOVIMIENTO}
       ${JOIN_PAGO_BANCO_POR_MOVIMIENTO}
      WHERE DATE_FORMAT(mc.created_at, '%Y-%m-%d') = $1
      ORDER BY mc.created_at ASC`,
    [fecha],
  );
  return result.rows;
}

/** Borra permanentemente todos los movimientos (ingresos y egresos) de un día
 *  calendario. No toca turnos_caja: el turno en sí (con sus montos de apertura
 *  y cierre ya calculados) queda como registro, solo desaparece su detalle. */
export async function borrarMovimientosDelDia(fecha: string) {
  const result = await pool.query(
    `DELETE FROM movimientos_caja WHERE DATE_FORMAT(created_at, '%Y-%m-%d') = $1`,
    [fecha],
  );
  return result.rowCount ?? 0;
}

export async function borrarMovimientosDeTurno(client: PoolClient, turnoId: string) {
  const result = await client.query(`DELETE FROM movimientos_caja WHERE turno_id = $1`, [turnoId]);
  return result.rowCount ?? 0;
}

export async function borrarTurnoRow(client: PoolClient, turnoId: string) {
  await client.query(`DELETE FROM turnos_caja WHERE id = $1`, [turnoId]);
}

export async function getHistorialDiario(anio: number) {
  // DATE_FORMAT (texto "YYYY-MM-DD") en vez de DATE(): un texto es inequívoco
  // al serializar a JSON. created_at ya está en hora de Bogotá (ver
  // shared/db/pool.ts).
  const result = await pool.query(
    `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS fecha,
            COALESCE(SUM(CASE WHEN tipo = 'ingreso' THEN monto END), 0) AS ingresos,
            COALESCE(SUM(CASE WHEN tipo = 'egreso' THEN monto END), 0) AS egresos,
            COUNT(*) AS movimientos
       FROM movimientos_caja
      WHERE YEAR(created_at) = $1
      GROUP BY 1
      ORDER BY 1`,
    [anio],
  );
  return result.rows;
}

export async function listCategoriasGasto() {
  const result = await pool.query(
    `SELECT cg.id, cg.nombre, cg.activo, m.slug AS modulo_origen_slug, m.nombre AS modulo_nombre
       FROM categorias_gasto cg
       LEFT JOIN modulos m ON m.id = cg.modulo_id
      WHERE cg.activo = true
      ORDER BY cg.nombre ASC`,
  );
  return result.rows;
}

export async function crearCategoriaGasto(nombre: string, moduloOrigenSlug?: string) {
  const result = await pool.query(
    `INSERT INTO categorias_gasto (nombre, modulo_id)
     VALUES ($1, (SELECT id FROM modulos WHERE slug = $2))
     RETURNING id, nombre, activo`,
    [nombre, moduloOrigenSlug ?? null],
  );
  return result.rows[0];
}

/** Reemplazo completo (no parche): el área que venga acá queda como la
 *  nueva, incluyendo "quitarla" si se manda vacía — igual que el resto de
 *  formularios de edición de esta app (no PATCH parcial de un campo suelto). */
export async function actualizarCategoriaGasto(id: number, nombre: string, moduloOrigenSlug?: string) {
  const result = await pool.query(
    `UPDATE categorias_gasto
        SET nombre = $2, modulo_id = (SELECT id FROM modulos WHERE slug = $3)
      WHERE id = $1
      RETURNING id, nombre, activo`,
    [id, nombre, moduloOrigenSlug ?? null],
  );
  return result.rows[0];
}

/** Desactivar, no borrar físico: una categoría ya usada tiene egresos
 *  históricos (movimientos_caja.categoria_gasto_id) que la referencian —
 *  mismo criterio que desactivarProveedor. La lista ya filtra activo=true. */
export async function desactivarCategoriaGasto(id: number) {
  const result = await pool.query(
    `UPDATE categorias_gasto SET activo = false WHERE id = $1 RETURNING id, nombre, activo`,
    [id],
  );
  return result.rows[0];
}

export async function listProveedores() {
  const result = await pool.query(
    `SELECT p.id, p.nombre, p.contacto, p.telefono, p.email,
            COALESCE(cat.categoria_ids, JSON_ARRAY()) AS categoria_ids
       FROM proveedores p
       LEFT JOIN (
         SELECT proveedor_id,
                -- GROUP_CONCAT: único agregado de MySQL que respeta ORDER BY
                -- (no importa acá, pero mantiene el mismo patrón del resto del módulo).
                CAST(CONCAT('[', GROUP_CONCAT(categoria_gasto_id ORDER BY categoria_gasto_id SEPARATOR ','), ']') AS JSON) AS categoria_ids
           FROM categorias_gasto_proveedores
          GROUP BY proveedor_id
       ) cat ON cat.proveedor_id = p.id
      WHERE p.activo = true
      ORDER BY p.nombre ASC`,
  );
  return result.rows;
}

/** Proveedores anclados a una categoría de gasto — para precargar el
 *  checklist al editarla en Administración. */
export async function listProveedorIdsDeCategoria(categoriaId: number) {
  const result = await pool.query(
    `SELECT proveedor_id FROM categorias_gasto_proveedores WHERE categoria_gasto_id = $1`,
    [categoriaId],
  );
  return result.rows.map((r: { proveedor_id: string }) => r.proveedor_id);
}

/** Reemplazo completo del set de proveedores anclados a esta categoría —
 *  mismo criterio que actualizarCategoriaGasto (no PATCH parcial). */
export async function anclarProveedoresACategoria(categoriaId: number, proveedorIds: string[]) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM categorias_gasto_proveedores WHERE categoria_gasto_id = $1`, [categoriaId]);
    if (proveedorIds.length > 0) {
      const placeholders = proveedorIds.map((_, i) => `($1, $${i + 2})`).join(", ");
      await client.query(
        `INSERT INTO categorias_gasto_proveedores (categoria_gasto_id, proveedor_id) VALUES ${placeholders}`,
        [categoriaId, ...proveedorIds],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function crearProveedor(nombre: string, contacto?: string, telefono?: string, email?: string) {
  const result = await pool.query(
    `INSERT INTO proveedores (nombre, contacto, telefono, email)
     VALUES ($1, $2, $3, $4)
     RETURNING id, nombre, contacto, telefono, email, activo`,
    [nombre, contacto || null, telefono || null, email || null],
  );
  return result.rows[0];
}

export async function actualizarProveedor(
  id: string,
  nombre?: string,
  contacto?: string,
  telefono?: string,
  email?: string,
) {
  const updates: string[] = [];
  const values: (string | undefined)[] = [];
  let paramCount = 1;

  if (nombre !== undefined) {
    updates.push(`nombre = $${paramCount++}`);
    values.push(nombre);
  }
  if (contacto !== undefined) {
    updates.push(`contacto = $${paramCount++}`);
    values.push(contacto);
  }
  if (telefono !== undefined) {
    updates.push(`telefono = $${paramCount++}`);
    values.push(telefono);
  }
  if (email !== undefined) {
    updates.push(`email = $${paramCount++}`);
    values.push(email);
  }

  if (updates.length === 0) return null;

  values.push(id);
  const result = await pool.query(
    `UPDATE proveedores SET ${updates.join(", ")}, updated_at = now() WHERE id = $${paramCount} RETURNING *`,
    values,
  );
  return result.rows[0];
}

export async function desactivarProveedor(id: string) {
  const result = await pool.query(
    `UPDATE proveedores SET activo = false, updated_at = now() WHERE id = $1 RETURNING *`,
    [id],
  );
  return result.rows[0];
}

/** Solo id+nombre de los usuarios activos con rol "Cajero" — para que
 *  "Entrega de turno y caja" (EntregaTurnoModal.tsx) pueda elegir entre las
 *  personas reales que comparten esa cuenta, sin exigir el permiso
 *  general.usuarios.ver (que Cajero no tiene) ni exponer el resto del
 *  equipo. */
export async function listCajeros() {
  const result = await pool.query(
    `SELECT u.id, u.nombre
       FROM usuarios u
       JOIN usuarios_roles ur ON ur.usuario_id = u.id
       JOIN roles r ON r.id = ur.rol_id
      WHERE r.nombre = 'Cajero' AND u.activo = true AND u.deleted_at IS NULL
      ORDER BY u.nombre ASC`,
  );
  return result.rows;
}
