import { useState } from "react";
import { Link } from "react-router-dom";
import { ApiError } from "../../../shared/api/client";
import { Modal } from "../../../shared/components/Modal";
import { AccionesPendienteModal } from "../verificacionBanco/AccionesPendienteModal";
import { descartarPago } from "../verificacionBanco/api";
import { useEstadoBanco } from "../verificacionBanco/EstadoBancoContext";
import { useAuth } from "../../../shared/auth/useAuth";
import { formatoFechaHora, formatoMonto, puedeVerificarBanco } from "../verificacionBanco/formato";
import type { EstadoVerificacion, PendienteVista } from "../verificacionBanco/tipos";
import { VincularPagoModal } from "../verificacionBanco/VincularPagoModal";

type Pago = EstadoVerificacion["pagosSinVincular"][number];
type Paso = "pagos" | "pendientes" | "ambiguos" | "sinPago" | "noReconocidos" | "vinculados";

// Más reciente primero; las fechas vienen en formato ordenable (ISO / AAAA-MM-DD HH:mm:ss).
const recientePrimero = (a: string, b: string) => b.localeCompare(a);

const BOTON =
  "rounded-md border border-brand-vanilla-dark px-2 py-1 text-xs text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40";

export function PagosSinVincularPage() {
  const { usuario } = useAuth();
  const puedeActuar = puedeVerificarBanco(usuario?.roles);
  const { estado } = useEstadoBanco();
  const [accionando, setAccionando] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vinculando, setVinculando] = useState<Pago | null>(null);
  const [descartando, setDescartando] = useState<Pago | null>(null);
  const [motivo, setMotivo] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [paso, setPaso] = useState<Paso>("pagos");

  async function descartar() {
    if (!descartando) return;
    setGuardando(true);
    try {
      await descartarPago(descartando.id, motivo.trim());
      window.dispatchEvent(new Event("verificacion-banco:revisar"));
      setDescartando(null);
      setMotivo("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo descartar el pago");
      setDescartando(null);
    } finally {
      setGuardando(false);
    }
  }

  // Los registrados con error (vincular/verificar a mano) siguen aquí hasta que su cobro tenga pago (o 3 días).
  const pendientes: PendienteVista[] = (estado?.pendientes ?? [])
    .filter((p) => p.estado !== "cancelado" && (p.estado !== "registrado" || p.sinVincular))
    .sort((a, b) => recientePrimero(a.creadoEn, b.creadoEn));
  const pendienteAccionado = pendientes.find((p) => p.id === accionando) ?? null;
  const ambiguos = (estado?.cobros.filter((c) => c.estado === "ambiguo") ?? []).sort((a, b) =>
    recientePrimero(a.createdAt, b.createdAt),
  );
  const sinPago = (estado?.cobros.filter((c) => c.estado === "sin_pago") ?? []).sort((a, b) =>
    recientePrimero(a.createdAt, b.createdAt),
  );
  const pagos = [...(estado?.pagosSinVincular ?? [])].sort(
    (a, b) => recientePrimero(a.fechaPago, b.fechaPago) || b.id - a.id,
  );
  const noReconocidos = [...(estado?.noReconocidos ?? [])].sort((a, b) => recientePrimero(a.recibidoEn, b.recibidoEn));

  // Historial: lo más reciente primero (por la hora del pago; los verificados a mano, por la del cobro).
  const vinculados = [...(estado?.vinculados ?? [])].sort((a, b) =>
    recientePrimero(a.pago?.fechaPago ?? a.createdAt, b.pago?.fechaPago ?? b.createdAt),
  );

  const pasos: { id: Paso; titulo: string; cantidad: number; alerta?: boolean }[] = [
    {
      id: "pagos",
      titulo: "Pagos recibidos sin cobro",
      cantidad: pagos.length,
    },
    {
      id: "pendientes",
      titulo: "Pendientes de verificación",
      cantidad: pendientes.length,
    },
    {
      id: "ambiguos",
      titulo: "Varios pagos posibles",
      cantidad: ambiguos.length,
    },
    { id: "sinPago", titulo: "Cobros sin pago", cantidad: sinPago.length },
    {
      id: "noReconocidos",
      titulo: "Correos no reconocidos",
      cantidad: noReconocidos.length,
    },
    { id: "vinculados", titulo: "Pagos vinculados", cantidad: vinculados.length, alerta: false },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold text-brand-green-700 dark:text-brand-vanilla">Pagos sin vincular</h1>
        <Link to="/caja" className={BOTON}>
          ← Caja
        </Link>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {estado && !estado.activa && (
        <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">La verificación de pagos está apagada.</p>
      )}

      {estado?.activa && (
        <>
          <nav className="flex flex-wrap gap-2 border-b border-brand-vanilla-dark pb-2 dark:border-brand-green-700">
            {pasos.map((t, i) => {
              const activo = t.id === paso;
              return (
                <button
                  key={t.id}
                  onClick={() => setPaso(t.id)}
                  className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-sm ${
                    activo
                      ? "bg-brand-green-700 text-white dark:bg-brand-vanilla dark:text-brand-green-900"
                      : "text-brand-ink/70 hover:bg-brand-green-50 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
                  }`}
                >
                  <span className="opacity-60">{i + 1}.</span>
                  {t.titulo}
                  <span
                    className={`rounded-full px-2 text-xs font-semibold ${
                      t.cantidad > 0 && t.alerta !== false
                        ? "bg-amber-500 text-white"
                        : activo
                          ? "bg-white/20"
                          : "bg-brand-vanilla-dark/60 dark:bg-brand-green-700"
                    }`}
                  >
                    {t.cantidad}
                  </span>
                </button>
              );
            })}
          </nav>

          {paso === "pagos" && (
            <section>
              {pagos.length === 0 ? (
                <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                  No hay pagos pendientes de vincular.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                      <tr>
                        <th className="p-2">Pagador</th>
                        <th className="p-2">Monto</th>
                        <th className="p-2">Saldo libre</th>
                        <th className="p-2">Cuenta</th>
                        <th className="p-2">Fecha</th>
                        <th className="p-2"></th>
                      </tr>
                    </thead>
                    <tbody className="text-brand-ink dark:text-brand-vanilla">
                      {pagos.map((p) => (
                        <tr key={p.id} className="border-t border-brand-vanilla-dark dark:border-brand-green-700">
                          <td className="p-2">{p.pagador}</td>
                          <td className="p-2">{formatoMonto(p.monto)}</td>
                          <td className="p-2">{formatoMonto(p.saldo)}</td>
                          <td className="p-2">{p.cuenta}</td>
                          <td className="p-2">{formatoFechaHora(p.fechaPago)}</td>
                          <td className="flex gap-2 p-2">
                            {puedeActuar && (
                              <>
                                <button className={BOTON} onClick={() => setVinculando(p)}>
                                  Vincular
                                </button>
                                <button className={BOTON} onClick={() => setDescartando(p)}>
                                  Descartar
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {paso === "pendientes" && (
            <section>
              {pendientes.length === 0 ? (
                <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Ninguno.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {pendientes.map((p) => (
                    <li
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-brand-vanilla-dark p-3 text-sm text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla"
                    >
                      <div>
                        <div className="font-medium">
                          {p.estado === "revisar" || p.estado === "registrado"
                            ? "⚠️"
                            : p.estado === "esperando" && p.opciones.length > 0
                              ? "🔀"
                              : "⏳"}{" "}
                          {formatoMonto(p.montoBanco)} · {p.etiqueta}
                        </div>
                        <div className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                          {p.usuarioNombre} · {formatoFechaHora(p.creadoEn)}
                          {p.error && ` · ${p.error}`}
                          {p.estado === "registrado" &&
                            " · vincúlalo desde Pagos recibidos sin cobro o Cobros sin pago"}
                        </div>
                      </div>
                      <button className={BOTON} onClick={() => setAccionando(p.id)}>
                        Acciones
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {paso === "ambiguos" && (
            <section>
              {ambiguos.length === 0 ? (
                <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Ninguno.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {ambiguos.map((c) => (
                    <li
                      key={c.clave}
                      className="rounded-lg border border-brand-vanilla-dark p-3 text-sm dark:border-brand-green-700"
                    >
                      <div className="font-medium text-brand-ink dark:text-brand-vanilla">
                        🔀 {formatoMonto(c.monto)} · {formatoFechaHora(c.createdAt)}
                      </div>
                      <ul className="mt-1 text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                        {c.opciones.map((o) => (
                          <li key={o.id}>
                            {o.pagador} · {formatoFechaHora(o.fechaPago)}
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {paso === "sinPago" && (
            <section>
              {sinPago.length === 0 ? (
                <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Ninguno.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {sinPago.map((c) => (
                    <li
                      key={c.clave}
                      className="rounded-lg border border-brand-vanilla-dark p-3 text-sm text-brand-ink dark:border-brand-green-700 dark:text-brand-vanilla"
                    >
                      ⚠️ {formatoMonto(c.monto)} · {formatoFechaHora(c.createdAt)}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {paso === "noReconocidos" && (
            <section>
              {noReconocidos.length === 0 ? (
                <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Ninguno.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {noReconocidos.map((n) => (
                    <li
                      key={n.gmailId}
                      className="rounded-lg border border-brand-vanilla-dark p-3 text-sm dark:border-brand-green-700"
                    >
                      <div className="font-medium text-brand-ink dark:text-brand-vanilla">{n.asunto}</div>
                      <div className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                        {formatoFechaHora(n.recibidoEn)} · {n.motivo}
                      </div>
                      <div className="mt-1 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">{n.extracto}</div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {paso === "vinculados" && (
            <section>
              <p className="mb-2 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                Transferencias que ya quedaron vinculadas a su cobro (últimas 24 horas).
              </p>
              {vinculados.length === 0 ? (
                <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Ninguno.</p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                      <tr>
                        <th className="p-2">Pagador</th>
                        <th className="p-2">Pagó</th>
                        <th className="p-2">Hora del pago</th>
                        <th className="p-2">Cobro</th>
                        <th className="p-2">De qué</th>
                        <th className="p-2">Registró</th>
                      </tr>
                    </thead>
                    <tbody className="text-brand-ink dark:text-brand-vanilla">
                      {vinculados.map((c) => (
                        <tr key={c.clave} className="border-t border-brand-vanilla-dark dark:border-brand-green-700">
                          <td className="p-2">
                            {c.pago?.pagador ??
                              (c.estado === "wompi" ? (
                                <span className="italic opacity-60">💳 Wompi (e-commerce)</span>
                              ) : (
                                <span className="italic opacity-60">Verificado a mano</span>
                              ))}
                          </td>
                          <td className="p-2">{c.pago ? formatoMonto(c.pago.monto) : "—"}</td>
                          <td className="p-2">{c.pago ? formatoFechaHora(c.pago.fechaPago) : "—"}</td>
                          <td className="p-2">
                            {formatoMonto(c.monto)}
                            <div className="text-xs opacity-60">{formatoFechaHora(c.createdAt)}</div>
                          </td>
                          <td className="p-2">
                            {[c.detalle?.mesa, ...(c.detalle?.areas ?? [])].filter(Boolean).join(" · ") || "—"}
                            {c.detalle?.motivo && <div className="text-xs italic opacity-60">“{c.detalle.motivo}”</div>}
                          </td>
                          <td className="p-2">{c.detalle?.usuario ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {pendienteAccionado && (
        <AccionesPendienteModal pendiente={pendienteAccionado} onCerrar={() => setAccionando(null)} />
      )}

      {vinculando && estado && (
        <VincularPagoModal
          pago={vinculando}
          cobros={estado.cobros}
          onCerrar={() => setVinculando(null)}
          onVinculado={() => setVinculando(null)}
        />
      )}

      {descartando && (
        <Modal titulo="Descartar pago" onCerrar={() => setDescartando(null)}>
          <p className="mb-3 text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
            {descartando.pagador} · {formatoMonto(descartando.monto)}
          </p>
          <label className="mb-1 block text-xs font-medium">Motivo</label>
          <input
            autoFocus
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            className="mb-3 w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-3 py-2 text-sm text-brand-ink outline-none dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />
          <button
            onClick={descartar}
            disabled={guardando || motivo.trim().length === 0}
            className="w-full rounded-md bg-red-600 px-4 py-3 font-semibold text-white hover:bg-red-700 disabled:opacity-60"
          >
            {guardando ? "Descartando..." : "Descartar"}
          </button>
        </Modal>
      )}
    </div>
  );
}
