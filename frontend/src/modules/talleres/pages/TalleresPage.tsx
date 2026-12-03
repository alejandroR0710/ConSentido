import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../../../shared/api/client";
import { formatMoney } from "../../../shared/format/money";
import { CalendarioTalleres } from "../components/CalendarioTalleres";
import { talleresApi, type ReservaTaller } from "../api";

const MESES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

// Mismo criterio de colores que ESTILO_ESTADO en PedidosPage.tsx (amber =
// pendiente de algo, azul = a medio camino, verde = terminado) — "cerrado" y
// "cancelado" están acá solo por exhaustividad del Record, nunca se muestran
// en esta tabla (se filtran antes de llegar a pintarse).
const ESTILO_ESTADO: Record<ReservaTaller["estado"], string> = {
  reservado: "bg-amber-100 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400",
  pagado: "bg-blue-100 text-blue-700 dark:bg-blue-950/30 dark:text-blue-400",
  cerrado: "bg-brand-green-100 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla",
  cancelado: "bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-300",
};

const ETIQUETA_ESTADO: Record<ReservaTaller["estado"], string> = {
  reservado: "Reservado",
  pagado: "Pagado",
  cerrado: "Cerrado",
  cancelado: "Cancelado",
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Primer y último día del mes visible (mes 0-indexado, igual que
 *  CalendarioTalleres), en 'YYYY-MM-DD' — el rango que se le pide a
 *  listarReservas. No se extiende a los días de relleno del mes
 *  anterior/siguiente que sí dibuja la grilla: esos quedan sin reservas
 *  propias a la vista salvo que el usuario navegue a ese mes. */
function rangoDelMes(anio: number, mes: number): { desde: string; hasta: string } {
  const desde = `${anio}-${pad2(mes + 1)}-01`;
  const ultimoDia = new Date(anio, mes + 1, 0).getDate();
  const hasta = `${anio}-${pad2(mes + 1)}-${pad2(ultimoDia)}`;
  return { desde, hasta };
}

/** `fecha` es un DATE puro ('YYYY-MM-DD'): se arma con el constructor de 3
 *  argumentos (año, mes, día) para que quede en hora LOCAL del navegador sin
 *  pasar por UTC — mismo truco que formatearFechaLarga en VentasPage.tsx (si
 *  no, `new Date("2026-01-15")` se interpreta como medianoche UTC y en un
 *  huso horario negativo como Colombia se corre un día hacia atrás). */
function formatearFecha(fecha: string): string {
  const [anio, mes, dia] = fecha.split("-").map(Number);
  return new Date(anio, mes - 1, dia).toLocaleDateString("es", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/**
 * Página principal del módulo Talleres: calendario del mes (para detectar
 * cruces de horario a simple vista) y, debajo, la lista de reservas que
 * todavía necesitan algo (cobrar el saldo o cerrarse) — `estado === 'cerrado'`
 * ya quedó liquidado (Tarea 6) y `'cancelado'` ya no va a pasar nada más con
 * esa reserva (ver talleres.service.ts::cancelarReserva), así que ninguno de
 * los dos aparece acá. Clic en una reserva del calendario o una fila de la
 * tabla navega a su detalle (Tarea 10, `/talleres/:id`).
 */
export function TalleresPage() {
  const navigate = useNavigate();
  const hoy = new Date();
  const [anio, setAnio] = useState(hoy.getFullYear());
  const [mes, setMes] = useState(hoy.getMonth());
  const [reservas, setReservas] = useState<ReservaTaller[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelado = false;
    const { desde, hasta } = rangoDelMes(anio, mes);
    talleresApi
      .listarReservas({ desde, hasta })
      .then((data) => {
        if (!cancelado) {
          setReservas(data);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelado) setError(err instanceof ApiError ? err.message : "No se pudieron cargar las reservas");
      });
    return () => {
      cancelado = true;
    };
  }, [anio, mes]);

  function cambiarMes(delta: number) {
    const base = new Date(anio, mes + delta, 1);
    setAnio(base.getFullYear());
    setMes(base.getMonth());
  }

  function abrirDetalle(id: string) {
    navigate(`/talleres/${id}`);
  }

  const pendientes = useMemo(
    () =>
      reservas
        .filter((r) => r.estado !== "cerrado" && r.estado !== "cancelado")
        .sort((a, b) => (a.fecha === b.fecha ? a.horaInicio.localeCompare(b.horaInicio) : a.fecha.localeCompare(b.fecha))),
    [reservas],
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-brand-green-700 dark:text-brand-vanilla">Talleres</h1>
          <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
            Calendario de reservas y saldos pendientes de cobro o cierre.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => cambiarMes(-1)}
            className="rounded-md border border-brand-vanilla-dark px-3 py-1.5 text-sm dark:border-brand-green-700"
          >
            ←
          </button>
          <span className="w-40 text-center text-lg font-semibold text-brand-green-700 dark:text-brand-vanilla">
            {MESES[mes]} {anio}
          </span>
          <button
            type="button"
            onClick={() => cambiarMes(1)}
            className="rounded-md border border-brand-vanilla-dark px-3 py-1.5 text-sm dark:border-brand-green-700"
          >
            →
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <CalendarioTalleres mes={mes} anio={anio} reservas={reservas} onSeleccionar={abrirDetalle} />

      <div>
        <h2 className="mb-2 text-base font-semibold text-brand-green-700 dark:text-brand-vanilla">
          Pendientes de cobro o cierre
        </h2>
        {pendientes.length === 0 ? (
          <div className="rounded-lg border border-brand-vanilla-dark p-6 text-center dark:border-brand-green-700">
            <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
              No hay reservas pendientes en {MESES[mes].toLowerCase()}.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
            <table className="w-full text-sm">
              <thead className="bg-brand-vanilla-dark/30 text-xs uppercase tracking-wide text-brand-ink/60 dark:bg-brand-green-900/40 dark:text-brand-vanilla/60">
                <tr>
                  <th className="px-3 py-2 text-left">Fecha</th>
                  <th className="px-3 py-2 text-left">Hora</th>
                  <th className="px-3 py-2 text-left">Responsable</th>
                  <th className="px-3 py-2 text-right">Personas</th>
                  <th className="px-3 py-2 text-right">Monto</th>
                  <th className="px-3 py-2 text-left">Estado</th>
                </tr>
              </thead>
              <tbody>
                {pendientes.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => abrirDetalle(r.id)}
                    className="cursor-pointer border-t border-brand-vanilla-dark hover:bg-brand-green-50 dark:border-brand-green-700 dark:hover:bg-brand-green-700/20"
                  >
                    <td className="px-3 py-2">{formatearFecha(r.fecha)}</td>
                    <td className="px-3 py-2">
                      {r.horaInicio.slice(0, 5)}–{r.horaFin.slice(0, 5)}
                    </td>
                    <td className="px-3 py-2">{r.responsable}</td>
                    <td className="px-3 py-2 text-right">{r.cantidadPersonas}</td>
                    <td className="px-3 py-2 text-right font-medium text-brand-green-700 dark:text-brand-vanilla">
                      {formatMoney(r.montoTotal)}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`inline-block rounded px-2 py-1 text-xs font-medium ${ESTILO_ESTADO[r.estado]}`}>
                        {ETIQUETA_ESTADO[r.estado]}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
