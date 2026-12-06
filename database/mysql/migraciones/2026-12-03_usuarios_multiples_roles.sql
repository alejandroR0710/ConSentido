-- ============================================================================
-- Un usuario puede tener varios roles a la vez (ej. Cajero + Mesero): sus
-- permisos, módulos visibles y navegación pasan a ser la UNIÓN de todos los
-- roles asignados. `usuarios.rol_id` se mantiene sin cambios (queda como el
-- primer rol asignado, por compatibilidad), pero ya no es la fuente de
-- verdad: toda la autorización ahora consulta esta tabla puente, igual que
-- roles_permisos/usuarios_modulos.
--
-- Correr UNA vez en phpMyAdmin (base de datos del sistema → pestaña SQL).
-- El CREATE TABLE no es re-ejecutable (ya existiría la tabla); el INSERT de
-- abajo sí (siembra cada usuario existente con su único rol_id actual).
-- ============================================================================

CREATE TABLE usuarios_roles (
  usuario_id CHAR(36) NOT NULL,
  rol_id     INT NOT NULL,
  PRIMARY KEY (usuario_id, rol_id),
  FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
  FOREIGN KEY (rol_id) REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

INSERT INTO usuarios_roles (usuario_id, rol_id)
SELECT u.id, u.rol_id
  FROM usuarios u
 WHERE NOT EXISTS (
   SELECT 1 FROM usuarios_roles ur WHERE ur.usuario_id = u.id AND ur.rol_id = u.rol_id
 );
