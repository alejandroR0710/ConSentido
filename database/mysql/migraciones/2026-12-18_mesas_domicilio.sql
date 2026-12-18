-- ============================================================================
-- Mesas de domicilio: una mesa del plano (Editor de mesas) se puede marcar
-- como `es_domicilio`. Las órdenes de esa mesa, al cobrarse por completo, NO
-- cierran la mesa de una — quedan en estado 'pendiente_entrega' (Cocina las
-- sigue viendo igual que siempre) hasta que Caja confirme la entrega del
-- pedido con una acción aparte, recién ahí se cierran de verdad.
--
-- Correr UNA vez en phpMyAdmin (base de datos del sistema → pestaña SQL).
-- El ALTER ADD COLUMN no es re-ejecutable (ya existiría la columna); el
-- ALTER del CHECK de ordenes.estado sí lo es (se busca por catálogo, igual
-- que 2026-12-03_talleres_cancelar_reserva.sql).
--
-- Sintaxis MySQL directa (no Postgres): este archivo se ejecuta tal cual en
-- MySQL, no pasa por la capa de traducción de pool.ts.
-- ============================================================================

ALTER TABLE mesas ADD COLUMN es_domicilio BOOLEAN NOT NULL DEFAULT FALSE;

-- ordenes tiene un único CHECK inline de estado: se filtra por CHECK_CLAUSE
-- con 'abierta' (lo tienen todos los estados existentes) y sin
-- 'pendiente_entrega' (el nuevo) para no adivinar el nombre que MySQL le
-- puso solo al CHECK de estado.
SET @chk_estado := (
  SELECT tc.CONSTRAINT_NAME
    FROM information_schema.TABLE_CONSTRAINTS tc
    JOIN information_schema.CHECK_CONSTRAINTS cc
      ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
   WHERE tc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'ordenes'
     AND tc.CONSTRAINT_TYPE = 'CHECK' AND cc.CHECK_CLAUSE LIKE '%abierta%'
     AND cc.CHECK_CLAUSE NOT LIKE '%pendiente_entrega%'
   LIMIT 1
);
SET @sql_drop := IF(@chk_estado IS NOT NULL, CONCAT('ALTER TABLE ordenes DROP CHECK ', @chk_estado), 'SELECT 1');
PREPARE stmt_drop FROM @sql_drop;
EXECUTE stmt_drop;
DEALLOCATE PREPARE stmt_drop;

SET @existe_chk_pendiente_entrega := (
  SELECT COUNT(*)
    FROM information_schema.TABLE_CONSTRAINTS tc
    JOIN information_schema.CHECK_CONSTRAINTS cc
      ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
   WHERE tc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'ordenes'
     AND tc.CONSTRAINT_TYPE = 'CHECK' AND cc.CHECK_CLAUSE LIKE '%pendiente_entrega%'
);
SET @sql_add := IF(
  @existe_chk_pendiente_entrega = 0,
  'ALTER TABLE ordenes ADD CONSTRAINT ordenes_chk_estado CHECK (estado IN (''abierta'', ''en_preparacion'', ''servida'', ''pagando'', ''pendiente_entrega'', ''cerrada'', ''cancelada''))',
  'SELECT 1'
);
PREPARE stmt_add FROM @sql_add;
EXECUTE stmt_add;
DEALLOCATE PREPARE stmt_add;
