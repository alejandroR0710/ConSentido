-- ============================================================================
-- Rediseño de Tareas: una tarea asignada a un ROL ahora se completa UNA sola
-- vez para todo el equipo (antes cada quien tenía su propia instancia
-- independiente) — ver tareas.service.ts::cambiarEstado, que ahora propaga el
-- estado a todas las instancias de la misma plantilla+fecha.
--
-- Esta tabla es para "editar solo esta fecha" de una plantilla semanal: en
-- vez de tocar toda la serie, se registra una excepción (ese día la plantilla
-- original deja de aplicar) y se crea una plantilla 'unica' aparte con el
-- contenido editado solo para esa fecha — ver tareas.service.ts::editarOcurrencia.
--
-- Correr UNA vez en phpMyAdmin (base de datos del sistema → pestaña SQL).
-- ============================================================================

CREATE TABLE tareas_plantilla_excepcion (
  plantilla_id CHAR(36) NOT NULL,
  fecha        DATE NOT NULL,
  PRIMARY KEY (plantilla_id, fecha),
  FOREIGN KEY (plantilla_id) REFERENCES tareas_plantilla(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
