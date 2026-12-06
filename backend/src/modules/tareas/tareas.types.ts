/**
 * Módulo Tareas / Rutina diaria.
 *
 * `PlantillaTarea` es la regla (qué tarea, para quién, cuándo aplica);
 * `InstanciaTarea` es la ocurrencia concreta de esa regla para un usuario y
 * una fecha, con su propio estado. Ver migración
 * `database/mysql/migraciones/2026-11-03_modulo_tareas.sql` para las tablas.
 */

export type EstadoTarea = "pendiente" | "en_progreso" | "completada" | "omitida";

export interface PlantillaTarea {
  id: string;
  titulo: string;
  descripcion: string | null;
  /** Exactamente uno de rolId/usuarioId está presente (lo garantiza un CHECK en la DB). */
  rolId: number | null;
  usuarioId: string | null;
  tipoRecurrencia: "semanal" | "unica";
  /** 1=lunes..7=domingo. Presente solo si tipoRecurrencia es 'semanal'. */
  diasSemana: number[] | null;
  /** Presente solo si tipoRecurrencia es 'unica'. */
  fechaUnica: string | null;
  orden: number;
  activo: boolean;
}

export interface InstanciaTarea {
  id: string;
  plantillaId: string;
  usuarioId: string;
  fecha: string;
  estado: EstadoTarea;
  /** Vía JOIN a la plantilla — la pantalla nunca necesita pedirlos aparte. */
  titulo: string;
  descripcion: string | null;
  /** Destino de LA PLANTILLA (no de esta instancia puntual) — exactamente uno
   *  de los dos, igual que en `PlantillaTarea`. Sirve para que el service
   *  calcule el "responsable" a mostrar ("Equipo de X" o el nombre puntual)
   *  y para precargar el formulario de editar. */
  rolId: number | null;
  plantillaUsuarioId: string | null;
  tipoRecurrencia: "semanal" | "unica";
  /** "Equipo de <rol>" o el nombre puntual — resuelto por el service, no es
   *  una columna real (ver tareas.service.ts::agregarResponsable). El
   *  repositorio nunca la llena (queda undefined ahí); todo lo que el
   *  service devuelve al controller sí la trae. */
  responsable?: string;
  actualizadoPorId: string | null;
  actualizadoEn: string | null;
  /** Nombre de quien hizo el último cambio — vía LEFT JOIN, evita que cada
   *  pantalla tenga que cruzar `actualizadoPorId` contra la lista de usuarios. */
  actualizadoPorNombre: string | null;
  /**
   * true cuando la fila es una PREVISUALIZACIÓN (fecha futura): se calculó a
   * partir de las plantillas aplicables, pero no existe todavía como fila
   * real en `tareas_instancia` — se genera recién cuando llegue ese día (ver
   * obtenerTareasDelDia/obtenerTareasDelDiaEquipo en tareas.service.ts). El
   * frontend no debe permitir cambiar el estado de una fila con esta
   * bandera, no hay una instancia real a la que escribirle.
   */
  vistaPrevia?: boolean;
}

/**
 * Una tarea del día de TODO el equipo, colapsada por plantilla (no una fila
 * por persona): una tarea de rol con 3 personas aparece UNA sola vez acá,
 * ya que `cambiarEstado` mantiene sincronizadas todas sus instancias
 * hermanas (mismo plantilla_id+fecha) — ver tareas.service.ts. Usado por la
 * vista de Root/Super Root (`GET /tareas/equipo`), que ve el día completo en
 * vez de solo lo propio.
 */
export interface TareaEquipoDia {
  plantillaId: string;
  /** id de una instancia representativa, para escribirle el cambio de
   *  estado — null si es vistaPrevia (fecha futura, no existe fila todavía). */
  instanciaId: string | null;
  fecha: string;
  titulo: string;
  descripcion: string | null;
  /** "Equipo de <rol>" o el nombre puntual, ya resuelto para mostrar. */
  responsable: string;
  rolId: number | null;
  usuarioId: string | null;
  tipoRecurrencia: "semanal" | "unica";
  estado: "pendiente" | "completada";
  completadoPorNombre: string | null;
  completadoEn: string | null;
  vistaPrevia: boolean;
}

// ---------------------------------------------------------------------------
// Tablero compartido por área (tipo Scrum): tarea suelta con un solo estado
// compartido entre quienes se unan. Ver migraciones
// `database/mysql/migraciones/2026-11-07_tareas_scrum.sql` y
// `2026-11-07b_tareas_scrum_en_progreso.sql` para las tablas.
// ---------------------------------------------------------------------------

/** 'cerrada' es terminal: nunca se vuelve a abierta/en_progreso desde ahí
 *  (ver tareas.service.ts::cambiarEstadoTareaScrum). */
export type EstadoTareaScrum = "abierta" | "en_progreso" | "cerrada";

export interface TareaScrum {
  id: string;
  titulo: string;
  area: string;
  descripcion: string | null;
  fecha: string;
  estado: EstadoTareaScrum;
  creadoPorId: string;
  cerradoPorId: string | null;
  cerradoEn: string | null;
  /** Nombre de quien la cerró, vía JOIN — null si nunca se cerró. */
  cerradoPorNombre: string | null;
}

export interface ParticipanteScrum {
  usuarioId: string;
  nombre: string;
}
