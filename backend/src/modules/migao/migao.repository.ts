import { Pool, PoolClient, pool } from "../../shared/db/pool";
import * as conSentidoRepo from "../con_sentido/con_sentido.repository";

type Executor = Pool | PoolClient;

/** Variantes/adicionales elegidos para un ítem de orden, ya "congelados"
 *  (ver orden_item_opciones) — requiere que la query tenga `orden_items`
 *  aliasado como `oi`. Reutilizado por las consultas que Cocina y el mesero
 *  leen para ver el detalle de cada ítem (spec 2026-12-13). */
const SUBQUERY_OPCIONES_ELEGIDAS = `
            (SELECT COALESCE(
                CAST(CONCAT('[', GROUP_CONCAT(JSON_OBJECT(
                  'grupoNombre', oio.grupo_nombre, 'opcionNombre', oio.opcion_nombre,
                  'tipo', oio.tipo, 'precioExtra', oio.precio_extra
                ) SEPARATOR ','), ']') AS JSON),
                JSON_ARRAY()
              )
               FROM orden_item_opciones oio WHERE oio.orden_item_id = oi.id
            )`;

export async function listMesas() {
  const result = await pool.query(
    `SELECT id, zona_id, numero, piso, capacidad, estado, pos_x, pos_y, ancho, alto, activo, administrativa, es_taller, es_domicilio
       FROM mesas ORDER BY piso ASC, numero ASC`,
  );
  return result.rows;
}

/** Crea o reubica una mesa en el plano visual — mismo índice único que ya usa
 *  `getOrCreateMesaPorNumero` (numero+piso, sin zona), así que "dibujar" un
 *  número que un mesero ya creó a mano solo le agrega las coordenadas en vez
 *  de chocar con la restricción única. */
export async function crearMesaConLayout(params: {
  numero: string;
  piso: number;
  capacidad: number;
  posX: number;
  posY: number;
  ancho: number;
  alto: number;
  administrativa: boolean;
  esDomicilio: boolean;
}) {
  const result = await pool.query(
    `INSERT INTO mesas (numero, piso, capacidad, pos_x, pos_y, ancho, alto, activo, administrativa, es_domicilio)
     VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9)
     ON CONFLICT (numero, piso) WHERE zona_id IS NULL
     DO UPDATE SET capacidad = EXCLUDED.capacidad, pos_x = EXCLUDED.pos_x, pos_y = EXCLUDED.pos_y,
                   ancho = EXCLUDED.ancho, alto = EXCLUDED.alto, activo = true,
                   administrativa = EXCLUDED.administrativa, es_domicilio = EXCLUDED.es_domicilio
     RETURNING id, zona_id, numero, piso, capacidad, estado, pos_x, pos_y, ancho, alto, activo, administrativa, es_domicilio`,
    [
      params.numero,
      params.piso,
      params.capacidad,
      params.posX,
      params.posY,
      params.ancho,
      params.alto,
      params.administrativa,
      params.esDomicilio,
    ],
  );
  return result.rows[0];
}

export async function actualizarPosicionMesa(
  id: number,
  params: { posX: number; posY: number; ancho: number; alto: number },
) {
  const result = await pool.query(
    `UPDATE mesas SET pos_x = $2, pos_y = $3, ancho = $4, alto = $5 WHERE id = $1
     RETURNING id, zona_id, numero, piso, capacidad, estado, pos_x, pos_y, ancho, alto, activo, administrativa`,
    [id, params.posX, params.posY, params.ancho, params.alto],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function actualizarDetalleMesa(
  id: number,
  params: {
    numero?: string;
    piso?: number;
    capacidad?: number;
    activo?: boolean;
    administrativa?: boolean;
    esDomicilio?: boolean;
  },
) {
  const result = await pool.query(
    `UPDATE mesas
        SET numero = COALESCE($2, numero),
            piso = COALESCE($3, piso),
            capacidad = COALESCE($4, capacidad),
            activo = COALESCE($5, activo),
            administrativa = COALESCE($6, administrativa),
            es_domicilio = COALESCE($7, es_domicilio)
      WHERE id = $1
      RETURNING id, zona_id, numero, piso, capacidad, estado, pos_x, pos_y, ancho, alto, activo, administrativa, es_domicilio`,
    [
      id,
      params.numero ?? null,
      params.piso ?? null,
      params.capacidad ?? null,
      params.activo ?? null,
      params.administrativa ?? null,
      params.esDomicilio ?? null,
    ],
  );
  return result.rowCount ? result.rows[0] : null;
}

/** Borrado real — falla con FK (23503) si alguna orden (abierta o histórica)
 *  ya referencia esta mesa; el servicio traduce eso a "usa Desactivar". */
export async function eliminarMesa(id: number) {
  const result = await pool.query(`DELETE FROM mesas WHERE id = $1`, [id]);
  return (result.rowCount ?? 0) > 0;
}

/** Get-or-create por número+piso: el mesero solo escribe el número (y opcionalmente
 *  ajusta el piso, por defecto 1), no hace falta configurar mesas antes. El mismo
 *  número puede repetirse en pisos distintos: son mesas físicas distintas. */
export async function getOrCreateMesaPorNumero(numero: string, piso = 1) {
  await pool.query(
    `INSERT INTO mesas (numero, piso) VALUES ($1, $2)
     ON CONFLICT (numero, piso) WHERE zona_id IS NULL DO NOTHING`,
    [numero, piso],
  );
  // es_taller/activo: los necesita migao.service.ts::resolverMesaPorNumero
  // (revisión final, Fix 2) para que crearOrdenController pueda rechazar de
  // entrada la mesa de un taller o una ya desactivada antes de llamar a
  // crearOrden — este SELECT ya corría igual, solo se agregaron columnas.
  const result = await pool.query(
    `SELECT id, numero, piso, administrativa, es_taller, activo FROM mesas WHERE numero = $1 AND piso = $2 AND zona_id IS NULL LIMIT 1`,
    [numero, piso],
  );
  return result.rows[0];
}

/** Mesa dedicada a una reserva de Talleres (módulo `talleres`, Tareas 3+):
 *  vive en `mesas` para reusar órdenes/ítems/inventario tal cual, pero sin
 *  zona ni posición — nunca aparece en el plano normal de Migao (ver el
 *  filtro por `es_taller` en MeseroPage/EditorMesasPage). Se recibe `client`
 *  porque siempre se crea dentro de la transacción de `talleres` que también
 *  crea la reserva. */
export async function crearMesaTaller(params: { numero: string; capacidad: number }, client: PoolClient) {
  const result = await client.query(
    `INSERT INTO mesas (numero, piso, capacidad, estado, activo, administrativa, es_taller)
     VALUES ($1, 1, $2, 'libre', true, false, true)
     RETURNING *`,
    [params.numero, params.capacidad],
  );
  return result.rows[0];
}

/** Solo lo necesario para la guarda del lado del servidor de "no cobrar la
 *  mesa de un taller por el cobro normal de Migao" (ver
 *  migao.service.ts::rechazarSiMesaDeTaller) — no trae la mesa completa
 *  porque ninguno de esos cobros la necesita para nada más. */
export async function esMesaDeTaller(mesaId: number, executor: Executor = pool): Promise<boolean> {
  const result = await executor.query(`SELECT es_taller FROM mesas WHERE id = $1`, [mesaId]);
  return result.rowCount ? Boolean(result.rows[0].es_taller) : false;
}

/** Apaga `activo` dentro de una transacción en curso — usado por
 *  talleres.service.ts::cerrarTaller (revisión final, Fix 2) para dejar,
 *  además del `estado='cerrado'` de la reserva, una señal a nivel de base de
 *  datos de que la mesa del taller quedó permanentemente liquidada. Recibe
 *  `client` (nunca `pool`) porque siempre corre dentro de la misma
 *  transacción que cierra la orden y reparte el dinero: si esa transacción
 *  se revierte, esto se revierte con ella. */
export async function desactivarMesa(mesaId: number, client: PoolClient): Promise<void> {
  await client.query(`UPDATE mesas SET activo = false WHERE id = $1`, [mesaId]);
}

export async function listOrdenesAbiertas() {
  const result = await pool.query(
    `SELECT o.id, o.estado, o.created_at, o.comensal_numero, o.numero_personas, o.mesa_id, o.nombre,
            m.numero AS mesa_numero, m.piso AS mesa_piso, m.es_taller AS mesa_es_taller, c.nombre AS cliente_nombre,
            u.nombre AS mesero_nombre,
            COALESCE(SUM(oi.cantidad * oi.precio_unitario), 0) AS total,
            -- Solo se MUESTRA cuando estado='pagando' (ver frontend) — se
            -- calcula igual sin importar el estado, recalculado en vivo,
            -- nunca guardado aparte. Dos motores posibles, nunca a la vez
            -- para la misma orden: si ya tiene partes (dividir cuenta/pago
            -- parcial), ese pendiente manda; si no, se suma lo que falte de
            -- "productos sueltos" (pagarItems) — items sin cancelar y sin
            -- venta_id (todavía no cobrados).
            (CASE
               WHEN EXISTS (
                 SELECT 1 FROM migao_cuenta_partes cp JOIN ventas v ON v.id = cp.venta_id WHERE v.orden_id = o.id
               )
               THEN (SELECT COALESCE(SUM(cp.monto_debido - COALESCE(
                              (SELECT SUM(p.monto) FROM pagos p WHERE p.parte_id = cp.id), 0)), 0)
                       FROM migao_cuenta_partes cp
                       JOIN ventas v ON v.id = cp.venta_id
                      WHERE v.orden_id = o.id)
               ELSE (SELECT COALESCE(SUM(oi2.cantidad * oi2.precio_unitario), 0)
                       FROM orden_items oi2
                      WHERE oi2.orden_id = o.id AND oi2.estado != 'cancelado' AND oi2.venta_id IS NULL)
             END) AS pendiente_cobro
       FROM ordenes o
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN clientes c ON c.id = o.cliente_id
       LEFT JOIN usuarios u ON u.id = o.mesero_id
       LEFT JOIN orden_items oi ON oi.orden_id = o.id AND oi.estado != 'cancelado'
      WHERE o.estado NOT IN ('cerrada', 'cancelada')
      GROUP BY o.id, o.estado, o.created_at, o.comensal_numero, o.numero_personas, o.mesa_id, o.nombre, m.numero, m.piso, m.es_taller, c.nombre, u.nombre
      ORDER BY o.created_at ASC`,
  );
  return result.rows;
}

/** Registro de órdenes ya cobradas para la pantalla de cobro del Cajero:
 *  separado de `listOrdenesAbiertas` a propósito, para que lo activo y lo ya
 *  cerrado no se mezclen en la misma tabla. Las canceladas viven en su propio
 *  historial aparte (ver listOrdenesHistorialCancelado) — no tiene sentido
 *  mezclar cuentas que nunca generaron un peso con el pago diario real.
 *  Últimas 200 primero. Con `meseroId` se acota a las órdenes creadas por ese
 *  mesero (usado por "mi historial" en Mesero, en vez del historial completo
 *  que ve el Cajero). */
export async function listOrdenesHistorial(meseroId?: string) {
  const result = await pool.query(
    `SELECT o.id, o.estado, o.created_at, o.closed_at, o.comensal_numero, o.numero_personas,
            m.numero AS mesa_numero, m.piso AS mesa_piso, c.nombre AS cliente_nombre,
            u.nombre AS mesero_nombre, MAX(mc.movimiento_id) AS movimiento_id, MAX(mc.metodo_pago) AS metodo_pago,
            COALESCE(SUM(oi.cantidad * oi.precio_unitario), 0) AS total,
            MAX(v.descuento_porcentaje) AS descuento_porcentaje, MAX(v.total) AS total_cobrado,
            MAX(f.numero) AS numero_factura,
            MAX(pe.monto_recibido_efectivo) AS monto_recibido_efectivo, MAX(pe.vuelto_efectivo) AS vuelto_efectivo,
            MAX(adm.monto) AS monto_administrativo
       FROM ordenes o
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN clientes c ON c.id = o.cliente_id
       LEFT JOIN usuarios u ON u.id = o.mesero_id
       LEFT JOIN orden_items oi ON oi.orden_id = o.id AND oi.estado != 'cancelado'
       LEFT JOIN ventas v ON v.orden_id = o.id
       LEFT JOIN facturas f ON f.venta_id = v.id
       -- Subconsulta lateral (siempre da 0 o 1 fila por venta) en vez de un JOIN
       -- directo a movimientos_caja: una cuenta dividida genera varios pagos
       -- para la misma venta, y un JOIN directo multiplicaría las filas de
       -- orden_items en el SUM de arriba, inflando el total. Con 1 solo pago
       -- se puede editar el método (por eso movimiento_id); con más de uno se
       -- muestran combinados (ej. "efectivo+banco") pero no son editables ahí.
       LEFT JOIN LATERAL (
         SELECT
           CASE WHEN COUNT(*) = 1 THEN MAX(inner_mc.id) END AS movimiento_id,
           CASE
             WHEN COUNT(*) = 1 THEN MAX(inner_mc.metodo_pago)
             WHEN COUNT(*) > 1 THEN GROUP_CONCAT(DISTINCT inner_mc.metodo_pago ORDER BY inner_mc.metodo_pago SEPARATOR '+')
           END AS metodo_pago
         FROM movimientos_caja inner_mc
         WHERE inner_mc.referencia_entidad = 'ventas' AND inner_mc.referencia_id = v.id
       ) mc ON true
       -- Solo para auditoría en este historial (nunca en la factura, ver
       -- factura.ts): cuánto entregó el cliente en efectivo y cuánto se le
       -- devolvió — suma todas las líneas 'efectivo' de la venta (una cuenta
       -- dividida/con abonos puede tener más de una).
       LEFT JOIN LATERAL (
         SELECT SUM(inner_p.monto_recibido_efectivo) AS monto_recibido_efectivo,
                SUM(inner_p.vuelto_efectivo) AS vuelto_efectivo
         FROM pagos inner_p
         WHERE inner_p.venta_id = v.id AND inner_p.monto_recibido_efectivo IS NOT NULL
       ) pe ON true
       -- Lo cerrado como pago administrativo (mesa: pagos 'administrativo';
       -- tienda: carritos con pago_administrativo = 1) y lo que entró de verdad
       -- a Caja (mesa + tienda). Subconsultas laterales (1 fila por venta) para
       -- no multiplicar las filas de orden_items en el SUM del total. Una mesa
       -- con abonos reales y el resto cerrado administrativo (2026-10-25)
       -- aparece en los DOS historiales, cada uno con su parte.
       LEFT JOIN LATERAL (
         SELECT COALESCE((SELECT SUM(pa.monto) FROM pagos pa
                           WHERE pa.venta_id = v.id AND pa.metodo_pago = 'administrativo'), 0)
              + COALESCE((SELECT SUM(csa.monto) FROM con_sentido_ventas csa
                            JOIN migao_cuenta_partes cpa ON cpa.id = csa.parte_id
                           WHERE cpa.venta_id = v.id AND csa.pago_administrativo = 1), 0) AS monto,
                (SELECT MAX(pa2.referencia) FROM pagos pa2
                  WHERE pa2.venta_id = v.id AND pa2.metodo_pago = 'administrativo') AS referencia
       ) adm ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS movimientos, COALESCE(SUM(r.monto), 0) AS monto
           FROM movimientos_caja r
          WHERE r.tipo = 'ingreso'
            AND ((r.referencia_entidad = 'ventas' AND r.referencia_id = v.id)
              OR (r.referencia_entidad = 'con_sentido_ventas' AND r.referencia_id IN (
                    SELECT csr.id FROM con_sentido_ventas csr
                      JOIN migao_cuenta_partes cpr ON cpr.id = csr.parte_id
                     WHERE cpr.venta_id = v.id)))
       ) pagado_real ON true
      -- Cajero ($1 = NULL): solo cobradas — las canceladas viven en su propio
      -- historial aparte (ver listOrdenesHistorialCancelado), no tiene sentido
      -- mezclar cuentas que nunca generaron un peso con el pago diario real.
      -- "Mi historial" de un mesero puntual ($1 = su id) sí sigue mostrando
      -- también las que él mismo canceló, como siempre.
      WHERE (($1 IS NULL AND o.estado = 'cerrada')
         OR  ($1 IS NOT NULL AND o.estado IN ('cerrada', 'cancelada') AND o.mesero_id = $1))
        -- Las cuentas cerradas SOLO con pago administrativo no cuentan como
        -- "pago diario": viven en su propio historial (ver
        -- listOrdenesHistorialAdministrativo). Si además tuvieron abonos reales,
        -- sí aparecen acá (por lo que entró de verdad), marcadas con
        -- monto_administrativo > 0.
        AND (COALESCE(adm.monto, 0) = 0 OR pagado_real.movimientos > 0)
      GROUP BY o.id, o.estado, o.created_at, o.closed_at, o.comensal_numero, o.numero_personas, m.numero, m.piso,
               c.nombre, u.nombre
      ORDER BY o.closed_at DESC
      LIMIT 200`,
    [meseroId ?? null],
  );
  return result.rows;
}

/**
 * Historial separado de órdenes canceladas: nunca generaron un peso (no hay
 * venta/factura), así que no tiene sentido mezclarlas con `listOrdenesHistorial`
 * (el pago diario real) — quedan aquí con el detalle completo de qué se había
 * pedido (todos los ítems quedan en estado 'cancelado' al cancelar la orden,
 * ver migao.service.ts::cancelarOrden, por eso NO se filtran acá como sí hace
 * listOrdenesHistorial). Exclusivo de Root/Super Root (ver migao.routes.ts).
 */
export async function listOrdenesHistorialCancelado() {
  const result = await pool.query(
    `SELECT o.id, o.created_at, o.closed_at, o.comensal_numero, o.numero_personas,
            m.numero AS mesa_numero, m.piso AS mesa_piso, u.nombre AS mesero_nombre,
            COALESCE(items.total, 0) AS total, COALESCE(items.detalle, JSON_ARRAY()) AS items
       FROM ordenes o
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN usuarios u ON u.id = o.mesero_id
       LEFT JOIN LATERAL (
         SELECT SUM(oi.cantidad * oi.precio_unitario) AS total,
                -- GROUP_CONCAT: único agregado de MySQL que respeta ORDER BY.
                CAST(CONCAT('[', GROUP_CONCAT(
                  JSON_OBJECT('nombre', p.nombre, 'cantidad', oi.cantidad, 'precioUnitario', oi.precio_unitario)
                  ORDER BY oi.id SEPARATOR ','
                ), ']') AS JSON) AS detalle
           FROM orden_items oi
           JOIN productos p ON p.id = oi.producto_id
          WHERE oi.orden_id = o.id
       ) items ON true
      WHERE o.estado = 'cancelada'
      ORDER BY o.closed_at DESC, o.created_at DESC
      LIMIT 200`,
  );
  return result.rows;
}

/**
 * Historial separado de cuentas cerradas con pago "administrativo": no
 * generan ingreso en Caja General, así que no tiene sentido mezclarlas con
 * `listOrdenesHistorial` (el pago diario real) — quedan aquí con su propia
 * sumatoria. Exclusivo de Root/Super Root (ver migao.routes.ts).
 */
export async function listOrdenesHistorialAdministrativo() {
  const result = await pool.query(
    `SELECT o.id, o.estado, o.created_at, o.closed_at, o.comensal_numero, o.numero_personas,
            m.numero AS mesa_numero, m.piso AS mesa_piso, u.nombre AS mesero_nombre,
            MAX(v.descuento_porcentaje) AS descuento_porcentaje, MAX(v.total) AS total_cobrado,
            MAX(adm.referencia) AS referencia,
            COALESCE(SUM(oi.cantidad * oi.precio_unitario), 0) AS total,
            MAX(f.numero) AS numero_factura,
            MAX(adm.monto) AS monto_administrativo, MAX(pagado_real.monto) AS monto_pagado_real
       FROM ordenes o
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN usuarios u ON u.id = o.mesero_id
       LEFT JOIN orden_items oi ON oi.orden_id = o.id AND oi.estado != 'cancelado'
       JOIN ventas v ON v.orden_id = o.id
       LEFT JOIN facturas f ON f.venta_id = v.id
       -- Lo cerrado como pago administrativo (mesa: pagos 'administrativo';
       -- tienda: carritos con pago_administrativo = 1) y lo que entró de verdad
       -- a Caja (mesa + tienda). Subconsultas laterales (1 fila por venta) para
       -- no multiplicar las filas de orden_items en el SUM del total. Una mesa
       -- con abonos reales y el resto cerrado administrativo (2026-10-25)
       -- aparece en los DOS historiales, cada uno con su parte.
       LEFT JOIN LATERAL (
         SELECT COALESCE((SELECT SUM(pa.monto) FROM pagos pa
                           WHERE pa.venta_id = v.id AND pa.metodo_pago = 'administrativo'), 0)
              + COALESCE((SELECT SUM(csa.monto) FROM con_sentido_ventas csa
                            JOIN migao_cuenta_partes cpa ON cpa.id = csa.parte_id
                           WHERE cpa.venta_id = v.id AND csa.pago_administrativo = 1), 0) AS monto,
                (SELECT MAX(pa2.referencia) FROM pagos pa2
                  WHERE pa2.venta_id = v.id AND pa2.metodo_pago = 'administrativo') AS referencia
       ) adm ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS movimientos, COALESCE(SUM(r.monto), 0) AS monto
           FROM movimientos_caja r
          WHERE r.tipo = 'ingreso'
            AND ((r.referencia_entidad = 'ventas' AND r.referencia_id = v.id)
              OR (r.referencia_entidad = 'con_sentido_ventas' AND r.referencia_id IN (
                    SELECT csr.id FROM con_sentido_ventas csr
                      JOIN migao_cuenta_partes cpr ON cpr.id = csr.parte_id
                     WHERE cpr.venta_id = v.id)))
       ) pagado_real ON true
      WHERE o.estado = 'cerrada' AND adm.monto > 0
      GROUP BY o.id, o.estado, o.created_at, o.closed_at, o.comensal_numero, o.numero_personas, m.numero, m.piso,
               u.nombre
      ORDER BY o.closed_at DESC
      LIMIT 200`,
  );
  return result.rows;
}

/**
 * Cuánto entró de Migao por día y método de pago, tomado directamente de
 * `movimientos_caja` (no de `ordenes`/`ventas`): así una cuenta dividida entre
 * efectivo y banco queda repartida correctamente en cada bolsa (el historial
 * de órdenes solo muestra un método "combinado" por fila, no sirve para
 * sumar). Excluye "administrativo" solo porque esas cuentas nunca generan
 * fila aquí. Día calendario en hora de Bogotá, igual que el resto de
 * consultas por día de la app (ver analytics.repository.ts).
 */
export async function getResumenDiarioIngresos(limiteDias = 60) {
  const result = await pool.query(
    `SELECT DATE_FORMAT(mc.created_at, '%Y-%m-%d') AS fecha,
            COALESCE(SUM(CASE WHEN mc.metodo_pago = 'efectivo' THEN mc.monto END), 0) AS efectivo,
            COALESCE(SUM(CASE WHEN mc.metodo_pago = 'banco' THEN mc.monto END), 0) AS banco
       FROM movimientos_caja mc
       JOIN modulos m ON m.id = mc.modulo_origen_id
      WHERE m.slug = 'migao' AND mc.tipo = 'ingreso'
      GROUP BY 1
      ORDER BY 1 DESC
      LIMIT $1`,
    [limiteDias],
  );
  return result.rows;
}

/**
 * Ingresos registrados a mano desde Caja con origen "Migao (POS)" (ej. una venta
 * que no pasó por el flujo normal de crear/cerrar una orden). Se excluyen los que
 * ya tienen `referencia_entidad = 'ventas'` porque esos SÍ vienen de una orden
 * cerrada normal y ya aparecen en `listOrdenesHistorial` — si no se excluyeran,
 * la misma venta se vería duplicada. Solo para el historial del Cajero, no tiene
 * sentido acotarlo por mesero (un ingreso manual no tiene mesero asociado).
 */
export async function listIngresosManualesMigao() {
  const result = await pool.query(
    `SELECT mc.id, mc.monto, mc.motivo, mc.metodo_pago, mc.created_at, u.nombre AS usuario_nombre
       FROM movimientos_caja mc
       JOIN modulos m ON m.id = mc.modulo_origen_id
       LEFT JOIN usuarios u ON u.id = mc.usuario_id
      WHERE m.slug = 'migao' AND mc.tipo = 'ingreso'
        AND NOT (mc.referencia_entidad <=> 'ventas')
      ORDER BY mc.created_at DESC
      LIMIT 200`,
  );
  return result.rows;
}

export async function crearOrden(
  meseroId: string,
  mesaId: number,
  clienteId?: string,
  numeroPersonas?: number,
  executor: Executor = pool,
) {
  const result = await executor.query(
    `INSERT INTO ordenes (mesa_id, mesero_id, cliente_id, numero_personas, comensal_numero)
     VALUES ($1, $2, $3, $4, nextval('comensal_seq')) RETURNING *`,
    [mesaId, meseroId, clienteId ?? null, numeroPersonas ?? null],
  );
  return result.rows[0];
}

/** `sin_stock`/`bajo_stock` se calculan en vivo contra la receta de cada
 *  producto (migao_producto_ingredientes) — nunca se guardan aparte, así
 *  nunca se pueden desincronizar del stock real. `sin_stock` = ya no
 *  alcanza para preparar ni 1 unidad más de algún ingrediente; `bajo_stock`
 *  = algún ingrediente ya cruzó su stock mínimo (mismo criterio que la
 *  página de Inventario), pero todavía alcanza para al menos 1 más. Un
 *  producto sin receta nunca sale marcado (no depende de inventario).
 *  `ingredientesLimitantes` trae CUÁL(ES) ingrediente(s) son el problema —
 *  un producto puede tener varios en su receta, y el que le falta stock no
 *  siempre es el más obvio a simple vista (ver SelectorProductoModal.tsx). */
export async function listProductosMigao() {
  const result = await pool.query(
    `SELECT p.id, p.nombre, p.precio, p.categoria_id, p.descripcion, p.es_para_llevar, cp.nombre AS categoria_nombre,
            -- Grupos de variantes/adicionales asignados a este producto, con
            -- sus opciones vigentes — el mesero elige entre esto al agregarlo
            -- a la orden (ver SelectorProductoModal.tsx, spec 2026-12-13).
            (SELECT COALESCE(
                CAST(CONCAT('[', GROUP_CONCAT(JSON_OBJECT(
                  'id', g.id, 'nombre', g.nombre, 'tipo', g.tipo,
                  'opciones', (
                    SELECT COALESCE(
                      CAST(CONCAT('[', GROUP_CONCAT(
                        JSON_OBJECT('id', o.id, 'nombre', o.nombre, 'precioExtra', o.precio_extra)
                        ORDER BY o.orden ASC SEPARATOR ','
                      ), ']') AS JSON),
                      JSON_ARRAY()
                    )
                      FROM opciones_grupo o WHERE o.grupo_id = g.id AND o.activo = true
                  )
                ) ORDER BY pgo.orden ASC SEPARATOR ','), ']') AS JSON),
                JSON_ARRAY()
              )
               FROM producto_grupos_opciones pgo
               JOIN grupos_opciones g ON g.id = pgo.grupo_id AND g.activo = true
              WHERE pgo.producto_id = p.id
            ) AS grupos_opciones,
            EXISTS (
              SELECT 1 FROM migao_producto_ingredientes pi
                JOIN migao_inventario_productos ip ON ip.id = pi.inventario_producto_id
               WHERE pi.producto_id = p.id AND ip.stock_unidades < pi.cantidad_por_unidad
            ) AS sin_stock,
            EXISTS (
              SELECT 1 FROM migao_producto_ingredientes pi
                JOIN migao_inventario_productos ip ON ip.id = pi.inventario_producto_id
               WHERE pi.producto_id = p.id AND ip.stock_minimo_unidades IS NOT NULL
                 AND ip.stock_unidades <= ip.stock_minimo_unidades
            ) AS bajo_stock,
            (SELECT CAST(CONCAT('[', GROUP_CONCAT(JSON_OBJECT(
                       'nombre', ip.nombre,
                       'stockUnidades', ip.stock_unidades,
                       'unidadMedida', ip.unidad_medida,
                       'sinStock', ip.stock_unidades < pi.cantidad_por_unidad
                     ) ORDER BY ip.nombre SEPARATOR ','), ']') AS JSON)
               FROM migao_producto_ingredientes pi
               JOIN migao_inventario_productos ip ON ip.id = pi.inventario_producto_id
              WHERE pi.producto_id = p.id
                AND (
                  ip.stock_unidades < pi.cantidad_por_unidad
                  OR (ip.stock_minimo_unidades IS NOT NULL AND ip.stock_unidades <= ip.stock_minimo_unidades)
                )
            ) AS ingredientes_limitantes
       FROM productos p
       JOIN modulos m ON m.id = p.modulo_id
       LEFT JOIN categorias_producto cp ON cp.id = p.categoria_id
      WHERE m.slug = 'migao' AND p.activo = true
      ORDER BY cp.nombre IS NULL, cp.nombre ASC, p.nombre ASC`,
  );
  return result.rows;
}

/** Solo los productos marcados como cargo de "para llevar" — para el picker
 *  que usa el Cajero en cobro (ver agregarCargoParaLlevar). */
export async function listProductosParaLlevar() {
  const result = await pool.query(
    `SELECT p.id, p.nombre, p.precio, p.categoria_id, p.descripcion, p.es_para_llevar, cp.nombre AS categoria_nombre
       FROM productos p
       JOIN modulos m ON m.id = p.modulo_id
       LEFT JOIN categorias_producto cp ON cp.id = p.categoria_id
      WHERE m.slug = 'migao' AND p.activo = true AND p.es_para_llevar = true
      ORDER BY p.nombre ASC`,
  );
  return result.rows;
}

export async function getProductoMigaoById(id: string) {
  const result = await pool.query(
    `SELECT id, nombre, precio, categoria_id, descripcion, es_para_llevar, activo FROM productos WHERE id = $1`,
    [id],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function crearProductoMigao(params: {
  nombre: string;
  precio: number;
  costo: number;
  unidadMedida: string;
  categoriaId?: number;
  descripcion?: string;
  esParaLlevar: boolean;
  emplatadoId?: string | null;
}) {
  const result = await pool.query(
    `INSERT INTO productos (nombre, modulo_id, precio, costo, unidad_medida, categoria_id, descripcion, es_para_llevar, emplatado_id)
     VALUES ($1, (SELECT id FROM modulos WHERE slug = 'migao'), $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, nombre, precio, costo, unidad_medida, categoria_id, descripcion, activo, es_para_llevar, emplatado_id`,
    [
      params.nombre,
      params.precio,
      params.costo,
      params.unidadMedida,
      params.categoriaId ?? null,
      params.descripcion ?? null,
      params.esParaLlevar,
      params.emplatadoId ?? null,
    ],
  );
  return result.rows[0];
}

/** Listado completo (activos e inactivos) para la pantalla de administración del menú. */
/** Incluye, por producto, la receta de ingredientes de inventario que
 *  consume (para mostrarla como descripción ligera en la vista de Menú) —
 *  '[]' si no tiene ninguno asociado. */
export async function listProductosMigaoAdmin() {
  const result = await pool.query(
    `SELECT p.id, p.nombre, p.precio, p.costo, p.unidad_medida, p.imagen_url, p.categoria_id,
            p.descripcion, cp.nombre AS categoria_nombre, p.activo, p.es_para_llevar,
            p.emplatado_id, e.nombre AS emplatado_nombre, e.receta_id, r.titulo AS receta_titulo,
            -- GROUP_CONCAT ignora los NULL (producto sin receta → NULL → []).
            COALESCE(
              CAST(CONCAT('[', GROUP_CONCAT(
                CASE WHEN mpi.id IS NOT NULL THEN JSON_OBJECT(
                  'nombre', ip.nombre,
                  'cantidadPorUnidad', mpi.cantidad_por_unidad,
                  'unidadMedida', ip.unidad_medida
                ) END SEPARATOR ','
              ), ']') AS JSON),
              JSON_ARRAY()
            ) AS ingredientes
       FROM productos p
       JOIN modulos m ON m.id = p.modulo_id
       LEFT JOIN categorias_producto cp ON cp.id = p.categoria_id
       LEFT JOIN migao_producto_ingredientes mpi ON mpi.producto_id = p.id
       LEFT JOIN migao_inventario_productos ip ON ip.id = mpi.inventario_producto_id
       LEFT JOIN recetario_emplatados e ON e.id = p.emplatado_id
       LEFT JOIN recetario_recetas r ON r.id = e.receta_id
      WHERE m.slug = 'migao'
      GROUP BY p.id, cp.nombre, e.nombre, e.receta_id, r.titulo
      ORDER BY cp.nombre IS NULL, cp.nombre ASC, p.nombre ASC`,
  );
  return result.rows;
}

/** Catálogo completo de grupos de variantes/adicionales, reutilizable entre
 *  productos (ej. "Sabores de helado" se crea una vez y se asigna a todos
 *  los postres que lo necesiten — spec 2026-12-13). */
export async function listGruposOpciones() {
  const result = await pool.query(
    `SELECT g.id, g.nombre, g.tipo,
            COALESCE(
              CAST(CONCAT('[', GROUP_CONCAT(
                CASE WHEN o.id IS NOT NULL THEN JSON_OBJECT('id', o.id, 'nombre', o.nombre, 'precioExtra', o.precio_extra) END
                ORDER BY o.orden ASC SEPARATOR ','
              ), ']') AS JSON),
              JSON_ARRAY()
            ) AS opciones
       FROM grupos_opciones g
       LEFT JOIN opciones_grupo o ON o.grupo_id = g.id AND o.activo = true
      WHERE g.activo = true
      GROUP BY g.id
      ORDER BY g.nombre ASC`,
  );
  return result.rows;
}

export async function crearGrupoOpciones(
  nombre: string,
  tipo: string,
  opciones: { nombre: string; precioExtra: number }[],
) {
  const grupoResult = await pool.query(
    `INSERT INTO grupos_opciones (nombre, tipo) VALUES ($1, $2) RETURNING id, nombre, tipo`,
    [nombre, tipo],
  );
  const grupo = grupoResult.rows[0];
  const opcionesCreadas = [];
  for (const [idx, o] of opciones.entries()) {
    const opcionResult = await pool.query(
      `INSERT INTO opciones_grupo (grupo_id, nombre, precio_extra, orden) VALUES ($1, $2, $3, $4)
       RETURNING id, nombre, precio_extra`,
      [grupo.id, o.nombre, o.precioExtra, idx],
    );
    opcionesCreadas.push(opcionResult.rows[0]);
  }
  return { ...grupo, opciones: opcionesCreadas };
}

/** Reemplaza nombre + tipo + opciones completas de un grupo — igual que la
 *  receta de ingredientes de un producto, se guarda todo de una vez, no fila
 *  por fila. Cambiar el `tipo` no afecta pedidos ya hechos: cada opción
 *  elegida en una orden guarda su propio `tipo` como copia en
 *  orden_item_opciones al momento de agregarse (ver resolverOpcionesElegidas
 *  en migao.service.ts), no depende de una consulta en vivo a este grupo. */
export async function actualizarGrupoOpciones(
  grupoId: string,
  nombre: string,
  tipo: string,
  opciones: { nombre: string; precioExtra: number }[],
) {
  const result = await pool.query(
    `UPDATE grupos_opciones SET nombre = $2, tipo = $3 WHERE id = $1 RETURNING id, nombre, tipo`,
    [grupoId, nombre, tipo],
  );
  if (!result.rowCount) return null;
  await pool.query(`DELETE FROM opciones_grupo WHERE grupo_id = $1`, [grupoId]);
  const opcionesCreadas = [];
  for (const [idx, o] of opciones.entries()) {
    const opcionResult = await pool.query(
      `INSERT INTO opciones_grupo (grupo_id, nombre, precio_extra, orden) VALUES ($1, $2, $3, $4)
       RETURNING id, nombre, precio_extra`,
      [grupoId, o.nombre, o.precioExtra, idx],
    );
    opcionesCreadas.push(opcionResult.rows[0]);
  }
  return { ...result.rows[0], opciones: opcionesCreadas };
}

/** "Eliminar" un grupo del catálogo es desactivarlo, nunca borrarlo físico —
 *  puede estar referenciado por productos y por pedidos ya hechos (ver
 *  orden_item_opciones, que guarda su propia copia del nombre/precio y no
 *  depende de que el grupo siga existiendo). */
export async function desactivarGrupoOpciones(grupoId: string) {
  await pool.query(`UPDATE grupos_opciones SET activo = false WHERE id = $1`, [grupoId]);
}

export async function listGruposDeProducto(productoId: string) {
  const result = await pool.query(
    `SELECT grupo_id FROM producto_grupos_opciones WHERE producto_id = $1 ORDER BY orden ASC`,
    [productoId],
  );
  return result.rows.map((r) => r.grupo_id as string);
}

export async function reemplazarGruposDeProducto(client: PoolClient, productoId: string, grupoIds: string[]) {
  await client.query(`DELETE FROM producto_grupos_opciones WHERE producto_id = $1`, [productoId]);
  for (const [idx, grupoId] of grupoIds.entries()) {
    await client.query(
      `INSERT INTO producto_grupos_opciones (producto_id, grupo_id, orden) VALUES ($1, $2, $3)`,
      [productoId, grupoId, idx],
    );
  }
}

/** Opciones reales (nombre, tipo y precio_extra VIGENTE) de los ids que
 *  mandó el mesero al agregar un ítem — el service suma `precio_extra` desde
 *  acá para calcular el recargo, nunca confía en un precio mandado por el
 *  cliente (spec 2026-12-13). */
export async function getOpcionesPorIds(ids: string[], executor: Executor = pool) {
  if (ids.length === 0) return [];
  const result = await executor.query(
    `SELECT o.id, o.nombre AS opcion_nombre, o.precio_extra, g.nombre AS grupo_nombre, g.tipo
       FROM opciones_grupo o
       JOIN grupos_opciones g ON g.id = o.grupo_id
      WHERE o.id IN ($1)`,
    [ids],
  );
  return result.rows;
}

/** Guarda, ya "congeladas", las opciones elegidas para un ítem recién creado
 *  (ver getOpcionesPorIds) — un cambio posterior al grupo/opción en el
 *  catálogo no debe alterar lo que ya se pidió. */
export async function insertarOpcionesDeItem(
  executor: Executor,
  ordenItemId: number,
  opciones: { opcionId: string; grupoNombre: string; opcionNombre: string; tipo: string; precioExtra: number }[],
) {
  for (const o of opciones) {
    await executor.query(
      `INSERT INTO orden_item_opciones (orden_item_id, opcion_id, grupo_nombre, opcion_nombre, tipo, precio_extra)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [ordenItemId, o.opcionId, o.grupoNombre, o.opcionNombre, o.tipo, o.precioExtra],
    );
  }
}

export async function listCategoriasProducto() {
  const result = await pool.query(`SELECT id, nombre FROM categorias_producto ORDER BY nombre ASC`);
  return result.rows;
}

export async function crearCategoriaProducto(nombre: string) {
  const result = await pool.query(
    `INSERT INTO categorias_producto (nombre) VALUES ($1) RETURNING id, nombre`,
    [nombre],
  );
  return result.rows[0];
}

export async function actualizarImagenProductoMigao(id: string, imagenUrl: string) {
  const result = await pool.query(
    `UPDATE productos SET imagen_url = $2 WHERE id = $1
     RETURNING id, nombre, precio, costo, unidad_medida, imagen_url, categoria_id, descripcion, activo`,
    [id, imagenUrl],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function actualizarProductoMigao(
  id: string,
  data: {
    nombre?: string;
    precio?: number;
    costo?: number;
    unidadMedida?: string;
    categoriaId?: number | null;
    descripcion?: string;
    activo?: boolean;
    esParaLlevar?: boolean;
    emplatadoId?: string | null;
  },
) {
  const result = await pool.query(
    `UPDATE productos SET
       nombre = COALESCE($2, nombre),
       precio = COALESCE($3, precio),
       costo = COALESCE($4, costo),
       unidad_medida = COALESCE($5, unidad_medida),
       categoria_id = COALESCE($6, categoria_id),
       descripcion = COALESCE($7, descripcion),
       activo = COALESCE($8, activo),
       es_para_llevar = COALESCE($9, es_para_llevar)
     WHERE id = $1
     RETURNING id, nombre, precio, costo, unidad_medida, imagen_url, categoria_id, descripcion, activo, es_para_llevar`,
    [
      id,
      data.nombre ?? null,
      data.precio ?? null,
      data.costo ?? null,
      data.unidadMedida ?? null,
      data.categoriaId ?? null,
      data.descripcion ?? null,
      data.activo ?? null,
      data.esParaLlevar ?? null,
    ],
  );
  if (!result.rowCount) return null;
  // Aparte del UPDATE de arriba: a diferencia de los demás campos, "quitar
  // la presentación asignada" (emplatadoId: null) es una operación válida y
  // distinta de "no tocar este campo" (emplatadoId: undefined) — COALESCE no
  // alcanza a distinguir esos dos casos.
  if (data.emplatadoId !== undefined) {
    await pool.query(`UPDATE productos SET emplatado_id = $2 WHERE id = $1`, [id, data.emplatadoId]);
  }
  const actualizado = await pool.query(
    `SELECT id, nombre, precio, costo, unidad_medida, imagen_url, categoria_id, descripcion, activo, es_para_llevar, emplatado_id
       FROM productos WHERE id = $1`,
    [id],
  );
  return actualizado.rows[0];
}

/** Cola de cocina: ítems de órdenes activas que aún no han sido servidos. */
export async function listItemsCocina() {
  const result = await pool.query(
    `SELECT oi.id, oi.orden_id, oi.cantidad, oi.estado, oi.listo_cocina, oi.created_at, oi.observaciones,
            p.nombre AS producto_nombre, p.descripcion AS producto_descripcion,
            e.receta_id, p.emplatado_id, e.nombre AS emplatado_nombre, e.imagen_url AS emplatado_imagen_url, e.guia AS emplatado_guia,
            m.numero AS mesa_numero, m.piso AS mesa_piso,
            u.nombre AS mesero_nombre,
            ${SUBQUERY_OPCIONES_ELEGIDAS} AS opciones_elegidas
       FROM orden_items oi
       JOIN productos p ON p.id = oi.producto_id
       JOIN ordenes o ON o.id = oi.orden_id
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN usuarios u ON u.id = o.mesero_id
       LEFT JOIN recetario_emplatados e ON e.id = p.emplatado_id
      WHERE oi.estado IN ('pendiente', 'preparando')
        AND o.estado NOT IN ('cerrada', 'cancelada')
        -- Los cargos "para llevar" (envases) los agrega el Cajero al cobrar,
        -- no son comida que Cocina deba preparar.
        AND p.es_para_llevar = false
      ORDER BY oi.created_at ASC`,
  );
  return result.rows;
}

/**
 * Historial de "despachados" para Cocina: ítems que Cocina ya dejó listos (estado
 * listo o servido), sin importar si el mesero ya los marcó entregados. No hay una
 * columna de "cuándo pasó a listo" en el esquema, así que se ordena por
 * `created_at` del ítem (cuándo se agregó a la orden) — aproximación razonable
 * dado que no se justifica una migración solo para esta pantalla de consulta.
 */
export async function listItemsDespachados() {
  const result = await pool.query(
    `SELECT oi.id, oi.orden_id, oi.cantidad, oi.estado, oi.listo_cocina, oi.created_at, oi.observaciones,
            p.nombre AS producto_nombre, m.numero AS mesa_numero, m.piso AS mesa_piso,
            u.nombre AS mesero_nombre,
            ${SUBQUERY_OPCIONES_ELEGIDAS} AS opciones_elegidas
       FROM orden_items oi
       JOIN productos p ON p.id = oi.producto_id
       JOIN ordenes o ON o.id = oi.orden_id
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN usuarios u ON u.id = o.mesero_id
      WHERE oi.estado IN ('listo', 'servido')
      ORDER BY oi.created_at DESC
      LIMIT 300`,
  );
  return result.rows;
}

/**
 * Cocina empieza a preparar TODA la orden de una vez: todo lo pendiente pasa a
 * preparando. Los cargos "para llevar" (envases) quedan afuera: nunca pasan
 * por Cocina (ver el mismo filtro en listItemsCocina), así que tampoco deben
 * entrar a este flujo de preparando/check/listo — si entraran, Cocina nunca
 * podría marcarles el check (ni siquiera los ve) y marcarOrdenLista quedaría
 * bloqueada para siempre esperando un check que nadie puede poner.
 */
export async function empezarPreparar(ordenId: string, executor: Executor = pool) {
  const result = await executor.query(
    `UPDATE orden_items
        SET estado = 'preparando'
      WHERE orden_id = $1
        AND estado = 'pendiente'
        AND producto_id IN (SELECT id FROM productos WHERE es_para_llevar = false)
      RETURNING *`,
    [ordenId],
  );
  return result.rows;
}

/** Check individual del cocinero para un producto, mientras la orden está en preparando. */
export async function setCheckItem(itemId: string, listoCocina: boolean) {
  const result = await pool.query(
    `UPDATE orden_items SET listo_cocina = $2 WHERE id = $1 AND estado = 'preparando' RETURNING *`,
    [itemId, listoCocina],
  );
  return result.rows[0];
}

/** Marca TODA la orden como lista: solo debe llamarse cuando ya se validó que todo está checkeado. */
export async function marcarItemsListos(ordenId: string, executor: Executor = pool) {
  const result = await executor.query(
    `UPDATE orden_items SET estado = 'listo' WHERE orden_id = $1 AND estado = 'preparando' RETURNING *`,
    [ordenId],
  );
  return result.rows;
}

/**
 * Ítems visibles para el mesero: pendiente/preparando/listo de órdenes activas
 * (todo lo que no sea servido/cancelado). El frontend hace polling de esto para
 * detectar cuándo cocina cambia un ítem a preparando/listo y notificar con sonido.
 */
export async function listItemsActivos() {
  const result = await pool.query(
    `SELECT oi.id, oi.orden_id, oi.cantidad, oi.estado, oi.created_at,
            p.nombre AS producto_nombre, m.numero AS mesa_numero, m.piso AS mesa_piso, o.comensal_numero,
            u.nombre AS mesero_nombre
       FROM orden_items oi
       JOIN productos p ON p.id = oi.producto_id
       JOIN ordenes o ON o.id = oi.orden_id
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN usuarios u ON u.id = o.mesero_id
      WHERE oi.estado IN ('pendiente', 'preparando', 'listo')
        AND o.estado NOT IN ('cerrada', 'cancelada')
      ORDER BY oi.created_at ASC`,
  );
  return result.rows;
}

export async function getItemById(itemId: string) {
  const result = await pool.query(`SELECT * FROM orden_items WHERE id = $1`, [itemId]);
  return result.rowCount ? result.rows[0] : null;
}

export async function updateItemEstado(itemId: string, estado: string, executor: Executor = pool) {
  const result = await executor.query(`UPDATE orden_items SET estado = $2 WHERE id = $1 RETURNING *`, [
    itemId,
    estado,
  ]);
  return result.rows[0];
}

/**
 * Editar la cantidad regresa el ítem a "pendiente" (aunque ya estuviera
 * preparando/listo/servido) y le quita el check: cocina necesita volver a verlo,
 * prepararlo y marcarlo de nuevo, y el mesero recibe notificación cuando cocina
 * lo procese otra vez.
 */
export async function updateItemCantidad(
  itemId: string,
  cantidad: number,
  observaciones: string | undefined,
  executor: Executor = pool,
) {
  const result = await executor.query(
    `UPDATE orden_items
        SET cantidad = $2, estado = 'pendiente', listo_cocina = false, observaciones = COALESCE($3, observaciones)
      WHERE id = $1 RETURNING *`,
    [itemId, cantidad, observaciones ?? null],
  );
  return result.rows[0];
}

/** Solo ajusta la cantidad, sin tocar estado/listo_cocina/observaciones — a
 *  diferencia de updateItemCantidad (que resetea a 'pendiente' porque asume
 *  que el mesero está corrigiendo el pedido), esto se usa para dejarle lo
 *  que quede pendiente a un ítem que se está partiendo para cobrar solo una
 *  parte (ver pagarItems en migao.service.ts) — el resto sigue exactamente
 *  como estaba, en cocina o ya servido. */
export async function reducirCantidadItem(itemId: number, nuevaCantidad: number, executor: Executor = pool) {
  const result = await executor.query(
    `UPDATE orden_items SET cantidad = $2 WHERE id = $1 RETURNING *`,
    [itemId, nuevaCantidad],
  );
  return result.rows[0];
}

/** Crea una fila NUEVA para la porción que se está cobrando ahora de un
 *  ítem con más cantidad de la que se paga (ver pagarItems) — copia
 *  producto/precio/estado/preparación tal cual del ítem original, solo con
 *  la cantidad que corresponde a este cobro.
 *
 *  NOTA: no copia las filas de orden_item_opciones del ítem original — el
 *  cobro queda correcto igual (precio_unitario ya trae el recargo de
 *  adicionales incluido), solo se pierde el detalle de qué variante/
 *  adicional se eligió si alguien mira el historial de esta fila partida
 *  específicamente. Simplificación a propósito: cocina ya vio el detalle
 *  completo antes de que esto se parta (la división solo pasa al cobrar). */
export async function duplicarItemParaPago(
  original: { orden_id: string; producto_id: string; precio_unitario: string; estado: string; listo_cocina: boolean; observaciones: string | null },
  cantidad: number,
  executor: Executor = pool,
) {
  const result = await executor.query(
    `INSERT INTO orden_items (orden_id, producto_id, cantidad, precio_unitario, estado, listo_cocina, observaciones)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      original.orden_id,
      original.producto_id,
      cantidad,
      original.precio_unitario,
      original.estado,
      original.listo_cocina,
      original.observaciones,
    ],
  );
  return result.rows[0];
}

export async function agregarItem(
  ordenId: string,
  productoId: string,
  cantidad: number,
  precioUnitario: number,
  observaciones?: string,
  executor: Executor = pool,
) {
  const result = await executor.query(
    `INSERT INTO orden_items (orden_id, producto_id, cantidad, precio_unitario, observaciones)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [ordenId, productoId, cantidad, precioUnitario, observaciones ?? null],
  );
  return result.rows[0];
}

export async function insertHistorial(
  executor: Executor,
  params: {
    ordenId: string;
    ordenItemId?: number;
    accion:
      | "item_agregado"
      | "item_editado"
      | "item_cancelado"
      | "item_entregado"
      | "item_preparando"
      | "item_listo";
    detalle?: Record<string, unknown>;
    usuarioId: string;
  },
) {
  await executor.query(
    `INSERT INTO orden_historial (orden_id, orden_item_id, accion, detalle, usuario_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      params.ordenId,
      params.ordenItemId ?? null,
      params.accion,
      params.detalle ? JSON.stringify(params.detalle) : null,
      params.usuarioId,
    ],
  );
}

export async function getHistorialPorOrden(ordenId: string) {
  const result = await pool.query(
    `SELECT h.id, h.orden_item_id, h.accion, h.detalle, h.created_at, u.nombre AS usuario_nombre,
            p.nombre AS producto_nombre
       FROM orden_historial h
       LEFT JOIN usuarios u ON u.id = h.usuario_id
       LEFT JOIN orden_items oi ON oi.id = h.orden_item_id
       LEFT JOIN productos p ON p.id = oi.producto_id
      WHERE h.orden_id = $1
      ORDER BY h.created_at DESC`,
    [ordenId],
  );
  return result.rows;
}

export async function getOrdenById(ordenId: string, executor: Executor = pool, forUpdate = false) {
  const result = await executor.query(
    `SELECT * FROM ordenes WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`,
    [ordenId],
  );
  return result.rowCount ? result.rows[0] : null;
}

/** Cambia la mesa de una orden ya creada (ej. los comensales se cambiaron de
 *  mesa a mitad del pedido). No toca nada más de la orden. */
export async function actualizarMesaOrden(
  ordenId: string,
  mesaId: number,
  nombre: string | undefined,
  executor: Executor = pool,
) {
  // COALESCE dejar el nombre igual si no viene uno nuevo (mismo criterio que
  // el resto de "editar" de la app, ej. categoria_id en inventario): no hay
  // forma de borrar el nombre una vez puesto desde acá, solo reemplazarlo.
  const result = await executor.query(
    `UPDATE ordenes SET mesa_id = $2, nombre = COALESCE($3, nombre) WHERE id = $1 RETURNING *`,
    [ordenId, mesaId, nombre ?? null],
  );
  return result.rows[0];
}

/** Pone/cambia/borra el nombre de una orden ya creada, sin tocar la mesa —
 *  a diferencia de actualizarMesaOrden, acá "" sí borra el nombre (se manda
 *  siempre, nunca se omite). Usado desde Caja Migao. */
export async function actualizarNombreOrden(ordenId: string, nombre: string, executor: Executor = pool) {
  const result = await executor.query(`UPDATE ordenes SET nombre = $2 WHERE id = $1 RETURNING *`, [
    ordenId,
    nombre || null,
  ]);
  return result.rowCount ? result.rows[0] : null;
}

export async function getItemsPorOrden(ordenId: string, executor: Executor = pool) {
  const result = await executor.query(
    `SELECT oi.*, p.nombre AS producto_nombre, p.es_para_llevar,
            ${SUBQUERY_OPCIONES_ELEGIDAS} AS opciones_elegidas
       FROM orden_items oi
       JOIN productos p ON p.id = oi.producto_id
      WHERE oi.orden_id = $1
      ORDER BY oi.created_at ASC`,
    [ordenId],
  );
  return result.rows;
}

/** Punto único donde una orden queda "completamente pagada" (cobro simple,
 *  cuenta dividida, abonos, cobro administrativo — ver todos los call sites
 *  en migao.service.ts) — si su mesa es `es_domicilio`, todavía no se cierra
 *  de verdad: queda 'pendiente_entrega' para que Cocina la siga viendo igual
 *  que antes, hasta que Caja confirme la entrega aparte (ver
 *  confirmarEntregaDomicilio). Una mesa normal cierra de una, como siempre. */
export async function cerrarOrdenEstado(client: PoolClient, ordenId: string): Promise<"cerrada" | "pendiente_entrega"> {
  const mesaResult = await client.query(
    `SELECT m.es_domicilio FROM ordenes o LEFT JOIN mesas m ON m.id = o.mesa_id WHERE o.id = $1`,
    [ordenId],
  );
  const esDomicilio = mesaResult.rowCount ? Boolean(mesaResult.rows[0].es_domicilio) : false;
  if (esDomicilio) {
    await client.query(`UPDATE ordenes SET estado = 'pendiente_entrega' WHERE id = $1`, [ordenId]);
    return "pendiente_entrega";
  }
  await client.query(`UPDATE ordenes SET estado = 'cerrada', closed_at = now() WHERE id = $1`, [ordenId]);
  return "cerrada";
}

/** Confirma que un pedido de domicilio ya pagado (estado 'pendiente_entrega')
 *  de verdad se entregó — recién acá cierra la orden y libera la mesa. El
 *  WHERE estado = 'pendiente_entrega' es la guarda: si la orden no está en
 *  ese estado (ya cerrada, o nunca fue de domicilio), no hace nada y el
 *  service lo traduce en un error. */
export async function confirmarEntregaDomicilio(ordenId: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE ordenes SET estado = 'cerrada', closed_at = now() WHERE id = $1 AND estado = 'pendiente_entrega'`,
    [ordenId],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function cancelarOrdenEstado(client: PoolClient, ordenId: string) {
  await client.query(`UPDATE ordenes SET estado = 'cancelada', closed_at = now() WHERE id = $1`, [ordenId]);
}

export async function crearVenta(
  client: PoolClient,
  params: {
    clienteId: string | null;
    usuarioId: string;
    ordenId: string;
    subtotal: number;
    descuento: number;
    descuentoPorcentaje: number;
    total: number;
  },
) {
  const result = await client.query(
    `INSERT INTO ventas (modulo_id, cliente_id, usuario_id, orden_id, subtotal, descuento, descuento_porcentaje, total)
     VALUES ((SELECT id FROM modulos WHERE slug = 'migao'), $1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [
      params.clienteId,
      params.usuarioId,
      params.ordenId,
      params.subtotal,
      params.descuento,
      params.descuentoPorcentaje,
      params.total,
    ],
  );
  return result.rows[0];
}

export async function crearVentaItems(
  client: PoolClient,
  ventaId: string,
  items: { productoId: string; cantidad: number; precioUnitario: number }[],
) {
  for (const item of items) {
    await client.query(
      `INSERT INTO venta_items (venta_id, producto_id, cantidad, precio_unitario) VALUES ($1, $2, $3, $4)`,
      [ventaId, item.productoId, item.cantidad, item.precioUnitario],
    );
  }
}

/** Usado solo por recalcularVentaDesdeOrden (migao.service.ts) al ajustar
 *  una venta ya creada a los productos de mesa actuales de la orden. */
export async function actualizarVenta(
  client: PoolClient,
  ventaId: string,
  params: { subtotal: number; descuento: number; total: number },
) {
  await client.query(`UPDATE ventas SET subtotal = $2, descuento = $3, total = $4 WHERE id = $1`, [
    ventaId,
    params.subtotal,
    params.descuento,
    params.total,
  ]);
}

export async function reemplazarVentaItems(
  client: PoolClient,
  ventaId: string,
  items: { productoId: string; cantidad: number; precioUnitario: number }[],
) {
  await client.query(`DELETE FROM venta_items WHERE venta_id = $1`, [ventaId]);
  await crearVentaItems(client, ventaId, items);
}

export async function actualizarMontoDebidoParte(client: PoolClient, parteId: string, montoDebido: number) {
  await client.query(`UPDATE migao_cuenta_partes SET monto_debido = $2 WHERE id = $1`, [parteId, montoDebido]);
}

export async function crearPago(
  client: PoolClient,
  params: {
    ordenId: string;
    ventaId: string;
    metodoPago: string;
    monto: number;
    referencia?: string;
    usuarioId: string;
    // NULL en el cobro simple de cerrarOrden — solo se llena cuando el pago
    // viene de un abono del motor nuevo de pagos parciales/cuenta dividida
    // por igual (ver migao_cuenta_partes).
    parteId?: string;
    // Solo tiene sentido cuando metodoPago = 'efectivo' — cuánto entregó el
    // cliente físicamente; el llamador ya validó que alcance (ver
    // migao.service.ts::exigirMontoRecibidoEfectivo). vuelto se calcula acá
    // mismo para no repetir la resta en cada llamador.
    montoRecibidoEfectivo?: number;
  },
) {
  const vueltoEfectivo = params.montoRecibidoEfectivo != null ? params.montoRecibidoEfectivo - params.monto : null;
  const result = await client.query(
    `INSERT INTO pagos
       (orden_id, venta_id, metodo_pago, monto, referencia, usuario_id, parte_id, monto_recibido_efectivo, vuelto_efectivo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [
      params.ordenId,
      params.ventaId,
      params.metodoPago,
      params.monto,
      params.referencia ?? null,
      params.usuarioId,
      params.parteId ?? null,
      params.montoRecibidoEfectivo ?? null,
      vueltoEfectivo,
    ],
  );
  return result.rows[0];
}

/** Propina opcional al cobrar — dinero del mesero/personal, nunca toca
 *  movimientos_caja/turnos_caja (ver comentario en schema.sql). */
export async function crearPropina(
  client: PoolClient,
  params: {
    ordenId: string;
    ventaId: string;
    meseroId: string | null;
    usuarioId: string;
    monto: number;
    porcentaje: number | null;
    metodoPago: "efectivo" | "banco";
    parteId?: string;
  },
) {
  const result = await client.query(
    `INSERT INTO migao_propinas (orden_id, venta_id, mesero_id, usuario_id, monto, porcentaje, metodo_pago, parte_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [
      params.ordenId,
      params.ventaId,
      params.meseroId,
      params.usuarioId,
      params.monto,
      params.porcentaje,
      params.metodoPago,
      params.parteId ?? null,
    ],
  );
  return result.rows[0];
}

/**
 * Motor nuevo de pagos parciales / cuenta dividida por igual — las "partes"
 * en que quedó repartida la cuenta al iniciar el cobro (1 fila si no se
 * divide). `unidades` solo aplica a modo='producto', es puramente informativo
 * (el monto a cobrar ya quedó fijo en montoDebido, calculado del lado del
 * servidor al crear la parte).
 */
export async function crearPartes(
  client: PoolClient,
  ventaId: string,
  partes: { modo: "producto" | "igual"; montoDebido: number; unidades?: { itemId: number; cantidad: number }[] }[],
) {
  const filas = [];
  for (const [idx, parte] of partes.entries()) {
    const result = await client.query(
      `INSERT INTO migao_cuenta_partes (venta_id, indice, modo, monto_debido)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [ventaId, idx + 1, parte.modo, parte.montoDebido],
    );
    const fila = result.rows[0];
    if (parte.unidades) {
      for (const u of parte.unidades) {
        await client.query(
          `INSERT INTO migao_cuenta_parte_unidades (parte_id, orden_item_id, cantidad) VALUES ($1, $2, $3)`,
          [fila.id, u.itemId, u.cantidad],
        );
      }
    }
    filas.push(fila);
  }
  return filas;
}

/** Venta ya iniciada (por iniciarCobro) para esta orden, sin importar si ya
 *  se terminó de pagar — usado para el idempotente de iniciarCobro y para
 *  reabrir una orden en 'pagando' y seguir cobrándole abonos. Una orden
 *  puede tener VARIAS ventas con el tiempo (cada cobro de "productos
 *  sueltos" de pagarItems crea la suya) — el EXISTS filtra específicamente
 *  la del motor de partes (dividir cuenta/pago parcial), nunca ambigua
 *  porque solo puede haber una por orden (iniciarCobro es idempotente). */
export async function getVentaAbiertaPorOrden(ordenId: string, executor: Executor = pool) {
  const result = await executor.query(
    `SELECT v.*, o.estado AS orden_estado
       FROM ventas v
       JOIN ordenes o ON o.id = v.orden_id
      WHERE v.orden_id = $1
        AND EXISTS (SELECT 1 FROM migao_cuenta_partes cp WHERE cp.venta_id = v.id)`,
    [ordenId],
  );
  return result.rowCount ? result.rows[0] : null;
}

/** Si esta orden ya tiene al menos un abono real cobrado (venta con pagos) —
 *  usado para bloquear cancelarOrden, que no puede simplemente descartar
 *  plata ya cobrada (ver anularVenta en Caja General para eso). */
export async function existenPagosPorOrden(ordenId: string) {
  const result = await pool.query(
    `SELECT 1 FROM pagos p JOIN ventas v ON v.id = p.venta_id WHERE v.orden_id = $1 LIMIT 1`,
    [ordenId],
  );
  return result.rowCount! > 0;
}

/** Si esta orden ya tiene un cobro iniciado con el motor de partes
 *  (iniciarCobro/dividir cuenta) — a diferencia de existenPagosPorOrden, NO
 *  cuenta los cobros de "productos sueltos" (pagarItems), que sí pueden
 *  convivir con seguir agregando productos a la misma orden (ver
 *  migao.service.ts::agregarItem). */
export async function existeCobroDivididoAbierto(ordenId: string) {
  const result = await pool.query(
    `SELECT 1 FROM migao_cuenta_partes cp JOIN ventas v ON v.id = cp.venta_id WHERE v.orden_id = $1 LIMIT 1`,
    [ordenId],
  );
  return result.rowCount! > 0;
}

/** Marca qué ítems ya quedaron pagados por un cobro de "productos sueltos"
 *  (ver migao.service.ts::pagarItems) — de ahí en adelante ya no cuentan
 *  para el total pendiente de la orden, sin importar que la mesa siga abierta. */
export async function marcarItemsPagados(client: PoolClient, itemIds: number[], ventaId: string) {
  await client.query(`UPDATE orden_items SET venta_id = $2 WHERE id IN ($1)`, [itemIds, ventaId]);
}

/**
 * Estado completo de una cuenta en cobro: la venta, cada parte con lo debido/
 * pagado/pendiente (recalculado en vivo, nunca guardado aparte) y sus
 * unidades si aplica, y el historial de abonos (pagos + propinas) ya hechos.
 */
export async function getCuentaPorOrden(ordenId: string) {
  const venta = await getVentaAbiertaPorOrden(ordenId);
  if (!venta) return null;

  const partesResult = await pool.query(
    `SELECT cp.*,
            COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.parte_id = cp.id), 0) AS monto_pagado
       FROM migao_cuenta_partes cp
      WHERE cp.venta_id = $1
      ORDER BY cp.indice ASC`,
    [venta.id],
  );

  const unidadesResult = await pool.query(
    `SELECT cpu.parte_id, cpu.orden_item_id, cpu.cantidad, p.nombre AS producto_nombre
       FROM migao_cuenta_parte_unidades cpu
       JOIN orden_items oi ON oi.id = cpu.orden_item_id
       JOIN productos p ON p.id = oi.producto_id
      WHERE cpu.parte_id IN ($1)`,
    [partesResult.rows.map((r) => r.id)],
  );
  const unidadesPorParte = new Map<string, typeof unidadesResult.rows>();
  for (const u of unidadesResult.rows) {
    const lista = unidadesPorParte.get(u.parte_id) ?? [];
    lista.push(u);
    unidadesPorParte.set(u.parte_id, lista);
  }

  // Pagos y propinas de cada abono se guardan como filas separadas (mismo
  // criterio que cerrarOrden) — se devuelven así, sin intentar adivinar cuál
  // propina "pertenece" a cuál pago, el frontend solo necesita el total de
  // cada uno por parte para mostrar el historial.
  const pagosResult = await pool.query(
    `SELECT id, parte_id, metodo_pago, monto, created_at
       FROM pagos WHERE venta_id = $1 AND parte_id IS NOT NULL
      ORDER BY created_at ASC`,
    [venta.id],
  );
  const propinasResult = await pool.query(
    `SELECT id, parte_id, metodo_pago, monto, created_at
       FROM migao_propinas WHERE venta_id = $1 AND parte_id IS NOT NULL
      ORDER BY created_at ASC`,
    [venta.id],
  );

  const partes = await Promise.all(
    partesResult.rows.map(async (p) => ({
      id: p.id as string,
      indice: p.indice as number,
      modo: p.modo as "producto" | "igual",
      montoDebido: Number(p.monto_debido),
      montoPagado: Number(p.monto_pagado),
      pendiente: Math.max(0, Number(p.monto_debido) - Number(p.monto_pagado)),
      unidades: (unidadesPorParte.get(p.id) ?? []).map((u) => ({
        itemId: Number(u.orden_item_id),
        cantidad: Number(u.cantidad),
        productoNombre: u.producto_nombre as string,
      })),
      tienda: await conSentidoRepo.getCarritoTiendaPorParte(p.id),
    })),
  );

  const pagos = pagosResult.rows.map((p) => ({
    parteId: p.parte_id as string,
    metodoPago: p.metodo_pago as string,
    monto: Number(p.monto),
    fecha: p.created_at as Date,
  }));
  const propinas = propinasResult.rows.map((p) => ({
    parteId: p.parte_id as string,
    metodoPago: p.metodo_pago as string,
    monto: Number(p.monto),
    fecha: p.created_at as Date,
  }));

  return { venta, ordenEstado: venta.orden_estado as string, partes, pagos, propinas };
}

export async function listPropinas() {
  const result = await pool.query(
    `SELECT p.id, p.orden_id, p.venta_id, p.monto, p.porcentaje, p.metodo_pago, p.created_at,
            l.created_at AS liquidada_en,
            m.numero AS mesa_numero, m.piso AS mesa_piso, u.nombre AS mesero_nombre,
            f.numero AS numero_factura
       FROM migao_propinas p
       LEFT JOIN ordenes o ON o.id = p.orden_id
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN usuarios u ON u.id = p.mesero_id
       LEFT JOIN migao_propinas_liquidaciones l ON l.id = p.liquidacion_id
       LEFT JOIN facturas f ON f.venta_id = p.venta_id
      ORDER BY p.created_at DESC
      LIMIT 500`,
  );
  return result.rows;
}

/** Pendiente de repartir de un método, agrupado por día (hora Colombia) — el
 *  Root/Super Root elige con esto qué días concretos (una semana completa o
 *  sueltos) va a incluir en el reparto, sin obligarlo a repartir TODO lo
 *  pendiente de una sola vez. */
/** Pendiente por día (hora Colombia), con efectivo y banco desglosados —
 *  el panel de reparto usa esto para dejar elegir qué días concretos (una
 *  semana completa o sueltos) entran, sin obligar a repartir TODO de una vez. */
export async function listPendientesPropinasPorDia() {
  const result = await pool.query(
    `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS fecha,
            COALESCE(SUM(CASE WHEN metodo_pago = 'efectivo' THEN monto END), 0) AS monto_efectivo,
            COALESCE(SUM(CASE WHEN metodo_pago = 'banco' THEN monto END), 0) AS monto_banco
       FROM migao_propinas
      WHERE liquidacion_id IS NULL
      GROUP BY fecha
      ORDER BY fecha ASC`,
  );
  return result.rows.map((r) => ({
    fecha: r.fecha as string,
    montoEfectivo: Number(r.monto_efectivo),
    montoBanco: Number(r.monto_banco),
  }));
}

/** Propinas de HOY (hora Colombia), efectivo y banco desglosados — a
 *  diferencia de listPendientesPropinasPorDia, cuenta TODAS las de hoy sin
 *  importar si ya se repartieron o no (es "cuánto entró hoy en propina",
 *  no "cuánto falta repartir"). Usado en el resumen de Caja General. */
export async function sumPropinasDeHoy() {
  const result = await pool.query(
    `SELECT COALESCE(SUM(CASE WHEN metodo_pago = 'efectivo' THEN monto END), 0) AS monto_efectivo,
            COALESCE(SUM(CASE WHEN metodo_pago = 'banco' THEN monto END), 0) AS monto_banco
       FROM migao_propinas
      WHERE DATE_FORMAT(created_at, '%Y-%m-%d')
          = DATE_FORMAT(now(), '%Y-%m-%d')`,
  );
  return {
    montoEfectivo: Number(result.rows[0].monto_efectivo),
    montoBanco: Number(result.rows[0].monto_banco),
  };
}

/** Cuánto hay pendiente de repartir, efectivo y banco por separado,
 *  opcionalmente acotado a un subconjunto de días (hora Colombia) — sin
 *  `fechas`, es TODO lo pendiente (comportamiento original, se recalcula
 *  siempre en vivo, nunca se guarda aparte, ver migao_propinas.liquidacion_id). */
export async function sumPropinasPendientes(client: PoolClient, fechas?: string[]) {
  const result = await client.query(
    `SELECT COALESCE(SUM(CASE WHEN metodo_pago = 'efectivo' THEN monto END), 0) AS efectivo,
            COALESCE(SUM(CASE WHEN metodo_pago = 'banco' THEN monto END), 0) AS banco
       FROM migao_propinas
      WHERE liquidacion_id IS NULL
        ${fechas ? "AND DATE_FORMAT(created_at, '%Y-%m-%d') IN ($1)" : ""}`,
    fechas ? [fechas] : [],
  );
  return { efectivo: Number(result.rows[0].efectivo), banco: Number(result.rows[0].banco) };
}

export async function crearLiquidacionPropinas(
  client: PoolClient,
  params: {
    montoEfectivo: number;
    montoBanco: number;
    nota?: string;
    usuarioId: string;
    fechaDesde?: string | null;
    fechaHasta?: string | null;
  },
) {
  const result = await client.query(
    `INSERT INTO migao_propinas_liquidaciones (monto_efectivo, monto_banco, monto, nota, usuario_id, fecha_desde, fecha_hasta)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      params.montoEfectivo,
      params.montoBanco,
      params.montoEfectivo + params.montoBanco,
      params.nota ?? null,
      params.usuarioId,
      params.fechaDesde ?? null,
      params.fechaHasta ?? null,
    ],
  );
  return result.rows[0];
}

/** Marca como repartidas TODAS las propinas pendientes (efectivo y banco) —
 *  si se pasan `fechas`, solo las de esos días (hora Colombia); si no, TODAS
 *  las pendientes (compatibilidad con el reparto original). */
export async function marcarPropinasLiquidadas(
  client: PoolClient,
  params: { liquidacionId: string; fechas?: string[] },
) {
  await client.query(
    `UPDATE migao_propinas
        SET liquidacion_id = $1
      WHERE liquidacion_id IS NULL
        ${params.fechas ? "AND DATE_FORMAT(created_at, '%Y-%m-%d') IN ($2)" : ""}`,
    params.fechas ? [params.liquidacionId, params.fechas] : [params.liquidacionId],
  );
}

/** Una entrega = a quién se le dio cuánto (y en qué método) de una liquidación
 *  ya hecha — su propia fecha (puede registrarse días después de la
 *  liquidación) y un motivo/mensaje libre y opcional. */
export async function crearEntregaPropina(
  client: PoolClient,
  params: {
    liquidacionId: string;
    nombrePersona: string;
    metodoPago: "efectivo" | "banco";
    monto: number;
    fechaEntrega?: string;
    motivo?: string;
    usuarioId: string;
  },
) {
  const result = await client.query(
    `INSERT INTO migao_propinas_entregas (liquidacion_id, nombre_persona, metodo_pago, monto, fecha_entrega, motivo, usuario_id)
     VALUES ($1, $2, $3, $4, COALESCE($5, CURRENT_DATE), $6, $7) RETURNING *`,
    [
      params.liquidacionId,
      params.nombrePersona,
      params.metodoPago,
      params.monto,
      params.fechaEntrega ?? null,
      params.motivo ?? null,
      params.usuarioId,
    ],
  );
  return result.rows[0];
}

/** Historial completo de entregas por persona, con el contexto de la
 *  liquidación (nota, rango de fechas repartidas) a la que pertenecen. */
export async function listEntregasPropinas() {
  const result = await pool.query(
    `SELECT e.id, e.liquidacion_id, e.nombre_persona, e.metodo_pago, e.monto, e.fecha_entrega, e.motivo, e.created_at,
            l.fecha_desde AS liquidacion_fecha_desde, l.fecha_hasta AS liquidacion_fecha_hasta,
            u.nombre AS usuario_nombre
       FROM migao_propinas_entregas e
       JOIN migao_propinas_liquidaciones l ON l.id = e.liquidacion_id
       LEFT JOIN usuarios u ON u.id = e.usuario_id
      ORDER BY e.fecha_entrega DESC, e.created_at DESC
      LIMIT 500`,
  );
  return result.rows;
}

/**
 * Borra por completo el historial de órdenes de Migao: pagos, movimientos de
 * Caja generados por esas ventas, las ventas mismas, las órdenes (con cascada
 * automática a orden_items/orden_historial), y también los ingresos manuales de
 * Migao que Caja haya subido a mano (los mismos que aparecen mezclados en
 * `listarHistorialOrdenes` vía `listIngresosManualesMigao` — si el reset no los
 * tocara, quedarían huérfanos en el historial de pedidos después de "borrar
 * todo"). Todo escopado por `orden_id`/`modulo_origen = migao` para no tocar
 * ventas/pagos/movimientos que en el futuro pudiera generar Con Sentido. No es
 * reversible — a diferencia del reset de Caja, acá no existe un mecanismo de
 * "conservar historial" porque no hay pantalla de reportes de órdenes (ver
 * caja.repository.ts para el contraste).
 */
export async function resetearOrdenesCompleto() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const movimientosVentas = await client.query(
      `DELETE FROM movimientos_caja
        WHERE referencia_entidad = 'ventas'
          AND referencia_id IN (SELECT id FROM ventas WHERE orden_id IS NOT NULL)`,
    );
    const movimientosManuales = await client.query(
      `DELETE FROM movimientos_caja
        WHERE modulo_origen_id = (SELECT id FROM modulos WHERE slug = 'migao')
          AND tipo = 'ingreso'
          AND NOT (referencia_entidad <=> 'ventas')`,
    );
    const pagos = await client.query(`DELETE FROM pagos WHERE orden_id IS NOT NULL`);
    const ventas = await client.query(`DELETE FROM ventas WHERE orden_id IS NOT NULL`);
    const ordenes = await client.query(`DELETE FROM ordenes`);

    await client.query("COMMIT");
    return {
      ordenesBorradas: ordenes.rowCount ?? 0,
      ventasBorradas: ventas.rowCount ?? 0,
      pagosBorrados: pagos.rowCount ?? 0,
      movimientosCajaBorrados: (movimientosVentas.rowCount ?? 0) + (movimientosManuales.rowCount ?? 0),
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Reinicio total exclusivo de Super Root: borra TODO el historial transaccional
 * de Migao y de Caja General (órdenes, ventas, pagos, turnos y movimientos de
 * caja de cualquier módulo, no solo Migao) — deja el negocio como recién
 * instalado. Lo único que se conserva es el catálogo (productos, categorías),
 * usuarios y roles/permisos.
 *
 * Orden de borrado (importa por las foreign keys): movimientos_caja depende de
 * turnos_caja; pagos y ventas dependen de ordenes; hay que borrar los hijos
 * antes que los padres o Postgres rechaza el DELETE.
 */
export async function reiniciarTodoCompleto() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const movimientos = await client.query(`DELETE FROM movimientos_caja`);
    const pagos = await client.query(`DELETE FROM pagos WHERE orden_id IS NOT NULL`);
    const ventas = await client.query(`DELETE FROM ventas WHERE orden_id IS NOT NULL`);
    const ordenes = await client.query(`DELETE FROM ordenes`);
    const turnos = await client.query(`DELETE FROM turnos_caja`);

    await client.query("COMMIT");
    return {
      ordenesBorradas: ordenes.rowCount ?? 0,
      ventasBorradas: ventas.rowCount ?? 0,
      pagosBorrados: pagos.rowCount ?? 0,
      movimientosCajaBorrados: movimientos.rowCount ?? 0,
      turnosBorrados: turnos.rowCount ?? 0,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// ============================================================================
// Factura imprimible: reconstruye lo cobrado de una orden ya cerrada a partir
// de ventas/venta_items/pagos/migao_propinas — nunca toca la transacción de
// cerrarOrden, solo lee lo que ya quedó guardado ahí.
// ============================================================================

/** La venta MÁS RECIENTE de esta orden — desde pagarItems (cobrar productos
 *  sueltos) una orden puede acumular varias ventas a lo largo del tiempo,
 *  cada una con su propia factura; el botón "Factura" del historial
 *  muestra esta por defecto (normalmente la que cerró la cuenta, con lo
 *  último que quedó pendiente). Para ver una factura parcial anterior
 *  puntual hay que abrirla desde el momento en que se cobró (ver
 *  migao.service.ts::pagarItems / obtenerFacturaVenta con su venta_id). */
export async function getVentaPorOrdenId(ordenId: string) {
  const result = await pool.query(
    `SELECT * FROM ventas WHERE orden_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [ordenId],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function getVentaPorId(ventaId: string) {
  const result = await pool.query(`SELECT * FROM ventas WHERE id = $1`, [ventaId]);
  return result.rowCount ? result.rows[0] : null;
}

/** Resuelve el orden_id de una venta a partir de su id — usado para reimprimir
 *  la factura desde Caja General (donde los movimientos guardan `referencia_id`
 *  = venta.id, no el orden_id). Null si la venta no es de Migao (sin orden). */
export async function getOrdenIdPorVentaId(ventaId: string) {
  const result = await pool.query(`SELECT orden_id FROM ventas WHERE id = $1 AND orden_id IS NOT NULL`, [ventaId]);
  return result.rowCount ? (result.rows[0].orden_id as string) : null;
}

export async function getOrdenParaFactura(ordenId: string) {
  const result = await pool.query(
    `SELECT o.id, o.comensal_numero, o.numero_personas, o.created_at, o.closed_at,
            m.numero AS mesa_numero, m.piso AS mesa_piso, u.nombre AS mesero_nombre
       FROM ordenes o
       LEFT JOIN mesas m ON m.id = o.mesa_id
       LEFT JOIN usuarios u ON u.id = o.mesero_id
      WHERE o.id = $1`,
    [ordenId],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function getVentaItems(ventaId: string) {
  const result = await pool.query(
    `SELECT vi.id, vi.producto_id, p.nombre AS producto_nombre, vi.cantidad, vi.precio_unitario, vi.subtotal
       FROM venta_items vi
       JOIN productos p ON p.id = vi.producto_id
      WHERE vi.venta_id = $1
      ORDER BY vi.id ASC`,
    [ventaId],
  );
  return result.rows;
}

export async function getPagosPorVenta(ventaId: string) {
  const result = await pool.query(
    `SELECT id, metodo_pago, monto, referencia, created_at
       FROM pagos
      WHERE venta_id = $1
      ORDER BY created_at ASC`,
    [ventaId],
  );
  return result.rows;
}

export async function getPropinaPorVenta(ventaId: string) {
  const result = await pool.query(
    `SELECT monto, porcentaje, metodo_pago FROM migao_propinas WHERE venta_id = $1`,
    [ventaId],
  );
  return result.rowCount ? result.rows[0] : null;
}

/** Get-or-create idempotente: la primera vez que se pide la factura de una
 *  venta se le asigna el siguiente número de `facturas_numero_seq` (nunca se
 *  reutiliza); reimprimir después siempre devuelve la misma fila. El índice
 *  único en `venta_id` blinda contra doble clic/pedidos simultáneos. */
export async function getOrCrearFactura(
  params: {
    ventaId: string;
    ordenId: string;
    subtotal: number;
    total: number;
  },
  executor: Executor = pool,
) {
  const insert = await executor.query(
    `INSERT INTO facturas (venta_id, orden_id, numero, tipo, subtotal, total)
     VALUES ($1, $2, 'F-' || lpad(nextval('facturas_numero_seq'), 6, '0'), 'factura', $3, $4)
     ON CONFLICT (venta_id) WHERE venta_id IS NOT NULL DO NOTHING
     RETURNING *`,
    [params.ventaId, params.ordenId, params.subtotal, params.total],
  );
  if (insert.rowCount) return insert.rows[0];

  const existente = await executor.query(`SELECT * FROM facturas WHERE venta_id = $1`, [params.ventaId]);
  return existente.rows[0];
}

// ============================================================================
// Cotizaciones: presupuesto para un cliente ANTES de una orden/venta real —
// vive completamente aparte, nunca toca ordenes/ventas/inventario/caja.
// ============================================================================

export async function crearCotizacion(params: {
  clienteNombre?: string;
  clienteTelefono?: string;
  nota?: string;
  subtotal: number;
  total: number;
  usuarioId: string;
}) {
  const result = await pool.query(
    `INSERT INTO migao_cotizaciones (cliente_nombre, cliente_telefono, nota, subtotal, total, usuario_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      params.clienteNombre ?? null,
      params.clienteTelefono ?? null,
      params.nota ?? null,
      params.subtotal,
      params.total,
      params.usuarioId,
    ],
  );
  return result.rows[0];
}

export async function crearCotizacionItems(
  cotizacionId: string,
  items: { nombre: string; cantidad: number; precioUnitario: number }[],
) {
  for (const item of items) {
    await pool.query(
      `INSERT INTO migao_cotizacion_items (cotizacion_id, nombre, cantidad, precio_unitario)
       VALUES ($1, $2, $3, $4)`,
      [cotizacionId, item.nombre, item.cantidad, item.precioUnitario],
    );
  }
}

export async function actualizarCotizacion(
  id: string,
  params: { clienteNombre?: string; clienteTelefono?: string; nota?: string; subtotal: number; total: number },
) {
  const result = await pool.query(
    `UPDATE migao_cotizaciones
        SET cliente_nombre = $2, cliente_telefono = $3, nota = $4, subtotal = $5, total = $6
      WHERE id = $1
      RETURNING *`,
    [id, params.clienteNombre ?? null, params.clienteTelefono ?? null, params.nota ?? null, params.subtotal, params.total],
  );
  return result.rows[0] ?? null;
}

/** Reemplaza todos los ítems de una cotización por un set nuevo — igual que
 *  "guardar de cero" pero conservando el mismo id/número/fecha de creación. */
export async function reemplazarCotizacionItems(
  cotizacionId: string,
  items: { nombre: string; cantidad: number; precioUnitario: number }[],
) {
  await pool.query(`DELETE FROM migao_cotizacion_items WHERE cotizacion_id = $1`, [cotizacionId]);
  await crearCotizacionItems(cotizacionId, items);
}

export async function listCotizaciones() {
  const result = await pool.query(
    `SELECT c.id, c.numero, c.cliente_nombre, c.cliente_telefono, c.nota, c.subtotal, c.total, c.created_at,
            c.venta_id, f.numero AS numero_factura, u.nombre AS usuario_nombre
       FROM migao_cotizaciones c
       LEFT JOIN usuarios u ON u.id = c.usuario_id
       LEFT JOIN facturas f ON f.venta_id = c.venta_id
      ORDER BY c.created_at DESC
      LIMIT 500`,
  );
  return result.rows;
}

export async function getCotizacionPorId(id: string) {
  const cotizacion = await pool.query(
    `SELECT c.id, c.numero, c.cliente_nombre, c.cliente_telefono, c.nota, c.subtotal, c.total, c.created_at,
            c.venta_id, f.numero AS numero_factura, u.nombre AS usuario_nombre
       FROM migao_cotizaciones c
       LEFT JOIN usuarios u ON u.id = c.usuario_id
       LEFT JOIN facturas f ON f.venta_id = c.venta_id
      WHERE c.id = $1`,
    [id],
  );
  if (!cotizacion.rowCount) return null;

  const items = await pool.query(
    `SELECT id, nombre, cantidad, precio_unitario, subtotal
       FROM migao_cotizacion_items
      WHERE cotizacion_id = $1
      ORDER BY id ASC`,
    [id],
  );
  return { ...cotizacion.rows[0], items: items.rows };
}

export async function eliminarCotizacion(id: string) {
  const result = await pool.query(`DELETE FROM migao_cotizaciones WHERE id = $1`, [id]);
  return (result.rowCount ?? 0) > 0;
}

/** Deja rastro de que esta cotización se pasó a una venta real de Caja
 *  General (ver "Pasar a factura") — nunca bloquea volver a facturarla. */
export async function marcarCotizacionFacturada(id: string, ventaId: string) {
  const result = await pool.query(
    `UPDATE migao_cotizaciones SET venta_id = $2 WHERE id = $1 RETURNING id`,
    [id, ventaId],
  );
  return (result.rowCount ?? 0) > 0;
}
