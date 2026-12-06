import { diasDeLaSemana, sumarDias } from "../fechas";

interface HoySemanaToggleProps {
  vista: "hoy" | "semana";
  onCambiarVista: (vista: "hoy" | "semana") => void;
  /** Día seleccionado dentro de la semana — solo se usa (y se muestran los
   *  pills Lun-Dom + flechas de semana) cuando `vista === "semana"`. */
  fechaSemana: string;
  onCambiarFechaSemana: (fecha: string) => void;
}

function claseToggle(activo: boolean): string {
  return activo
    ? "flex-1 rounded-md bg-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-vanilla"
    : "flex-1 rounded-md border border-brand-vanilla-dark px-4 py-2 text-sm font-medium text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla";
}

function clasePill(activo: boolean): string {
  return activo
    ? "shrink-0 rounded-md bg-brand-green-700 px-3 py-2 text-xs font-semibold text-brand-vanilla"
    : "shrink-0 rounded-md border border-brand-vanilla-dark px-3 py-2 text-xs font-medium text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla";
}

/**
 * Toggle Hoy/Semana + navegación de semana (flechas y pills Lun-Dom) —
 * mismo look en TareasPage y TableroPage. "Hoy" siempre es el día real de
 * hoy (el caller decide qué fecha usar para cada vista); "Semana" navega
 * libremente con `fechaSemana`.
 */
export function HoySemanaToggle({ vista, onCambiarVista, fechaSemana, onCambiarFechaSemana }: HoySemanaToggleProps) {
  return (
    <>
      <div className="flex gap-2">
        <button type="button" onClick={() => onCambiarVista("hoy")} className={claseToggle(vista === "hoy")}>
          Hoy
        </button>
        <button type="button" onClick={() => onCambiarVista("semana")} className={claseToggle(vista === "semana")}>
          Semana
        </button>
      </div>

      {vista === "semana" && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onCambiarFechaSemana(sumarDias(fechaSemana, -7))}
            className="shrink-0 rounded-md border border-brand-vanilla-dark px-2 py-1.5 text-sm dark:border-brand-green-700"
          >
            ←
          </button>
          <div className="flex flex-1 gap-1 overflow-x-auto">
            {diasDeLaSemana(fechaSemana).map((d) => (
              <button
                key={d.iso}
                type="button"
                onClick={() => onCambiarFechaSemana(d.iso)}
                className={clasePill(d.iso === fechaSemana)}
              >
                {d.etiqueta}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onCambiarFechaSemana(sumarDias(fechaSemana, 7))}
            className="shrink-0 rounded-md border border-brand-vanilla-dark px-2 py-1.5 text-sm dark:border-brand-green-700"
          >
            →
          </button>
        </div>
      )}
    </>
  );
}
