-- ============================================================================
-- Talleres / Experiencias: reservas con anticipo, participantes y mesa de taller.
--
-- Correr en phpMyAdmin o con el cliente mysql (base sistemapos). Es
-- re-ejecutable: el ALTER de mesas se guarda con information_schema y los
-- INSERT de catálogo usan WHERE NOT EXISTS.
--
-- Sintaxis MySQL directa (no Postgres): este archivo se ejecuta tal cual en
-- MySQL, no pasa por la capa de traducción de pool.ts.
-- ============================================================================

-- Mesa de taller: marca las mesas que sirven para reservas de talleres.
-- MySQL no tiene ADD COLUMN IF NOT EXISTS, así que se usa un SQL dinámico
-- que solo agrega la columna si todavía no existe.
SET @existe_es_taller := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mesas' AND COLUMN_NAME = 'es_taller'
);
SET @sql_es_taller := IF(
  @existe_es_taller = 0,
  'ALTER TABLE mesas ADD COLUMN es_taller BOOLEAN NOT NULL DEFAULT FALSE',
  'SELECT 1'
);
PREPARE stmt_es_taller FROM @sql_es_taller;
EXECUTE stmt_es_taller;
DEALLOCATE PREPARE stmt_es_taller;

-- Reservas de un taller. Mismo default de id que el resto del esquema:
-- CHAR(36) DEFAULT (UUID()) generado por la base de datos (ver `ordenes`,
-- `usuarios`). mesas.id es INT, por eso mesa_id es INT.
CREATE TABLE IF NOT EXISTS talleres_reservas (
  id                CHAR(36) PRIMARY KEY DEFAULT (UUID()),
  mesa_id           INT NOT NULL,
  fecha             DATE NOT NULL,
  hora_inicio       TIME NOT NULL,
  hora_fin          TIME NOT NULL,
  cantidad_personas INT NOT NULL,
  responsable       VARCHAR(150) NOT NULL,
  descripcion       TEXT,
  monto_total       DECIMAL(12,2) NOT NULL,
  estado            VARCHAR(20) NOT NULL DEFAULT 'reservado'
                    CHECK (estado IN ('reservado', 'pagado', 'cerrado')),
  usuario_id        CHAR(36) NOT NULL,
  created_at        DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  closed_at         DATETIME(6) NULL,
  CONSTRAINT talleres_reservas_chk_personas CHECK (cantidad_personas > 0),
  CONSTRAINT talleres_reservas_chk_monto CHECK (monto_total > 0),
  CONSTRAINT talleres_reservas_chk_horas CHECK (hora_fin > hora_inicio),
  CONSTRAINT talleres_reservas_mesa_fk FOREIGN KEY (mesa_id) REFERENCES mesas (id),
  CONSTRAINT talleres_reservas_usuario_fk FOREIGN KEY (usuario_id) REFERENCES usuarios (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE IF NOT EXISTS talleres_reserva_participantes (
  id         BIGINT AUTO_INCREMENT PRIMARY KEY,
  reserva_id CHAR(36) NOT NULL,
  nombre     VARCHAR(150) NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CONSTRAINT talleres_reserva_participantes_reserva_fk
    FOREIGN KEY (reserva_id) REFERENCES talleres_reservas (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- Módulo de catálogo para los anticipos (lo usa caja como modulo_origen).
INSERT INTO modulos (slug, nombre)
SELECT 'anticipos_talleres', 'Anticipos de Talleres'
WHERE NOT EXISTS (SELECT 1 FROM modulos WHERE slug = 'anticipos_talleres');

-- Permisos del módulo 'talleres'.
INSERT INTO permisos (modulo_id, accion, codigo)
SELECT m.id, v.accion, v.codigo
FROM modulos m
CROSS JOIN (
  SELECT 'ver' AS accion, 'talleres.reservas.ver' AS codigo
  UNION ALL SELECT 'crear', 'talleres.reservas.crear'
  UNION ALL SELECT 'cobrar_saldo', 'talleres.reservas.cobrar_saldo'
  UNION ALL SELECT 'cerrar', 'talleres.reservas.cerrar'
) v
WHERE m.slug = 'talleres'
  AND NOT EXISTS (SELECT 1 FROM permisos p WHERE p.codigo = v.codigo);

-- Se otorgan a los mismos roles que ya tienen general.caja.registrar_ingreso.
INSERT INTO roles_permisos (rol_id, permiso_id)
SELECT rp.rol_id, p.id
FROM roles_permisos rp
JOIN permisos base ON base.id = rp.permiso_id AND base.codigo = 'general.caja.registrar_ingreso'
JOIN permisos p ON p.codigo IN (
  'talleres.reservas.ver', 'talleres.reservas.crear',
  'talleres.reservas.cobrar_saldo', 'talleres.reservas.cerrar'
)
WHERE NOT EXISTS (
  SELECT 1 FROM roles_permisos rp2 WHERE rp2.rol_id = rp.rol_id AND rp2.permiso_id = p.id
);
