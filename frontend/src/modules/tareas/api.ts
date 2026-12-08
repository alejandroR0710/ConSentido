import { apiFetch } from "../../shared/api/client";

/**
 * Cliente de los 6 endpoints del módulo Tareas / Rutina diaria (Tasks 1-4,
 * backend), montados en `/api/v1/tareas/*` (ver backend/src/app.ts), con el
 * mismo patrón de `reportes/api.ts`: `apiFetch` resuelve base URL,
 * `credentials`, token, reintento tras refresh y el parseo de `ApiError`.
 *
 * Los tipos de abajo son un espejo manual de
 * `backend/src/modules/tareas/tareas.types.ts` (no un import cruzado), igual
 * que el resto de los módulos del frontend. Las formas de body/query salen de
 * `backend/src/modules/tareas/tareas.routes.ts`.
 */

export type EstadoTarea = "pendiente" | "en_progreso" | "completada" | "omitida";

/** Espejo de `PlantillaTarea` del backend. */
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

/** Espejo de `InstanciaTarea` del backend. */
export interface InstanciaTarea {
  id: string;
  plantillaId: string;
  usuarioId: string;
  fecha: string;
  estado: EstadoTarea;
  /** Vía JOIN a la plantilla — la pantalla nunca necesita pedirlos aparte. */
  titulo: string;
  descripcion: string | null;
  /** Destino de LA PLANTILLA (no de esta instancia) — exactamente uno de
   *  los dos. Para precargar el formulario de editar y mostrar "responsable". */
  rolId: number | null;
  plantillaUsuarioId: string | null;
  tipoRecurrencia: "semanal" | "unica";
  /** "Equipo de <rol>" o el nombre puntual, ya resuelto por el backend. */
  responsable: string;
  actualizadoPorId: string | null;
  actualizadoEn: string | null;
  /** Nombre de quien hizo el último cambio — ya resuelto por el backend. */
  actualizadoPorNombre: string | null;
  /** true si la fecha es futura: vista previa calculada desde las plantillas,
   *  todavía no existe como instancia real — no se puede cambiar su estado. */
  vistaPrevia?: boolean;
}

/**
 * Fila de `GET /equipo`: una tarea del día de TODO el equipo, colapsada por
 * plantilla (no una fila por persona) — una tarea de rol con varias personas
 * aparece UNA sola vez, ya que completarla la sincroniza para todas. Espejo
 * de `TareaEquipoDia` en `tareas.types.ts` (backend).
 */
export interface TareaEquipoDia {
  plantillaId: string;
  /** id de una instancia representativa, para escribirle el cambio de
   *  estado — null si es vistaPrevia o si nadie tiene el rol todavía. */
  instanciaId: string | null;
  fecha: string;
  titulo: string;
  descripcion: string | null;
  responsable: string;
  rolId: number | null;
  usuarioId: string | null;
  tipoRecurrencia: "semanal" | "unica";
  estado: "pendiente" | "completada";
  completadoPorNombre: string | null;
  completadoEn: string | null;
  vistaPrevia: boolean;
}

/** Body de `POST /plantillas` (ver `crearPlantillaSchema` en tareas.routes.ts). */
export interface CrearPlantillaDatos {
  titulo: string;
  descripcion?: string | null;
  rolId?: number | null;
  usuarioId?: string | null;
  tipoRecurrencia: "semanal" | "unica";
  diasSemana?: number[] | null;
  fechaUnica?: string | null;
  orden?: number;
}

/** Body de `PATCH /plantillas/:id` — `tipoRecurrencia` no es editable (ver
 *  `editarPlantillaSchema`). rolId/usuarioId reasignan el responsable: cambia
 *  la serie completa ("esta y las próximas fechas"). */
export interface EditarPlantillaCambios {
  titulo?: string;
  descripcion?: string | null;
  rolId?: number | null;
  usuarioId?: string | null;
  orden?: number;
  activo?: boolean;
  diasSemana?: number[] | null;
  fechaUnica?: string | null;
}

/** Body de `PATCH /plantillas/:id/ocurrencia` — "solo esta fecha" de una
 *  plantilla semanal: no toca la serie, crea una excepción + una plantilla
 *  'unica' aparte con este contenido solo para `fecha`. */
export interface EditarOcurrenciaCambios {
  fecha: string;
  titulo?: string;
  descripcion?: string | null;
  rolId?: number | null;
  usuarioId?: string | null;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

/** Mis tareas del día para el usuario autenticado. Sin `fecha` el backend resuelve "hoy". */
export function obtenerMisTareas(fecha?: string) {
  return apiFetch<InstanciaTarea[]>(`/tareas/mias${buildQuery({ fecha })}`);
}

/** Cambia el estado de una instancia. Solo el dueño, o quien tenga `tareas.gestionar`. */
export function cambiarEstadoTarea(id: string, estado: EstadoTarea) {
  return apiFetch<InstanciaTarea>(`/tareas/instancias/${id}/estado`, {
    method: "PATCH",
    body: { estado },
  });
}

/** Trae una plantilla completa (incluye `diasSemana`) para precargar el
 *  formulario de editar. Requiere `tareas.gestionar`. */
export function obtenerPlantilla(id: string) {
  return apiFetch<PlantillaTarea>(`/tareas/plantillas/${id}`);
}

/** Crea una plantilla. Requiere `tareas.gestionar`. */
export function crearPlantilla(datos: CrearPlantillaDatos) {
  return apiFetch<PlantillaTarea>("/tareas/plantillas", {
    method: "POST",
    body: datos,
  });
}

/** Edita una plantilla existente — "esta y las próximas fechas" (cambia la
 *  serie completa). Requiere `tareas.gestionar`. */
export function editarPlantilla(id: string, cambios: EditarPlantillaCambios) {
  return apiFetch<PlantillaTarea>(`/tareas/plantillas/${id}`, {
    method: "PATCH",
    body: cambios,
  });
}

/** Edita solo una ocurrencia puntual — "solo esta fecha" de una plantilla
 *  semanal, sin tocar el resto de la serie. Requiere `tareas.gestionar`. */
export function editarSoloEstaFecha(id: string, cambios: EditarOcurrenciaCambios) {
  return apiFetch<PlantillaTarea>(`/tareas/plantillas/${id}/ocurrencia`, {
    method: "PATCH",
    body: cambios,
  });
}

/** Elimina (borrado lógico) una plantilla. Requiere `tareas.gestionar`. */
export function eliminarPlantilla(id: string) {
  return apiFetch<{ ok: true }>(`/tareas/plantillas/${id}`, { method: "DELETE" });
}

/** Vista de equipo del día (Root/Super Root): todas las tareas de todo el
 *  mundo, colapsadas por plantilla. Requiere `tareas.gestionar`. Sin `fecha`
 *  el backend resuelve "hoy". */
export function obtenerTareasDelDiaEquipo(fecha?: string) {
  return apiFetch<TareaEquipoDia[]>(`/tareas/equipo${buildQuery({ fecha })}`);
}

// ---------------------------------------------------------------------------
// Tablero compartido por área (tipo Scrum). Espejo de los tipos de
// `tareas.types.ts` (Task 2) y de las rutas `/tareas/scrum*` (Task 4).
// ---------------------------------------------------------------------------

/** 'cerrada' es terminal: nunca se vuelve a abierta/en_progreso desde ahí. */
export type EstadoTareaScrum = "abierta" | "en_progreso" | "cerrada";

/** Espejo de `TareaScrum` del backend. */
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
  /** Nombre de quien la cerró — null si nunca se cerró. */
  cerradoPorNombre: string | null;
}

/** Espejo de `ParticipanteScrum` del backend. */
export interface ParticipanteScrum {
  usuarioId: string;
  nombre: string;
}

/** Fila de `GET /tareas/scrum`: la tarea con sus participantes y si el usuario autenticado ya está unido. */
export interface TareaScrumConParticipantes extends TareaScrum {
  participantes: ParticipanteScrum[];
  yaUnido: boolean;
}

/** Body de `POST /tareas/scrum` (ver `crearTareaScrumSchema` en tareas.routes.ts). */
export interface CrearTareaScrumDatos {
  titulo: string;
  area: string;
  descripcion?: string | null;
  fecha?: string;
}

/** Tablero del día: tareas de la fecha con participantes. Sin `fecha` el backend resuelve "hoy". Requiere `tareas.ver_propias`. */
export function listarTablero(fecha?: string) {
  return apiFetch<TareaScrumConParticipantes[]>(`/tareas/scrum${buildQuery({ fecha })}`);
}

/** Crea una tarea compartida del tablero. Requiere `tareas.gestionar`. */
export function crearTareaScrum(datos: CrearTareaScrumDatos) {
  return apiFetch<TareaScrum>("/tareas/scrum", {
    method: "POST",
    body: datos,
  });
}

/** Une al usuario autenticado a una tarea del tablero. El backend responde `{ ok: true }`. */
export function unirseATarea(id: string) {
  return apiFetch<{ ok: boolean }>(`/tareas/scrum/${id}/unirse`, { method: "POST" });
}

/** Saca al usuario autenticado de una tarea del tablero. El backend responde `{ ok: true }`. */
export function salirDeTarea(id: string) {
  return apiFetch<{ ok: boolean }>(`/tareas/scrum/${id}/salir`, { method: "POST" });
}

/** Cambia el estado de una tarea del tablero (abierta/en_progreso libremente, cerrada es terminal). Cualquier participante puede cambiarlo; quien tenga `tareas.gestionar` puede cambiar el de cualquiera. */
export function cambiarEstadoTareaScrum(id: string, estado: EstadoTareaScrum) {
  return apiFetch<TareaScrum>(`/tareas/scrum/${id}/estado`, { method: "PATCH", body: { estado } });
}
