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
  estado: "pendiente" | "completada";
  completadoPorNombre: string | null;
  completadoEn: string | null;
  vistaPrevia: boolean;
}

interface TareaFilaCheckboxProps {
  fila: FilaTarea;
  /** false cuando el checkbox no se puede tocar: vista previa, sin instancia
   *  real todavía, o un empleado normal mirando un día que no es hoy. */
  puedeMarcar: boolean;
  guardando: boolean;
  onCambiar: (completar: boolean) => void;
  /** Botón "Editar" — solo lo pasa el caller cuando es Root/Super Root. */
  onEditar?: () => void;
}

/**
 * Una fila de la lista vertical de tareas del día: casilla grande a la
 * izquierda, título + responsable, y quién/cuándo la completó debajo cuando
 * aplica. Mismo componente para "mis tareas" (empleado) y la vista de equipo
 * (admin) — el caller decide qué datos trae `fila` y si puede marcarla.
 */
export function TareaFilaCheckbox({ fila, puedeMarcar, guardando, onCambiar, onEditar }: TareaFilaCheckboxProps) {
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
        <p className="font-medium text-brand-ink dark:text-brand-vanilla">{fila.titulo}</p>
        {fila.descripcion && <p className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">{fila.descripcion}</p>}
        <p className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">{fila.responsable}</p>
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
      {onEditar && (
        <button
          type="button"
          onClick={onEditar}
          className="shrink-0 rounded-md border border-brand-vanilla-dark px-3 py-1 text-xs dark:border-brand-green-700"
        >
          Editar
        </button>
      )}
    </div>
  );
}
