-- ============================================================================
-- Rol "Consulta financiera": exclusivo para consultar y descargar (Excel) los
-- reportes de ventas de Con Sentido y Migao (El Rinconcito del Migao), con
-- filtros de fecha/negocio/método de pago. Sin ningún otro permiso — no crea,
-- edita ni elimina ventas, no toca inventarios, usuarios ni movimientos de
-- caja. Vive en una pantalla propia ("/reportes-financieros"), NO dentro del
-- Dashboard/Reportes completo (ese expone también Insumos/Talleres/Pedidos/
-- Bolsillo, más de lo que este rol necesita ver).
--
-- Correr UNA vez en phpMyAdmin (base de datos del sistema → pestaña SQL).
-- Es re-ejecutable sin duplicar filas.
-- ============================================================================

INSERT INTO permisos (modulo_id, accion, codigo)
SELECT (SELECT id FROM modulos WHERE slug = 'general'), 'ver_reportes_financieros', 'general.reportes_financieros.ver'
WHERE NOT EXISTS (SELECT 1 FROM permisos WHERE codigo = 'general.reportes_financieros.ver');

INSERT INTO roles (nombre, descripcion)
SELECT 'Consulta financiera', 'Solo consulta y exporta a Excel los reportes de ventas de Con Sentido y Migao — sin ningún otro permiso.'
WHERE NOT EXISTS (SELECT 1 FROM roles WHERE nombre = 'Consulta financiera');

INSERT INTO roles_permisos (rol_id, permiso_id)
SELECT r.id, p.id
FROM roles r
CROSS JOIN permisos p
WHERE r.nombre = 'Consulta financiera'
  AND p.codigo = 'general.reportes_financieros.ver'
  AND NOT EXISTS (SELECT 1 FROM roles_permisos rp WHERE rp.rol_id = r.id AND rp.permiso_id = p.id);
