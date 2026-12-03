import { useMemo } from "react";
import { hayTraslape } from "../cruces";
import type { ReservaTaller } from "../api";

const DIAS_SEMANA = ["L", "M", "X", "J", "V", "S", "D"];

export interface CalendarioTalleresProps {
  /** 0 = enero … 11 = diciembre, igual que `Date.getMonth()` — así la grilla
   *  se arma con `new Date(anio, mes, …)` sin conversiones +/-1 en cada uso. */
  mes: number;
  anio: number;
  reservas: ReservaTaller[];
  onSeleccionar: (id: string) => void;
}

function fechaISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Lunes como inicio de semana, mismo criterio que CajaHistorialPage.tsx /
 * TalleresAnalyticsSection.tsx (`(d.getDay() + 6) % 7`). A diferencia de esos
 * (que solo rellenan con celdas vacías), acá se completan los bordes con días
 * reales del mes anterior/siguiente (atenuados al dibujarlos) para que se vea
 * como un calendario de verdad y no como un heatmap de solo el mes exacto.
 * El resultado siempre es múltiplo de 7 (arranca en el lunes on/antes del
 * día 1 y termina en el domingo on/después del último día).
 */
function construirGrilla(anio: number, mes: number): Date[] {
  const primerDia = new Date(anio, mes, 1);
  const ultimoDia = new Date(anio, mes + 1, 0);
  const offsetInicio = (primerDia.getDay() + 6) % 7; // días antes del 1, hasta el lunes
  const offsetFin = 6 - ((ultimoDia.getDay() + 6) % 7); // días después del último, hasta el domingo

  const dias: Date[] = [];
  const cursor = new Date(anio, mes, 1 - offsetInicio);
  const fin = new Date(anio, mes, ultimoDia.getDate() + offsetFin);
  while (cursor.getTime() <= fin.getTime()) {
    dias.push(new Date(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dias;
}

/**
 * Vista de mes propia del calendario de Talleres — sin librería nueva
 * (el proyecto no usa ninguna de fechas, ver NuevaReservaTallerModal.tsx /
 * CajaHistorialPage.tsx para el mismo criterio de construir la grilla a
 * mano). Cada celda del mes muestra las reservas de ese día (hora +
 * responsable); si dos reservas del mismo día se cruzan en horario
 * (`hayTraslape`, Tarea 7) ambas quedan con borde rojo como aviso visual
 * — es solo informativo, igual que el aviso de NuevaReservaTallerModal,
 * nunca bloquea nada acá (este componente ni siquiera tiene forma de
 * bloquear: solo lista y deja seleccionar).
 */
export function CalendarioTalleres({ mes, anio, reservas, onSeleccionar }: CalendarioTalleresProps) {
  const grilla = useMemo(() => construirGrilla(anio, mes), [anio, mes]);

  const porFecha = useMemo(() => {
    const map = new Map<string, ReservaTaller[]>();
    for (const r of reservas) {
      const arr = map.get(r.fecha);
      if (arr) arr.push(r);
      else map.set(r.fecha, [r]);
    }
    for (const arr of map.values()) arr.sort((a, b) => a.horaInicio.localeCompare(b.horaInicio));
    return map;
  }, [reservas]);

  // GET /talleres/reservas trae horaInicio/horaFin con segundos ("HH:MM:SS",
  // columna TIME — ver api.ts), así que se normaliza a "HH:MM" antes de
  // comparar, mismo criterio que NuevaReservaTallerModal.tsx (hayTraslape
  // espera los dos lados ya en ese formato). Acá ambos lados vienen de la
  // misma API (ambos "HH:MM:SS"), así que la comparación cruda ya daría el
  // resultado correcto en la práctica — se normaliza igual por consistencia
  // y porque el slice ya hace falta para mostrar la hora sin segundos.
  const idsConCruce = useMemo(() => {
    // Una reserva cancelada liberó su horario — no debe marcar cruce con
    // nada (ni ella ni la reserva "ganadora" que ocupó el mismo rato).
    const normalizadas = reservas
      .filter((r) => r.estado !== "cancelado")
      .map((r) => ({
        ...r,
        horaInicio: r.horaInicio.slice(0, 5),
        horaFin: r.horaFin.slice(0, 5),
      }));
    const ids = new Set<string>();
    for (let i = 0; i < normalizadas.length; i++) {
      for (let j = i + 1; j < normalizadas.length; j++) {
        if (hayTraslape(normalizadas[i], normalizadas[j])) {
          ids.add(normalizadas[i].id);
          ids.add(normalizadas[j].id);
        }
      }
    }
    return ids;
  }, [reservas]);

  const hoyISO = fechaISO(new Date());

  return (
    <div className="rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700">
      <div className="mb-1 grid grid-cols-7 gap-1 text-center text-xs font-medium text-brand-ink/50 dark:text-brand-vanilla/50">
        {DIAS_SEMANA.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {grilla.map((dia) => {
          const iso = fechaISO(dia);
          const esDelMes = dia.getMonth() === mes;
          const reservasDelDia = porFecha.get(iso) ?? [];
          return (
            <div
              key={iso}
              className={`min-h-[5.5rem] rounded border p-1 ${
                esDelMes ? "border-brand-vanilla-dark dark:border-brand-green-700" : "border-transparent opacity-40"
              } ${iso === hoyISO ? "ring-2 ring-brand-green-600 dark:ring-brand-vanilla" : ""}`}
            >
              <div
                className={`mb-1 text-xs font-semibold ${
                  esDelMes ? "text-brand-ink dark:text-brand-vanilla" : "text-brand-ink/50 dark:text-brand-vanilla/50"
                }`}
              >
                {dia.getDate()}
              </div>
              {reservasDelDia.length > 0 && (
                <div className="flex max-h-24 flex-col gap-0.5 overflow-y-auto">
                  {reservasDelDia.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => onSeleccionar(r.id)}
                      title={`${r.horaInicio.slice(0, 5)}-${r.horaFin.slice(0, 5)} · ${r.responsable}`}
                      className={`truncate rounded px-1 py-0.5 text-left text-[10px] leading-tight ${
                        r.estado === "cancelado"
                          ? "bg-gray-100 text-gray-400 line-through dark:bg-gray-800 dark:text-gray-500"
                          : idsConCruce.has(r.id)
                            ? "border-2 border-red-500 bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-400"
                            : "bg-brand-green-50 text-brand-green-700 hover:bg-brand-green-100 dark:bg-brand-green-700/20 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
                      }`}
                    >
                      {r.horaInicio.slice(0, 5)} {r.responsable}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
