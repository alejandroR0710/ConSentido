import { pool } from "../../shared/db/pool";
import type {
  EstadoTarea,
  EstadoTareaScrum,
  InstanciaTarea,
  ParticipanteScrum,
  PlantillaTarea,
  TareaScrum,
} from "./tareas.types";

// ---------------------------------------------------------------------------
// dias_semana es un CSV libre en la columna (ej. '1,2,3'); acá vive la única
// conversión CSV ↔ number[] del módulo. Se valida 1..7 y se quitan
// duplicados tanto al leer como al escribir — no hay CHECK para esto en la
// DB, la validación vive en código (decisión de la revisión de la Tarea 1).
// ---------------------------------------------------------------------------

function diasSemanaDesdeCsv(csv: string | null): number[] | null {
  if (csv === null) return null;
  const dias = new Set<number>();
  for (const parte of csv.split(",")) {
    const n = Number(parte.trim());
    if (Number.isInteger(n) && n >= 1 && n <= 7) dias.add(n);
  }
  return [...dias].sort((a, b) => a - b);
}

function diasSemanaACsv(dias: number[] | null): string | null {
  if (dias === null) return null;
  const unicos = new Set<number>();
  for (const n of dias) {
    if (Number.isInteger(n) && n >= 1 && n <= 7) unicos.add(n);
  }
  if (unicos.size === 0) return null;
  return [...unicos].sort((a, b) => a - b).join(",");
}

function mapPlantilla(row: any): PlantillaTarea {
  return {
    id: row.id,
    titulo: row.titulo,
    descripcion: row.descripcion,
    rolId: row.rol_id,
    usuarioId: row.usuario_id,
    tipoRecurrencia: row.tipo_recurrencia,
    diasSemana: diasSemanaDesdeCsv(row.dias_semana),
    fechaUnica: row.fecha_unica,
    orden: row.orden,
    activo: row.activo,
  };
}

function mapInstancia(row: any): InstanciaTarea {
  return {
    id: row.id,
    plantillaId: row.plantilla_id,
    usuarioId: row.usuario_id,
    fecha: row.fecha,
    estado: row.estado,
    titulo: row.titulo,
    descripcion: row.descripcion,
    rolId: row.rol_id,
    plantillaUsuarioId: row.plantilla_usuario_id,
    tipoRecurrencia: row.tipo_recurrencia,
    actualizadoPorId: row.actualizado_por_id,
    actualizadoEn: row.actualizado_en,
    actualizadoPorNombre: row.actualizado_por_nombre,
  };
}

const COLUMNAS_PLANTILLA =
  "id, titulo, descripcion, rol_id, usuario_id, tipo_recurrencia, dias_semana, fecha_unica, orden, activo";

/** JOIN a tareas_plantilla (destino/recurrencia, para que el service calcule
 *  el "responsable" sin una consulta aparte) y LEFT JOIN a usuarios (nombre
 *  de quien hizo el último cambio) — todo query que arma una instancia para
 *  mostrarla usa este mismo bloque de columnas. */
const COLUMNAS_INSTANCIA = `i.id, i.plantilla_id, i.usuario_id, i.fecha, i.estado,
       p.titulo, p.descripcion, p.rol_id, p.usuario_id AS plantilla_usuario_id, p.tipo_recurrencia,
       i.actualizado_por_id, i.actualizado_en, au.nombre AS actualizado_por_nombre`;

/**
 * Plantillas activas que aplican para `usuarioId` (con roles `rolIds`) en
 * `fecha`: coincide por CUALQUIERA de sus roles o por asignación directa al
 * usuario, y dentro de eso, por el criterio de recurrencia de cada plantilla
 * (semanal → el día de semana de `fecha` está en `dias_semana`; única →
 * `fecha_unica = fecha`).
 *
 * `DATE(created_at) <= $1` excluye plantillas creadas DESPUÉS de `fecha`: sin
 * esto, generar instancias para una fecha pasada anterior a la creación de la
 * plantilla fabricaría historial falso (una tarea "pendiente" en un día en
 * que esa plantilla ni existía) — ver Review Focus del plan.
 */
/** Condición de recurrencia + excepción, compartida por las dos variantes de
 *  abajo (con/sin filtro de destino) — una plantilla con una excepción
 *  registrada para `fecha` (ver crearExcepcion) no aplica ese día aunque su
 *  recurrencia la cubra, porque esa fecha puntual ya quedó separada en una
 *  plantilla 'unica' aparte (ver tareas.service.ts::editarOcurrencia). */
const CONDICION_RECURRENCIA = `
  DATE(created_at) <= $1
  AND (
    (tipo_recurrencia = 'semanal' AND FIND_IN_SET(WEEKDAY($1) + 1, dias_semana) > 0)
    OR (tipo_recurrencia = 'unica' AND fecha_unica = $1)
  )
  AND NOT EXISTS (
    SELECT 1 FROM tareas_plantilla_excepcion e WHERE e.plantilla_id = tareas_plantilla.id AND e.fecha = $1
  )
`;

export async function listarPlantillasAplicables(
  fecha: string,
  usuarioId: string,
  rolIds: number[],
): Promise<PlantillaTarea[]> {
  const result = await pool.query(
    `SELECT ${COLUMNAS_PLANTILLA}
       FROM tareas_plantilla
      WHERE activo = true
        AND (rol_id = ANY($2) OR usuario_id = $3)
        AND ${CONDICION_RECURRENCIA}
      ORDER BY orden ASC`,
    [fecha, rolIds, usuarioId],
  );
  return result.rows.map(mapPlantilla);
}

/** Igual que la anterior pero sin filtrar por destino — todas las plantillas
 *  activas que aplican ese día, de cualquier rol o usuario. Para la vista de
 *  equipo de Root/Super Root (ver tareas.service.ts::obtenerTareasDelDiaEquipo). */
export async function listarPlantillasAplicablesGlobal(fecha: string): Promise<PlantillaTarea[]> {
  const result = await pool.query(
    `SELECT ${COLUMNAS_PLANTILLA}
       FROM tareas_plantilla
      WHERE activo = true
        AND ${CONDICION_RECURRENCIA}
      ORDER BY orden ASC`,
    [fecha],
  );
  return result.rows.map(mapPlantilla);
}

/** Idempotente — "solo esta fecha" se puede volver a guardar sin duplicar. */
export async function crearExcepcion(plantillaId: string, fecha: string): Promise<void> {
  await pool.query(
    `INSERT INTO tareas_plantilla_excepcion (plantilla_id, fecha)
     VALUES ($1, $2)
     ON DUPLICATE KEY UPDATE plantilla_id = plantilla_id`,
    [plantillaId, fecha],
  );
}

/**
 * "Hoy" resuelto contra la sesión MySQL (fija en -05:00, ver pool.ts), nunca
 * con `new Date()` de Node — misma convención que `resolverFecha` en
 * tareas.routes.ts. Usado por el service para no generar instancias
 * perezosas de un día que todavía no llegó (ver Review Focus del plan).
 */
export async function obtenerFechaHoy(): Promise<string> {
  const result = await pool.query<{ hoy: string }>("SELECT CURDATE() AS hoy");
  return result.rows[0].hoy;
}

/**
 * Crea la instancia de `fecha` para cada plantilla aplicable que todavía no
 * la tenga. `ON DUPLICATE KEY UPDATE id = id` es un no-op: hace que el
 * INSERT sea idempotente (puede llamarse en cada visita del usuario a la
 * pantalla) sin lanzar error de duplicado contra el UNIQUE existente.
 */
export async function generarInstanciasFaltantes(
  plantillas: PlantillaTarea[],
  usuarioId: string,
  fecha: string,
): Promise<void> {
  for (const plantilla of plantillas) {
    await pool.query(
      `INSERT INTO tareas_instancia (plantilla_id, usuario_id, fecha)
       VALUES ($1, $2, $3)
       ON DUPLICATE KEY UPDATE id = id`,
      [plantilla.id, usuarioId, fecha],
    );
  }
}

/** `p.activo = true`: una plantilla eliminada (ver eliminarPlantilla, borrado
 *  lógico) no debe seguir apareciendo para el empleado aunque su instancia de
 *  hoy ya se hubiera generado antes de eliminarla — mismo criterio que ya
 *  aplicaban listarPlantillasAplicables*, acá extendido a instancias ya
 *  creadas. */
export async function listarInstanciasDeUsuario(usuarioId: string, fecha: string): Promise<InstanciaTarea[]> {
  const result = await pool.query(
    `SELECT ${COLUMNAS_INSTANCIA}
       FROM tareas_instancia i
       JOIN tareas_plantilla p ON p.id = i.plantilla_id
       LEFT JOIN usuarios au ON au.id = i.actualizado_por_id
      WHERE i.usuario_id = $1 AND i.fecha = $2 AND p.activo = true
      ORDER BY p.orden ASC`,
    [usuarioId, fecha],
  );
  return result.rows.map(mapInstancia);
}

/** Todas las instancias de una plantilla en una fecha — para propagar un
 *  cambio de estado a todo el equipo (ver tareas.service.ts::cambiarEstado). */
export async function listarInstanciasDePlantilla(plantillaId: string, fecha: string): Promise<InstanciaTarea[]> {
  const result = await pool.query(
    `SELECT ${COLUMNAS_INSTANCIA}
       FROM tareas_instancia i
       JOIN tareas_plantilla p ON p.id = i.plantilla_id
       LEFT JOIN usuarios au ON au.id = i.actualizado_por_id
      WHERE i.plantilla_id = $1 AND i.fecha = $2`,
    [plantillaId, fecha],
  );
  return result.rows.map(mapInstancia);
}

/** Propaga el mismo estado/autor a TODAS las instancias de una plantilla en
 *  esa fecha de una sola vez — una tarea de rol compartida por el equipo
 *  queda completada para todos cuando cualquiera la marca, sin que cada
 *  quien tenga que repetirlo (si la plantilla es de un solo usuario, esto
 *  actualiza esa única fila, sin efecto extra). */
export async function actualizarEstadoInstanciasDePlantilla(
  plantillaId: string,
  fecha: string,
  estado: EstadoTarea,
  actualizadoPorId: string,
): Promise<void> {
  await pool.query(
    `UPDATE tareas_instancia
        SET estado = $3, actualizado_por_id = $4, actualizado_en = now()
      WHERE plantilla_id = $1 AND fecha = $2`,
    [plantillaId, fecha, estado, actualizadoPorId],
  );
}

/** Para que el service valide dueño antes de actualizar. */
export async function obtenerInstanciaPorId(id: string): Promise<InstanciaTarea | null> {
  const result = await pool.query(
    `SELECT ${COLUMNAS_INSTANCIA}
       FROM tareas_instancia i
       JOIN tareas_plantilla p ON p.id = i.plantilla_id
       LEFT JOIN usuarios au ON au.id = i.actualizado_por_id
      WHERE i.id = $1`,
    [id],
  );
  return result.rowCount ? mapInstancia(result.rows[0]) : null;
}

export async function actualizarEstadoInstancia(
  id: string,
  estado: EstadoTarea,
  actualizadoPorId: string,
): Promise<InstanciaTarea | null> {
  const result = await pool.query(
    `UPDATE tareas_instancia
        SET estado = $2, actualizado_por_id = $3, actualizado_en = now()
      WHERE id = $1
      RETURNING id`,
    [id, estado, actualizadoPorId],
  );
  if (!result.rowCount) return null;
  return obtenerInstanciaPorId(id);
}

export async function obtenerPlantillaPorId(id: string): Promise<PlantillaTarea | null> {
  const result = await pool.query(`SELECT ${COLUMNAS_PLANTILLA} FROM tareas_plantilla WHERE id = $1`, [id]);
  return result.rowCount ? mapPlantilla(result.rows[0]) : null;
}

export async function crearPlantilla(
  datos: Omit<PlantillaTarea, "id" | "activo"> & { creadoPorId: string },
): Promise<PlantillaTarea> {
  const result = await pool.query(
    `INSERT INTO tareas_plantilla
       (titulo, descripcion, rol_id, usuario_id, tipo_recurrencia, dias_semana, fecha_unica, orden, creado_por_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING ${COLUMNAS_PLANTILLA}`,
    [
      datos.titulo,
      datos.descripcion,
      datos.rolId,
      datos.usuarioId,
      datos.tipoRecurrencia,
      diasSemanaACsv(datos.diasSemana),
      datos.fechaUnica,
      datos.orden,
      datos.creadoPorId,
    ],
  );
  return mapPlantilla(result.rows[0]);
}

export async function actualizarPlantilla(
  id: string,
  cambios: Partial<
    Pick<
      PlantillaTarea,
      "titulo" | "descripcion" | "orden" | "activo" | "diasSemana" | "fechaUnica" | "rolId" | "usuarioId"
    >
  >,
): Promise<PlantillaTarea | null> {
  const sets: string[] = [];
  const values: unknown[] = [id];

  function agregar(columna: string, valor: unknown) {
    values.push(valor);
    sets.push(`${columna} = $${values.length}`);
  }

  if (cambios.rolId !== undefined) agregar("rol_id", cambios.rolId);
  if (cambios.usuarioId !== undefined) agregar("usuario_id", cambios.usuarioId);
  if (cambios.titulo !== undefined) agregar("titulo", cambios.titulo);
  if (cambios.descripcion !== undefined) agregar("descripcion", cambios.descripcion);
  if (cambios.orden !== undefined) agregar("orden", cambios.orden);
  if (cambios.activo !== undefined) agregar("activo", cambios.activo);
  if (cambios.diasSemana !== undefined) agregar("dias_semana", diasSemanaACsv(cambios.diasSemana));
  if (cambios.fechaUnica !== undefined) agregar("fecha_unica", cambios.fechaUnica);

  if (sets.length === 0) return obtenerPlantillaPorId(id);

  const result = await pool.query(`UPDATE tareas_plantilla SET ${sets.join(", ")} WHERE id = $1 RETURNING id`, values);
  if (!result.rowCount) return null;
  return obtenerPlantillaPorId(id);
}

/** Todas las instancias de `fecha` cuyo plantilla_id esté en la lista dada —
 *  para armar la vista de equipo (ver tareas.service.ts::obtenerTareasDelDiaEquipo),
 *  que ya resolvió qué plantillas aplican y solo necesita sus filas reales. */
export async function listarInstanciasPorPlantillas(plantillaIds: string[], fecha: string): Promise<InstanciaTarea[]> {
  if (plantillaIds.length === 0) return [];
  const result = await pool.query(
    `SELECT ${COLUMNAS_INSTANCIA}
       FROM tareas_instancia i
       JOIN tareas_plantilla p ON p.id = i.plantilla_id
       LEFT JOIN usuarios au ON au.id = i.actualizado_por_id
      WHERE i.plantilla_id = ANY($1) AND i.fecha = $2`,
    [plantillaIds, fecha],
  );
  return result.rows.map(mapInstancia);
}

// ---------------------------------------------------------------------------
// Tablero compartido por área (tipo Scrum). Ver migración
// `database/mysql/migraciones/2026-11-07_tareas_scrum.sql` para las tablas.
// ---------------------------------------------------------------------------

function mapTareaScrum(row: any): TareaScrum {
  return {
    id: row.id,
    titulo: row.titulo,
    area: row.area,
    descripcion: row.descripcion,
    fecha: row.fecha,
    estado: row.estado,
    creadoPorId: row.creado_por_id,
    cerradoPorId: row.cerrado_por_id,
    cerradoEn: row.cerrado_en,
    cerradoPorNombre: row.cerrado_por_nombre ?? null,
  };
}

const COLUMNAS_TAREA_SCRUM = "id, titulo, area, descripcion, fecha, estado, creado_por_id, cerrado_por_id, cerrado_en";

/** `RETURNING` (crear/cambiar estado) no puede traer el JOIN al nombre de
 *  quien cerró — esas dos funciones devuelven `cerradoPorNombre: null` desde
 *  `mapTareaScrum` (fila recién creada, o el propio UPDATE que no lo
 *  necesita para su resultado) y quien sí lo necesita vuelve a pedir la fila
 *  completa con `obtenerTareaScrumPorId`. */
export async function crearTareaScrum(datos: {
  titulo: string;
  area: string;
  descripcion: string | null;
  fecha: string;
  creadoPorId: string;
}): Promise<TareaScrum> {
  const result = await pool.query(
    `INSERT INTO tareas_scrum (titulo, area, descripcion, fecha, creado_por_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${COLUMNAS_TAREA_SCRUM}`,
    [datos.titulo, datos.area, datos.descripcion, datos.fecha, datos.creadoPorId],
  );
  return mapTareaScrum(result.rows[0]);
}

/** Todas las tareas de `fecha`, sin participantes (eso es una consulta
 *  aparte — ver listarParticipantes/listarParticipantesDeVariasTareas —
 *  para no traer ese JOIN si el caller no lo necesita). Sí trae el nombre de
 *  quien cerró cada una (si aplica), vía LEFT JOIN. */
export async function listarTareasScrumDelDia(fecha: string): Promise<TareaScrum[]> {
  const result = await pool.query(
    `SELECT ts.id, ts.titulo, ts.area, ts.descripcion, ts.fecha, ts.estado, ts.creado_por_id,
            ts.cerrado_por_id, ts.cerrado_en, u.nombre AS cerrado_por_nombre
       FROM tareas_scrum ts
       LEFT JOIN usuarios u ON u.id = ts.cerrado_por_id
      WHERE ts.fecha = $1
      ORDER BY ts.created_at ASC`,
    [fecha],
  );
  return result.rows.map(mapTareaScrum);
}

export async function obtenerTareaScrumPorId(id: string): Promise<TareaScrum | null> {
  const result = await pool.query(
    `SELECT ts.id, ts.titulo, ts.area, ts.descripcion, ts.fecha, ts.estado, ts.creado_por_id,
            ts.cerrado_por_id, ts.cerrado_en, u.nombre AS cerrado_por_nombre
       FROM tareas_scrum ts
       LEFT JOIN usuarios u ON u.id = ts.cerrado_por_id
      WHERE ts.id = $1`,
    [id],
  );
  return result.rowCount ? mapTareaScrum(result.rows[0]) : null;
}

/**
 * Cambia el estado de la tarea ('abierta'/'en_progreso' libremente, o
 * 'cerrada' — terminal). El `AND estado != 'cerrada'` en el WHERE es lo que
 * hace que tocar una tarea ya cerrada (incluso "cerrarla" de nuevo) no haga
 * nada: la segunda vez `rowCount` es 0 y se devuelve null, igual que
 * `actualizarEstadoInstancia` en este archivo — el caller decide si es
 * porque la tarea no existe o porque ya estaba cerrada. Pasar a 'cerrada' es
 * lo único que además escribe `cerrado_por_id`/`cerrado_en`; pasar a
 * 'abierta'/'en_progreso' solo toca `estado`.
 */
export async function cambiarEstadoTareaScrum(
  id: string,
  estado: EstadoTareaScrum,
  actualizadoPorId: string,
): Promise<TareaScrum | null> {
  const result =
    estado === "cerrada"
      ? await pool.query(
          `UPDATE tareas_scrum
              SET estado = 'cerrada', cerrado_por_id = $2, cerrado_en = now()
            WHERE id = $1 AND estado != 'cerrada'
            RETURNING id`,
          [id, actualizadoPorId],
        )
      : await pool.query(
          `UPDATE tareas_scrum SET estado = $2 WHERE id = $1 AND estado != 'cerrada' RETURNING id`,
          [id, estado],
        );
  if (!result.rowCount) return null;
  return obtenerTareaScrumPorId(id);
}

function mapParticipante(row: any): ParticipanteScrum {
  return { usuarioId: row.usuario_id, nombre: row.nombre };
}

export async function listarParticipantes(tareaId: string): Promise<ParticipanteScrum[]> {
  const result = await pool.query(
    `SELECT p.usuario_id, u.nombre
       FROM tareas_scrum_participantes p
       JOIN usuarios u ON u.id = p.usuario_id
      WHERE p.tarea_id = $1
      ORDER BY p.unido_en ASC`,
    [tareaId],
  );
  return result.rows.map(mapParticipante);
}

/**
 * Misma consulta que `listarParticipantes` pero para varias tareas en un
 * solo viaje a la DB (`= ANY($1)`, mismo patrón que `velas.repository.ts`),
 * para no hacer N consultas al listar el tablero completo de un día.
 */
export async function listarParticipantesDeVariasTareas(tareaIds: string[]): Promise<Map<string, ParticipanteScrum[]>> {
  const mapa = new Map<string, ParticipanteScrum[]>();
  if (tareaIds.length === 0) return mapa;
  const result = await pool.query(
    `SELECT p.tarea_id, p.usuario_id, u.nombre
       FROM tareas_scrum_participantes p
       JOIN usuarios u ON u.id = p.usuario_id
      WHERE p.tarea_id = ANY($1)
      ORDER BY p.unido_en ASC`,
    [tareaIds],
  );
  for (const row of result.rows) {
    const lista = mapa.get(row.tarea_id) ?? [];
    lista.push(mapParticipante(row));
    mapa.set(row.tarea_id, lista);
  }
  return mapa;
}

export async function estaUnido(tareaId: string, usuarioId: string): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM tareas_scrum_participantes WHERE tarea_id = $1 AND usuario_id = $2`,
    [tareaId, usuarioId],
  );
  return result.rowCount > 0;
}

/** `ON DUPLICATE KEY UPDATE usuario_id = usuario_id` es un no-op: hace que
 *  unirse dos veces no falle contra la PRIMARY KEY (tarea_id, usuario_id) —
 *  mismo patrón que `generarInstanciasFaltantes` en este mismo archivo. */
export async function unirseATarea(tareaId: string, usuarioId: string): Promise<void> {
  await pool.query(
    `INSERT INTO tareas_scrum_participantes (tarea_id, usuario_id)
     VALUES ($1, $2)
     ON DUPLICATE KEY UPDATE usuario_id = usuario_id`,
    [tareaId, usuarioId],
  );
}

/** Idempotente: no falla si el usuario ya no estaba unido (DELETE sin WHERE
 *  que matchee ninguna fila simplemente afecta 0 filas). */
export async function salirDeTarea(tareaId: string, usuarioId: string): Promise<void> {
  await pool.query(`DELETE FROM tareas_scrum_participantes WHERE tarea_id = $1 AND usuario_id = $2`, [
    tareaId,
    usuarioId,
  ]);
}
