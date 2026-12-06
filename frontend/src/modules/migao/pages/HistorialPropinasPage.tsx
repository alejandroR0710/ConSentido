import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { ApiError } from "../../../shared/api/client";
import { tieneAccesoTotal } from "../../../shared/auth/roles";
import { BotonVolver } from "../../../shared/components/BotonVolver";
import { Modal } from "../../../shared/components/Modal";
import { ModalImprimir } from "../../../shared/components/ModalImprimir";
import { useAuth } from "../../../shared/auth/useAuth";
import { formatMoney } from "../../../shared/format/money";
import { useRegistrarRefresco } from "../../../shared/refresh/RefrescoContext";
import { migaoApi, type EntregaPropina, type PropinaEntrada } from "../api";
import { labelArea } from "../areas";
import { BotonFactura } from "../components/BotonFactura";
import { RepartirPropinasModal } from "../components/RepartirPropinasModal";
import { entregaMixtaAReciboProps, entregaPropinaAReciboProps } from "../factura";

const POLL_MS = 15000;

function formatearFechaHora(fechaIso: string) {
  return new Date(fechaIso).toLocaleString("es", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Fecha calendario en hora Colombia de un timestamp ISO, en formato
 *  'YYYY-MM-DD' — mismo criterio usado en Historial Migao, para agrupar por día. */
function fechaBogota(fechaIso: string) {
  return new Date(fechaIso).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}

const DIAS_SEMANA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];

/** `fecha` ya es 'YYYY-MM-DD' — se arma con el constructor de 3 argumentos
 *  para que quede en hora LOCAL del navegador sin correrse un día. */
function formatearFechaLarga(fecha: string) {
  const [anio, mes, dia] = fecha.split("-").map(Number);
  const d = new Date(anio, mes - 1, dia);
  return `${DIAS_SEMANA[d.getDay()]} ${dia} de ${MESES[mes - 1]}`;
}

interface GrupoDiaPropinas {
  fecha: string;
  entradas: PropinaEntrada[];
}

/** El historial ya viene ordenado por fecha DESC, así que agrupar es un solo
 *  recorrido: cuando cambia el día (hora Colombia) se abre un grupo nuevo. */
function agruparPorDia(historial: PropinaEntrada[]): GrupoDiaPropinas[] {
  const grupos: GrupoDiaPropinas[] = [];
  for (const p of historial) {
    const fecha = fechaBogota(p.created_at);
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.fecha === fecha) {
      ultimo.entradas.push(p);
    } else {
      grupos.push({ fecha, entradas: [p] });
    }
  }
  return grupos;
}

/** El backend no tiene un metodo_pago 'mixto' real: una entrega "mixta" se
 *  descompone en 2 filas puras (una efectivo, una banco) al guardar, ver
 *  RepartirPropinasModal::confirmar — reutiliza la misma infraestructura de
 *  siempre en vez de agregar un valor nuevo a la base. Acá se reconstruyen
 *  para mostrarlas como una sola fila "Mixto" en la tabla, buscando su pareja
 *  por persona/motivo/fecha/quién la registró/liquidación, a menos de 5s de
 *  diferencia (mismo request de reparto, ver flatMap en confirmar()). */
function combinarEntregasMixtas(entregas: EntregaPropina[]): EntregaPropina[][] {
  const usadas = new Set<string>();
  const grupos: EntregaPropina[][] = [];
  for (const e of entregas) {
    if (usadas.has(e.id)) continue;
    const pareja = entregas.find(
      (otra) =>
        otra.id !== e.id &&
        !usadas.has(otra.id) &&
        otra.metodo_pago !== e.metodo_pago &&
        otra.nombre_persona === e.nombre_persona &&
        otra.motivo === e.motivo &&
        otra.fecha_entrega === e.fecha_entrega &&
        otra.usuario_nombre === e.usuario_nombre &&
        otra.liquidacion_id === e.liquidacion_id &&
        Math.abs(new Date(otra.created_at).getTime() - new Date(e.created_at).getTime()) < 5000,
    );
    usadas.add(e.id);
    if (pareja) {
      usadas.add(pareja.id);
      grupos.push([e, pareja]);
    } else {
      grupos.push([e]);
    }
  }
  return grupos;
}

interface GrupoDiaEntregas {
  fecha: string;
  filas: EntregaPropina[][];
}

/** Mismo criterio que agruparPorDia, pero por `fecha_entrega` (ya viene como
 *  'YYYY-MM-DD', no como timestamp) — el historial de entregas ya llega
 *  ordenado por esa fecha DESC desde el backend, y combinarEntregasMixtas
 *  conserva ese orden relativo. */
function agruparEntregasPorDia(filas: EntregaPropina[][]): GrupoDiaEntregas[] {
  const grupos: GrupoDiaEntregas[] = [];
  for (const fila of filas) {
    const fecha = fila[0].fecha_entrega;
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.fecha === fecha) {
      ultimo.filas.push(fila);
    } else {
      grupos.push({ fecha, filas: [fila] });
    }
  }
  return grupos;
}

/** Propinas: dinero del mesero/personal, nunca cuenta para Caja General —
 *  vive en su propio historial con su propia sumatoria. El "pendiente por
 *  repartir" se calcula en vivo filtrando las que no tienen `liquidada_en`
 *  (nunca se guarda un contador aparte, ver migao.repository.ts::listPropinas).
 *  Exclusivo de Root/Super Root. */
export function HistorialPropinasPage() {
  const { usuario } = useAuth();
  const puedeVer = tieneAccesoTotal(usuario?.roles);

  const [historial, setHistorial] = useState<PropinaEntrada[]>([]);
  const [entregasPropinas, setEntregasPropinas] = useState<EntregaPropina[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [repartiendo, setRepartiendo] = useState(false);
  const [modalEntregasAbierto, setModalEntregasAbierto] = useState(false);
  const [reciboEntrega, setReciboEntrega] = useState<ReturnType<typeof entregaPropinaAReciboProps> | null>(null);

  // No pone loading=true en cada llamada: el sondeo de fondo actualiza los
  // datos sin ocultar la pantalla — solo se ve "Cargando..." la primera vez.
  async function cargar() {
    try {
      const [propinas, entregas] = await Promise.all([migaoApi.listarPropinas(), migaoApi.listarEntregasPropinas()]);
      setHistorial(propinas);
      setEntregasPropinas(entregas);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cargar el historial de propinas");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    cargar();
    const intervalo = setInterval(cargar, POLL_MS);
    return () => clearInterval(intervalo);
  }, []);

  useRegistrarRefresco(cargar);

  if (!puedeVer) {
    return <Navigate to="/migao" replace />;
  }

  const totalHistorico = historial.reduce((acc, p) => acc + Number(p.monto), 0);
  const pendientes = historial.filter((p) => !p.liquidada_en);
  const pendienteEfectivo = pendientes
    .filter((p) => p.metodo_pago === "efectivo")
    .reduce((acc, p) => acc + Number(p.monto), 0);
  const pendienteBanco = pendientes
    .filter((p) => p.metodo_pago === "banco")
    .reduce((acc, p) => acc + Number(p.monto), 0);
  const pendienteTotal = pendienteEfectivo + pendienteBanco;
  const grupos = agruparPorDia(historial);
  const gruposEntregas = agruparEntregasPorDia(combinarEntregasMixtas(entregasPropinas));

  return (
    <div className="flex flex-col gap-6">
      <div>
        <BotonVolver to="/migao" />
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold text-brand-green-700 dark:text-brand-vanilla">Historial de Propinas</h1>
          <button
            onClick={() => setModalEntregasAbierto(true)}
            className="rounded-md border border-brand-vanilla-dark px-2 py-1 text-xs font-medium text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
          >
            📋 Historial de entregas por persona
          </button>
        </div>
        <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
          Propinas registradas al cobrar — dinero del mesero/personal, no cuenta para el cuadre de Caja General.
        </p>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="rounded-lg border-2 border-brand-green-600 bg-brand-green-50 px-4 py-3 dark:border-brand-green-500 dark:bg-brand-green-700/20">
        <div className="text-xs uppercase tracking-wide text-brand-green-700 dark:text-brand-vanilla">
          Pendiente por repartir
        </div>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-6">
          <div className="flex flex-col gap-1 sm:flex-row sm:gap-6">
            <span className="text-sm text-brand-ink dark:text-brand-vanilla">
              Efectivo <span className="font-bold">{formatMoney(pendienteEfectivo)}</span>
            </span>
            <span className="text-sm text-brand-ink dark:text-brand-vanilla">
              Banco <span className="font-bold">{formatMoney(pendienteBanco)}</span>
            </span>
            <span className="text-sm text-brand-green-700 dark:text-brand-vanilla">
              Total disponible <span className="text-base font-bold">{formatMoney(pendienteTotal)}</span>
            </span>
          </div>
          <button
            onClick={() => setRepartiendo(true)}
            disabled={pendienteEfectivo <= 0 && pendienteBanco <= 0}
            className="rounded-md bg-brand-green-700 px-3 py-1 text-xs font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-40"
          >
            Repartir
          </button>
        </div>
        <div className="mt-2 text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
          Total histórico (todo el tiempo): {formatMoney(totalHistorico)}
        </div>
      </div>

      <div>
        <h2 className="mb-2 text-base font-semibold text-brand-green-700 dark:text-brand-vanilla">
          Propinas por cuenta
        </h2>
        <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla">
              <tr>
                <th className="px-3 py-2">Mesa</th>
                <th className="px-3 py-2">Mesero</th>
                <th className="px-3 py-2">Factura</th>
                <th className="px-3 py-2">Método</th>
                <th className="px-3 py-2">%</th>
                <th className="px-3 py-2">Estado</th>
                <th className="px-3 py-2">Fecha y hora</th>
                <th className="px-3 py-2">Monto</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-3 py-4 text-center text-brand-ink/60">
                    Cargando...
                  </td>
                </tr>
              ) : historial.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-3 py-4 text-center text-brand-ink/60">
                    Todavía no hay propinas registradas.
                  </td>
                </tr>
              ) : (
                grupos.flatMap((grupo) => {
                  const totalDelDia = grupo.entradas.reduce((acc, p) => acc + Number(p.monto), 0);
                  const efectivoDelDia = grupo.entradas
                    .filter((p) => p.metodo_pago === "efectivo")
                    .reduce((acc, p) => acc + Number(p.monto), 0);
                  const bancoDelDia = grupo.entradas
                    .filter((p) => p.metodo_pago === "banco")
                    .reduce((acc, p) => acc + Number(p.monto), 0);
                  const filaEncabezado = (
                    <tr
                      key={`dia-${grupo.fecha}`}
                      className="border-t-2 border-brand-green-600 bg-brand-green-50 dark:border-brand-green-500 dark:bg-brand-green-900/20"
                    >
                      <td colSpan={8} className="px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                          <span className="font-semibold capitalize text-brand-green-700 dark:text-brand-vanilla">
                            {formatearFechaLarga(grupo.fecha)}
                          </span>
                          <span className="flex flex-wrap gap-x-4 text-xs font-semibold text-brand-green-700 dark:text-brand-vanilla">
                            <span>Efectivo {formatMoney(efectivoDelDia)}</span>
                            <span>Banco {formatMoney(bancoDelDia)}</span>
                            <span>Total {formatMoney(totalDelDia)}</span>
                          </span>
                        </div>
                      </td>
                    </tr>
                  );

                  const filasDelDia = grupo.entradas.map((p) => (
                    <tr key={p.id} className="border-t border-brand-vanilla-dark dark:border-brand-green-700">
                      <td className="px-3 py-2">
                        {p.mesa_numero ?? "—"}
                        {p.mesa_piso && (
                          <span className="text-brand-ink/60 dark:text-brand-vanilla/60"> ({labelArea(p.mesa_piso)})</span>
                        )}
                      </td>
                      <td className="px-3 py-2">{p.mesero_nombre ?? "—"}</td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                            {p.numero_factura ?? "—"}
                          </span>
                          {p.venta_id && (
                            <BotonFactura
                              origen={{ tipo: "venta", id: p.venta_id }}
                              className="rounded border border-brand-vanilla-dark px-1.5 py-0.5 text-[11px] text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
                            />
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 capitalize">{p.metodo_pago}</td>
                      <td className="px-3 py-2">{p.porcentaje ? `${p.porcentaje}%` : "Personalizado"}</td>
                      <td className="px-3 py-2">
                        {p.liquidada_en ? (
                          <span className="rounded-full bg-brand-green-100 px-2 py-0.5 text-xs font-medium text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla">
                            Repartida {formatearFechaHora(p.liquidada_en)}
                          </span>
                        ) : (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-950/30 dark:text-amber-400">
                            Pendiente
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">{formatearFechaHora(p.created_at)}</td>
                      <td className="px-3 py-2 font-semibold">{formatMoney(p.monto)}</td>
                    </tr>
                  ));

                  return [filaEncabezado, ...filasDelDia];
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {modalEntregasAbierto && (
        <Modal
          titulo="Historial de entregas por persona"
          onCerrar={() => setModalEntregasAbierto(false)}
          maxWidth="sm:max-w-2xl"
        >
        <div className="overflow-x-auto rounded-lg border border-brand-vanilla-dark dark:border-brand-green-700">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla">
              <tr>
                <th className="px-3 py-2">Persona</th>
                <th className="px-3 py-2">Método</th>
                <th className="px-3 py-2">Motivo</th>
                <th className="px-3 py-2">Registrado por</th>
                <th className="px-3 py-2">Monto</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-center text-brand-ink/60">
                    Cargando...
                  </td>
                </tr>
              ) : entregasPropinas.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-center text-brand-ink/60">
                    Todavía no se ha repartido ninguna propina.
                  </td>
                </tr>
              ) : (
                gruposEntregas.flatMap((grupo) => {
                  const todasDelDia = grupo.filas.flat();
                  const totalDelDia = todasDelDia.reduce((acc, e) => acc + Number(e.monto), 0);
                  const efectivoDelDia = todasDelDia
                    .filter((e) => e.metodo_pago === "efectivo")
                    .reduce((acc, e) => acc + Number(e.monto), 0);
                  const bancoDelDia = todasDelDia
                    .filter((e) => e.metodo_pago === "banco")
                    .reduce((acc, e) => acc + Number(e.monto), 0);
                  const filaEncabezado = (
                    <tr
                      key={`dia-entrega-${grupo.fecha}`}
                      className="border-t-2 border-brand-green-600 bg-brand-green-50 dark:border-brand-green-500 dark:bg-brand-green-900/20"
                    >
                      <td colSpan={6} className="px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                          <span className="font-semibold capitalize text-brand-green-700 dark:text-brand-vanilla">
                            {formatearFechaLarga(grupo.fecha)}
                          </span>
                          <span className="flex flex-wrap gap-x-4 text-xs font-semibold text-brand-green-700 dark:text-brand-vanilla">
                            <span>Efectivo {formatMoney(efectivoDelDia)}</span>
                            <span>Banco {formatMoney(bancoDelDia)}</span>
                            <span>Total {formatMoney(totalDelDia)}</span>
                          </span>
                        </div>
                      </td>
                    </tr>
                  );

                  const filasDelDia = grupo.filas.map((partes) => {
                    const [principal] = partes;
                    const esMixto = partes.length === 2;
                    const monto = partes.reduce((acc, p) => acc + Number(p.monto), 0);
                    const metodoLabel = esMixto ? "Mixto" : principal.metodo_pago === "efectivo" ? "Efectivo" : "Banco";
                    return (
                      <tr
                        key={partes.map((p) => p.id).join("-")}
                        className="border-t border-brand-vanilla-dark dark:border-brand-green-700"
                      >
                        <td className="px-3 py-2 font-medium">{principal.nombre_persona}</td>
                        <td className="px-3 py-2">{metodoLabel}</td>
                        <td className="px-3 py-2 text-brand-ink/70 dark:text-brand-vanilla/70">
                          {principal.motivo ?? "—"}
                        </td>
                        <td className="px-3 py-2 text-brand-ink/70 dark:text-brand-vanilla/70">
                          {principal.usuario_nombre ?? "—"}
                        </td>
                        <td className="px-3 py-2 font-semibold">{formatMoney(monto)}</td>
                        <td className="px-3 py-2">
                          <button
                            onClick={() => {
                              if (esMixto) {
                                const efectivo = partes.find((p) => p.metodo_pago === "efectivo")!;
                                const banco = partes.find((p) => p.metodo_pago === "banco")!;
                                setReciboEntrega(entregaMixtaAReciboProps(efectivo, banco));
                              } else {
                                setReciboEntrega(entregaPropinaAReciboProps(principal));
                              }
                            }}
                            className="rounded border border-brand-vanilla-dark px-1.5 py-0.5 text-[11px] text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
                          >
                            Comprobante
                          </button>
                        </td>
                      </tr>
                    );
                  });

                  return [filaEncabezado, ...filasDelDia];
                })
              )}
            </tbody>
          </table>
        </div>
        </Modal>
      )}

      {repartiendo && (
        <RepartirPropinasModal onCerrar={() => setRepartiendo(false)} onRepartido={cargar} />
      )}

      {reciboEntrega && <ModalImprimir {...reciboEntrega} onCerrar={() => setReciboEntrega(null)} />}
    </div>
  );
}
