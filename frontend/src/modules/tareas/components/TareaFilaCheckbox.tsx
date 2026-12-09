function formatHora(iso: string): string {
  return new Date(iso).toLocaleTimeString("es", { hour: "numeric", minute: "2-digit" });
}

export interface FilaTarea {
  /** id de la instancia a la que escribirle el cambio de estado — null si es
   *  vistaPrevia (fecha futura) o si no hay nadie con el rol todavía. */
  instanciaId: string | null;
  titulo: string;
  descripcion: string | null;
  responsable: string;
  /** true = "Equipo de <rol>" (tarea compartida), false = una persona
   *  puntual — decide el color del badge de `responsable` (ver abajo). */
  esEquipo: boolean;
  estado: "pendiente" | "completada";
  completadoPorNombre: string | null;
  completadoEn: string | null;
  vistaPrevia: boolean;
}

// Llamativo a propósito (pedido explícito, 2026-12-06) — azul para "de
// equipo" (mismo tono que "en progreso" en otras pantallas), ámbar para una
// persona puntual (mismo tono que "pendiente") — así se distingue de un
// vistazo sin leer el texto.
const CLASE_BADGE_RESPONSABLE = {
  equipo: "bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300",
  persona: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
};

interface TareaFilaCheckboxProps {
  fila: FilaTarea;
  /** false cuando el checkbox no se puede tocar: vista previa, sin instancia
   *  real todavía, o un empleado normal mirando un día que no es hoy. */
  puedeMarcar: boolean;
  guardando: boolean;
  onCambiar: (completar: boolean) => void;
  /** Botón "Editar" — solo lo pasa el caller cuando es Root/Super Root. */
  onEditar?: () => void;
  /** Botón "Eliminar" — solo lo pasa el caller cuando es Root/Super Root. */
  onEliminar?: () => void;
  /** Clic en el título cuando hay descripción — abre la vista de detalle
   *  (spec 2026-12-08: la lista ya no muestra la descripción en línea). */
  onVerDescripcion?: () => void;
}

/**
 * Una fila de la lista vertical de tareas del día: casilla grande a la
 * izquierda, título + responsable, y quién/cuándo la completó debajo cuando
 * aplica. La descripción ya no se muestra aquí — si existe, el título es
 * clickeable y abre una vista de detalle aparte (más fácil de leer). Mismo
 * componente para "mis tareas" (empleado) y la vista de equipo (admin) — el
 * caller decide qué datos trae `fila` y si puede marcarla.
 */
export function TareaFilaCheckbox({ fila, puedeMarcar, guardando, onCambiar, onEditar, onEliminar, onVerDescripcion }: TareaFilaCheckboxProps) {
  const completada = fila.estado === "completada";
  return (
    <div
      className={`flex items-start gap-3 rounded-lg border p-3 ${
        completada
          ? "border-brand-green-100 bg-brand-green-50 dark:border-brand-green-700 dark:bg-brand-green-700/20"
          : "border-brand-vanilla-dark bg-brand-vanilla dark:border-brand-green-700 dark:bg-brand-green-900"
      }`}
    >
      <input
        type="checkbox"
        checked={completada}
        disabled={!puedeMarcar || guardando}
        onChange={(e) => onCambiar(e.target.checked)}
        className="mt-0.5 h-6 w-6 shrink-0 accent-brand-green-700 disabled:opacity-50"
      />
      <div className="min-w-0 flex-1">
        {fila.descripcion && onVerDescripcion ? (
          <button
            type="button"
            onClick={onVerDescripcion}
            className="text-left font-medium text-brand-ink underline-offset-2 hover:underline dark:text-brand-vanilla"
          >
            {fila.titulo}
          </button>
        ) : (
          <p className="font-medium text-brand-ink dark:text-brand-vanilla">{fila.titulo}</p>
        )}
        <span
          className={`mt-1 inline-block max-w-full truncate rounded-full px-2 py-0.5 text-xs font-medium ${
            CLASE_BADGE_RESPONSABLE[fila.esEquipo ? "equipo" : "persona"]
          }`}
        >
          {fila.responsable}
        </span>
        {completada && fila.completadoPorNombre && fila.completadoEn && (
          <p className="text-xs text-brand-green-700 dark:text-brand-vanilla/80">
            {fila.completadoPorNombre} · {formatHora(fila.completadoEn)}
          </p>
        )}
        {fila.vistaPrevia && (
          <p className="text-xs text-brand-ink/50 dark:text-brand-vanilla/50">
            Día futuro — se habilita cuando llegue esa fecha.
          </p>
        )}
      </div>
      {(onEditar || onEliminar) && (
        <div className="flex shrink-0 gap-1.5">
          {onEditar && (
            <button
              type="button"
              onClick={onEditar}
              className="rounded-md border border-brand-vanilla-dark px-3 py-1 text-xs dark:border-brand-green-700"
            >
              Editar
            </button>
          )}
          {onEliminar && (
            <button
              type="button"
              onClick={onEliminar}
              className="rounded-md border border-red-200 px-3 py-1 text-xs text-red-600 dark:border-red-900 dark:text-red-400"
            >
              Eliminar
            </button>
          )}
        </div>
      )}
    </div>
  );
}
