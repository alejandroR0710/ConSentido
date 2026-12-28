import { useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { Modal } from "../../../shared/components/Modal";
import { vincular } from "./api";
import { formatoFechaHora, formatoMonto } from "./formato";
import type { CobroVista, EstadoVerificacion } from "./tipos";

type PagoLibre = EstadoVerificacion["pagosSinVincular"][number];

const VENTANA_24H_MS = 24 * 60 * 60_000;
const RECIENTE_MS = 30 * 60_000;
const SIN_PAGO_ESTADOS = ["sin_pago", "esperando", "ambiguo", "sin_conexion"];

interface Props {
  pago: PagoLibre;
  cobros: CobroVista[];
  /** Cobros que ya vienen marcados (ej. al vincular desde el ícono de un movimiento). */
  preseleccion?: string[];
  onCerrar: () => void;
  onVinculado: () => void;
}

export function VincularPagoModal({ pago, cobros, preseleccion = [], onCerrar, onVinculado }: Props) {
  const [elegidos, setElegidos] = useState<string[]>(preseleccion);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ahora = Date.now();
  const candidatos = cobros
    .filter(
      (c) =>
        SIN_PAGO_ESTADOS.includes(c.estado) &&
        !c.pago &&
        ahora - new Date(c.createdAt).getTime() <= VENTANA_24H_MS,
    )
    .sort((a, b) => {
      const ra = ahora - new Date(a.createdAt).getTime() <= RECIENTE_MS ? 0 : 1;
      const rb = ahora - new Date(b.createdAt).getTime() <= RECIENTE_MS ? 0 : 1;
      return ra - rb || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

  const suma = candidatos.filter((c) => elegidos.includes(c.clave)).reduce((s, c) => s + c.monto, 0);
  const excede = Math.round(suma * 100) > Math.round(pago.saldo * 100);
  const puedeConfirmar = elegidos.length > 0 && !excede && !guardando;

  function alternar(clave: string) {
    setElegidos((prev) => (prev.includes(clave) ? prev.filter((x) => x !== clave) : [...prev, clave]));
  }

  async function confirmar() {
    setGuardando(true);
    setError(null);
    try {
      const ids = candidatos.filter((c) => elegidos.includes(c.clave)).flatMap((c) => c.movimientoIds);
      await vincular(pago.id, ids);
      window.dispatchEvent(new Event("verificacion-banco:revisar"));
      onVinculado();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo vincular el pago");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Modal titulo="Vincular pago" onCerrar={onCerrar}>
      <p className="mb-3 text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
        {pago.pagador} · {formatoFechaHora(pago.fechaPago)} · monto {formatoMonto(pago.monto)} · saldo libre{" "}
        <strong>{formatoMonto(pago.saldo)}</strong>
      </p>

      {candidatos.length === 0 ? (
        <p className="mb-3 text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
          No hay cobros por banco sin pago en las últimas 24 horas.
        </p>
      ) : (
        <ul className="mb-3 flex max-h-72 flex-col gap-2 overflow-y-auto">
          {candidatos.map((c) => (
            <li key={c.clave}>
              <label className="flex cursor-pointer items-center gap-2 rounded-md border border-brand-vanilla-dark p-2 text-sm dark:border-brand-green-700">
                <input type="checkbox" checked={elegidos.includes(c.clave)} onChange={() => alternar(c.clave)} />
                <span className="flex-1 text-brand-ink dark:text-brand-vanilla">
                  {formatoMonto(c.monto)} · {formatoFechaHora(c.createdAt)}
                  {ahora - new Date(c.createdAt).getTime() <= RECIENTE_MS && (
                    <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] text-amber-900">reciente</span>
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <div className={`mb-3 text-sm ${excede ? "text-red-600" : "text-brand-ink dark:text-brand-vanilla"}`}>
        Elegido {formatoMonto(suma)} de {formatoMonto(pago.saldo)}
        {excede && " — supera el saldo del pago"}
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      <button
        onClick={confirmar}
        disabled={!puedeConfirmar}
        className="w-full rounded-md bg-brand-green-600 px-4 py-3 font-semibold text-white hover:bg-brand-green-700 disabled:opacity-60"
      >
        {guardando ? "Vinculando..." : "Confirmar vínculo"}
      </button>
    </Modal>
  );
}
