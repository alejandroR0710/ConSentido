import { useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { Modal } from "../../../shared/components/Modal";
import { useAuth } from "../../../shared/auth/useAuth";
import { desvincular, verificarManual } from "./api";
import { formatoMonto } from "./formato";
import type { CobroVista, EstadoCobro, EstadoVerificacion } from "./tipos";
import { VincularPagoModal } from "./VincularPagoModal";

const ICONOS: Record<EstadoCobro, { icono: string; titulo: string }> = {
  confirmado: { icono: "✅", titulo: "Pago confirmado en Bancolombia" },
  verificado_manual: { icono: "✋", titulo: "Verificado a mano" },
  esperando: { icono: "⏳", titulo: "Esperando el pago de Bancolombia" },
  ambiguo: { icono: "🔀", titulo: "Hay varios pagos posibles: elige cuál corresponde" },
  sin_pago: { icono: "⚠️", titulo: "No ha llegado el pago de Bancolombia" },
  sin_conexion: { icono: "📡", titulo: "Sin conexión con Gmail: no se puede verificar" },
};

const ROLES_ACCION = ["Root", "Super Root", "Cajero"];

interface Props {
  cobro: CobroVista;
  estado: EstadoVerificacion;
}

export function EstadoBancoIcono({ cobro, estado }: Props) {
  const { usuario } = useAuth();
  const puedeActuar = usuario?.roles.some((r) => ROLES_ACCION.includes(r)) ?? false;
  const [menu, setMenu] = useState(false);
  const [eligiendoPago, setEligiendoPago] = useState(false);
  const [pagoElegido, setPagoElegido] = useState<EstadoVerificacion["pagosSinVincular"][number] | null>(null);
  const [pidiendoMotivo, setPidiendoMotivo] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const { icono, titulo } = ICONOS[cobro.estado];
  const tienePago = cobro.estado === "confirmado" || cobro.estado === "verificado_manual" ? true : !!cobro.pago;

  function cerrarTodo() {
    setMenu(false);
    setEligiendoPago(false);
    setPidiendoMotivo(false);
    setMotivo("");
    setError(null);
  }

  async function ejecutar(fn: () => Promise<unknown>) {
    setOcupado(true);
    setError(null);
    try {
      await fn();
      window.dispatchEvent(new Event("verificacion-banco:revisar"));
      cerrarTodo();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo completar la acción");
    } finally {
      setOcupado(false);
    }
  }

  const clasesOpcion =
    "w-full rounded-md border border-brand-vanilla-dark px-3 py-2 text-left text-sm text-brand-ink hover:bg-brand-green-50 disabled:opacity-60 dark:border-brand-green-700 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40";

  return (
    <>
      <button
        type="button"
        title={titulo}
        aria-label={titulo}
        disabled={!puedeActuar}
        onClick={() => setMenu(true)}
        className="text-base leading-none disabled:cursor-default"
      >
        {icono}
      </button>

      {menu && !eligiendoPago && !pagoElegido && (
        <Modal titulo={`${icono} Transferencia de ${formatoMonto(cobro.monto)}`} onCerrar={cerrarTodo}>
          <p className="mb-3 text-sm text-brand-ink/70 dark:text-brand-vanilla/70">{titulo}</p>
          {cobro.pago && (
            <p className="mb-3 text-sm text-brand-ink dark:text-brand-vanilla">Pago vinculado: {cobro.pago.pagador}</p>
          )}
          {pidiendoMotivo ? (
            <div className="flex flex-col gap-2">
              <label className="text-xs font-medium">Motivo de la verificación a mano</label>
              <input
                autoFocus
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                className="rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-3 py-2 text-sm text-brand-ink outline-none dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
              />
              <button
                disabled={ocupado || motivo.trim().length === 0}
                onClick={() => void ejecutar(() => verificarManual(cobro.movimientoIds[0], motivo.trim()))}
                className="rounded-md bg-brand-green-600 px-4 py-2 font-semibold text-white hover:bg-brand-green-700 disabled:opacity-60"
              >
                {ocupado ? "Guardando..." : "Confirmar"}
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {!tienePago && (
                <button className={clasesOpcion} onClick={() => setEligiendoPago(true)}>
                  Vincular pago
                </button>
              )}
              {cobro.pago && cobro.estado !== "verificado_manual" && (
                <button
                  className={clasesOpcion}
                  disabled={ocupado}
                  onClick={() => void ejecutar(() => desvincular(cobro.movimientoIds[0]))}
                >
                  Desvincular
                </button>
              )}
              {cobro.estado !== "verificado_manual" && cobro.estado !== "confirmado" && (
                <button className={clasesOpcion} onClick={() => setPidiendoMotivo(true)}>
                  Verificar a mano
                </button>
              )}
              {cobro.estado === "verificado_manual" && (
                <button
                  className={clasesOpcion}
                  disabled={ocupado}
                  onClick={() => void ejecutar(() => desvincular(cobro.movimientoIds[0]))}
                >
                  Quitar verificación
                </button>
              )}
            </div>
          )}
          {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
        </Modal>
      )}

      {menu && eligiendoPago && !pagoElegido && (
        <Modal titulo="Elegir pago a vincular" onCerrar={cerrarTodo}>
          {estado.pagosSinVincular.length === 0 ? (
            <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">No hay pagos sin vincular.</p>
          ) : (
            <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto">
              {estado.pagosSinVincular.map((p) => (
                <li key={p.id}>
                  <button className={clasesOpcion} onClick={() => setPagoElegido(p)}>
                    {p.pagador} · {formatoMonto(p.monto)} (libre {formatoMonto(p.saldo)})
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Modal>
      )}

      {pagoElegido && (
        <VincularPagoModal
          pago={pagoElegido}
          cobros={estado.cobros}
          preseleccion={[cobro.clave]}
          onCerrar={() => {
            setPagoElegido(null);
            cerrarTodo();
          }}
          onVinculado={() => {
            setPagoElegido(null);
            cerrarTodo();
          }}
        />
      )}
    </>
  );
}
