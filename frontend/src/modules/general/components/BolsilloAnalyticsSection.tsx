import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { formatMoney } from "../../../shared/format/money";
import { useRegistrarRefresco } from "../../../shared/refresh/RefrescoContext";
import { analyticsApi, type AnalyticsBolsillo } from "../api";

const POLL_MS = 15000;

type Organizacion = "detalle" | "categoria" | "proveedor";

const ORGANIZACIONES: { valor: Organizacion; etiqueta: string }[] = [
  { valor: "detalle", etiqueta: "Detalle completo" },
  { valor: "categoria", etiqueta: "Por categoría" },
  { valor: "proveedor", etiqueta: "Por proveedor" },
];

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

// El total que se muestra al final de cada vista (detalle/categoría/
// proveedor) es siempre el mismo total general del rango — ninguna de las
// tres vistas filtra el conjunto, solo cambia cómo se organiza — pero se
// repite al pie de cada una porque es justo ahí donde el usuario termina de
// mirar la lista y quiere confirmar la suma sin volver a subir.
function TotalAlPie({ total }: { total: number }) {
  return (
    <div className="flex justify-end rounded-b-lg border-x border-b border-brand-vanilla-dark bg-brand-green-50 px-3 py-2 text-sm font-semibold text-brand-ink dark:border-brand-green-700 dark:bg-brand-green-700/20 dark:text-brand-vanilla">
      Total: {formatMoney(total)}
    </div>
  );
}

function TablaAgrupada({
  filas,
  total,
}: {
  filas: { etiqueta: string; cantidad: number; total: number }[];
  total: number;
}) {
  if (filas.length === 0) {
    return <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Sin movimientos en este rango.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
      <table className="w-full min-w-[360px] text-left text-sm">
        <thead className="bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla">
          <tr>
            <th className="px-3 py-2">Categoría / Proveedor</th>
            <th className="px-3 py-2 text-right">Movimientos</th>
            <th className="px-3 py-2 text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => (
            <tr key={f.etiqueta} className="border-t border-brand-vanilla-dark dark:border-brand-green-700">
              <td className="px-3 py-2 font-medium">{f.etiqueta}</td>
              <td className="px-3 py-2 text-right">{f.cantidad}</td>
              <td className="px-3 py-2 text-right font-semibold text-brand-ink dark:text-brand-vanilla">
                {formatMoney(f.total)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <TotalAlPie total={total} />
    </div>
  );
}

function ListaDetalle({ detalle, total }: { detalle: AnalyticsBolsillo["detalle"]; total: number }) {
  if (detalle.length === 0) {
    return <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Sin movimientos en este rango.</p>;
  }
  return (
    <div className="rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
      <ul className="flex flex-col divide-y divide-brand-vanilla-dark dark:divide-brand-green-700">
        {detalle.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-brand-ink dark:text-brand-vanilla">{b.categoria_nombre}</span>
                <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-semibold text-purple-700 dark:bg-purple-900/40 dark:text-purple-400">
                  {b.proveedor_nombre ?? "Sin proveedor"}
                </span>
              </div>
              <div className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                {new Date(b.created_at).toLocaleString("es")}
                {b.motivo && ` · ${b.motivo}`}
                {b.usuario_nombre && ` · Registrado por ${b.usuario_nombre}`}
              </div>
            </div>
            <span className="shrink-0 font-semibold capitalize text-brand-ink dark:text-brand-vanilla">
              {b.metodo_pago} {formatMoney(b.monto)}
            </span>
          </li>
        ))}
      </ul>
      <TotalAlPie total={total} />
    </div>
  );
}

/**
 * Step independiente de Bolsillo (plata personal/del dueño, sin área por
 * diseño — ver BolsilloModal.tsx) — a diferencia del resumen dentro de
 * "Resumen General" (una lista simple), este muestra todo el detalle del
 * rango y deja alternar cómo organizarlo: detalle completo, por categoría
 * o por proveedor.
 */
export function BolsilloAnalyticsSection() {
  const hoyIso = fechaISO(new Date());
  const [desde, setDesde] = useState(hoyIso);
  const [hasta, setHasta] = useState(hoyIso);
  const [datos, setDatos] = useState<AnalyticsBolsillo | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [organizacion, setOrganizacion] = useState<Organizacion>("detalle");

  async function cargar() {
    setCargando(true);
    setError(null);
    try {
      setDatos(await analyticsApi.obtenerBolsillo(desde, hasta));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron cargar los movimientos de Bolsillo");
    } finally {
      setCargando(false);
    }
  }

  // Mismo patrón que GeneralAnalyticsSection.tsx: cargarRef apunta siempre a
  // la versión más reciente para que el polling no quede pegado al rango de
  // fechas que estaba elegido cuando arrancó.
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

  // Mismos movimientos que datos.total, pero repartidos por método de pago —
  // un movimiento de Bolsillo siempre queda guardado como efectivo o banco
  // puro, nunca "mixto" (ver registrarBolsillo en caja.service.ts: un pago
  // mixto se descompone en 1-2 filas puras antes de guardarse), así que esta
  // suma por metodo_pago siempre cuadra exacto contra el total general.
  const totalEfectivo = datos?.detalle.filter((b) => b.metodo_pago === "efectivo").reduce((acc, b) => acc + b.monto, 0) ?? 0;
  const totalBanco = datos?.detalle.filter((b) => b.metodo_pago === "banco").reduce((acc, b) => acc + b.monto, 0) ?? 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-brand-green-700 dark:text-brand-vanilla">🟣 Bolsillo</h2>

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

      {!datos ? (
        <p className="text-center text-brand-ink/60 dark:text-brand-vanilla/60">Cargando...</p>
      ) : (
        <>
          {/* Debajo del título: el totalizado de las fechas elegidas — suma
              general de Bolsillo y su reparto en efectivo/banco. */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatCard
              titulo="Total general"
              valor={formatMoney(datos.total)}
              detalle={`${datos.detalle.length} movimiento(s)`}
            />
            <StatCard titulo="Efectivo" valor={formatMoney(totalEfectivo)} />
            <StatCard titulo="Banco" valor={formatMoney(totalBanco)} />
          </div>

          <div className="flex rounded-lg border border-brand-vanilla-dark p-1 dark:border-brand-green-700 w-fit">
            {ORGANIZACIONES.map((o) => (
              <button
                key={o.valor}
                onClick={() => setOrganizacion(o.valor)}
                className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                  organizacion === o.valor
                    ? "bg-brand-green-600 text-white"
                    : "text-brand-ink/70 hover:bg-brand-green-50 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
                }`}
              >
                {o.etiqueta}
              </button>
            ))}
          </div>

          {organizacion === "detalle" && <ListaDetalle detalle={datos.detalle} total={datos.total} />}
          {organizacion === "categoria" && <TablaAgrupada filas={datos.porCategoria} total={datos.total} />}
          {organizacion === "proveedor" && <TablaAgrupada filas={datos.porProveedor} total={datos.total} />}
        </>
      )}
    </div>
  );
}
