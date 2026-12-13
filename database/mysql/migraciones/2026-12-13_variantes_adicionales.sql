-- ============================================================================
-- Variantes y adicionales de producto (Migao): el mesero elige, Cocina ve el
-- detalle. Dos conceptos, un solo mecanismo de datos:
--   - "variante": elegir una entre varias opciones que son, en el fondo, el
--     mismo producto (ej. sabor de helado) — no cambia el precio.
--   - "adicional": algo que se suma aparte al producto, con su propio costo
--     (ej. porción de queso) — puede elegirse ninguna, una o varias.
-- Los grupos (ej. "Sabores de helado") son reutilizables entre productos —
-- se crean una sola vez y se asignan a todos los que los necesiten.
--
-- Correr en phpMyAdmin o con el cliente mysql (base sistemapos). Re-ejecutable:
-- todo usa CREATE TABLE IF NOT EXISTS.
--
-- Sintaxis MySQL directa (no Postgres): este archivo se ejecuta tal cual en
-- MySQL, no pasa por la capa de traducción de pool.ts.
-- ============================================================================

CREATE TABLE IF NOT EXISTS grupos_opciones (
  id         CHAR(36) PRIMARY KEY DEFAULT (UUID()),
  nombre     VARCHAR(100) NOT NULL,
  tipo       VARCHAR(20) NOT NULL CHECK (tipo IN ('variante', 'adicional')),
  activo     BOOLEAN NOT NULL DEFAULT true,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- precio_extra en 0 es el caso normal de una "variante" (el sabor no cambia
-- el precio); en una "adicional" lleva el recargo real (ej. el queso).
CREATE TABLE IF NOT EXISTS opciones_grupo (
  id           CHAR(36) PRIMARY KEY DEFAULT (UUID()),
  grupo_id     CHAR(36) NOT NULL,
  nombre       VARCHAR(100) NOT NULL,
  precio_extra DECIMAL(12,2) NOT NULL DEFAULT 0,
  orden        INT NOT NULL DEFAULT 0,
  activo       BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT opciones_grupo_grupo_fk FOREIGN KEY (grupo_id) REFERENCES grupos_opciones (id) ON DELETE CASCADE,
  INDEX idx_opciones_grupo_grupo (grupo_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- Qué grupos aplican a qué producto (N:M) — así "Sabores de helado" se crea
-- una vez y se reutiliza en todos los postres que lo necesiten.
CREATE TABLE IF NOT EXISTS producto_grupos_opciones (
  producto_id CHAR(36) NOT NULL,
  grupo_id    CHAR(36) NOT NULL,
  orden       INT NOT NULL DEFAULT 0,
  PRIMARY KEY (producto_id, grupo_id),
  CONSTRAINT producto_grupos_opciones_producto_fk FOREIGN KEY (producto_id) REFERENCES productos (id) ON DELETE CASCADE,
  CONSTRAINT producto_grupos_opciones_grupo_fk FOREIGN KEY (grupo_id) REFERENCES grupos_opciones (id) ON DELETE CASCADE,
  INDEX idx_producto_grupos_opciones_grupo (grupo_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

-- Lo que el mesero eligió al agregar el ítem, "congelado" con su nombre y
-- precio de ese momento (mismo criterio que orden_items.precio_unitario):
-- si luego se edita o se borra la opción/grupo en el catálogo, lo que ya se
-- pidió no cambia. opcion_id se deja en NULL si la opción original se borra
-- más adelante, para no perder el historial de qué se pidió.
CREATE TABLE IF NOT EXISTS orden_item_opciones (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  orden_item_id BIGINT NOT NULL,
  opcion_id     CHAR(36) NULL,
  grupo_nombre  VARCHAR(100) NOT NULL,
  opcion_nombre VARCHAR(100) NOT NULL,
  tipo          VARCHAR(20) NOT NULL CHECK (tipo IN ('variante', 'adicional')),
  precio_extra  DECIMAL(12,2) NOT NULL DEFAULT 0,
  CONSTRAINT orden_item_opciones_item_fk FOREIGN KEY (orden_item_id) REFERENCES orden_items (id) ON DELETE CASCADE,
  CONSTRAINT orden_item_opciones_opcion_fk FOREIGN KEY (opcion_id) REFERENCES opciones_grupo (id) ON DELETE SET NULL,
  INDEX idx_orden_item_opciones_item (orden_item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
