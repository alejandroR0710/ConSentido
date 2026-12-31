import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { ApiError } from "../../../shared/api/client";
import { tieneAccesoTotal } from "../../../shared/auth/roles";
import { useAuth } from "../../../shared/auth/useAuth";
import { formatMoney } from "../../../shared/format/money";
import { BotonFactura } from "../../migao/components/BotonFactura";
import { periodoInicial, PeriodoSelector, type PeriodoValue } from "../../reportes/components/PeriodoSelector";
import {
  reportesFinancierosApi,
  type Negocio,
  type VentasCombinadaFila,
  type VentasCombinadaReporte,
  type VentasFila,
  type VentasMigaoFila,
  type VentasMigaoReporte,
  type VentasReporte,
  type VentasTotalesReporte,
} from "../api";

const ROL_CONSULTA_FINANCIERA = "Consulta financiera";

type MetodoFiltro = "" | "efectivo" | "banco";

type DatosFinancieros =
  | { negocio: "con_sentido"; data: VentasReporte }
  | { negocio: "migao"; data: VentasMigaoReporte }
  | { negocio: "combinado"; data: VentasCombinadaReporte };

/** "YYYY-MM-DD" → "15/10/2026" (es-CO), construyendo el `Date` con
 *  año/mes/día explícitos para no desplazar un día por el huso horario del
 *  navegador — mismo cuidado que `VentasTab.tsx::formatFechaCorta`. */
function formatFechaCorta(fecha: string): string {
  const [anioStr, mesStr, diaStr] = fecha.split("-");
  const d = new Date(Number(anioStr), Number(mesStr) - 1, Number(diaStr));
  return d.toLocaleDateString("es-CO");
}

/** `metodo_pago` de Migao puede venir combinado (ej. "efectivo+banco") en una
 *  cuenta dividida con pagos de métodos distintos — ver
 *  getVentasMigaoDetalle en el backend. */
function etiquetaMetodoPago(metodo: string | null): string {
  if (!metodo) return "—";
  if (metodo === "mixto") return "Mixto";
  return metodo
    .split("+")
    .map((m) => (m === "efectivo" ? "Efectivo" : m === "banco" ? "Banco" : m))
    .join(" + ");
}

function TotalesFooter({ totales }: { totales: VentasTotalesReporte }) {
  const filas = [
    { etiqueta: "Total general", valor: totales.total_general },
    { etiqueta: "Total efectivo", valor: totales.total_efectivo },
    { etiqueta: "Total bancos", valor: totales.total_bancos },
  ];
  return (
    <div className="overflow-x-auto rounded-lg border border-brand-green-700 dark:border-brand-vanilla">
      <table className="w-full text-left text-sm">
        <tbody>
          {filas.map((f, i) => (
            <tr
              key={f.etiqueta}
              className={`${i > 0 ? "border-t border-brand-vanilla-dark dark:border-brand-green-700" : ""} bg-brand-green-50 font-semibold dark:bg-brand-green-700/30`}
            >
              <td className="px-3 py-2 text-brand-green-700 dark:text-brand-vanilla">{f.etiqueta}</td>
              <td className="px-3 py-2 text-right text-brand-green-700 dark:text-brand-vanilla">
                {formatMoney(f.valor)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TablaConSentido({ filas }: { filas: VentasFila[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
      <table className="w-full text-left text-sm">
        <thead className="bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla">
          <tr>
            <th className="whitespace-nowrap px-3 py-2">Consecutivo</th>
            <th className="whitespace-nowrap px-3 py-2">Fecha</th>
            <th className="px-3 py-2">Producto</th>
            <th className="whitespace-nowrap px-3 py-2 text-right">Cantidad</th>
            <th className="whitespace-nowrap px-3 py-2 text-right">Total</th>
            <th className="whitespace-nowrap px-3 py-2">Método de pago</th>
            <th className="whitespace-nowrap px-3 py-2">Factura</th>
          </tr>
        </thead>
        <tbody>
          {filas.length === 0 ? (
            <tr>
              <td colSpan={7} className="px-3 py-6 text-center text-brand-ink/60 dark:text-brand-vanilla/60">
                No hay ventas en este rango con los filtros actuales.
              </td>
            </tr>
          ) : (
            filas.map((f) => (
              <tr key={`${f.tipo}-${f.id}`} className="border-t border-brand-vanilla-dark dark:border-brand-green-700">
                <td className="whitespace-nowrap px-3 py-2">{f.consecutivo ?? "—"}</td>
                <td className="whitespace-nowrap px-3 py-2">{formatFechaCorta(f.fecha)}</td>
                <td className="px-3 py-2">{f.producto ?? "Ingreso sin detalle"}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{f.cantidad ?? "—"}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-medium">{formatMoney(f.subtotal)}</td>
                <td className="whitespace-nowrap px-3 py-2">{etiquetaMetodoPago(f.metodo_pago)}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  {f.tipo === "detalle" ? (
                    <BotonFactura
                      origen={f.origen === "caja_manual" ? { tipo: "venta_caja", id: f.id } : { tipo: "venta_con_sentido", id: f.id }}
                      etiqueta="Ver"
                    />
                  ) : f.reservaTallerId ? (
                    <BotonFactura origen={{ tipo: "taller", id: f.reservaTallerId }} etiqueta="Ver" />
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function TablaMigao({ filas }: { filas: VentasMigaoFila[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
      <table className="w-full text-left text-sm">
        <thead className="bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla">
          <tr>
            <th className="whitespace-nowrap px-3 py-2">Consecutivo</th>
            <th className="whitespace-nowrap px-3 py-2">Fecha</th>
            <th className="whitespace-nowrap px-3 py-2">Mesa</th>
            <th className="px-3 py-2">Cliente</th>
            <th className="px-3 py-2">Mesero</th>
            <th className="whitespace-nowrap px-3 py-2 text-right">Total</th>
            <th className="whitespace-nowrap px-3 py-2">Método de pago</th>
            <th className="whitespace-nowrap px-3 py-2">Factura</th>
          </tr>
        </thead>
        <tbody>
          {filas.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-3 py-6 text-center text-brand-ink/60 dark:text-brand-vanilla/60">
                No hay ventas en este rango con los filtros actuales.
              </td>
            </tr>
          ) : (
            filas.map((f) => (
              <tr key={f.id} className="border-t border-brand-vanilla-dark dark:border-brand-green-700">
                <td className="whitespace-nowrap px-3 py-2">{f.consecutivo ?? "—"}</td>
                <td className="whitespace-nowrap px-3 py-2">{formatFechaCorta(f.fecha)}</td>
                <td className="whitespace-nowrap px-3 py-2">{f.mesa_numero ?? "—"}</td>
                <td className="px-3 py-2">{f.cliente_nombre ?? "—"}</td>
                <td className="px-3 py-2">{f.mesero_nombre ?? "—"}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-medium">{formatMoney(f.total)}</td>
                <td className="whitespace-nowrap px-3 py-2">{etiquetaMetodoPago(f.metodo_pago)}</td>
                <td className="whitespace-nowrap px-3 py-2">
                  <BotonFactura origen={{ tipo: "venta", id: f.id }} etiqueta="Ver" />
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

/** Vista "Combinado" — Con Sentido y Migao en una sola tabla, con una
 *  columna "Negocio" al inicio para distinguir el origen de cada fila (las
 *  dos fuentes no comparten columnas propias, ver `VentasCombinadaFila`):
 *  "Descripción" normaliza `producto` (Con Sentido) y "Mesa N · cliente"
 *  (Migao) a una sola columna de texto, y "Cantidad" queda en "—" para
 *  Migao (no existe a ese nivel de detalle, ver getVentasMigaoDetalle). */
function TablaCombinada({ filas }: { filas: VentasCombinadaFila[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
      <table className="w-full text-left text-sm">
        <thead className="bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla">
          <tr>
            <th className="whitespace-nowrap px-3 py-2">Negocio</th>
            <th className="whitespace-nowrap px-3 py-2">Consecutivo</th>
            <th className="whitespace-nowrap px-3 py-2">Fecha</th>
            <th className="px-3 py-2">Descripción</th>
            <th className="whitespace-nowrap px-3 py-2 text-right">Cantidad</th>
            <th className="whitespace-nowrap px-3 py-2 text-right">Total</th>
            <th className="whitespace-nowrap px-3 py-2">Método de pago</th>
            <th className="whitespace-nowrap px-3 py-2">Factura</th>
          </tr>
        </thead>
        <tbody>
          {filas.length === 0 ? (
            <tr>
              <td colSpan={8} className="px-3 py-6 text-center text-brand-ink/60 dark:text-brand-vanilla/60">
                No hay ventas en este rango con los filtros actuales.
              </td>
            </tr>
          ) : (
            filas.map((f) =>
              f.negocio === "con_sentido" ? (
                <tr key={`con_sentido-${f.tipo}-${f.id}`} className="border-t border-brand-vanilla-dark dark:border-brand-green-700">
                  <td className="whitespace-nowrap px-3 py-2">Con Sentido</td>
                  <td className="whitespace-nowrap px-3 py-2">{f.consecutivo ?? "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2">{formatFechaCorta(f.fecha)}</td>
                  <td className="px-3 py-2">{f.producto ?? "Ingreso sin detalle"}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">{f.cantidad ?? "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-medium">{formatMoney(f.subtotal)}</td>
                  <td className="whitespace-nowrap px-3 py-2">{etiquetaMetodoPago(f.metodo_pago)}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {f.tipo === "detalle" ? (
                      <BotonFactura
                        origen={f.origen === "caja_manual" ? { tipo: "venta_caja", id: f.id } : { tipo: "venta_con_sentido", id: f.id }}
                        etiqueta="Ver"
                      />
                    ) : f.reservaTallerId ? (
                      <BotonFactura origen={{ tipo: "taller", id: f.reservaTallerId }} etiqueta="Ver" />
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ) : (
                <tr key={`migao-${f.id}`} className="border-t border-brand-vanilla-dark dark:border-brand-green-700">
                  <td className="whitespace-nowrap px-3 py-2">Migao</td>
                  <td className="whitespace-nowrap px-3 py-2">{f.consecutivo ?? "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2">{formatFechaCorta(f.fecha)}</td>
                  <td className="px-3 py-2">
                    Mesa {f.mesa_numero ?? "—"} · {f.cliente_nombre ?? "Sin cliente"}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">—</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-medium">{formatMoney(f.total)}</td>
                  <td className="whitespace-nowrap px-3 py-2">{etiquetaMetodoPago(f.metodo_pago)}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <BotonFactura origen={{ tipo: "venta", id: f.id }} etiqueta="Ver" />
                  </td>
                </tr>
              ),
            )
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Pantalla propia del rol "Consulta financiera" (ver migración
 * 2026-12-31_rol_consulta_financiera.sql) — exclusiva para consultar y
 * exportar a Excel las ventas de Con Sentido y Migao, filtrables por fecha/
 * negocio/método de pago. A propósito NO reusa `ReportesPage`/`VentasTab`
 * del módulo Dashboard completo: ese expone también Insumos/Talleres/
 * Pedidos/Bolsillo y 6 reportes más, bastante más de lo que pide este rol
 * ("exclusivo para... Con Sentido y Migao"). Root/Super Root también pueden
 * entrar acá (vía `tieneAccesoTotal`) por su visión transversal habitual,
 * aunque su acceso real al reporte de Con Sentido ya vive en el Dashboard.
 */
export function ReportesFinancierosPage() {
  const { usuario } = useAuth();
  const permitido = tieneAccesoTotal(usuario?.roles) || (usuario?.roles.includes(ROL_CONSULTA_FINANCIERA) ?? false);

  const [negocio, setNegocio] = useState<Negocio>("con_sentido");
  const [periodo, setPeriodo] = useState<PeriodoValue>(periodoInicial());
  const [metodo, setMetodo] = useState<MetodoFiltro>("");
  const [datos, setDatos] = useState<DatosFinancieros | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportando, setExportando] = useState(false);
  const [errorExport, setErrorExport] = useState<string | null>(null);

  const { desde, hasta } = periodo;

  useEffect(() => {
    if (!permitido) return;
    let cancelado = false;
    setError(null);
    setDatos(null);
    const filtros = { desde, hasta, metodo: metodo || undefined };
    const promesa =
      negocio === "con_sentido"
        ? reportesFinancierosApi
            .obtenerConSentido(filtros)
            .then((data) => !cancelado && setDatos({ negocio: "con_sentido", data }))
        : negocio === "migao"
          ? reportesFinancierosApi
              .obtenerMigao(filtros)
              .then((data) => !cancelado && setDatos({ negocio: "migao", data }))
          : reportesFinancierosApi
              .obtenerCombinado(filtros)
              .then((data) => !cancelado && setDatos({ negocio: "combinado", data }));
    promesa.catch((err) => {
      if (!cancelado) setError(err instanceof ApiError ? err.message : "No se pudieron cargar las ventas");
    });
    return () => {
      cancelado = true;
    };
  }, [negocio, desde, hasta, metodo, permitido]);

  if (!permitido) return <Navigate to="/" replace />;

  async function exportar() {
    setExportando(true);
    setErrorExport(null);
    try {
      const blob = await reportesFinancierosApi.exportar({ desde, hasta, negocio, metodo: metodo || undefined });
      const url = URL.createObjectURL(blob);
      const enlace = document.createElement("a");
      enlace.href = url;
      enlace.download = `ventas-financieras-${negocio}.xlsx`;
      document.body.appendChild(enlace);
      enlace.click();
      enlace.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorExport(err instanceof ApiError ? err.message : "No se pudo exportar el reporte");
    } finally {
      setExportando(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-xl font-semibold text-brand-green-700 dark:text-brand-vanilla">Reportes Financieros</h1>
        <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
          Consulta y descarga las ventas de Con Sentido y Migao (por separado o combinadas), filtradas por fecha,
          negocio y método de pago.
        </p>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex rounded-lg border border-brand-vanilla-dark p-1 dark:border-brand-green-700">
          {(
            [
              { valor: "con_sentido", etiqueta: "Con Sentido" },
              { valor: "migao", etiqueta: "Migao" },
              { valor: "combinado", etiqueta: "Combinado" },
            ] as const
          ).map((o) => (
            <button
              key={o.valor}
              onClick={() => setNegocio(o.valor)}
              className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                negocio === o.valor
                  ? "bg-brand-green-600 text-white"
                  : "text-brand-ink/70 hover:bg-brand-green-50 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
              }`}
            >
              {o.etiqueta}
            </button>
          ))}
        </div>

        <div className="flex flex-col items-end gap-1">
          <button
            type="button"
            onClick={exportar}
            disabled={exportando}
            className="rounded-md bg-brand-green-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-brand-green-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {exportando ? "Exportando..." : "Exportar a Excel"}
          </button>
          {errorExport && <p className="text-xs text-red-600">{errorExport}</p>}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <PeriodoSelector value={periodo} onChange={setPeriodo} />

        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs uppercase tracking-wide text-brand-ink/60 dark:text-brand-vanilla/60">
            Método de pago
          </span>
          <select
            value={metodo}
            onChange={(e) => setMetodo(e.target.value as MetodoFiltro)}
            className="rounded-md border border-brand-vanilla-dark bg-transparent px-2 py-1.5 text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla"
          >
            <option value="">Todos</option>
            <option value="efectivo">Efectivo</option>
            <option value="banco">Banco</option>
          </select>
        </label>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      {!datos ? (
        <p className="text-center text-brand-ink/60 dark:text-brand-vanilla/60">Cargando...</p>
      ) : (
        <>
          {/* El backend entrega `filas` en orden cronológico ascendente
           *  (ver reportes.repository.ts::getVentasDetalle/getVentasMigaoDetalle,
           *  ORDER BY created_at ASC) — acá se invierte para que lo más
           *  reciente quede arriba, sin tener que hacer scroll más allá de
           *  todo un mes para llegar a hoy. Solo afecta esta pantalla: la
           *  pestaña "Ventas" del Dashboard reusa el mismo backend pero no
           *  este componente. */}
          {datos.negocio === "con_sentido" ? (
            <TablaConSentido filas={[...datos.data.filas].reverse()} />
          ) : datos.negocio === "migao" ? (
            <TablaMigao filas={[...datos.data.filas].reverse()} />
          ) : (
            <TablaCombinada filas={[...datos.data.filas].reverse()} />
          )}
          <TotalesFooter totales={datos.data.totales} />
        </>
      )}
    </div>
  );
}
