-- ============================================================================
-- Talleres: permiso dedicado para abrir/usar la mesa de una reserva
-- (revisión final del plan de Talleres, Fix 2) — endpoints propios de
-- `talleres` (POST /talleres/reservas/:id/abrir-mesa y .../consumo) que
-- llaman directo a las funciones de servicio de Migao, sin exigir que quien
-- opera la mesa de un taller tenga además los permisos migao.ordenes.crear/
-- agregar_item.
--
-- Correr en phpMyAdmin o con el cliente mysql (base sistemapos). Es
-- re-ejecutable: los INSERT de catálogo usan WHERE NOT EXISTS, igual que
-- 2026-11-30_talleres_reservas.sql.
--
-- Sintaxis MySQL directa (no Postgres): este archivo se ejecuta tal cual en
-- MySQL, no pasa por la capa de traducción de pool.ts.
-- ============================================================================

INSERT INTO permisos (modulo_id, accion, codigo)
SELECT m.id, 'usar_mesa', 'talleres.reservas.usar_mesa'
FROM modulos m
WHERE m.slug = 'talleres'
  AND NOT EXISTS (SELECT 1 FROM permisos p WHERE p.codigo = 'talleres.reservas.usar_mesa');

-- Se otorga a los mismos roles que ya tienen general.caja.registrar_ingreso
-- (igual que el resto de permisos talleres.reservas.* en la migración
-- anterior) — no es un panel solo-admin.
INSERT INTO roles_permisos (rol_id, permiso_id)
SELECT rp.rol_id, p.id
FROM roles_permisos rp
JOIN permisos base ON base.id = rp.permiso_id AND base.codigo = 'general.caja.registrar_ingreso'
JOIN permisos p ON p.codigo = 'talleres.reservas.usar_mesa'
WHERE NOT EXISTS (
  SELECT 1 FROM roles_permisos rp2 WHERE rp2.rol_id = rp.rol_id AND rp2.permiso_id = p.id
);
