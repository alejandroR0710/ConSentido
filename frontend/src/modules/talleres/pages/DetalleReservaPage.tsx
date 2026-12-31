import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { ApiError } from "../../../shared/api/client";
import { BotonVolver } from "../../../shared/components/BotonVolver";
import { Modal } from "../../../shared/components/Modal";
import { MoneyInput } from "../../../shared/components/MoneyInput";
import {
  SelectorMetodoPago,
  faltaReferenciaBanco,
  referenciaBancoPayload,
  type MetodoPagoValor,
} from "../../../shared/components/SelectorMetodoPago";
import { formatMoney } from "../../../shared/format/money";
import { useRegistrarRefresco } from "../../../shared/refresh/RefrescoContext";
import { migaoApi, type Producto } from "../../migao/api";
import { BotonFactura } from "../../migao/components/BotonFactura";
import { SelectorProductoModal } from "../../migao/components/SelectorProductoModal";
import { talleresApi, type PagoInput, type ReservaTallerDetalle } from "../api";

// Mismos colores/etiquetas que TalleresPage.tsx (ESTILO_ESTADO/ETIQUETA_ESTADO)
// — se duplican acá en vez de exportarlos de allá porque son dos archivos sin
// relación de dependencia entre sí, no vale la pena acoplarlos por 6 líneas.
const ESTILO_ESTADO: Record<ReservaTallerDetalle["estado"], string> = {
  reservado: "bg-amber-100 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400",
  pagado: "bg-blue-100 text-blue-700 dark:bg-blue-950/30 dark:text-blue-400",
  cerrado: "bg-brand-green-100 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla",
  cancelado: "bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-300",
};

const ETIQUETA_ESTADO: Record<ReservaTallerDetalle["estado"], string> = {
  reservado: "Reservado",
  pagado: "Pagado",
  cerrado: "Cerrado",
  cancelado: "Cancelado",
};

/** `fecha` es un DATE puro ('YYYY-MM-DD') — mismo truco que TalleresPage.tsx
 *  para no correrse un día por la conversión a UTC. */
function formatearFecha(fecha: string): string {
  const [anio, mes, dia] = fecha.split("-").map(Number);
  return new Date(anio, mes - 1, dia).toLocaleDateString("es", { day: "2-digit", month: "2-digit", year: "numeric" });
}

interface ItemBorrador {
  producto: Producto;
  cantidad: number;
  observaciones?: string;
}

/**
 * Detalle de una reserva de taller: participantes, saldo pendiente, la mesa
 * dedicada (abrirla en Migao y agregarle consumo) y el cierre final.
 *
 * La mesa de un taller NUNCA aparece en el plano normal de Migao (es_taller,
 * ver MeseroPage/EditorMesasPage) ni se cobra desde /migao (guarda real del
 * backend, Tarea 2) — esta página es el único lugar donde se abre su orden y
 * se le agregan productos. Desde la revisión final (Fix 2), esto ya NO llama
 * a migaoApi.crearOrden/agregarItem directo: pasa por endpoints PROPIOS de
 * `talleres` (talleresApi.abrirMesa/agregarConsumo), que internamente llaman
 * a esas mismas funciones de servicio de Migao, pero gateados solo por
 * permisos `talleres.*` (así un cajero sin permisos de Migao puede igual
 * operar la mesa de un taller) y con las guardas propias del taller
 * (cerrado / antes de la fecha de la reserva) aplicadas del lado del
 * servidor. El dinero del taller se cobra aparte por Caja (abono + saldo);
 * al cerrar, `talleresApi.cerrarTaller` reparte ese dinero entre Talleres y
 * Migao según lo que de verdad se consumió.
 */
export function DetalleReservaPage() {
  const { id } = useParams<{ id: string }>();
  const [reserva, setReserva] = useState<ReservaTallerDetalle | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Participantes.
  const [nuevoParticipante, setNuevoParticipante] = useState("");
  const [guardandoParticipante, setGuardandoParticipante] = useState(false);
  const [eliminandoParticipanteId, setEliminandoParticipanteId] = useState<number | null>(null);

  // Mesa: catálogo para el selector + borrador (solo mientras ordenId es
  // null, ver abrirMesa) + estado de las llamadas a Migao.
  const [productos, setProductos] = useState<Producto[]>([]);
  const [selectorAbierto, setSelectorAbierto] = useState(false);
  const [agregandoProductoId, setAgregandoProductoId] = useState<string | null>(null);
  const [borradorItems, setBorradorItems] = useState<ItemBorrador[]>([]);
  const [abriendoMesa, setAbriendoMesa] = useState(false);

  // Cobrar saldo.
  const [cobrarSaldoAbierto, setCobrarSaldoAbierto] = useState(false);
  const [montoSaldo, setMontoSaldo] = useState(0);
  const [pagoSaldo, setPagoSaldo] = useState<MetodoPagoValor>({ metodoPago: "efectivo" });
  const [guardandoCobro, setGuardandoCobro] = useState(false);
  const [errorCobro, setErrorCobro] = useState<string | null>(null);

  // Cerrar taller.
  const [cerrando, setCerrando] = useState(false);

  // Cancelar reserva.
  const [cancelando, setCancelando] = useState(false);

  async function cargar() {
    if (!id) return;
    try {
      setReserva(await talleresApi.obtenerReserva(id));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cargar la reserva");
    }
  }

  async function cargarProductos() {
    try {
      setProductos(await migaoApi.listarProductos());
    } catch {
      /* el buscador de productos simplemente queda vacío */
    }
  }

  useEffect(() => {
    cargar();
    cargarProductos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useRegistrarRefresco(async () => {
    await Promise.all([cargar(), cargarProductos()]);
  });

  // --- Participantes ---------------------------------------------------

  async function agregarParticipante() {
    if (!id) return;
    const nombre = nuevoParticipante.trim();
    if (!nombre) return;
    setGuardandoParticipante(true);
    setError(null);
    try {
      await talleresApi.agregarParticipante(id, nombre);
      setNuevoParticipante("");
      await cargar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo agregar el participante");
    } finally {
      setGuardandoParticipante(false);
    }
  }

  async function eliminarParticipante(participanteId: number) {
    if (!id) return;
    setEliminandoParticipanteId(participanteId);
    setError(null);
    try {
      await talleresApi.eliminarParticipante(id, participanteId);
      await cargar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo quitar el participante");
    } finally {
      setEliminandoParticipanteId(null);
    }
  }

  // --- Mesa: abrir y agregar consumo ------------------------------------

  // Mientras `ordenId` sea null, talleresApi.abrirMesa exige al menos un
  // producto en el pedido (por dentro llama a migaoService.crearOrden, que
  // no admite "abrir mesa vacía") — por eso el selector arma un borrador
  // local primero, y "Abrir mesa" recién crea la orden real con esos
  // productos ya adentro, igual que un mesero armando una orden nueva en
  // /mesero.
  function manejarSeleccionProducto(producto: Producto, cantidad: number, observaciones?: string) {
    if (!reserva) return;
    if (reserva.ordenId === null) {
      setBorradorItems((actual) => {
        const idx = !observaciones
          ? actual.findIndex((i) => i.producto.id === producto.id && !i.observaciones)
          : -1;
        if (idx >= 0) {
          const copia = [...actual];
          copia[idx] = { ...copia[idx], cantidad: copia[idx].cantidad + cantidad };
          return copia;
        }
        return [...actual, { producto, cantidad, observaciones }];
      });
      return;
    }
    agregarProductoAOrden(producto, cantidad, observaciones);
  }

  function quitarDelBorrador(index: number) {
    setBorradorItems((actual) => actual.filter((_, i) => i !== index));
  }

  async function abrirMesa() {
    if (!reserva || !id || borradorItems.length === 0) return;
    setAbriendoMesa(true);
    setError(null);
    try {
      // Endpoint PROPIO de `talleres` (Fix 2 de la revisión final) — por
      // dentro llama a la misma función de servicio de Migao que usa
      // cualquier mesero al abrir una mesa, pero sin exigir que el cajero
      // además tenga permisos de Migao. La mesa ya existe (se creó junto con
      // la reserva, Tarea 3), así que esto solo le cuelga la orden encima.
      await talleresApi.abrirMesa(
        id,
        borradorItems.map((i) => ({
          productoId: i.producto.id,
          cantidad: i.cantidad,
          precioUnitario: Number(i.producto.precio),
          observaciones: i.observaciones,
        })),
      );
      setBorradorItems([]);
      await cargar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo abrir la mesa");
    } finally {
      setAbriendoMesa(false);
    }
  }

  async function agregarProductoAOrden(producto: Producto, cantidad: number, observaciones?: string) {
    if (!reserva?.ordenId || !id) return;
    setAgregandoProductoId(producto.id);
    setError(null);
    try {
      // Mismo motivo que abrirMesa: endpoint propio de `talleres`, nunca
      // migaoApi.agregarItem directo.
      await talleresApi.agregarConsumo(id, {
        productoId: producto.id,
        cantidad,
        precioUnitario: Number(producto.precio),
        observaciones,
      });
      await cargar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo agregar el producto");
    } finally {
      setAgregandoProductoId(null);
    }
  }

  // --- Cobrar saldo ------------------------------------------------------

  function abrirCobroSaldo() {
    if (!reserva) return;
    setMontoSaldo(reserva.saldoPendiente);
    setPagoSaldo({ metodoPago: "efectivo" });
    setErrorCobro(null);
    setCobrarSaldoAbierto(true);
  }

  const mixtoInvalidoCobro =
    pagoSaldo.metodoPago === "mixto" && Math.abs(pagoSaldo.montoEfectivo + pagoSaldo.montoBanco - montoSaldo) > 0.01;
  const excedeSaldo = reserva ? montoSaldo > reserva.saldoPendiente + 0.01 : false;
  const puedeCobrar = montoSaldo > 0 && !excedeSaldo && !mixtoInvalidoCobro && !faltaReferenciaBanco(pagoSaldo);

  // Fix 4 (revisión final): aviso en la sección de la mesa antes de que el
  // consumo llegue a superar lo pagado (saldoPagado) — para esta reserva,
  // cerrarTaller no acepta un excedente y, con el taller ya 'pagado',
  // cobrarSaldo tampoco admite un pago adicional para cubrirlo.
  const consumoParaAviso = reserva && reserva.ordenId != null ? reserva.consumoActual ?? 0 : 0;
  const excedeConsumo = Boolean(reserva && reserva.ordenId != null && consumoParaAviso > reserva.saldoPagado + 0.01);
  const cercaDeExcederConsumo = Boolean(
    reserva && reserva.ordenId != null && reserva.saldoPagado > 0 && consumoParaAviso >= reserva.saldoPagado * 0.9,
  );

  async function guardarCobro() {
    if (!id || !puedeCobrar) return;
    setGuardandoCobro(true);
    setErrorCobro(null);
    try {
      const input: PagoInput =
        pagoSaldo.metodoPago === "mixto"
          ? {
              metodoPago: "mixto",
              montoEfectivo: pagoSaldo.montoEfectivo,
              montoBanco: pagoSaldo.montoBanco,
              ...referenciaBancoPayload(pagoSaldo),
            }
          : { metodoPago: pagoSaldo.metodoPago, monto: montoSaldo, ...referenciaBancoPayload(pagoSaldo) };
      await talleresApi.cobrarSaldo(id, input);
      setCobrarSaldoAbierto(false);
      await cargar();
    } catch (err) {
      setErrorCobro(err instanceof ApiError ? err.message : "No se pudo cobrar el saldo");
    } finally {
      setGuardandoCobro(false);
    }
  }

  // --- Cerrar taller -------------------------------------------------------

  async function cerrarTaller() {
    if (!id || !reserva) return;
    const consumo = reserva.consumoActual ?? 0;
    const aviso =
      `Vas a cerrar el taller de ${reserva.responsable}.\n\n` +
      // Fix 5 (revisión final): lo que se reparte es lo que de verdad se
      // cobró (saldoPagado), no el monto total que debía cobrarse
      // (montoTotal) — con Fix 1 ambos quedan iguales en el caso normal,
      // pero el campo correcto a mostrar siempre es el ya cobrado.
      `Esto reparte lo ya cobrado (${formatMoney(reserva.saldoPagado)}) entre Talleres y Migao según el consumo ` +
      `real de la mesa (${formatMoney(consumo)}), cierra la orden de Migao, y NO se puede deshacer desde esta pantalla.\n\n` +
      `¿Cerrar el taller?`;
    if (!confirm(aviso)) return;
    setCerrando(true);
    setError(null);
    try {
      await talleresApi.cerrarTaller(id);
      await cargar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cerrar el taller");
    } finally {
      setCerrando(false);
    }
  }

  // --- Cancelar reserva --------------------------------------------------

  async function cancelarReserva() {
    if (!id || !reserva) return;
    const aviso =
      `Vas a cancelar la reserva del taller de ${reserva.responsable}.\n\n` +
      (reserva.saldoPagado > 0
        ? `Se va a descontar lo ya cobrado (${formatMoney(reserva.saldoPagado)}) del turno/día en que se registró — no queda como ingreso. `
        : "No se había cobrado nada todavía. ") +
      `La mesa se libera y esto NO se puede deshacer desde esta pantalla.\n\n¿Cancelar la reserva?`;
    if (!confirm(aviso)) return;
    setCancelando(true);
    setError(null);
    try {
      await talleresApi.cancelarReserva(id);
      await cargar();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cancelar la reserva");
    } finally {
      setCancelando(false);
    }
  }

  if (error && !reserva) return <p className="text-sm text-red-600">{error}</p>;
  if (!reserva) return <p className="text-center text-brand-ink/60 dark:text-brand-vanilla/60">Cargando...</p>;

  const totalBorrador = borradorItems.reduce((acc, i) => acc + i.cantidad * Number(i.producto.precio), 0);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <BotonVolver to="/talleres" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold text-brand-green-700 dark:text-brand-vanilla">
            Taller de {reserva.responsable}
          </h1>
          <span className={`rounded px-2 py-1 text-xs font-medium ${ESTILO_ESTADO[reserva.estado]}`}>
            {ETIQUETA_ESTADO[reserva.estado]}
          </span>
        </div>
        <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
          {formatearFecha(reserva.fecha)} · {reserva.horaInicio.slice(0, 5)}–{reserva.horaFin.slice(0, 5)} · 👥{" "}
          {reserva.cantidadPersonas} · Mesa {reserva.mesaNumero}
        </p>
        {reserva.descripcion && (
          <p className="mt-1 text-sm italic text-brand-ink/60 dark:text-brand-vanilla/60">{reserva.descripcion}</p>
        )}
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700">
            <h2 className="mb-2 text-base font-semibold text-brand-green-700 dark:text-brand-vanilla">Saldo</h2>
            <div className="flex justify-between text-sm">
              <span>Monto total</span>
              <span>{formatMoney(reserva.montoTotal)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span>Pagado</span>
              <span>{formatMoney(reserva.saldoPagado)}</span>
            </div>
            <div className="flex justify-between border-t border-brand-vanilla-dark pt-1 text-sm font-bold dark:border-brand-green-700">
              <span>Pendiente</span>
              <span>{formatMoney(reserva.saldoPendiente)}</span>
            </div>
            {/* Una reserva cancelada reversó su abono/saldo (ver
                talleres.service.ts::cancelarReserva): saldoPendiente vuelve a
                mostrar el total completo, pero ya no hay nada que cobrar. */}
            {reserva.saldoPendiente > 0 && reserva.estado !== "cancelado" && (
              <button
                onClick={abrirCobroSaldo}
                className="mt-3 w-full rounded-md bg-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600"
              >
                Cobrar saldo
              </button>
            )}
            {/* Factura de lo ya cobrado (abono + saldo) — una reserva
                'cancelado' no tiene (ver talleres.service.ts::obtenerFactura). */}
            {reserva.estado !== "cancelado" && (
              <div className="mt-3">
                <BotonFactura
                  origen={{ tipo: "taller", id: reserva.id }}
                  etiqueta="Ver factura"
                  className="w-full rounded-md border border-brand-vanilla-dark px-4 py-2 text-sm font-medium text-brand-ink/70 hover:bg-brand-green-50 disabled:opacity-60 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
                />
              </div>
            )}
          </div>

          <div className="rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700">
            <h2 className="mb-2 text-base font-semibold text-brand-green-700 dark:text-brand-vanilla">
              Participantes
            </h2>
            {reserva.participantes.length === 0 ? (
              <p className="mb-2 text-sm text-brand-ink/60 dark:text-brand-vanilla/60">Aún no hay participantes.</p>
            ) : (
              <ul className="mb-2 flex flex-col gap-1">
                {reserva.participantes.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-center justify-between rounded-md bg-brand-vanilla-dark/40 px-2 py-1 text-sm dark:bg-brand-green-700/30"
                  >
                    <span>{p.nombre}</span>
                    <button
                      onClick={() => eliminarParticipante(p.id)}
                      disabled={eliminandoParticipanteId === p.id}
                      className="text-xs text-red-600 hover:underline disabled:opacity-60 dark:text-red-400"
                    >
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <input
                type="text"
                value={nuevoParticipante}
                onChange={(e) => setNuevoParticipante(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    agregarParticipante();
                  }
                }}
                placeholder="Nombre del participante"
                className="flex-1 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
              />
              <button
                onClick={agregarParticipante}
                disabled={guardandoParticipante || !nuevoParticipante.trim()}
                className="shrink-0 rounded-md bg-brand-green-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-green-700 disabled:opacity-60"
              >
                Agregar
              </button>
            </div>
          </div>

          {reserva.estado === "pagado" && (
            <button
              onClick={cerrarTaller}
              disabled={cerrando}
              className="w-full rounded-md border-2 border-red-500 px-4 py-3 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60 dark:hover:bg-red-950/30"
            >
              {cerrando ? "Cerrando..." : "Cerrar taller"}
            </button>
          )}
          {reserva.estado === "cerrado" && (
            <p className="rounded-md border border-brand-green-600 bg-brand-green-50 px-3 py-2 text-sm font-medium text-brand-green-700 dark:border-brand-vanilla dark:bg-brand-green-700/20 dark:text-brand-vanilla">
              Este taller ya quedó cerrado y liquidado.
            </p>
          )}
          {reserva.estado === "cancelado" && (
            <p className="rounded-md border border-gray-400 bg-gray-100 px-3 py-2 text-sm font-medium text-gray-600 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300">
              Esta reserva fue cancelada.
            </p>
          )}
          {/* Cancelar solo tiene sentido antes del cierre — un taller 'cerrado'
              ya repartió su plata entre Talleres y Migao (ver
              talleres.service.ts::cancelarReserva). */}
          {(reserva.estado === "reservado" || reserva.estado === "pagado") && (
            <button
              onClick={cancelarReserva}
              disabled={cancelando}
              className="w-full rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-60 dark:border-red-800 dark:hover:bg-red-950/20"
            >
              {cancelando ? "Cancelando..." : "Cancelar reserva"}
            </button>
          )}
        </div>

        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700">
            <h2 className="mb-2 text-base font-semibold text-brand-green-700 dark:text-brand-vanilla">
              Mesa {reserva.mesaNumero}
            </h2>

            {reserva.estado === "cerrado" ? (
              // Un taller cerrado ya liquidó y cerró su orden (cerrarTaller la deja
              // en 'cerrada' y `ordenId` vuelve a null, igual que antes de abrirla
              // nunca) — sin este corte, "Abrir mesa" reaparecería y, si se tocara,
              // abriría una orden NUEVA sobre esa mesa que ningún cobro normal de
              // Migao puede liquidar (la guarda de la Tarea 2 la rechaza) ni
              // cerrarTaller (la reserva ya está 'cerrado') — quedaría atascada sin
              // forma de cerrarla desde la UI.
              <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                Mesa liquidada — este taller ya quedó cerrado, su consumo no se puede modificar.
              </p>
            ) : reserva.estado === "cancelado" ? (
              // Misma razón que 'cerrado': cancelarReserva también cierra la orden
              // (sin consumo) y desactiva la mesa — sin este corte reaparecería
              // "Abrir mesa" sobre una mesa que ya no existe para este taller.
              <p className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                Mesa liberada — esta reserva fue cancelada.
              </p>
            ) : reserva.ordenId === null ? (
              <>
                <p className="mb-2 text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                  Esta mesa todavía no tiene una orden abierta en Migao. Agrega el primer producto y abre la mesa.
                </p>
                <button
                  onClick={() => setSelectorAbierto(true)}
                  className="mb-2 w-full rounded-md border-2 border-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-green-700 hover:bg-brand-green-50 dark:border-brand-vanilla dark:text-brand-vanilla dark:hover:bg-brand-green-700/30"
                >
                  + Agregar producto
                </button>
                {borradorItems.length > 0 && (
                  <ul className="mb-2 flex flex-col gap-1">
                    {borradorItems.map((i, idx) => (
                      <li
                        key={`${i.producto.id}-${idx}`}
                        className="flex items-center justify-between rounded-md border border-brand-vanilla-dark px-2 py-1 text-sm dark:border-brand-green-700"
                      >
                        <span>
                          {i.cantidad}× {i.producto.nombre}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-brand-ink/60 dark:text-brand-vanilla/60">
                            {formatMoney(i.cantidad * Number(i.producto.precio))}
                          </span>
                          <button onClick={() => quitarDelBorrador(idx)} className="text-xs text-red-600 hover:underline">
                            Quitar
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {borradorItems.length > 0 && (
                  <div className="mb-2 flex justify-between text-sm font-semibold">
                    <span>Total</span>
                    <span>{formatMoney(totalBorrador)}</span>
                  </div>
                )}
                <button
                  onClick={abrirMesa}
                  disabled={abriendoMesa || borradorItems.length === 0}
                  className="w-full rounded-md bg-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
                >
                  {abriendoMesa ? "Abriendo..." : "Abrir mesa"}
                </button>
              </>
            ) : (
              <>
                <div className="mb-1 flex justify-between text-sm font-semibold">
                  <span>Consumo actual</span>
                  <span>{formatMoney(reserva.consumoActual ?? 0)}</span>
                </div>
                {/* Fix 4 (revisión final): avisar ANTES de que intenten cerrar y
                    choquen con el error de "cerrarTaller" — una vez el consumo
                    supera lo pagado, cerrar el taller ya no se puede resolver
                    cobrando un saldo adicional (ver el mensaje de cerrarTaller). */}
                {excedeConsumo && (
                  <p className="mb-3 rounded-md border border-red-400 bg-red-50 px-2 py-1 text-xs font-medium text-red-700 dark:border-red-600 dark:bg-red-950/20 dark:text-red-400">
                    ⚠️ El consumo ya supera lo pagado por este taller — no se va a poder cerrar hasta ajustar el
                    consumo excedente en la orden de Migao.
                  </p>
                )}
                {!excedeConsumo && cercaDeExcederConsumo && (
                  <p className="mb-3 rounded-md border border-amber-400 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700 dark:border-amber-600 dark:bg-amber-950/20 dark:text-amber-400">
                    ⚠️ El consumo se está acercando a lo pagado por este taller.
                  </p>
                )}
                {!excedeConsumo && !cercaDeExcederConsumo && <div className="mb-2" />}
                <button
                  onClick={() => setSelectorAbierto(true)}
                  className="w-full rounded-md bg-brand-green-700 px-4 py-2 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600"
                >
                  + Agregar producto
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {selectorAbierto && (
        <SelectorProductoModal
          productos={productos}
          agregandoId={agregandoProductoId}
          onCerrar={() => setSelectorAbierto(false)}
          onSeleccionar={manejarSeleccionProducto}
        />
      )}

      {cobrarSaldoAbierto && (
        <Modal titulo="Cobrar saldo" onCerrar={() => setCobrarSaldoAbierto(false)}>
          <p className="mb-3 text-sm">
            Saldo pendiente: <span className="font-bold">{formatMoney(reserva.saldoPendiente)}</span>
          </p>
          <label className="mb-1 block text-xs font-medium">Monto a cobrar</label>
          <MoneyInput
            value={montoSaldo}
            onChange={setMontoSaldo}
            className="mb-1 w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />
          {excedeSaldo && (
            <p className="mb-2 text-xs font-medium text-amber-700 dark:text-amber-400">
              No puedes cobrar más del saldo pendiente.
            </p>
          )}
          <label className="mb-1 mt-2 block text-xs font-medium">Método de pago</label>
          <div className="mb-3">
            <SelectorMetodoPago value={pagoSaldo} onChange={setPagoSaldo} totalFijo={montoSaldo} />
          </div>
          {errorCobro && <p className="mb-3 text-sm text-red-600">{errorCobro}</p>}
          <button
            onClick={guardarCobro}
            disabled={guardandoCobro || !puedeCobrar}
            className="w-full rounded-md bg-brand-green-700 px-4 py-2.5 font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
          >
            {guardandoCobro ? "Guardando..." : "Cobrar saldo"}
          </button>
        </Modal>
      )}
    </div>
  );
}
