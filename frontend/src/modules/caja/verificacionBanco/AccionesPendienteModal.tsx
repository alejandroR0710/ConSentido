import { useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { useAuth } from "../../../shared/auth/useAuth";
import { Modal } from "../../../shared/components/Modal";
import { formatoFechaHora, formatoHora, formatoMonto, puedeVerificarBanco } from "./formato";
import { aprobarPendiente, cancelarPendiente, elegirPagoPendiente, pagosDelPendiente, reintentarPendiente } from "./pendientes";
import type { EstadoPendiente, PendienteVista } from "./tipos";

const ESTADOS: Record<EstadoPendiente, string> = {
  esperando: "⏳ Esperando la transferencia",
  registrando: "⏳ Registrando…",
  registrado: "✅ Registrado",
  revisar: "⚠️ Hay que revisarlo",
  cancelado: "Cancelado",
};

const CLASES_BOTON =
  "w-full rounded-md border border-brand-vanilla-dark px-3 py-2 text-left text-sm text-brand-ink hover:bg-brand-green-50 disabled:opacity-60 dark:border-brand-green-700 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40";
const CLASES_INPUT =
  "rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-3 py-2 text-sm text-brand-ink outline-none dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla";

interface Props {
  pendiente: PendienteVista;
  onCerrar: () => void;
}

/**
 * Acciones sobre un cobro pendiente de verificación. "Editar" (solo en `revisar`) dispara el evento
 * `cobro-pendiente:editar` con la PendienteVista en `detail`; los formularios lo escuchan para
 * cancelar y volver a crear el cobro con los datos llenos.
 */
export function AccionesPendienteModal({ pendiente: p, onCerrar }: Props) {
  const { usuario } = useAuth();
  const esVerificador = puedeVerificarBanco(usuario?.roles);
  const esCreador = usuario?.id === p.usuarioId;
  const [modo, setModo] = useState<"menu" | "aprobar" | "cancelar">("menu");
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [otrosPagos, setOtrosPagos] = useState<{ id: number; pagador: string; fechaPago: string }[] | null>(null);

  const abierto = p.estado === "esperando" || p.estado === "revisar";
  const puedeElegir = p.estado === "esperando" && p.opciones.length > 0 && (esVerificador || esCreador);
  // Otros pagos del mismo valor (24 h): esperando, o en revisión sin pago apartado (el backend acepta ambos).
  const puedeVerOtros =
    (p.estado === "esperando" || (p.estado === "revisar" && p.pago == null)) && (esVerificador || esCreador);
  const motivoValido = motivo.trim().length >= 3;
  const puedeAprobar = abierto && esVerificador;
  const puedeReintentar = p.estado === "revisar" && (esVerificador || esCreador);
  const puedeEditar = p.estado === "revisar" && (esVerificador || esCreador);
  const puedeCancelar = abierto && (esVerificador || esCreador);

  async function ejecutar(fn: () => Promise<unknown>, cerrar = true) {
    setOcupado(true);
    setError(null);
    try {
      await fn();
      if (cerrar) onCerrar();
    } catch (err) {
      // Los mensajes del servidor (409 y otros) se muestran tal cual.
      setError(err instanceof ApiError ? err.message : "No se pudo completar la acción");
    } finally {
      setOcupado(false);
    }
  }

  async function verOtrosPagos() {
    setOcupado(true);
    setError(null);
    try {
      const enOpciones = new Set(p.opciones.map((o) => o.id));
      setOtrosPagos((await pagosDelPendiente(p.id)).filter((o) => !enOpciones.has(o.id)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudieron cargar los pagos");
    } finally {
      setOcupado(false);
    }
  }

  function editar() {
    window.dispatchEvent(new CustomEvent<PendienteVista>("cobro-pendiente:editar", { detail: p }));
    onCerrar();
  }

  return (
    <Modal titulo={`${p.etiqueta} · ${formatoMonto(p.montoBanco)}`} onCerrar={onCerrar}>
      <p className="text-sm font-medium text-brand-ink dark:text-brand-vanilla">{ESTADOS[p.estado]}</p>
      <p className="mb-3 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
        {p.usuarioNombre} · {formatoHora(p.creadoEn)}
        {p.pago && ` · Pago: ${p.pago.pagador} · ${formatoHora(p.pago.fechaPago)}`}
      </p>
      {p.error && <p className="mb-3 text-sm text-red-600">{p.error}</p>}

      {modo === "menu" && (
        <div className="flex flex-col gap-2">
          {puedeElegir && (
            <div className="flex flex-col gap-2">
              <p className="text-xs font-medium">Elige el pago que corresponde</p>
              {p.opciones.map((o) => (
                <button
                  key={o.id}
                  className={CLASES_BOTON}
                  disabled={ocupado}
                  onClick={() => void ejecutar(() => elegirPagoPendiente(p.id, o.id))}
                >
                  {o.pagador} · {formatoHora(o.fechaPago)}
                </button>
              ))}
            </div>
          )}
          {puedeVerOtros && otrosPagos == null && (
            <button className={CLASES_BOTON} disabled={ocupado} onClick={() => void verOtrosPagos()}>
              Ver otros pagos del mismo valor (24 h)
            </button>
          )}
          {puedeVerOtros && otrosPagos != null && (
            <div className="flex flex-col gap-2">
              <p className="text-xs font-medium">Otros pagos del mismo valor (24 h)</p>
              {otrosPagos.length === 0 && (
                <p className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">No hay otros pagos libres de este valor.</p>
              )}
              {otrosPagos.map((o) => (
                <button
                  key={o.id}
                  className={CLASES_BOTON}
                  disabled={ocupado}
                  onClick={() => void ejecutar(() => elegirPagoPendiente(p.id, o.id))}
                >
                  {o.pagador} · {formatoFechaHora(o.fechaPago)}
                </button>
              ))}
            </div>
          )}
          {puedeReintentar && (
            <button className={CLASES_BOTON} disabled={ocupado} onClick={() => void ejecutar(() => reintentarPendiente(p.id))}>
              Reintentar
            </button>
          )}
          {puedeEditar && (
            <button className={CLASES_BOTON} disabled={ocupado} onClick={editar}>
              Editar
            </button>
          )}
          {puedeAprobar && (
            <button className={CLASES_BOTON} disabled={ocupado} onClick={() => setModo("aprobar")}>
              Aprobar a mano
            </button>
          )}
          {puedeCancelar && (
            <button className={CLASES_BOTON} disabled={ocupado} onClick={() => setModo("cancelar")}>
              Cancelar el cobro
            </button>
          )}
        </div>
      )}

      {modo === "aprobar" && (
        <div className="flex flex-col gap-2">
          <label className="text-xs font-medium">Motivo de la aprobación a mano (mínimo 3 letras)</label>
          <input autoFocus value={motivo} onChange={(e) => setMotivo(e.target.value)} className={CLASES_INPUT} />
          <button
            disabled={ocupado || !motivoValido}
            onClick={() => void ejecutar(() => aprobarPendiente(p.id, motivo.trim()))}
            className="rounded-md bg-brand-green-600 px-4 py-2 font-semibold text-white hover:bg-brand-green-700 disabled:opacity-60"
          >
            {ocupado ? "Registrando..." : "Aprobar y registrar"}
          </button>
        </div>
      )}

      {modo === "cancelar" && (
        <div className="flex flex-col gap-2">
          <label className="text-xs font-medium">Motivo (opcional)</label>
          <input autoFocus value={motivo} onChange={(e) => setMotivo(e.target.value)} className={CLASES_INPUT} />
          <button
            disabled={ocupado}
            onClick={() => void ejecutar(() => cancelarPendiente(p.id, motivo.trim() || undefined))}
            className="rounded-md bg-red-600 px-4 py-2 font-semibold text-white hover:bg-red-700 disabled:opacity-60"
          >
            {ocupado ? "Cancelando..." : "Cancelar el cobro"}
          </button>
        </div>
      )}

      {modo !== "menu" && (
        <button className="mt-2 text-xs text-brand-ink/60 underline dark:text-brand-vanilla/60" onClick={() => setModo("menu")}>
          ← Volver
        </button>
      )}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </Modal>
  );
}
