-- ============================================================================
-- Verificación de transferencias Bancolombia: pagos leídos de los correos de
-- alerta, vínculos pago <-> cobro de caja, alarmas y latido de Gmail; más el
-- permiso general.caja.verificar_banco (Root, Super Root, Cajero).
--
-- Correr en phpMyAdmin ANTES del push. Re-ejecutable: CREATE TABLE IF NOT
-- EXISTS, índice condicional, INSERT IGNORE y WHERE NOT EXISTS. Sintaxis MySQL directa.
-- ============================================================================

-- Índice para leer los ingresos por banco recientes (cada consulta del panel).
-- CREATE INDEX no tiene IF NOT EXISTS en MySQL: se arma solo si falta.
SET @idx_banco := (SELECT COUNT(*) FROM information_schema.STATISTICS
                    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'movimientos_caja'
                      AND INDEX_NAME = 'idx_movimientos_caja_banco');
SET @sql_banco := IF(@idx_banco = 0,
  'CREATE INDEX idx_movimientos_caja_banco ON movimientos_caja (metodo_pago, tipo, created_at)',
  'SELECT 1');
PREPARE stmt_banco FROM @sql_banco; EXECUTE stmt_banco; DEALLOCATE PREPARE stmt_banco;

CREATE TABLE IF NOT EXISTS pagos_bancolombia (
  id              BIGINT AUTO_INCREMENT PRIMARY KEY,
  gmail_id        VARCHAR(64) NOT NULL UNIQUE,
  pagador         VARCHAR(160) NOT NULL,
  monto           DECIMAL(12,2) NOT NULL CHECK (monto > 0),
  cuenta_ultimos4 CHAR(4) NOT NULL,
  fecha_pago      DATETIME NOT NULL,
  recibido_en     DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  descartado      TINYINT(1) NOT NULL DEFAULT 0,
  motivo_descarte VARCHAR(200) NULL,
  descartado_por  CHAR(36) NULL,
  INDEX idx_pagos_bancolombia_fecha (fecha_pago)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE IF NOT EXISTS pagos_bancolombia_vinculos (
  id                 BIGINT AUTO_INCREMENT PRIMARY KEY,
  pago_id            BIGINT NOT NULL,
  movimiento_caja_id BIGINT NULL UNIQUE,
  monto              DECIMAL(12,2) NOT NULL,
  ref_entidad        VARCHAR(80) NULL,
  ref_id             VARCHAR(64) NULL,
  -- created_at del movimiento al vincular: si el movimiento se borra y se
  -- re-crea partido (cerrarTaller), el vínculo se pasa a la fila hermana.
  cobro_creado_en    DATETIME(6) NULL,
  creado_en          DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  creado_por         CHAR(36) NULL,
  FOREIGN KEY (pago_id) REFERENCES pagos_bancolombia(id),
  FOREIGN KEY (movimiento_caja_id) REFERENCES movimientos_caja(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- Pares (cobro, pago) que alguien desvinculó a mano: el emparejamiento
-- automático no los vuelve a unir (vincular a mano sí, y borra la exclusión).
CREATE TABLE IF NOT EXISTS pagos_bancolombia_exclusiones (
  movimiento_caja_id BIGINT NOT NULL,
  pago_id            BIGINT NOT NULL,
  created_at         DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (movimiento_caja_id, pago_id),
  FOREIGN KEY (movimiento_caja_id) REFERENCES movimientos_caja(id) ON DELETE CASCADE,
  FOREIGN KEY (pago_id) REFERENCES pagos_bancolombia(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE IF NOT EXISTS pagos_bancolombia_no_reconocidos (
  gmail_id    VARCHAR(64) PRIMARY KEY,
  asunto      VARCHAR(200) NULL,
  extracto    VARCHAR(400) NULL,
  motivo      VARCHAR(40) NOT NULL,
  recibido_en DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  revisado    TINYINT(1) NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE IF NOT EXISTS verificacion_banco_manual (
  movimiento_caja_id BIGINT PRIMARY KEY,
  usuario_id         CHAR(36) NOT NULL,
  motivo             VARCHAR(200) NOT NULL,
  creado_en          DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  FOREIGN KEY (movimiento_caja_id) REFERENCES movimientos_caja(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- clave: '<clave del cobro>:sin_pago', 'borrado:<cobro>', 'manual:<cobro>' o 'sin_conexion:<fecha-hora del corte>'
CREATE TABLE IF NOT EXISTS verificacion_banco_alertas (
  clave     VARCHAR(191) PRIMARY KEY,
  creado_en DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE IF NOT EXISTS verificacion_banco_estado (
  id            TINYINT PRIMARY KEY,
  ultimo_latido DATETIME(6) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
INSERT IGNORE INTO verificacion_banco_estado (id, ultimo_latido) VALUES (1, NULL);

INSERT INTO permisos (modulo_id, accion, codigo)
SELECT m.id, 'verificar_banco', 'general.caja.verificar_banco'
FROM modulos m
WHERE m.slug = 'general'
  AND NOT EXISTS (SELECT 1 FROM permisos p WHERE p.codigo = 'general.caja.verificar_banco');

INSERT INTO roles_permisos (rol_id, permiso_id)
SELECT r.id, p.id
FROM roles r
JOIN permisos p ON p.codigo = 'general.caja.verificar_banco'
WHERE r.nombre IN ('Root', 'Super Root', 'Cajero')
  AND NOT EXISTS (
    SELECT 1 FROM roles_permisos rp2 WHERE rp2.rol_id = r.id AND rp2.permiso_id = p.id
  );
