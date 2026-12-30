import { useEffect, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { Modal } from "../../../shared/components/Modal";
import { useAuth } from "../../../shared/auth/useAuth";
import { desvincular, verificarManual } from "./api";
import { formatoHora, formatoMonto, puedeVerificarBanco } from "./formato";
import { cambiarPagoDeCobro, pagosMismoMonto } from "./pendientes";
import type { CobroVista, EstadoCobro, EstadoVerificacion, PagoMismoMonto } from "./tipos";
import { VincularPagoModal } from "./VincularPagoModal";

const ICONOS: Record<EstadoCobro, { icono: string; titulo: string }> = {
  confirmado: { icono: "✅", titulo: "Pago confirmado en Bancolombia" },
  verificado_manual: { icono: "✋", titulo: "Verificado a mano" },
  wompi: { icono: "💳", titulo: "Pagado por Wompi (el dinero queda en Wompi, no llega a Bancolombia)" },
  esperando: { icono: "⏳", titulo: "Esperando el pago de Bancolombia" },
  ambiguo: { icono: "🔀", titulo: "Hay varios pagos posibles: elige cuál corresponde" },
  sin_pago: { icono: "⚠️", titulo: "No ha llegado el pago de Bancolombia" },
  sin_conexion: { icono: "📡", titulo: "Sin conexión con Gmail: no se puede verificar" },
};

interface Props {
  cobro: CobroVista;
  estado: EstadoVerificacion;
}

export function EstadoBancoIcono({ cobro, estado }: Props) {
  const { usuario } = useAuth();
  const puedeActuar = puedeVerificarBanco(usuario?.roles);
  const [menu, setMenu] = useState(false);
  const [eligiendoPago, setEligiendoPago] = useState(false);
  const [pagoElegido, setPagoElegido] = useState<EstadoVerificacion["pagosSinVincular"][number] | null>(null);
  const [pidiendoMotivo, setPidiendoMotivo] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [cambiando, setCambiando] = useState(false);
  const [alternativas, setAlternativas] = useState<PagoMismoMonto[] | null>(null);
  const [aCambiar, setACambiar] = useState<PagoMismoMonto | null>(null);

  const movimientoId = cobro.movimientoIds[0];
  const { icono, titulo } = ICONOS[cobro.estado];
  // Si el cobro es ambiguo, sus pagos posibles van primero en la lista.
  const idsOpciones = new Set(cobro.opciones.map((o) => o.id));
  const pagosOrdenados = [...estado.pagosSinVincular].sort(
    (a, b) => Number(idsOpciones.has(b.id)) - Number(idsOpciones.has(a.id)),
  );
  const tienePago =
    cobro.estado === "confirmado" || cobro.estado === "verificado_manual" || cobro.estado === "wompi" ? true : !!cobro.pago;

  function cerrarTodo() {
    setMenu(false);
    setEligiendoPago(false);
    setPidiendoMotivo(false);
    setCambiando(false);
    setAlternativas(null);
    setACambiar(null);
    setMotivo("");
    setError(null);
  }

  // Al entrar a "Cambiar pago" se cargan los pagos del mismo monto.
  useEffect(() => {
    if (!cambiando) return;
    let activo = true;
    setAlternativas(null);
    pagosMismoMonto(movimientoId)
      .then((r) => activo && setAlternativas(r))
      .catch((err) => activo && setError(err instanceof ApiError ? err.message : "No se pudieron cargar los pagos"));
    return () => {
      activo = false;
    };
  }, [cambiando, movimientoId]);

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

      {menu && !eligiendoPago && !pagoElegido && !cambiando && (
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
              {cobro.estado === "confirmado" && cobro.pago && (
                <button className={clasesOpcion} onClick={() => setCambiando(true)}>
                  Cambiar pago
                </button>
              )}
              {cobro.estado !== "verificado_manual" && cobro.estado !== "confirmado" && cobro.estado !== "wompi" && (
                <button className={clasesOpcion} onClick={() => setPidiendoMotivo(true)}>
                  Verificar a mano
                </button>
              )}
            </div>
          )}
          {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
        </Modal>
      )}

      {menu && cambiando && (
        <Modal titulo={`Cambiar pago · ${formatoMonto(cobro.monto)}`} onCerrar={cerrarTodo}>
          {aCambiar ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-brand-ink dark:text-brand-vanilla">
                {aCambiar.cobroVinculado
                  ? `Se intercambiarán los pagos: este cobro pasa a ${aCambiar.pagador} (${formatoHora(aCambiar.fechaPago)}) y "${aCambiar.cobroVinculado.etiqueta}" pasa a ${cobro.pago?.pagador ?? "este pago"}.`
                  : `Este cobro pasará a ${aCambiar.pagador} (${formatoHora(aCambiar.fechaPago)}) y el pago actual quedará libre.`}
              </p>
              <button
                disabled={ocupado}
                onClick={() => void ejecutar(() => cambiarPagoDeCobro(cobro.movimientoIds[0], aCambiar.id))}
                className="rounded-md bg-brand-green-600 px-4 py-2 font-semibold text-white hover:bg-brand-green-700 disabled:opacity-60"
              >
                {ocupado ? "Guardando..." : "Confirmar cambio"}
              </button>
              <button className="text-xs underline" onClick={() => setACambiar(null)}>
                ← Volver
              </button>
            </div>
          ) : alternativas === null ? (
            <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">{error ?? "Cargando..."}</p>
          ) : alternativas.length === 0 ? (
            <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">No hay otros pagos del mismo valor.</p>
          ) : (
            <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto">
              {alternativas.map((a) => (
                <li key={a.id}>
                  <button className={clasesOpcion} onClick={() => setACambiar(a)}>
                    {a.pagador} · {formatoHora(a.fechaPago)}
                    {a.cobroVinculado && ` · intercambiar con ${a.cobroVinculado.etiqueta}`}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && alternativas !== null && <p className="mt-3 text-sm text-red-600">{error}</p>}
        </Modal>
      )}

      {menu && eligiendoPago && !pagoElegido && (
        <Modal titulo="Elegir pago a vincular" onCerrar={cerrarTodo}>
          {estado.pagosSinVincular.length === 0 ? (
            <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">No hay pagos sin vincular.</p>
          ) : (
            <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto">
              {pagosOrdenados.map((p) => (
                <li key={p.id}>
                  <button className={clasesOpcion} onClick={() => setPagoElegido(p)}>
                    {p.pagador} · {formatoMonto(p.monto)} (libre {formatoMonto(p.saldo)})
                    {idsOpciones.has(p.id) && " · posible"}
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
