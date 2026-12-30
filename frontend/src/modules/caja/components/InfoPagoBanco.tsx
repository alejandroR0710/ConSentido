import type { MovimientoCaja } from "../api";
import { formatoHora, formatoMonto } from "../verificacionBanco/formato";

/** Quién pagó por Bancolombia (pago vinculado por la verificación de transferencias). */
export function InfoPagoBanco({ m }: { m: MovimientoCaja }) {
  if (m.tipo !== "ingreso" || m.metodo_pago !== "banco") return null;
  if (m.banco_wompi != null) {
    return (
      <div className="mt-1 text-xs text-green-800 dark:text-green-300">
        💳 Pagado por Wompi{m.banco_wompi ? ` · transacción …${m.banco_wompi.slice(-6)}` : ""}
      </div>
    );
  }
  if (m.banco_pagador) {
    return (
      <div className="mt-1 text-xs text-green-800 dark:text-green-300">
        🏦 Pagó <strong>{m.banco_pagador}</strong>
        {m.banco_pago_monto != null && <> · {formatoMonto(Number(m.banco_pago_monto))}</>}
        {m.banco_fecha_pago && <> · {formatoHora(m.banco_fecha_pago)}</>}
        {m.banco_cuenta && <> · cuenta *{m.banco_cuenta}</>}
      </div>
    );
  }
  if (Number(m.banco_verificado_manual) === 1 || m.banco_verificado_manual === true) {
    return <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">✋ Verificado a mano (sin correo del banco)</div>;
  }
  return null;
}
