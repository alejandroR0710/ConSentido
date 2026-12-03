-- ============================================================================
-- Talleres: cancelar una reserva (el cliente avisa que ya no va).
--
-- Amplía el CHECK de talleres_reservas.estado para admitir 'cancelado' y
-- agrega el permiso talleres.reservas.cancelar (mismos roles que ya tienen
-- general.caja.registrar_ingreso, igual que el resto de permisos talleres.*).
--
-- Correr en phpMyAdmin o con el cliente mysql (base sistemapos). Es
-- re-ejecutable: el ALTER del CHECK se busca por catálogo (igual que
-- 2026-10-04_modulo_pedidos.sql) y los INSERT de catálogo usan WHERE NOT
-- EXISTS.
--
-- Sintaxis MySQL directa (no Postgres): este archivo se ejecuta tal cual en
-- MySQL, no pasa por la capa de traducción de pool.ts.
-- ============================================================================

-- talleres_reservas tiene VARIOS CHECK (personas, monto, horas, estado): se
-- filtra por CHECK_CLAUSE con 'cancelado' (el único que no lo menciona todavía)
-- para no adivinar el nombre que MySQL le puso solo al CHECK inline de estado.
SET @chk_estado := (
  SELECT tc.CONSTRAINT_NAME
    FROM information_schema.TABLE_CONSTRAINTS tc
    JOIN information_schema.CHECK_CONSTRAINTS cc
      ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
   WHERE tc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'talleres_reservas'
     AND tc.CONSTRAINT_TYPE = 'CHECK' AND cc.CHECK_CLAUSE LIKE '%reservado%'
     AND cc.CHECK_CLAUSE NOT LIKE '%cancelado%'
   LIMIT 1
);
SET @sql_drop := IF(@chk_estado IS NOT NULL, CONCAT('ALTER TABLE talleres_reservas DROP CHECK ', @chk_estado), 'SELECT 1');
PREPARE stmt_drop FROM @sql_drop;
EXECUTE stmt_drop;
DEALLOCATE PREPARE stmt_drop;

SET @existe_chk_cancelado := (
  SELECT COUNT(*)
    FROM information_schema.TABLE_CONSTRAINTS tc
    JOIN information_schema.CHECK_CONSTRAINTS cc
      ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
   WHERE tc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = 'talleres_reservas'
     AND tc.CONSTRAINT_TYPE = 'CHECK' AND cc.CHECK_CLAUSE LIKE '%cancelado%'
);
SET @sql_add := IF(
  @existe_chk_cancelado = 0,
  'ALTER TABLE talleres_reservas ADD CONSTRAINT talleres_reservas_chk_estado CHECK (estado IN (''reservado'', ''pagado'', ''cerrado'', ''cancelado''))',
  'SELECT 1'
);
PREPARE stmt_add FROM @sql_add;
EXECUTE stmt_add;
DEALLOCATE PREPARE stmt_add;

INSERT INTO permisos (modulo_id, accion, codigo)
SELECT m.id, 'cancelar', 'talleres.reservas.cancelar'
FROM modulos m
WHERE m.slug = 'talleres'
  AND NOT EXISTS (SELECT 1 FROM permisos p WHERE p.codigo = 'talleres.reservas.cancelar');

INSERT INTO roles_permisos (rol_id, permiso_id)
SELECT rp.rol_id, p.id
FROM roles_permisos rp
JOIN permisos base ON base.id = rp.permiso_id AND base.codigo = 'general.caja.registrar_ingreso'
JOIN permisos p ON p.codigo = 'talleres.reservas.cancelar'
WHERE NOT EXISTS (
  SELECT 1 FROM roles_permisos rp2 WHERE rp2.rol_id = rp.rol_id AND rp2.permiso_id = p.id
);
