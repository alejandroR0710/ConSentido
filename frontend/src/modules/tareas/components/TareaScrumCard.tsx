import type { TareaScrumConParticipantes } from "../api";

interface TareaScrumCardProps {
  tarea: TareaScrumConParticipantes;
  /** true mientras esta tarjeta tiene una acción (unirse/salir/cerrar) en
   *  vuelo — deshabilita sus propios controles sin bloquear el resto del
   *  tablero. */
  guardando?: boolean;
  /** Root/Super Root: el backend ya les deja cerrar cualquier tarea aunque
   *  no estén unidos (tareas.gestionar, ver tareas.service.ts::cambiarEstadoTareaScrum)
   *  — sin esto, esa capacidad quedaba sin ninguna forma de usarse desde la
   *  pantalla. */
  puedeGestionar?: boolean;
  onUnirse: () => void;
  onSalir: () => void;
  /** Checkbox marcado -> cerrar. Terminal, se confirma antes de llamarlo (ver
   *  TableroPage) — nunca se desmarca (el backend tampoco deja reabrir). */
  onCerrar: () => void;
}

/**
 * Tarjeta de una tarea del tablero compartido (Scrum): checkbox grande
 * (pendiente/cerrada — a pedido del cliente, 2026-12-06: "tiene que ser como
 * un check, no un cambio de estados"), título, descripción y participantes.
 * No llama la API — delega en los callbacks (quien conoce el `id` de la
 * tarea y decide cuándo refrescar; ver `TableroPage`).
 *
 * El estado intermedio "en_progreso" sigue existiendo en la base de datos
 * (no se tocó el backend) pero esta pantalla ya no lo expone — queda
 * suspendido, no borrado: el selector que lo usaba se deja comentado más
 * abajo por si hay que reactivarlo.
 *
 * Reglas de visibilidad:
 * - `abierta`/`en_progreso` + puede actuar (unido o acceso total) -> checkbox
 *   interactivo (marcarlo cierra, con confirmación — es terminal). Si no
 *   está unido, además "Unirme".
 * - `abierta`/`en_progreso` + no puede actuar -> checkbox deshabilitado, solo "Unirme".
 * - `cerrada` -> checkbox marcado y deshabilitado, sin otros controles, y si
 *   se sabe, quién la cerró.
 */
export function TareaScrumCard({
  tarea,
  guardando = false,
  puedeGestionar = false,
  onUnirse,
  onSalir,
  onCerrar,
}: TareaScrumCardProps) {
  const cerrada = tarea.estado === "cerrada";
  const puedeActuar = tarea.yaUnido || puedeGestionar;

  return (
    <div
      className={`flex flex-col gap-2 rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700 ${
        cerrada ? "opacity-60" : ""
      }`}
    >
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={cerrada}
          disabled={!puedeActuar || guardando || cerrada}
          onChange={() => {
            if (!cerrada) onCerrar();
          }}
          className="mt-0.5 h-6 w-6 shrink-0 accent-brand-green-700 disabled:opacity-50"
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-brand-ink dark:text-brand-vanilla">{tarea.titulo}</p>
          {tarea.descripcion && (
            <p className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">{tarea.descripcion}</p>
          )}
          <p className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">{tarea.area}</p>
        </div>
      </div>

      {cerrada && tarea.cerradoPorNombre && (
        <p className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
          Cerrada por {tarea.cerradoPorNombre}
          {tarea.cerradoEn && ` · ${new Date(tarea.cerradoEn).toLocaleString()}`}
        </p>
      )}

      <div className="flex flex-wrap gap-1">
        {tarea.participantes.length === 0 ? (
          <span className="text-xs text-brand-ink/50 dark:text-brand-vanilla/50">
            {cerrada ? "Nadie se unió." : "Sin participantes todavía."}
          </span>
        ) : (
          tarea.participantes.map((p) => (
            <span
              key={p.usuarioId}
              className="rounded-full bg-brand-vanilla-dark/40 px-2 py-0.5 text-xs text-brand-ink dark:bg-brand-green-700/30 dark:text-brand-vanilla"
            >
              {p.nombre}
            </span>
          ))
        )}
      </div>

      {!cerrada && (
        <div className="flex flex-wrap items-center gap-2">
          {/* Selector Pendiente/En progreso — SUSPENDIDO a pedido del cliente
              (2026-12-06): el checkbox de arriba ya cierra la tarea
              directamente. Se deja comentado (no borrado) por si hace falta
              reactivar el estado intermedio "en_progreso" más adelante.
          {puedeActuar && (
            <select
              value={tarea.estado as "abierta" | "en_progreso"}
              disabled={guardando}
              onChange={(e) => onCambiarEstado(e.target.value as "abierta" | "en_progreso")}
              className={`rounded-md border px-2 py-1 text-xs text-brand-ink disabled:opacity-60 dark:text-brand-vanilla ${ESTILO_SELECT_ESTADO_SCRUM[tarea.estado as "abierta" | "en_progreso"]}`}
            >
              {(Object.keys(ETIQUETA_ESTADO_SCRUM) as Array<"abierta" | "en_progreso">).map((e) => (
                <option key={e} value={e}>
                  {ETIQUETA_ESTADO_SCRUM[e]}
                </option>
              ))}
            </select>
          )}
          */}
          {tarea.yaUnido && (
            <button
              onClick={onSalir}
              disabled={guardando}
              className="rounded-md border border-brand-vanilla-dark px-3 py-1 text-xs text-brand-ink disabled:opacity-60 dark:border-brand-green-700 dark:text-brand-vanilla"
            >
              Salir
            </button>
          )}
          {!tarea.yaUnido && (
            <button
              onClick={onUnirse}
              disabled={guardando}
              className="rounded-md bg-brand-green-700 px-3 py-1 text-xs font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
            >
              Unirme
            </button>
          )}
        </div>
      )}
    </div>
  );
}
