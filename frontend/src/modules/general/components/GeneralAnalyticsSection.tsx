import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { formatMoney } from "../../../shared/format/money";
import { useRegistrarRefresco } from "../../../shared/refresh/RefrescoContext";
import { analyticsApi, type AnalyticsGeneral } from "../api";

const POLL_MS = 15000;

function fechaISO(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function StatCard({ titulo, valor, detalle }: { titulo: string; valor: string; detalle?: string }) {
  return (
    <div className="rounded-lg border border-brand-vanilla-dark p-4 dark:border-brand-green-700">
      <div className="text-xs uppercase tracking-wide text-brand-ink/60 dark:text-brand-vanilla/60">{titulo}</div>
      <div className="text-2xl font-bold text-brand-green-700 dark:text-brand-vanilla">{valor}</div>
      {detalle && <div className="mt-1 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">{detalle}</div>}
    </div>
  );
}

/** Línea chica bajo un valor de "Detalle por área": cuánto de ese valor fue
 *  en efectivo y cuánto por banco. No se muestra si los dos son 0. */
function DesgloseMetodo({ efectivo, banco }: { efectivo: number; banco: number }) {
  if (efectivo === 0 && banco === 0) return null;
  return (
    <div className="mt-0.5 whitespace-nowrap text-[11px] font-normal leading-tight text-brand-ink/55 dark:text-brand-vanilla/55">
      <div>Efectivo {formatMoney(efectivo)}</div>
      <div>Banco {formatMoney(banco)}</div>
    </div>
  );
}

function RangoBlock({ titulo, datos }: { titulo: string; datos: AnalyticsGeneral | null }) {
  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-base font-semibold text-brand-green-700 dark:text-brand-vanilla">{titulo}</h3>

      {!datos ? (
        <p className="text-center text-brand-ink/60 dark:text-brand-vanilla/60">Cargando...</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard
              titulo="Ingresos totales"
              valor={formatMoney(datos.resumenGeneral.ingresos_totales)}
              detalle="Todas las áreas"
            />
            <StatCard
              titulo="Egresos totales"
              valor={formatMoney(datos.resumenGeneral.egresos_totales)}
              detalle="Todos los gastos"
            />
            <StatCard
              titulo="Saldo neto"
              valor={formatMoney(datos.resumenGeneral.saldo_neto)}
              detalle={datos.resumenGeneral.saldo_neto >= 0 ? "Ganancia del período" : "Pérdida del período"}
            />
          </div>

          <div>
            <h4 className="mb-3 text-sm font-semibold text-brand-green-700 dark:text-brand-vanilla">
              Detalle por área
            </h4>
            {datos.porModulo.length === 0 ? (
              <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Sin movimientos en este rango.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
                <table className="w-full min-w-[440px] text-left text-sm">
                  <thead className="bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla">
                    <tr>
                      <th className="px-3 py-2">Área / Módulo</th>
                      <th className="px-3 py-2 text-right">Ingresos</th>
                      <th className="px-3 py-2 text-right">Egresos</th>
                      <th className="px-3 py-2 text-right">Saldo Neto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {datos.porModulo.map((m) => (
                      <tr
                        key={m.modulo_id}
                        className="border-t border-brand-vanilla-dark align-top dark:border-brand-green-700"
                      >
                        <td className="px-3 py-2 font-medium">{m.modulo_nombre}</td>
                        <td className="px-3 py-2 text-right text-brand-green-600 dark:text-brand-vanilla">
                          {formatMoney(m.ingresos)}
                          <DesgloseMetodo efectivo={m.efectivo} banco={m.banco} />
                        </td>
                        <td className="px-3 py-2 text-right text-red-600 dark:text-red-400">
                          {m.egresos > 0 ? formatMoney(m.egresos) : "—"}
                          <DesgloseMetodo efectivo={m.egresos_efectivo} banco={m.egresos_banco} />
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-medium ${
                            m.saldo_neto >= 0
                              ? "text-brand-green-600 dark:text-brand-vanilla"
                              : "text-red-600 dark:text-red-400"
                          }`}
                        >
                          {formatMoney(m.saldo_neto)}
                          <DesgloseMetodo
                            efectivo={m.efectivo - m.egresos_efectivo}
                            banco={m.banco - m.egresos_banco}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <div className="mb-3 flex items-center gap-2">
              <h4 className="text-sm font-semibold text-brand-green-700 dark:text-brand-vanilla">
                Bolsillo
              </h4>
              <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:bg-purple-900/40 dark:text-purple-400">
                🟣 Plata personal, sin área
              </span>
            </div>
            {datos.bolsillo.length === 0 ? (
              <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                Sin movimientos de Bolsillo en este rango.
              </p>
            ) : (
              <div className="rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
                <ul className="flex flex-col divide-y divide-brand-vanilla-dark dark:divide-brand-green-700">
                  {datos.bolsillo.map((b) => (
                    <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                      <div className="min-w-0">
                        <div className="font-medium text-brand-ink dark:text-brand-vanilla">
                          {b.categoria_nombre}
                        </div>
                        <div className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                          {new Date(b.created_at).toLocaleString("es")}
                          {b.proveedor_nombre && ` · ${b.proveedor_nombre}`}
                          {b.motivo && ` · ${b.motivo}`}
                        </div>
                      </div>
                      <span className="shrink-0 font-semibold capitalize text-brand-ink dark:text-brand-vanilla">
                        {b.metodo_pago} {formatMoney(b.monto)}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="flex justify-end border-t border-brand-vanilla-dark p-3 text-sm font-semibold text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla">
                  Total: {formatMoney(datos.bolsillo.reduce((acc, b) => acc + b.monto, 0))}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function GeneralAnalyticsSection() {
  const hoyIso = fechaISO(new Date());
  const [desde, setDesde] = useState(hoyIso);
  const [hasta, setHasta] = useState(hoyIso);
  const [datos, setDatos] = useState<AnalyticsGeneral | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cargar() {
    setCargando(true);
    setError(null);
    try {
      setDatos(await analyticsApi.obtenerGeneral(desde, hasta));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron cargar las analíticas");
    } finally {
      setCargando(false);
    }
  }

  // cargarRef siempre apunta a la versión más reciente (cierra sobre el
  // desde/hasta del último render) — el intervalo de abajo se crea una sola
  // vez (deps vacías) y nunca debe quedarse pegado al rango que estaba
  // elegido cuando arrancó.
  const cargarRef = useRef(cargar);
  useEffect(() => {
    cargarRef.current = cargar;
  });

  useEffect(() => {
    cargarRef.current();
    const intervalo = setInterval(() => cargarRef.current(), POLL_MS);
    return () => clearInterval(intervalo);
  }, []);

  useRegistrarRefresco(cargar);

  const titulo = desde === hasta ? `Resumen del ${desde}` : `Resumen del ${desde} al ${hasta}`;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-brand-green-700 dark:text-brand-vanilla">Resumen General</h2>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium">Desde</label>
            <input
              type="date"
              value={desde}
              onChange={(e) => setDesde(e.target.value)}
              className="rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">Hasta</label>
            <input
              type="date"
              value={hasta}
              onChange={(e) => setHasta(e.target.value)}
              className="rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1.5 text-sm text-brand-ink dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
            />
          </div>
          <button
            onClick={cargar}
            disabled={cargando}
            className="rounded-md bg-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
          >
            {cargando ? "Consultando..." : "Ver resumen"}
          </button>
        </div>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <RangoBlock titulo={titulo} datos={datos} />
    </div>
  );
}
