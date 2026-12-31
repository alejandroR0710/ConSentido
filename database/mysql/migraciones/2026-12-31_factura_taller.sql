-- ============================================================================
-- Factura propia para las reservas de Talleres (abono inicial + saldo final).
--
-- Hasta ahora ese dinero entraba directo a Caja (ingreso en el área
-- "anticipos_talleres", referencia_entidad = 'reserva_taller') sin pasar por
-- el sistema de facturas que ya tienen Con Sentido y Migao — por eso en el
-- reporte de Ventas aparecía como "Sin detalle", con la columna Consecutivo
-- siempre en blanco (no hay ningún con_sentido_venta_id/venta_id al cual
-- colgarle una factura). Mismo patrón que con_sentido_venta_id (ver
-- 2026-10-19_venta_combinada_mesa_con_sentido.sql): se agrega la columna FK
-- en `facturas`, se extiende el CHECK de "la factura tiene algún origen" para
-- que acepte también reserva_taller_id, y la factura se genera perezosamente
-- la primera vez que alguien la pide (talleres.repository.ts::getOrCrearFactura,
-- mismo get-or-create idempotente que con_sentido/migao) — sin esto, ninguna
-- reserva vieja necesita una migración de datos para tener su número.
--
-- Correr en phpMyAdmin o con el cliente mysql (base sistemapos). Re-ejecutable:
-- el ADD COLUMN/CONSTRAINT se protege con information_schema (MySQL no
-- soporta "ADD COLUMN IF NOT EXISTS" en todas las versiones, mismo cuidado
-- que talleres_reservas.sql con "es_taller"), y el CHECK se reemplaza por
-- nombre fijo sea cual sea el nombre real que tenga hoy en la base (MySQL le
-- genera uno automático si no se nombró al crear la tabla).
-- ============================================================================

SET @existe_reserva_taller_id := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'facturas' AND COLUMN_NAME = 'reserva_taller_id'
);
SET @sql_reserva_taller_id := IF(
  @existe_reserva_taller_id = 0,
  'ALTER TABLE facturas
     ADD COLUMN reserva_taller_id CHAR(36) NULL,
     ADD CONSTRAINT uq_facturas_reserva_taller UNIQUE (reserva_taller_id),
     ADD CONSTRAINT fk_facturas_reserva_taller FOREIGN KEY (reserva_taller_id) REFERENCES talleres_reservas (id)',
  'SELECT 1'
);
PREPARE stmt_reserva_taller_id FROM @sql_reserva_taller_id;
EXECUTE stmt_reserva_taller_id;
DEALLOCATE PREPARE stmt_reserva_taller_id;

-- El único CHECK de la tabla hoy exige venta_id/orden_id/pedido_id/
-- con_sentido_venta_id — se reemplaza (sea cual sea su nombre real) por uno
-- que también acepte reserva_taller_id. Correr dos veces es seguro: la
-- segunda vez el único CHECK que encuentra es este mismo (chk_facturas_tiene_origen),
-- lo vuelve a tirar y lo vuelve a crear idéntico.
SET @chk_facturas_origen := (
  SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'facturas' AND CONSTRAINT_TYPE = 'CHECK'
  LIMIT 1
);
SET @sql_drop_chk := IF(
  @chk_facturas_origen IS NOT NULL,
  CONCAT('ALTER TABLE facturas DROP CHECK ', @chk_facturas_origen),
  'SELECT 1'
);
PREPARE stmt_drop_chk FROM @sql_drop_chk;
EXECUTE stmt_drop_chk;
DEALLOCATE PREPARE stmt_drop_chk;

ALTER TABLE facturas
  ADD CONSTRAINT chk_facturas_tiene_origen CHECK (
    venta_id IS NOT NULL OR orden_id IS NOT NULL OR pedido_id IS NOT NULL
    OR con_sentido_venta_id IS NOT NULL OR reserva_taller_id IS NOT NULL
  );
