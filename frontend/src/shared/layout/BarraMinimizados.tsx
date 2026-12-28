import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AccionesPendienteModal } from "../../modules/caja/verificacionBanco/AccionesPendienteModal";
import { useEstadoBanco } from "../../modules/caja/verificacionBanco/EstadoBancoContext";
import { formatoMonto } from "../../modules/caja/verificacionBanco/formato";
import type { EstadoPendiente } from "../../modules/caja/verificacionBanco/tipos";
import { formatMoney } from "../format/money";
import { useCuentasMinimizadas } from "../cuentasMinimizadas/CuentasMinimizadasContext";
import { useIngresosMinimizados } from "../ingresosMinimizados/IngresosMinimizadosContext";

const CHIP_PENDIENTE: Record<EstadoPendiente, string> = {
  esperando: "⏳ Esperando",
  registrando: "⏳ Registrando",
  registrado: "✅ Registrado",
  revisar: "⚠️ Revisar",
  cancelado: "Cancelado",
};

/**
 * Barra fija al pie de la pantalla, visible en toda la plataforma — mezcla
 * las cuentas de Migao minimizadas y los formularios de "Registrar ingreso"
 * de Caja General minimizados en una sola lista de chips. Cada Context es
 * independiente (ver CuentasMinimizadasContext.tsx / IngresosMinimizadosContext.tsx);
 * esta barra es el único punto donde se mezclan. Solo existe visualmente si
 * hay algo minimizado de cualquiera de los dos tipos.
 */
export function BarraMinimizados() {
  const { minimizadas: cuentas, restaurar: restaurarCuenta, descartar: descartarCuenta } = useCuentasMinimizadas();
  const { minimizados: ingresos, restaurar: restaurarIngreso, descartar: descartarIngreso } = useIngresosMinimizados();
  const navigate = useNavigate();
  const location = useLocation();
  const { chips } = useEstadoBanco();
  const [chipAbierto, setChipAbierto] = useState<number | null>(null);
  const pendienteAbierto = chips.find((c) => c.id === chipAbierto) ?? null;

  if (cuentas.length === 0 && ingresos.length === 0 && chips.length === 0) return null;

  function restaurarCuentaDesdeBarra(ordenId: string) {
    if (location.pathname !== "/migao") navigate("/migao");
    restaurarCuenta(ordenId);
  }

  function restaurarIngresoDesdeBarra(id: string, destino: string) {
    if (location.pathname !== destino) navigate(destino);
    restaurarIngreso(id);
  }

  return (
    <>
    {/* Espacio reservado del mismo alto que la barra: el final de la página
        queda por encima de ella en vez de taparse. */}
    <div aria-hidden className="h-16" />
    <div className="fixed inset-x-0 bottom-0 z-40 flex gap-2 overflow-x-auto border-t border-brand-vanilla-dark bg-brand-vanilla p-2 dark:border-brand-green-700 dark:bg-brand-green-900">
      {chips.map((c) => {
        // Esperando con varios pagos posibles: pide elegir; el estado en servidor sigue siendo `esperando`.
        const texto =
          c.estado === "esperando" && c.opciones.length > 0 ? "🔀 Elegir pago" : CHIP_PENDIENTE[c.estado];
        return (
          <button
            key={`pendiente-${c.id}`}
            onClick={() => setChipAbierto(c.id)}
            className="shrink-0 rounded-full border border-amber-500 bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-900 hover:underline dark:bg-amber-900/30 dark:text-amber-100"
          >
            {texto} {formatoMonto(c.montoBanco)}
          </button>
        );
      })}
      {cuentas.map((c) => (
        <div
          key={`cuenta-${c.ordenId}`}
          className="flex shrink-0 items-center gap-2 rounded-full border border-brand-green-600 bg-brand-green-50 px-3 py-1.5 text-sm dark:border-brand-green-500 dark:bg-brand-green-700/30"
        >
          <button
            onClick={() => restaurarCuentaDesdeBarra(c.ordenId)}
            className="font-medium text-brand-green-700 hover:underline dark:text-brand-vanilla"
          >
            ➖ {c.etiqueta} · {formatMoney(c.montoAproximado)}
          </button>
          <button
            onClick={() => descartarCuenta(c.ordenId)}
            aria-label={`Descartar ${c.etiqueta} minimizada`}
            title="Descartar sin restaurar"
            className="text-brand-ink/50 hover:text-red-600 dark:text-brand-vanilla/50"
          >
            ✕
          </button>
        </div>
      ))}
      {ingresos.map((i) => (
        <div
          key={`ingreso-${i.id}`}
          className="flex shrink-0 items-center gap-2 rounded-full border border-brand-green-600 bg-brand-green-50 px-3 py-1.5 text-sm dark:border-brand-green-500 dark:bg-brand-green-700/30"
        >
          <button
            onClick={() =>
              restaurarIngresoDesdeBarra(i.id, i.origen.tipo === "cotizacion" ? "/migao/cotizaciones" : "/caja")
            }
            className="font-medium text-brand-green-700 hover:underline dark:text-brand-vanilla"
          >
            ➖ {i.etiqueta} · {formatMoney(i.montoAproximado)}
          </button>
          <button
            onClick={() => descartarIngreso(i.id)}
            aria-label={`Descartar ${i.etiqueta} minimizado`}
            title="Descartar sin restaurar"
            className="text-brand-ink/50 hover:text-red-600 dark:text-brand-vanilla/50"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
    {pendienteAbierto && <AccionesPendienteModal pendiente={pendienteAbierto} onCerrar={() => setChipAbierto(null)} />}
    </>
  );
}
