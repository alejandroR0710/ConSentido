-- ============================================================================
-- Cobros pendientes de verificación: cobros por banco guardados sin registrar
-- en el servidor; se registran solos cuando llega el correo de Bancolombia que
-- coincide (estados: esperando, registrando, registrado, revisar, cancelado).
--
-- Correr en phpMyAdmin ANTES del push. Re-ejecutable (CREATE TABLE IF NOT
-- EXISTS + columna `extra` agregada solo si falta). Requiere la migración 2026-12-28_verificacion_banco.sql.
-- ============================================================================

CREATE TABLE IF NOT EXISTS cobros_pendientes_banco (
  id                 BIGINT AUTO_INCREMENT PRIMARY KEY,
  clave_idempotencia VARCHAR(64) NOT NULL UNIQUE,
  tipo               VARCHAR(20) NOT NULL,
  referencia_id      VARCHAR(64) NULL,
  payload            JSON NOT NULL,
  monto_banco        DECIMAL(12,2) NOT NULL,
  usuario_id         CHAR(36) NOT NULL,
  rol_ids            JSON NOT NULL,
  creado_en          DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  estado             VARCHAR(12) NOT NULL DEFAULT 'esperando',
  pago_id            BIGINT NULL UNIQUE,
  error              TEXT NULL,
  movimiento_ids     JSON NULL,
  resuelto_por       CHAR(36) NULL,
  resuelto_en        DATETIME(6) NULL,
  motivo             TEXT NULL,
  alertado           TINYINT(1) NOT NULL DEFAULT 0,
  extra              JSON NULL,
  INDEX idx_cobros_pendientes_estado (estado, creado_en),
  INDEX idx_cobros_pendientes_ref (referencia_id, estado),
  FOREIGN KEY (usuario_id) REFERENCES usuarios(id),
  FOREIGN KEY (resuelto_por) REFERENCES usuarios(id),
  FOREIGN KEY (pago_id) REFERENCES pagos_bancolombia(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- Columna `extra` (datos auxiliares del cobro, p. ej. la cotización que se factura): solo si la tabla
-- ya existía sin ella.
SET @tiene_extra := (SELECT COUNT(*) FROM information_schema.COLUMNS
                      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cobros_pendientes_banco'
                        AND COLUMN_NAME = 'extra');
SET @sql_extra := IF(@tiene_extra = 0,
  'ALTER TABLE cobros_pendientes_banco ADD COLUMN extra JSON NULL AFTER alertado',
  'SELECT 1');
PREPARE stmt_extra FROM @sql_extra;
EXECUTE stmt_extra;
DEALLOCATE PREPARE stmt_extra;
