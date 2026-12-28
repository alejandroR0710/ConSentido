import { PoolClient, pool } from "../../../shared/db/pool";

export type EstadoPendiente = "esperando" | "registrando" | "registrado" | "revisar" | "cancelado";
export type TipoPendiente = "caja_ingreso" | "migao_cerrar" | "migao_items" | "migao_abono" | "con_sentido_venta";

export interface PendienteFila {
  id: number;
  clave: string;
  tipo: TipoPendiente;
  referenciaId: string | null;
  payload: unknown;
  montoBanco: number;
  usuarioId: string;
  rolIds: number[];
  creadoEn: Date;
  estado: EstadoPendiente;
  pagoId: number | null;
  error: string | null;
  movimientoIds: number[] | null;
  resueltoPor: string | null;
  resueltoEn: Date | null;
  motivo: string | null;
  alertado: boolean;
  extra: { cotizacionId?: string } | null;
  /** `registrando` reclamado hace más de 2 min (resuelto_en guarda la hora del reclamo): quedó a medias. */
  huerfano: boolean;
}

export interface NuevoPendiente {
  clave: string;
  tipo: TipoPendiente;
  referenciaId: string | null;
  payload: unknown;
  montoBanco: number;
  usuarioId: string;
  rolIds: number[];
  extra?: { cotizacionId?: string } | null;
}

type Ejecutor = Pick<PoolClient, "query"> | typeof pool;

/** Minutos tras los que un `registrando` se considera a medias (en cualquier proceso). */
export const REGISTRANDO_MAX_MIN = 2;
// Columnas de lectura: la fila + si es un `registrando` huérfano (calculado con el reloj de MySQL).
const COLS = `*, (estado = 'registrando' AND resuelto_en IS NOT NULL
                  AND resuelto_en < CURRENT_TIMESTAMP(6) - INTERVAL ${REGISTRANDO_MAX_MIN} MINUTE) AS huerfano`;

/** mysql2 entrega las columnas JSON ya parseadas; si llegan como texto se parsean. */
function leerJson(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

function aFila(f: any): PendienteFila {
  const movs = f.movimiento_ids == null ? null : (leerJson(f.movimiento_ids) as unknown[]);
  return {
    id: Number(f.id),
    clave: f.clave_idempotencia,
    tipo: f.tipo,
    referenciaId: f.referencia_id ?? null,
    payload: leerJson(f.payload),
    montoBanco: Number(f.monto_banco),
    usuarioId: f.usuario_id,
    rolIds: ((leerJson(f.rol_ids) as unknown[]) ?? []).map(Number),
    creadoEn: f.creado_en,
    estado: f.estado,
    pagoId: f.pago_id != null ? Number(f.pago_id) : null,
    error: f.error ?? null,
    movimientoIds: movs ? movs.map(Number) : null,
    resueltoPor: f.resuelto_por ?? null,
    resueltoEn: f.resuelto_en ?? null,
    motivo: f.motivo ?? null,
    alertado: f.alertado === true || Number(f.alertado) === 1,
    extra: f.extra == null ? null : (leerJson(f.extra) as { cotizacionId?: string }),
    huerfano: Boolean(Number(f.huerfano ?? 0)),
  };
}

/** Crea el pendiente; si la clave de idempotencia ya existe devuelve la fila existente. */
export async function crearPendiente(p: NuevoPendiente, client?: Ejecutor): Promise<PendienteFila> {
  const db = client ?? pool;
  await db.query(
    `INSERT INTO cobros_pendientes_banco
       (clave_idempotencia, tipo, referencia_id, payload, monto_banco, usuario_id, rol_ids, extra)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON DUPLICATE KEY UPDATE clave_idempotencia = clave_idempotencia`,
    [p.clave, p.tipo, p.referenciaId, JSON.stringify(p.payload), p.montoBanco, p.usuarioId, JSON.stringify(p.rolIds), p.extra ? JSON.stringify(p.extra) : null],
  );
  const r = await db.query(`SELECT ${COLS} FROM cobros_pendientes_banco WHERE clave_idempotencia = $1`, [p.clave]);
  return aFila(r.rows[0]);
}

export async function listarPendientes(
  filtro: { estados?: EstadoPendiente[]; desde?: Date },
  client?: Ejecutor,
): Promise<PendienteFila[]> {
  const db = client ?? pool;
  const cond: string[] = [];
  const params: unknown[] = [];
  if (filtro.estados) {
    params.push(filtro.estados);
    cond.push(`estado = ANY($${params.length})`);
  }
  if (filtro.desde) {
    params.push(filtro.desde);
    cond.push(`creado_en >= $${params.length}`);
  }
  const r = await db.query(
    `SELECT ${COLS} FROM cobros_pendientes_banco ${cond.length ? `WHERE ${cond.join(" AND ")}` : ""}
      ORDER BY creado_en, id`,
    params,
  );
  return r.rows.map(aFila);
}

export async function obtenerPendienteBloqueado(client: PoolClient, id: number): Promise<PendienteFila | null> {
  const r = await client.query(`SELECT ${COLS} FROM cobros_pendientes_banco WHERE id = $1 FOR UPDATE`, [id]);
  return r.rows[0] ? aFila(r.rows[0]) : null;
}

type Cambios = Partial<
  Pick<PendienteFila, "estado" | "pagoId" | "error" | "movimientoIds" | "resueltoPor" | "resueltoEn" | "motivo" | "alertado">
>;

const COLUMNAS: Record<keyof Cambios, string> = {
  estado: "estado",
  pagoId: "pago_id",
  error: "error",
  movimientoIds: "movimiento_ids",
  resueltoPor: "resuelto_por",
  resueltoEn: "resuelto_en",
  motivo: "motivo",
  alertado: "alertado",
};

export async function actualizarPendiente(client: Ejecutor, id: number, cambios: Cambios): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [id];
  for (const k of Object.keys(COLUMNAS) as (keyof Cambios)[]) {
    if (cambios[k] === undefined) continue;
    let v: unknown = cambios[k];
    if (k === "movimientoIds" && v !== null) v = JSON.stringify(v);
    if (k === "alertado") v = v ? 1 : 0;
    params.push(v);
    sets.push(`${COLUMNAS[k]} = $${params.length}`);
  }
  if (sets.length === 0) return;
  await client.query(`UPDATE cobros_pendientes_banco SET ${sets.join(", ")} WHERE id = $1`, params);
}

/** Pendiente más reciente de la orden/parte en alguno de los estados dados. */
export async function pendienteActivoDeReferencia(
  referenciaId: string,
  estados: EstadoPendiente[],
  client?: Ejecutor,
): Promise<PendienteFila | null> {
  if (estados.length === 0) return null;
  const db = client ?? pool;
  const r = await db.query(
    `SELECT ${COLS} FROM cobros_pendientes_banco
      WHERE referencia_id = $1 AND estado = ANY($2)
      ORDER BY creado_en DESC, id DESC LIMIT 1`,
    [referenciaId, estados],
  );
  return r.rows[0] ? aFila(r.rows[0]) : null;
}

/** Pagos reservados por un pendiente no cancelado: no son libres para nadie más. */
export async function idsPagosApartados(client?: Ejecutor): Promise<number[]> {
  const db = client ?? pool;
  const r = await db.query(
    `SELECT pago_id FROM cobros_pendientes_banco WHERE pago_id IS NOT NULL AND estado <> 'cancelado'`,
  );
  return r.rows.map((f: any) => Number(f.pago_id));
}

export async function obtenerPendiente(id: number, client?: Ejecutor): Promise<PendienteFila | null> {
  const db = client ?? pool;
  const r = await db.query(`SELECT ${COLS} FROM cobros_pendientes_banco WHERE id = $1`, [id]);
  return r.rows[0] ? aFila(r.rows[0]) : null;
}

export async function pendientePorClave(clave: string, client?: Ejecutor): Promise<PendienteFila | null> {
  const db = client ?? pool;
  const r = await db.query(`SELECT ${COLS} FROM cobros_pendientes_banco WHERE clave_idempotencia = $1`, [clave]);
  return r.rows[0] ? aFila(r.rows[0]) : null;
}

/** Pendiente no cancelado que tiene apartado el pago (pago_id es único entre pendientes). */
export async function pendienteDePago(client: Ejecutor, pagoId: number): Promise<PendienteFila | null> {
  const r = await client.query(
    `SELECT ${COLS} FROM cobros_pendientes_banco WHERE pago_id = $1 AND estado <> 'cancelado' LIMIT 1`,
    [pagoId],
  );
  return r.rows[0] ? aFila(r.rows[0]) : null;
}

/** Orden de Migao a la que pertenece una parte de cuenta dividida (null si no existe). */
export async function ordenDeParte(parteId: string, client?: Ejecutor): Promise<string | null> {
  const db = client ?? pool;
  const r = await db.query(
    `SELECT v.orden_id FROM migao_cuenta_partes cp JOIN ventas v ON v.id = cp.venta_id WHERE cp.id = $1`,
    [parteId],
  );
  return r.rows[0]?.orden_id ?? null;
}

/** Bloquea la fila de la orden (serializa crear pendientes sobre la misma cuenta). false si no existe. */
export async function bloquearOrden(client: PoolClient, ordenId: string): Promise<boolean> {
  const r = await client.query(`SELECT id FROM ordenes WHERE id = $1 FOR UPDATE`, [ordenId]);
  return r.rows.length > 0;
}

/** Pendiente más reciente en los estados dados cuya referencia es la orden o una de sus partes. */
export async function pendienteActivoDeOrden(
  ordenId: string,
  estados: EstadoPendiente[],
  client?: Ejecutor,
): Promise<PendienteFila | null> {
  if (estados.length === 0) return null;
  const db = client ?? pool;
  const r = await db.query(
    `SELECT ${COLS} FROM cobros_pendientes_banco
      WHERE estado = ANY($2)
        AND (referencia_id = $1
             OR referencia_id IN (SELECT cp.id FROM migao_cuenta_partes cp
                                    JOIN ventas v ON v.id = cp.venta_id
                                   WHERE v.orden_id = $1))
      ORDER BY creado_en DESC, id DESC LIMIT 1`,
    [ordenId, estados],
  );
  return r.rows[0] ? aFila(r.rows[0]) : null;
}

/** Número de mesa (o nombre de la cuenta) por referencia de Migao: orden o parte de cuenta. */
export async function mesasDeReferencias(refs: string[]): Promise<Map<string, string>> {
  const unicas = [...new Set(refs)];
  if (unicas.length === 0) return new Map();
  const r = await pool.query(
    `SELECT o.id AS ref, m.numero, o.nombre
       FROM ordenes o LEFT JOIN mesas m ON m.id = o.mesa_id
      WHERE o.id = ANY($1)
     UNION ALL
     SELECT cp.id AS ref, m.numero, o.nombre
       FROM migao_cuenta_partes cp
       JOIN ventas v ON v.id = cp.venta_id
       JOIN ordenes o ON o.id = v.orden_id
       LEFT JOIN mesas m ON m.id = o.mesa_id
      WHERE cp.id = ANY($1)`,
    [unicas],
  );
  const res = new Map<string, string>();
  for (const f of r.rows) {
    res.set(f.ref, f.numero != null ? `Mesa ${f.numero}` : f.nombre ? String(f.nombre) : "Cuenta Migao");
  }
  return res;
}

/** Reclama el pendiente: `registrando`, pago apartado y hora del reclamo (reloj de MySQL) en resuelto_en. */
export async function marcarRegistrando(client: PoolClient, id: number, pagoId: number | null): Promise<void> {
  await client.query(
    `UPDATE cobros_pendientes_banco
        SET estado = 'registrando', pago_id = $2, error = NULL, resuelto_en = CURRENT_TIMESTAMP(6)
      WHERE id = $1`,
    [id, pagoId],
  );
}

/** Al desvincular/descartar pagos: los pendientes ya registrados sueltan su apartado de esos pagos. */
export async function liberarPagosDeRegistrados(client: Ejecutor, pagoIds: number[]): Promise<void> {
  if (pagoIds.length === 0) return;
  await client.query(
    `UPDATE cobros_pendientes_banco SET pago_id = NULL WHERE estado = 'registrado' AND pago_id = ANY($1)`,
    [pagoIds],
  );
}

/** Orden de Migao de cada referencia (orden o parte de cuenta). */
export async function ordenesDeReferencias(refs: string[]): Promise<Map<string, string>> {
  const unicas = [...new Set(refs)];
  if (unicas.length === 0) return new Map();
  const r = await pool.query(
    `SELECT o.id AS ref, o.id AS orden_id FROM ordenes o WHERE o.id = ANY($1)
     UNION ALL
     SELECT cp.id AS ref, v.orden_id FROM migao_cuenta_partes cp JOIN ventas v ON v.id = cp.venta_id WHERE cp.id = ANY($1)`,
    [unicas],
  );
  return new Map(r.rows.map((f: any) => [String(f.ref), String(f.orden_id)]));
}

/** Venta de una parte de cuenta dividida (sus filas de caja llevan referencia ventas:<venta>). */
export async function ventaDeParte(parteId: string, client?: Ejecutor): Promise<string | null> {
  const db = client ?? pool;
  const r = await db.query(`SELECT venta_id FROM migao_cuenta_partes WHERE id = $1`, [parteId]);
  return r.rows[0]?.venta_id != null ? String(r.rows[0].venta_id) : null;
}

/** Venta de tienda (Con Sentido) vinculada a una parte de cuenta dividida, si la hay (no anulada). */
export async function ventaTiendaDeParte(parteId: string, client?: Ejecutor): Promise<string | null> {
  const db = client ?? pool;
  const r = await db.query(`SELECT id FROM con_sentido_ventas WHERE parte_id = $1 AND estado <> 'anulada'`, [parteId]);
  return r.rows[0]?.id != null ? String(r.rows[0].id) : null;
}
