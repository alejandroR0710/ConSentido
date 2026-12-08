import { Errors } from "../../shared/utils/app-error";
import * as usuariosRepo from "../general/usuarios/usuarios.repository";
import * as repo from "./tareas.repository";
import type {
  EstadoTarea,
  EstadoTareaScrum,
  InstanciaTarea,
  ParticipanteScrum,
  PlantillaTarea,
  TareaEquipoDia,
  TareaScrum,
} from "./tareas.types";

/** "Equipo de <rol>" o el nombre puntual — mismo criterio en toda la vista de
 *  equipo y en "mis tareas" (ver InstanciaTarea.responsable). Recibe los
 *  mapas ya resueltos para no repetir las consultas por cada tarea. */
function responsableDe(
  rolId: number | null,
  usuarioId: string | null,
  rolesMap: Map<number, string>,
  usuariosMap: Map<string, string>,
): string {
  if (rolId !== null) return `Equipo de ${rolesMap.get(rolId) ?? rolId}`;
  return usuariosMap.get(usuarioId ?? "") ?? "—";
}

/** Agrega `responsable` a una lista de instancias — una sola consulta de
 *  roles/usuarios para toda la lista, no una por fila. */
async function agregarResponsable<T extends InstanciaTarea>(instancias: T[]): Promise<T[]> {
  if (instancias.length === 0) return instancias;
  const [roles, usuarios] = await Promise.all([usuariosRepo.listRoles(), usuariosRepo.listUsuarios()]);
  const rolesMap = new Map(roles.map((r) => [r.id, r.nombre]));
  const usuariosMap = new Map(usuarios.map((u) => [u.id, u.nombre]));
  return instancias.map((i) => ({
    ...i,
    responsable: responsableDe(i.rolId, i.plantillaUsuarioId, rolesMap, usuariosMap),
  }));
}

/**
 * Resuelve las plantillas aplicables para `usuarioId`/`rolId` en `fecha` y
 * genera (perezoso, idempotente — ver repo.generarInstanciasFaltantes) las
 * instancias que todavía no existan.
 *
 * `hoy` (YYYY-MM-DD, resuelto por el caller con repo.obtenerFechaHoy) corta
 * la generación para una fecha futura: si `fecha > hoy` todavía no llegó ese
 * día, así que no hay nada que generar (lo contrario fabricaría filas reales
 * para un día que aún no pasó — ver Review Focus del plan). La comparación
 * lexicográfica de strings ISO ordena igual que la cronológica.
 */
async function generarInstanciasParaUsuario(
  usuarioId: string,
  rolIds: number[],
  fecha: string,
  hoy: string,
): Promise<void> {
  if (fecha > hoy) return;
  const plantillas = await repo.listarPlantillasAplicables(fecha, usuarioId, rolIds);
  await repo.generarInstanciasFaltantes(plantillas, usuarioId, fecha);
}

/**
 * Si `fecha` es futura, no se genera nada todavía (ver generarInstanciasParaUsuario) —
 * en vez de devolver vacío (parecería que "no tiene nada asignado" aunque sí
 * tenga una plantilla que le aplica), se devuelve una VISTA PREVIA calculada
 * directo desde las plantillas aplicables, sin escribir ninguna fila. Mismo
 * tratamiento que obtenerTareasDelDiaEquipo para el admin — ver ahí.
 */
export async function obtenerTareasDelDia(
  usuarioId: string,
  rolIds: number[],
  fecha: string,
): Promise<InstanciaTarea[]> {
  const hoy = await repo.obtenerFechaHoy();

  if (fecha > hoy) {
    const plantillas = await repo.listarPlantillasAplicables(fecha, usuarioId, rolIds);
    return agregarResponsable(
      plantillas.map((plantilla) => ({
        id: `preview:${plantilla.id}:${usuarioId}`,
        plantillaId: plantilla.id,
        usuarioId,
        fecha,
        estado: "pendiente" as const,
        titulo: plantilla.titulo,
        descripcion: plantilla.descripcion,
        rolId: plantilla.rolId,
        plantillaUsuarioId: plantilla.usuarioId,
        tipoRecurrencia: plantilla.tipoRecurrencia,
        actualizadoPorId: null,
        actualizadoEn: null,
        actualizadoPorNombre: null,
        vistaPrevia: true,
      })),
    );
  }

  await generarInstanciasParaUsuario(usuarioId, rolIds, fecha, hoy);
  // Ya vienen ordenadas por `orden` (JOIN a la plantilla) — ver
  // tareas.repository.ts::listarInstanciasDeUsuario.
  return agregarResponsable(await repo.listarInstanciasDeUsuario(usuarioId, fecha));
}

export async function cambiarEstado(params: {
  instanciaId: string;
  estado: EstadoTarea;
  llamadorId: string;
  llamadorPuedeGestionar: boolean;
}): Promise<InstanciaTarea> {
  const instancia = await repo.obtenerInstanciaPorId(params.instanciaId);
  if (!instancia) throw Errors.notFound("Tarea no encontrada");

  // Sin tareas.gestionar, solo se puede tocar el estado de la propia tarea
  // — con tareas.gestionar (Root/Super Root), se puede sobreescribir la de
  // cualquiera (Spec §2/§3).
  if (!params.llamadorPuedeGestionar && instancia.usuarioId !== params.llamadorId) {
    throw Errors.forbidden("No tiene permiso para cambiar el estado de esta tarea");
  }

  // Sin tareas.gestionar, solo se puede tocar el estado del día de HOY — ni
  // pasado (marcar retroactivamente) ni futuro. Con tareas.gestionar, el
  // guard de dueño de arriba ya deja sobreescribir cualquier día, así que
  // esta restricción no le aplica.
  if (!params.llamadorPuedeGestionar) {
    const hoy = await repo.obtenerFechaHoy();
    if (instancia.fecha !== hoy) {
      throw Errors.forbidden("Solo se puede cambiar el estado de las tareas del día de hoy");
    }
  }

  // Se propaga a TODAS las instancias de esa plantilla+fecha (no solo
  // `params.instanciaId`): si es una tarea de un rol con varias personas,
  // completarla la marca completada para todo el equipo de una vez, nadie
  // más tiene que repetirla (si es de un solo usuario, esto actualiza esa
  // única fila, sin efecto extra). `actualizado_por_id` siempre es quien
  // hizo el cambio (puede ser el dueño o quien gestiona sobreescribiendo).
  await repo.actualizarEstadoInstanciasDePlantilla(instancia.plantillaId, instancia.fecha, params.estado, params.llamadorId);
  const actualizada = await repo.obtenerInstanciaPorId(params.instanciaId);
  // No debería pasar (ya se confirmó que existe arriba), pero una plantilla
  // nunca se borra físicamente así que esto solo cubriría una carrera
  // imposible hoy — se deja el guard por las dudas, igual que el resto del
  // código del módulo no confía en que un segundo query siga viendo lo que
  // vio el primero.
  if (!actualizada) throw Errors.notFound("Tarea no encontrada");
  return (await agregarResponsable([actualizada]))[0];
}

/**
 * Exactamente un destino (Spec §1, primer CHECK de `tareas_plantilla`): la
 * plantilla es de un rol completo o de un usuario puntual, nunca ambos ni
 * ninguno. Se valida acá, antes del INSERT/UPDATE, para devolver un 400
 * entendible en vez de que la DB lo rechace con un error crudo.
 */
function validarDestino(rolId: number | null | undefined, usuarioId: string | null | undefined): void {
  const tieneRol = rolId !== null && rolId !== undefined;
  const tieneUsuario = usuarioId !== null && usuarioId !== undefined;
  if (tieneRol === tieneUsuario) {
    throw Errors.badRequest("La plantilla debe tener exactamente uno: rol o usuario, no ambos ni ninguno");
  }
}

/**
 * Combinación tipo/días-o-fecha (Spec §1, segundo CHECK de
 * `tareas_plantilla`): 'semanal' exige al menos un día de la semana y
 * ninguna fecha única; 'unica' exige la fecha y ningún día de la semana.
 *
 * Un `diasSemana: []` para 'semanal' se rechaza acá explícitamente: el
 * repositorio (`diasSemanaACsv`) lo convierte a `NULL` al guardar — mismo
 * resultado que no mandar ningún día — lo que violaría el CHECK de la DB
 * (`dias_semana IS NOT NULL`) con un error crudo de MySQL en vez de un 400
 * entendible. "Semanal sin ningún día" no es un estado de negocio válido
 * (nunca generaría ninguna instancia), así que no hay nada que preservar
 * ahí: se trata igual que "no se mandaron días".
 */
function validarRecurrencia(
  tipoRecurrencia: "semanal" | "unica",
  diasSemana: number[] | null | undefined,
  fechaUnica: string | null | undefined,
): void {
  if (tipoRecurrencia === "semanal") {
    if (!diasSemana || diasSemana.length === 0) {
      throw Errors.badRequest("Una plantilla semanal necesita al menos un día de la semana");
    }
    if (fechaUnica) {
      throw Errors.badRequest("Una plantilla semanal no debe tener fecha única");
    }
  } else {
    if (!fechaUnica) {
      throw Errors.badRequest("Una plantilla única necesita una fecha");
    }
    if (diasSemana && diasSemana.length > 0) {
      throw Errors.badRequest("Una plantilla única no debe tener días de la semana");
    }
  }
}

/** Para precargar el formulario de editar (incluye `diasSemana`, que las
 *  vistas del día no traen al venir colapsadas/por instancia). */
export async function obtenerPlantilla(id: string): Promise<PlantillaTarea> {
  const plantilla = await repo.obtenerPlantillaPorId(id);
  if (!plantilla) throw Errors.notFound("Plantilla no encontrada");
  return plantilla;
}

export async function crearPlantilla(
  datos: Omit<PlantillaTarea, "id" | "activo">,
  creadoPorId: string,
): Promise<PlantillaTarea> {
  validarDestino(datos.rolId, datos.usuarioId);
  validarRecurrencia(datos.tipoRecurrencia, datos.diasSemana, datos.fechaUnica);
  return repo.crearPlantilla({ ...datos, creadoPorId });
}

export async function editarPlantilla(
  id: string,
  cambios: Partial<
    Pick<
      PlantillaTarea,
      "titulo" | "descripcion" | "orden" | "activo" | "diasSemana" | "fechaUnica" | "rolId" | "usuarioId"
    >
  >,
): Promise<PlantillaTarea> {
  const existente = await repo.obtenerPlantillaPorId(id);
  if (!existente) throw Errors.notFound("Plantilla no encontrada");

  // Reasignar responsable (rol/usuario) — "esta y las próximas fechas" al
  // editar una ocurrencia (ver editarSoloEstaFecha para "solo esta fecha").
  if (cambios.rolId !== undefined || cambios.usuarioId !== undefined) {
    const rolIdFinal = cambios.rolId !== undefined ? cambios.rolId : existente.rolId;
    const usuarioIdFinal = cambios.usuarioId !== undefined ? cambios.usuarioId : existente.usuarioId;
    validarDestino(rolIdFinal, usuarioIdFinal);
  }

  // `tipoRecurrencia` no está en `cambios` (no es editable): se revalida la
  // combinación resultante contra el tipo ya fijado de la plantilla, con el
  // valor nuevo si vino en `cambios` o el que ya tenía si no vino.
  const diasSemanaFinal = cambios.diasSemana !== undefined ? cambios.diasSemana : existente.diasSemana;
  const fechaUnicaFinal = cambios.fechaUnica !== undefined ? cambios.fechaUnica : existente.fechaUnica;
  validarRecurrencia(existente.tipoRecurrencia, diasSemanaFinal, fechaUnicaFinal);

  const actualizada = await repo.actualizarPlantilla(id, cambios);
  if (!actualizada) throw Errors.notFound("Plantilla no encontrada");
  return actualizada;
}

/**
 * "Solo esta fecha" al editar una ocurrencia de una plantilla SEMANAL: la
 * serie original queda intacta (se le registra una excepción para que no
 * aplique justo esa fecha) y el contenido editado se guarda como una
 * plantilla 'unica' aparte, solo para ese día — así las demás ocurrencias de
 * la serie no se tocan. Para "esta y las próximas fechas" no hace falta este
 * camino: alcanza con `editarPlantilla` directo (cambia la serie completa).
 */
export async function editarSoloEstaFecha(
  plantillaId: string,
  fecha: string,
  cambios: { titulo?: string; descripcion?: string | null; rolId?: number | null; usuarioId?: string | null },
  actorId: string,
): Promise<PlantillaTarea> {
  const original = await repo.obtenerPlantillaPorId(plantillaId);
  if (!original) throw Errors.notFound("Plantilla no encontrada");
  if (original.tipoRecurrencia !== "semanal") {
    throw Errors.badRequest('"Solo esta fecha" solo aplica a una plantilla semanal recurrente');
  }

  const rolIdFinal = cambios.rolId !== undefined ? cambios.rolId : original.rolId;
  const usuarioIdFinal = cambios.usuarioId !== undefined ? cambios.usuarioId : original.usuarioId;
  validarDestino(rolIdFinal, usuarioIdFinal);

  await repo.crearExcepcion(plantillaId, fecha);
  return repo.crearPlantilla({
    titulo: cambios.titulo ?? original.titulo,
    descripcion: cambios.descripcion !== undefined ? cambios.descripcion : original.descripcion,
    rolId: rolIdFinal,
    usuarioId: usuarioIdFinal,
    tipoRecurrencia: "unica",
    diasSemana: null,
    fechaUnica: fecha,
    orden: original.orden,
    creadoPorId: actorId,
  });
}

/**
 * Borrado lógico (Spec: "poder eliminarlas" además de editar, 2026-12-08):
 * pone `activo = false` en vez de un DELETE físico — evita romper el FK de
 * `tareas_instancia.plantilla_id` (sin ON DELETE CASCADE) contra instancias ya
 * generadas, y conserva el historial de quién hizo qué en fechas pasadas.
 * `listarPlantillasAplicables*` ya filtran por `activo = true`, así que deja
 * de generarse/aparecer para cualquier fecha nueva; `listarInstanciasDeUsuario`
 * también filtra por `p.activo` para que tampoco siga viéndose hoy si la
 * instancia ya se había generado antes de eliminarla.
 */
export async function eliminarPlantilla(id: string): Promise<void> {
  const existente = await repo.obtenerPlantillaPorId(id);
  if (!existente) throw Errors.notFound("Plantilla no encontrada");
  await repo.actualizarPlantilla(id, { activo: false });
}

/**
 * Vista de equipo de Root/Super Root: el día completo de TODO el mundo, no
 * filtrado por usuario — una tarea de rol con 3 personas aparece UNA sola
 * vez (colapsada por plantilla), ya que `cambiarEstado` mantiene
 * sincronizadas todas sus instancias hermanas.
 *
 * Si `fecha` es futura, no se genera nada todavía (nunca fabricar historial
 * de un día que no ha llegado) — se calcula una VISTA PREVIA leyendo directo
 * las plantillas aplicables, sin escribir ninguna fila.
 */
export async function obtenerTareasDelDiaEquipo(fecha: string): Promise<TareaEquipoDia[]> {
  const hoy = await repo.obtenerFechaHoy();
  const plantillas = await repo.listarPlantillasAplicablesGlobal(fecha);
  if (plantillas.length === 0) return [];

  const [roles, usuarios] = await Promise.all([usuariosRepo.listRoles(), usuariosRepo.listUsuarios()]);
  const rolesMap = new Map(roles.map((r) => [r.id, r.nombre]));
  const usuariosMap = new Map(usuarios.map((u) => [u.id, u.nombre]));

  if (fecha > hoy) {
    return plantillas.map((p) => ({
      plantillaId: p.id,
      instanciaId: null,
      fecha,
      titulo: p.titulo,
      descripcion: p.descripcion,
      responsable: responsableDe(p.rolId, p.usuarioId, rolesMap, usuariosMap),
      rolId: p.rolId,
      usuarioId: p.usuarioId,
      tipoRecurrencia: p.tipoRecurrencia,
      estado: "pendiente",
      completadoPorNombre: null,
      completadoEn: null,
      vistaPrevia: true,
    }));
  }

  // Genera las instancias que falten de cada destinatario de cada plantilla
  // de hoy (igual que obtenerTareasDelDia, pero para TODOS los afectados, no
  // solo un usuario) — así la vista nunca muestra un día vacío solo porque
  // nadie del equipo abrió todavía su propia pestaña de tareas hoy.
  for (const p of plantillas) {
    const afectados =
      p.rolId !== null
        ? await usuariosRepo.listUsuariosActivosConRol(p.rolId)
        : usuarios.filter((u) => u.id === p.usuarioId && u.activo && !u.deleted_at);
    for (const usuario of afectados) {
      await repo.generarInstanciasFaltantes([p], usuario.id, fecha);
    }
  }

  const instancias = await repo.listarInstanciasPorPlantillas(
    plantillas.map((p) => p.id),
    fecha,
  );
  const porPlantilla = new Map<string, InstanciaTarea[]>();
  for (const i of instancias) {
    const lista = porPlantilla.get(i.plantillaId) ?? [];
    lista.push(i);
    porPlantilla.set(i.plantillaId, lista);
  }

  return plantillas.map((p) => {
    const filas = porPlantilla.get(p.id) ?? [];
    // Todas las filas hermanas quedan sincronizadas por cambiarEstado — basta
    // con mirar si alguna quedó completada.
    const completada = filas.find((f) => f.estado === "completada") ?? null;
    const representativa = completada ?? filas[0] ?? null;
    return {
      plantillaId: p.id,
      instanciaId: representativa?.id ?? null,
      fecha,
      titulo: p.titulo,
      descripcion: p.descripcion,
      responsable: responsableDe(p.rolId, p.usuarioId, rolesMap, usuariosMap),
      rolId: p.rolId,
      usuarioId: p.usuarioId,
      tipoRecurrencia: p.tipoRecurrencia,
      estado: completada ? "completada" : "pendiente",
      completadoPorNombre: completada?.actualizadoPorNombre ?? null,
      completadoEn: completada?.actualizadoEn ?? null,
      vistaPrevia: false,
    };
  });
}

// ---------------------------------------------------------------------------
// Tablero compartido por área (tipo Scrum).
// ---------------------------------------------------------------------------

/**
 * `titulo`/`area` no vacíos tras `trim()` (el resto de la validación de
 * forma ya la hace Zod en la ruta). Se guardan ya recortados: validar
 * "no vacío tras trim" pero insertar el valor sin recortar dejaría espacios
 * colgando en filas que pasaron la validación.
 */
export async function crearTareaScrum(
  datos: { titulo: string; area: string; descripcion: string | null; fecha: string },
  creadoPorId: string,
): Promise<TareaScrum> {
  const titulo = datos.titulo.trim();
  const area = datos.area.trim();
  if (!titulo) throw Errors.badRequest("El título no puede estar vacío");
  if (!area) throw Errors.badRequest("El área no puede estar vacía");
  return repo.crearTareaScrum({ ...datos, titulo, area, creadoPorId });
}

/**
 * Tablero de `fecha`: cada tarea con sus participantes (una sola consulta
 * extra vía `listarParticipantesDeVariasTareas`, no N) y si `usuarioId` ya
 * está unido a ella.
 */
export async function listarTableroDelDia(
  fecha: string,
  usuarioId: string,
): Promise<(TareaScrum & { participantes: ParticipanteScrum[]; yaUnido: boolean })[]> {
  const tareas = await repo.listarTareasScrumDelDia(fecha);
  const participantesPorTarea = await repo.listarParticipantesDeVariasTareas(tareas.map((tarea) => tarea.id));
  return tareas.map((tarea) => {
    const participantes = participantesPorTarea.get(tarea.id) ?? [];
    return {
      ...tarea,
      participantes,
      yaUnido: participantes.some((participante) => participante.usuarioId === usuarioId),
    };
  });
}

/** Unirse a una tarea ya cerrada es inofensivo (simplemente no podrá
 *  cambiarle el estado, ver cambiarEstadoTareaScrum) — no se valida el
 *  estado acá. */
export async function unirseATareaScrum(tareaId: string, usuarioId: string): Promise<void> {
  const tarea = await repo.obtenerTareaScrumPorId(tareaId);
  if (!tarea) throw Errors.notFound("Tarea no encontrada");
  await repo.unirseATarea(tareaId, usuarioId);
}

export async function salirDeTareaScrum(tareaId: string, usuarioId: string): Promise<void> {
  const tarea = await repo.obtenerTareaScrumPorId(tareaId);
  if (!tarea) throw Errors.notFound("Tarea no encontrada");
  await repo.salirDeTarea(tareaId, usuarioId);
}

/**
 * Cambia el estado de la tarea (abierta/en_progreso libremente entre sí;
 * cerrada es terminal — nunca se vuelve atrás desde ahí). Mismo chequeo de
 * permiso para cualquier cambio, no solo para cerrar: sin `tareas.gestionar`,
 * hay que estar unido para poder tocar el estado en absoluto.
 *
 * `repo.cambiarEstadoTareaScrum` devuelve null tanto si la tarea no existe
 * como si ya estaba cerrada (su `WHERE estado != 'cerrada'` hace que el
 * UPDATE sobre una ya cerrada afecte 0 filas) — por eso la tarea se resuelve
 * ACÁ primero, para distinguir 404 (no existe) de 409 (ya cerrada) antes de
 * llegar al UPDATE.
 */
export async function cambiarEstadoTareaScrum(params: {
  tareaId: string;
  estado: EstadoTareaScrum;
  llamadorId: string;
  llamadorPuedeGestionar: boolean;
}): Promise<TareaScrum> {
  const tarea = await repo.obtenerTareaScrumPorId(params.tareaId);
  if (!tarea) throw Errors.notFound("Tarea no encontrada");

  // Sin tareas.gestionar, solo quien ya está unido a la tarea puede cambiar
  // su estado — con tareas.gestionar (Root/Super Root), se puede cambiar
  // cualquiera.
  if (!params.llamadorPuedeGestionar) {
    const unido = await repo.estaUnido(params.tareaId, params.llamadorId);
    if (!unido) throw Errors.forbidden("No tiene permiso para cambiar el estado de esta tarea");
  }

  if (tarea.estado === "cerrada") throw Errors.conflict("La tarea ya está cerrada");

  const actualizada = await repo.cambiarEstadoTareaScrum(params.tareaId, params.estado, params.llamadorId);
  // Ya se confirmó arriba que existía y estaba abierta/en_progreso, así que
  // un `null` acá solo puede significar que otra llamada la cerró en el
  // instante exacto entre ese chequeo y este UPDATE (carrera real, no
  // hipotética en una tarea compartida) — 409, no 404: la tarea existe,
  // perdió la carrera.
  if (!actualizada) throw Errors.conflict("La tarea ya está cerrada");
  return actualizada;
}
