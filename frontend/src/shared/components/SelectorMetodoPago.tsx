import { formatMoney } from "../format/money";
import { MoneyInput } from "./MoneyInput";

// `referenciaBanco` ya no se pide (el pago por banco se verifica contra el
// correo del banco); el campo queda opcional por compatibilidad.
export type MetodoPagoValor =
  | { metodoPago: "efectivo" | "banco"; referenciaBanco?: string }
  | { metodoPago: "mixto"; montoEfectivo: number; montoBanco: number; referenciaBanco?: string };

/** Ya no se exige referencia: la parte banco está completa con solo el monto. */
export function faltaReferenciaBanco(_pago: MetodoPagoValor) {
  return false;
}

/** Ya no se manda referencia. */
export function referenciaBancoPayload(_pago: MetodoPagoValor): { referenciaBanco?: string } {
  return {};
}

interface SelectorMetodoPagoProps {
  value: MetodoPagoValor;
  onChange: (value: MetodoPagoValor) => void;
  /** Si se conoce de antemano el total a repartir (ej. el total de una orden o
   *  de una parte de la cuenta ya calculado), se muestra cuánto llevan sumado
   *  los dos montos mientras el cajero reparte — así sabe si falta o sobra. */
  totalFijo?: number;
  /** @deprecated Ya no se pide referencia; se ignora. */
  pedirReferenciaBanco?: boolean;
}

const claseMonto =
  "flex-1 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla";

const METODOS: { valor: MetodoPagoValor["metodoPago"]; label: string; icono: string }[] = [
  { valor: "efectivo", label: "Efectivo", icono: "💵" },
  { valor: "banco", label: "Banco", icono: "🏦" },
  { valor: "mixto", label: "Mixto", icono: "🔀" },
];

/**
 * "Mixto" no es un método de pago real (la base solo acepta efectivo/banco por
 * línea): es una comodidad para el caso de un cliente que paga parte en
 * efectivo y parte en banco. El backend lo descompone en 1-2 movimientos ya
 * puros — este selector solo recolecta esos dos montos.
 */
export function SelectorMetodoPago({ value, onChange, totalFijo }: SelectorMetodoPagoProps) {
  const sumaMixta = value.metodoPago === "mixto" ? value.montoEfectivo + value.montoBanco : 0;
  const cuadra = totalFijo === undefined || Math.abs(sumaMixta - totalFijo) < 0.01;
  const repartoListo = cuadra && value.metodoPago === "mixto" && value.montoEfectivo > 0 && value.montoBanco > 0;
  const mostrarBanco = value.metodoPago !== "efectivo";
  const esMixto = value.metodoPago === "mixto";
  const mixtoSinBanco = value.metodoPago === "mixto" && value.montoBanco <= 0;
  const montoPorBanco = value.metodoPago === "mixto" ? value.montoBanco : totalFijo;

  function seleccionar(metodo: MetodoPagoValor["metodoPago"]) {
    onChange(
      metodo === "mixto"
        ? { metodoPago: "mixto", montoEfectivo: totalFijo ?? 0, montoBanco: 0 }
        : { metodoPago: metodo },
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-3 gap-2">
        {METODOS.map((m) => {
          const activo = value.metodoPago === m.valor;
          return (
            <button
              key={m.valor}
              type="button"
              onClick={() => seleccionar(m.valor)}
              className={`flex flex-col items-center gap-1 rounded-lg border-2 px-2 py-3 text-xs font-medium transition-colors ${
                activo
                  ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:border-brand-green-500 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                  : "border-brand-vanilla-dark text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/20"
              }`}
            >
              <span className="text-2xl" aria-hidden>
                {m.icono}
              </span>
              {m.label}
            </button>
          );
        })}
      </div>

      {value.metodoPago === "mixto" && (
        // Mismos colores de estado que el campo de referencia: ámbar mientras
        // efectivo + banco no suman el total o alguno de los dos sigue en $0
        // (todavía no es un mixto de verdad), verde cuando ya está repartido.
        // Sin total conocido (totalFijo) no hay contra qué comparar: neutro.
        <div
          className={`flex flex-col gap-2 rounded-lg border-2 p-3 ${
            totalFijo === undefined
              ? "border-brand-vanilla-dark dark:border-brand-green-700"
              : repartoListo
                ? "border-brand-green-600 bg-brand-green-50 dark:border-brand-green-500 dark:bg-brand-green-700/20"
                : "border-amber-400 bg-amber-50 dark:border-amber-600 dark:bg-amber-950/20"
          }`}
        >
          <span className="text-sm font-semibold text-brand-ink dark:text-brand-vanilla">🔀 ¿Cuánto paga en cada método?</span>
          <div className="flex items-center gap-2">
            <span className="w-16 shrink-0 text-xs text-brand-ink/70 dark:text-brand-vanilla/70">Efectivo</span>
            <MoneyInput
              value={value.montoEfectivo}
              onChange={(monto) => onChange({ ...value, montoEfectivo: monto })}
              className={claseMonto}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="w-16 shrink-0 text-xs text-brand-ink/70 dark:text-brand-vanilla/70">Banco</span>
            <MoneyInput
              value={value.montoBanco}
              onChange={(monto) => onChange({ ...value, montoBanco: monto })}
              className={claseMonto}
            />
          </div>
          {totalFijo !== undefined && (
            <p
              className={`text-xs font-medium ${
                repartoListo ? "text-brand-green-700 dark:text-brand-vanilla" : "text-amber-700 dark:text-amber-400"
              }`}
            >
              {repartoListo
                ? `✓ Cuadra: ${formatMoney(value.montoEfectivo)} efectivo + ${formatMoney(value.montoBanco)} banco = ${formatMoney(totalFijo)}`
                : cuadra && value.montoBanco <= 0
                  ? `Escribe cuánto paga por banco y baja el efectivo en esa misma cantidad (total ${formatMoney(totalFijo)}).`
                  : cuadra
                    ? `Todo va por banco: si es así, elige "Banco" en vez de Mixto.`
                    : sumaMixta < totalFijo
                  ? `Faltan ${formatMoney(totalFijo - sumaMixta)} por repartir (llevas ${formatMoney(sumaMixta)} de ${formatMoney(totalFijo)}).`
                  : `Sobran ${formatMoney(sumaMixta - totalFijo)}: entre los dos deben sumar exacto ${formatMoney(totalFijo)}.`}
            </p>
          )}
        </div>
      )}

      {mostrarBanco && (
        // Mismo formato que la CalculadoraVuelta ("💵 Parte en efectivo · A
        // cobrar"). En mixto queda ámbar mientras banco siga en $0.
        <div
          className={`flex flex-col gap-2 rounded-lg border-2 p-3 ${
            mixtoSinBanco
              ? "border-amber-400 bg-amber-50 dark:border-amber-600 dark:bg-amber-950/20"
              : "border-brand-green-600 bg-brand-green-50 dark:border-brand-green-500 dark:bg-brand-green-700/20"
          }`}
        >
          <span className="flex items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-1 font-semibold uppercase tracking-wide text-brand-ink/70 dark:text-brand-vanilla/70">
              🏦 {esMixto ? "Parte por banco" : "Pago por banco"}
            </span>
            {montoPorBanco !== undefined && (
              <span className="text-brand-ink/60 dark:text-brand-vanilla/60">
                A cobrar{" "}
                <span className="font-semibold text-brand-ink dark:text-brand-vanilla">{formatMoney(montoPorBanco)}</span>
              </span>
            )}
          </span>
          {mixtoSinBanco && (
            <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
              Escribe arriba cuánto paga por banco.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
