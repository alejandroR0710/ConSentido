import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError } from "../../../shared/api/client";
import { tieneAccesoTotal } from "../../../shared/auth/roles";
import {
  useCuentasMinimizadas,
  type CuentaMinimizada,
} from "../../../shared/cuentasMinimizadas/CuentasMinimizadasContext";
import { useAuth } from "../../../shared/auth/useAuth";
import { CalculadoraVuelta } from "../../../shared/components/CalculadoraVuelta";
import { Modal } from "../../../shared/components/Modal";
import { ModalImprimir } from "../../../shared/components/ModalImprimir";
import {
  SelectorMetodoPago,
  faltaReferenciaBanco,
  referenciaBancoPayload,
  type MetodoPagoValor,
} from "../../../shared/components/SelectorMetodoPago";
import { formatMoney, redondearA100 } from "../../../shared/format/money";
import { useRegistrarRefresco } from "../../../shared/refresh/RefrescoContext";
import {
  migaoApi,
  type CuentaDetalle,
  type ItemActivo,
  type Mesa,
  type OrdenDetalle,
  type OrdenItem,
  type OrdenResumen,
  type PagarItemsInput,
  type RegistrarAbonoInput,
} from "../api";
import { AREAS_MESA, areaDeMesa } from "../areas";
import { AgregarParaLlevarModal } from "../components/AgregarParaLlevarModal";
import { CancelarOrdenModal } from "../components/CancelarOrdenModal";
import { IngresoModal } from "../../caja/components/IngresoModal";
import { EditarItemModal } from "../components/EditarItemModal";
import { EditarNombreOrdenModal } from "../components/EditarNombreOrdenModal";
import { EstadoBadge } from "../components/EstadoBadge";
import { FloorPlanCanvas } from "../components/FloorPlanCanvas";
import { ResumenCuentasParte } from "../components/ResumenCuentasParte";
import { BADGE_POR_ESTADO, BORDE_POR_ESTADO, ETIQUETA_POR_ESTADO, estadoAgregadoOrden } from "../estadoOrden";
import { facturaAReciboProps } from "../factura";
import { formatCantidad } from "../format";
import type { EstadoPendiente, PendienteVista } from "../../caja/verificacionBanco/tipos";
import { combinarMesasConOrdenes } from "../ocupacionMesas";
import { useEdicionPendiente } from "../../caja/verificacionBanco/edicionPendiente";
import { useEstadoBanco } from "../../caja/verificacionBanco/EstadoBancoContext";
import {
  cancelarPendiente,
  crearClavero,
  AVISO_YA_REGISTRADO,
  crearPendienteConClavero,
  montoBancoDe,
  yaRegistradoORevision,
} from "../../caja/verificacionBanco/pendientes";

const POLL_MS = 8000;

/** Cuánto de lo que se está cobrando es efectivo (para la calculadora de
 *  vuelta): el total completo si el método es puro efectivo, la porción
 *  correspondiente si es mixto, o 0 si es puro banco. */
function montoEfectivoRequerido(pago: MetodoPagoValor, totalSiEsSimple: number): number {
  if (pago.metodoPago === "efectivo") return totalSiEsSimple;
  if (pago.metodoPago === "mixto") return pago.montoEfectivo;
  return 0;
}

export function MigaoPage() {
  const { usuario } = useAuth();
  // "Pago administrativo" (no genera ingreso en Caja General) es exclusivo de
  // Root/Super Root — Cajero cobra normal.
  const puedeAdministrativo = tieneAccesoTotal(usuario?.roles);
  const { minimizadas, minimizar, restaurar, descartar, pendienteDeRestaurar, limpiarPendienteDeRestaurar } =
    useCuentasMinimizadas();
  const { estado: estadoBanco, chips: chipsPendientes, verificacionActiva } = useEstadoBanco();
  // Claves de idempotencia de los cobros "listo para verificación": una por cuenta/parte y acción;
  // los reintentos del mismo cobro la reusan y se renueva si el cobro cambió o el intento fue cancelado.
  const [clavero] = useState(crearClavero);
  const [avisoPendiente, setAvisoPendiente] = useState<string | null>(null);
  const [cancelandoPendiente, setCancelandoPendiente] = useState(false);

  const [ordenes, setOrdenes] = useState<OrdenResumen[]>([]);
  const [itemsActivos, setItemsActivos] = useState<ItemActivo[]>([]);
  const [mesasLayout, setMesasLayout] = useState<Mesa[]>([]);
  const [vistaOrdenes, setVistaOrdenes] = useState<"lista" | "plano">("lista");
  const [ordenSeleccionadaId, setOrdenSeleccionadaId] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<OrdenDetalle | null>(null);
  const [nombreAbierto, setNombreAbierto] = useState(false);
  const [pago, setPago] = useState<MetodoPagoValor>({ metodoPago: "efectivo" });
  // "Pago administrativo": no genera ingreso en Caja General, exclusivo de
  // Root/Super Root. Aparte del selector normal (efectivo/banco/mixto) porque
  // ese tipo se comparte con Caja General, que nunca debe ofrecer esta opción.
  const [esAdministrativo, setEsAdministrativo] = useState(false);
  // % de descuento sobre el total — solo aplica al cobro simple, no a cuenta
  // dividida (ver migao.schema.ts::cerrarOrdenSchema).
  const [descuentoPorcentaje, setDescuentoPorcentaje] = useState(0);
  // Propina opcional (5%/10%/valor voluntario) sobre el total de la cuenta —
  // a diferencia de descuento, SÍ aplica también a cuenta dividida (se
  // reparte entre las personas solo en pantalla, ver totalPropinaPorParte).
  // 0 = sin propina, null = "otro valor" (propinaMontoCustom).
  const [propinaPorcentaje, setPropinaPorcentaje] = useState<0 | 5 | 10 | null>(0);
  const [propinaMontoCustom, setPropinaMontoCustom] = useState(0);
  // Hasta que el cajero no elija explícitamente "Sin propina" / 5% / 10% /
  // "Otro valor" no se muestra la sumatoria de la cuenta — evita que se cobre
  // de una sin pasar por la pregunta de la propina (ver bloque de Total).
  const [propinaDecidida, setPropinaDecidida] = useState(false);
  // En qué método se recibió la propina — determina de qué "pendiente por
  // repartir" descuenta (ver HistorialPropinasPage, reparto por separado).
  const [propinaMetodoPago, setPropinaMetodoPago] = useState<"efectivo" | "banco">("efectivo");
  // Cuánto dijo el cliente que entregaba en efectivo — solo para calcular la
  // vuelta en pantalla, no se envía al backend (ver CalculadoraVuelta).
  const [montoRecibido, setMontoRecibido] = useState(0);
  // Motor de pagos parciales/cuenta dividida: ya no se puede iniciar desde
  // acá (se quitó el botón "Dividir cuenta") — `cuenta` solo se llena si la
  // orden ya traía uno en marcha de antes (ver seleccionarOrden), para poder
  // terminar de cobrarlo sin dejarlo colgado.
  const [cuenta, setCuenta] = useState<CuentaDetalle | null>(null);
  // Venta combinada mesa + Con Sentido: qué parte tiene abierto el modal de
  // "+ Agregar producto de la tienda" (null = ninguno) — ver
  // docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md.
  const [parteCarritoTiendaId, setParteCarritoTiendaId] = useState<string | null>(null);
  // Formulario de abono por parte, clave = parte.id — se resincroniza cada
  // vez que cambia `cuenta` (nueva parte creada, o pendiente ya actualizado
  // tras un abono anterior), preservando lo que el cajero ya haya escrito si
  // sigue siendo válido (ver el useEffect más abajo).
  const [abonoForms, setAbonoForms] = useState<
    Record<string, { pago: MetodoPagoValor; montoPagarAhora: number; propina: number; montoRecibido: number }>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  // Al cobrar y cerrar, se PREGUNTA si se quiere imprimir la factura (el punto
  // real de uso: la orden todavía "caliente" en el mostrador) — recién si dice
  // que sí se pide la factura y se abre el modal de impresión. No bloquea el
  // cobro si algo falla, solo se le avisa al Cajero.
  const [preguntaFacturaOrdenId, setPreguntaFacturaOrdenId] = useState<string | null>(null);
  // Venta combinada mesa + Con Sentido: qué partes quedaron con un carrito de
  // tienda ya completado justo al cerrar esta orden — la vista de cuenta
  // desaparece apenas se cierra (ver registrarPagos), así que sin esto el
  // Cajero (que no tiene con_sentido.ventas.ver) se queda sin forma de
  // reimprimir esa factura (hallazgo I12 de la revisión final).
  const [partesTiendaParaFactura, setPartesTiendaParaFactura] = useState<string[]>([]);
  const [reciboFactura, setReciboFactura] = useState<ReturnType<typeof facturaAReciboProps> | null>(null);
  const [errorFactura, setErrorFactura] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [cobrando, setCobrando] = useState(false);
  // Mesa de domicilio ya cobrada (orden en "pendiente_entrega"): acá no hay
  // formulario de pago, solo este botón para confirmar que el pedido salió.
  const [confirmandoEntrega, setConfirmandoEntrega] = useState(false);
  const [modalAbierto, setModalAbierto] = useState<"cancelar" | "para-llevar" | null>(null);

  // Editar/cancelar productos de la mesa — ya funciona aunque el cobro esté
  // en marcha (el backend recalcula la venta/partes en el momento, ver
  // recalcularVentaDesdeOrden en migao.service.ts). Agregar un producto
  // nuevo del catálogo general sigue siendo tarea del Mesero, no de acá —
  // desde Caja Migao solo se puede agregar un cargo "para llevar".
  const [itemEditando, setItemEditando] = useState<OrdenItem | null>(null);

  // Aparte del cobro simple de arriba: cobrar solo ALGUNOS productos de la
  // cuenta mientras sigue abierta (se puede seguir agregando) — cada cobro
  // genera su propia venta+factura independiente, sin fijar de antemano
  // cómo queda partida la cuenta. Cantidad por ítem (no solo un checkbox):
  // permite pagar solo PARTE de la cantidad pedida, ej. 1 de 3 limonadas.
  const [cantidadesSeleccionadas, setCantidadesSeleccionadas] = useState<Record<number, number>>({});
  const [modalPagarItemsAbierto, setModalPagarItemsAbierto] = useState(false);
  const [pagoItems, setPagoItems] = useState<MetodoPagoValor>({ metodoPago: "efectivo" });
  // Propina de este cobro puntual: mismos atajos 0/5%/10%/valor libre del
  // cobro normal de arriba (propinaPorcentaje/propinaMontoCustom), pero
  // independiente — esta se calcula sobre totalSeleccionados, no sobre toda
  // la cuenta, y viaja en la misma llamada a pagarItems.
  const [propinaItemsPorcentaje, setPropinaItemsPorcentaje] = useState<0 | 5 | 10 | null>(0);
  const [propinaItemsMontoCustom, setPropinaItemsMontoCustom] = useState(0);
  const [montoRecibidoItems, setMontoRecibidoItems] = useState(0);
  const [cobrandoItems, setCobrandoItems] = useState(false);
  const [errorItems, setErrorItems] = useState<string | null>(null);

  // Ref (no state) para que el intervalo de polling, creado una sola vez al montar,
  // siempre lea cuál es la orden seleccionada actual sin necesidad de recrearse.
  const ordenSeleccionadaIdRef = useRef<string | null>(null);
  useEffect(() => {
    ordenSeleccionadaIdRef.current = ordenSeleccionadaId;
  }, [ordenSeleccionadaId]);

  // "Última petición gana": si el sondeo automático (cada 8s) ya había salido
  // justo antes de cobrar una orden, su respuesta puede llegar DESPUÉS del
  // refresco explícito que se dispara al cobrar y pisarlo con datos viejos —
  // la orden recién cerrada seguía viéndose unos segundos más. Con un id que
  // se incrementa en cada llamada, se descarta cualquier respuesta que ya no
  // sea la más reciente, sin importar el orden en que lleguen.
  const ordenesRequestIdRef = useRef(0);

  // Cuál orden es la "dueña" del detalle/cuenta que se está pidiendo en este
  // momento — tanto seleccionarOrden como restaurarDesdeMinimizada lo marcan
  // antes de llamar al backend, y vuelven a comparar contra él al volver. Si
  // mientras tanto se seleccionó o restauró OTRA orden, la respuesta de la
  // más vieja se descarta en vez de pisar el detalle/cuenta de la actual.
  const fetchEnCursoRef = useRef<string | null>(null);

  async function cargarOrdenes() {
    const requestId = ++ordenesRequestIdRef.current;
    try {
      const [ordenesData, itemsData] = await Promise.all([
        migaoApi.listarOrdenesAbiertas(),
        migaoApi.listarItemsActivos(),
      ]);
      if (requestId !== ordenesRequestIdRef.current) return;
      setOrdenes(ordenesData);
      setItemsActivos(itemsData);
    } catch (err) {
      if (requestId === ordenesRequestIdRef.current) {
        setError(err instanceof ApiError ? err.message : "No se pudieron cargar las órdenes");
      }
    } finally {
      if (requestId === ordenesRequestIdRef.current) setLoading(false);
    }

    const ordenSeleccionadaActual = ordenSeleccionadaIdRef.current;
    if (ordenSeleccionadaActual) {
      try {
        const detalleData = await migaoApi.obtenerDetalle(ordenSeleccionadaActual);
        if (requestId === ordenesRequestIdRef.current) setDetalle(detalleData);
      } catch {
        // Si la orden ya no existe (se cerró/canceló desde otro dispositivo), el
        // detalle se deja como estaba; cerrarYCobrar/seleccionarOrden lo limpian.
      }
    }
  }

  async function cargarMesas() {
    try {
      setMesasLayout(await migaoApi.listarMesas());
    } catch {
      /* el plano visual simplemente no aparece, la vista de lista sigue funcionando */
    }
  }

  useEffect(() => {
    cargarOrdenes();
    cargarMesas();
    const intervalo = setInterval(cargarOrdenes, POLL_MS);
    // Las mesas del plano casi no cambian (Root las dibuja una sola vez) — un
    // ciclo bastante más lento que el de las órdenes es suficiente.
    const intervaloMesas = setInterval(cargarMesas, POLL_MS * 8);
    return () => {
      clearInterval(intervalo);
      clearInterval(intervaloMesas);
    };
  }, []);

  useRegistrarRefresco(async () => {
    await Promise.all([cargarOrdenes(), cargarMesas()]);
  });

  function reiniciarDivision() {
    setCuenta(null);
    setAbonoForms({});
  }

  async function seleccionarOrden(ordenId: string) {
    // Si esta orden ya tiene decisiones guardadas de una minimización previa,
    // restaurarla en vez de arrancar de cero y pisarlas en silencio — mismo
    // camino que usa la barra de minimizadas (ver pendienteDeRestaurar).
    if (minimizadas.some((m) => m.ordenId === ordenId)) {
      restaurar(ordenId);
      return;
    }
    setOrdenSeleccionadaId(ordenId);
    setDetalle(null);
    setMensaje(null);
    setAvisoPendiente(null);
    setError(null);
    setPago({ metodoPago: "efectivo" });
    setMontoRecibido(0);
    setDescuentoPorcentaje(0);
    setPropinaPorcentaje(0);
    setPropinaMontoCustom(0);
    setPropinaDecidida(false);
    setPropinaMetodoPago("efectivo");
    setEsAdministrativo(false);
    reiniciarDivision();
    setCantidadesSeleccionadas({});
    fetchEnCursoRef.current = ordenId;
    try {
      const detalleData = await migaoApi.obtenerDetalle(ordenId);
      if (fetchEnCursoRef.current !== ordenId) return;
      setDetalle(detalleData);
      // Ya no se puede iniciar un cobro dividido/parcial desde acá, pero si la
      // orden ya traía uno en marcha de antes, se reabre donde se quedó para
      // poder terminar de cobrarlo. 'pagando' también puede venir de
      // pagarItems (productos sueltos) en vez de este motor; ahí simplemente
      // no hay "cuenta" que cargar, se ignora el 404.
      if (detalleData.orden.estado === "pagando") {
        try {
          const cuentaData = await migaoApi.obtenerCuenta(ordenId);
          if (fetchEnCursoRef.current !== ordenId) return;
          setCuenta(cuentaData);
        } catch {
          // 'pagando' por productos sueltos (pagarItems) — nada que reabrir acá.
        }
      }
    } catch (err) {
      if (fetchEnCursoRef.current !== ordenId) return;
      setError(err instanceof ApiError ? err.message : "No se pudo cargar el detalle de la orden");
    }
  }

  // Deep link desde el aviso de "cuentas abiertas" al cerrar turno (ver
  // OrdenesAbiertasAviso.tsx) — abre esa cuenta puntual al entrar, sin que
  // haya que buscarla a mano en el plano/lista de mesas.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const ordenId = searchParams.get("orden");
    if (!ordenId) return;
    seleccionarOrden(ordenId);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("orden");
        return next;
      },
      { replace: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Guarda la cuenta activa como minimizada tal cual está ahora, sin tocar
   *  el estado local — lo único que usa el cleanup de desmontaje (ver más
   *  abajo), que nunca debe llamar a un setState de este componente mientras
   *  se está desmontando. */
  function guardarComoMinimizada() {
    if (!ordenSeleccionadaId) return;
    const etiqueta = ordenActual
      ? `Mesa ${ordenActual.mesa_numero ?? "—"}${ordenActual.nombre ? ` "${ordenActual.nombre}"` : ""}`
      : "Cuenta";
    const montoAproximado = cuenta ? cuenta.partes.reduce((acc, p) => acc + p.pendiente, 0) : (detalle?.total ?? 0);
    minimizar(ordenSeleccionadaId, etiqueta, montoAproximado, {
      pago,
      montoRecibido,
      esAdministrativo,
      descuentoPorcentaje,
      propinaPorcentaje,
      propinaMontoCustom,
      propinaDecidida,
      propinaMetodoPago,
      abonoForms,
      cantidadesSeleccionadas,
      modalPagarItemsAbierto,
      pagoItems,
      propinaItemsPorcentaje,
      propinaItemsMontoCustom,
      montoRecibidoItems,
    });
  }

  /** La ✕ del Modal de cobro, el click al fondo oscuro, y el botón explícito
   *  "Minimizar" llaman los tres a esta misma función — minimizar nunca pierde
   *  el progreso ni es una acción destructiva (ver spec 2026-10-10). */
  function minimizarActual() {
    if (!ordenSeleccionadaId) return;
    guardarComoMinimizada();
    setOrdenSeleccionadaId(null);
    setDetalle(null);
    setError(null);
    setMensaje(null);
  }

  // guardarComoMinimizadaRef siempre apunta a la versión más reciente de la
  // función (cierra sobre el estado del último render) — el cleanup de abajo
  // se registra una sola vez (deps vacías) y solo se dispara al desmontar de
  // verdad, así que no puede leer el closure del primer render.
  const guardarComoMinimizadaRef = useRef(guardarComoMinimizada);
  useEffect(() => {
    guardarComoMinimizadaRef.current = guardarComoMinimizada;
  });

  // Si MigaoPage se desmonta con una cuenta activa SIN minimizar (navegó por
  // el menú/un link en vez de tocar "Minimizar", botón atrás del navegador),
  // se minimiza sola — el objetivo de la funcionalidad es que salir de la
  // pantalla nunca pierda el progreso, sin importar por qué puerta se salió.
  useEffect(() => {
    return () => guardarComoMinimizadaRef.current();
  }, []);

  /** Reabre una cuenta minimizada: pide la orden FRESCA al backend (nunca usa
   *  detalle/ítems guardados) y encima le aplica las decisiones que sí se
   *  guardaron. Las decisiones que no dependen del backend se aplican de una
   *  vez (no esperan el fetch) para que minimizar a mitad de la restauración
   *  nunca guarde valores de la cuenta anterior. Si ya no está abierta, se
   *  avisa y se queda en la lista; si la petición falla por otra razón (ej.
   *  sin conexión), se deja de nuevo minimizada en vez de perderla. */
  async function restaurarDesdeMinimizada(entry: CuentaMinimizada) {
    setOrdenSeleccionadaId(entry.ordenId);
    setDetalle(null);
    setMensaje(null);
    setError(null);
    reiniciarDivision();
    const d = entry.decisiones;
    setPago(d.pago);
    setMontoRecibido(d.montoRecibido);
    // Una cuenta minimizada por Root con "administrativo" no debe quedar sin
    // forma de desactivarse si la restaura un Cajero (el checkbox para
    // destildarla solo se muestra si puedeAdministrativo).
    setEsAdministrativo(d.esAdministrativo && puedeAdministrativo);
    setDescuentoPorcentaje(d.descuentoPorcentaje);
    setPropinaPorcentaje(d.propinaPorcentaje);
    setPropinaMontoCustom(d.propinaMontoCustom);
    setPropinaDecidida(d.propinaDecidida);
    setPropinaMetodoPago(d.propinaMetodoPago);
    setPagoItems(d.pagoItems);
    setPropinaItemsPorcentaje(d.propinaItemsPorcentaje);
    setPropinaItemsMontoCustom(d.propinaItemsMontoCustom);
    setMontoRecibidoItems(d.montoRecibidoItems);
    setErrorItems(null);
    // cantidadesSeleccionadas/modalPagarItemsAbierto se decide abajo, una vez
    // que se sabe cuáles ítems siguen siendo cobrables en la cuenta fresca.
    setModalPagarItemsAbierto(false);
    fetchEnCursoRef.current = entry.ordenId;
    try {
      const detalleData = await migaoApi.obtenerDetalle(entry.ordenId);
      if (fetchEnCursoRef.current !== entry.ordenId) return;
      if (detalleData.orden.estado === "cerrada" || detalleData.orden.estado === "cancelada") {
        setOrdenSeleccionadaId(null);
        setError("Esa cuenta minimizada ya no está abierta (se cerró o se canceló) — se quitó de la lista.");
        return;
      }
      setDetalle(detalleData);
      // Un ítem cancelado o ya cobrado (pagarItems) sigue viniendo en
      // `items` — filtrar solo por id no alcanza, hay que exigir que siga
      // siendo cobrable, igual que el resto de la vista (ver `cobrable` más
      // abajo), y recortar la cantidad guardada si ya quedó menos disponible.
      const cobrables = new Map(
        detalleData.items.filter((i) => i.estado !== "cancelado" && !i.venta_id).map((i) => [i.id, Number(i.cantidad)]),
      );
      const cantidadesVigentes = Object.fromEntries(
        Object.entries(d.cantidadesSeleccionadas).flatMap(([itemId, cantidad]) => {
          const maxima = cobrables.get(Number(itemId));
          return maxima ? [[itemId, Math.min(cantidad, maxima)]] : [];
        }),
      );
      setCantidadesSeleccionadas(cantidadesVigentes);
      setModalPagarItemsAbierto(d.modalPagarItemsAbierto && Object.keys(cantidadesVigentes).length > 0);
      if (detalleData.orden.estado === "pagando") {
        try {
          const cuentaData = await migaoApi.obtenerCuenta(entry.ordenId);
          if (fetchEnCursoRef.current !== entry.ordenId) return;
          setCuenta(cuentaData);
          const partesVigentes = new Set(cuentaData.partes.map((p) => p.id));
          setAbonoForms(
            Object.fromEntries(Object.entries(d.abonoForms).filter(([parteId]) => partesVigentes.has(parteId))),
          );
        } catch {
          // 'pagando' por productos sueltos (pagarItems) — nada que reabrir acá.
        }
      }
    } catch (err) {
      if (fetchEnCursoRef.current !== entry.ordenId) return;
      setOrdenSeleccionadaId(null);
      // Error de red/servidor, no "ya no existe" (eso ya se maneja arriba sin
      // tirar excepción) — se deja de nuevo minimizada en vez de perderla.
      minimizar(entry.ordenId, entry.etiqueta, entry.montoAproximado, entry.decisiones);
      setError(
        err instanceof ApiError
          ? err.message
          : "No se pudo conectar para recuperar esa cuenta minimizada — sigue minimizada, intenta de nuevo.",
      );
    } finally {
      limpiarPendienteDeRestaurar();
    }
  }

  // Si al restaurar una cuenta ya hay otra activa (sin minimizar) en la
  // página, esa se minimiza automáticamente primero — nunca se pierde trabajo
  // sin avisar ni se bloquea la acción de restaurar.
  useEffect(() => {
    if (!pendienteDeRestaurar) return;
    if (ordenSeleccionadaId && ordenSeleccionadaId !== pendienteDeRestaurar.ordenId) {
      guardarComoMinimizada();
    }
    restaurarDesdeMinimizada(pendienteDeRestaurar);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendienteDeRestaurar]);

  /** Recarga el detalle sin tocar el método de pago ni la división ya elegidos
   *  — a diferencia de seleccionarOrden(), que sí los reinicia porque cambia
   *  de orden. Se usa después de agregar un cargo de "para llevar". */
  async function refrescarDetalle() {
    if (!ordenSeleccionadaId) return;
    try {
      setDetalle(await migaoApi.obtenerDetalle(ordenSeleccionadaId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo actualizar el detalle de la orden");
    }
  }

  /** Igual que refrescarDetalle, pero también recarga la cuenta (partes/
   *  pendiente) cuando hay un cobro en marcha — el backend ya recalculó
   *  monto_debido en el momento (ver recalcularVentaDesdeOrden), así que acá
   *  solo hace falta volver a pedirlo para que el resumen/pago se actualicen. */
  async function refrescarDetalleYCuenta() {
    await refrescarDetalle();
    if (cuenta) await recargarCuenta();
  }

  async function guardarCantidadItemMesa(itemId: number, cantidad: number) {
    try {
      await migaoApi.editarCantidadItem(itemId, cantidad);
      await refrescarDetalleYCuenta();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo editar el producto");
      throw err;
    }
  }

  async function cancelarItemMesa(itemId: number) {
    try {
      await migaoApi.cancelarItem(itemId);
      await refrescarDetalleYCuenta();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cancelar el producto");
      throw err;
    }
  }

  const cantidadTotalSeleccionada = Object.values(cantidadesSeleccionadas).reduce((acc, c) => acc + c, 0);
  const totalSeleccionados = detalle
    ? detalle.items.reduce((acc, i) => {
        const cantidad = cantidadesSeleccionadas[i.id] ?? 0;
        if (cantidad <= 0) return acc;
        return acc + Number(i.precio_unitario) * cantidad;
      }, 0)
    : 0;
  const propinaItemsMonto =
    propinaItemsPorcentaje === 0
      ? 0
      : propinaItemsPorcentaje === null
        ? propinaItemsMontoCustom
        : totalSeleccionados * (propinaItemsPorcentaje / 100);

  function abrirModalPagarItems() {
    setPagoItems({ metodoPago: "efectivo" });
    setPropinaItemsPorcentaje(0);
    setPropinaItemsMontoCustom(0);
    setMontoRecibidoItems(0);
    setErrorItems(null);
    setModalPagarItemsAbierto(true);
  }

  const montoEnEfectivoItems =
    pagoItems.metodoPago === "mixto"
      ? pagoItems.montoEfectivo
      : pagoItems.metodoPago === "efectivo"
        ? totalSeleccionados + propinaItemsMonto
        : 0;
  const faltaMontoRecibidoItems = montoEnEfectivoItems > 0 && montoRecibidoItems < montoEnEfectivoItems;
  const faltaReferenciaItems = faltaReferenciaBanco(pagoItems);

  async function confirmarPagarItems() {
    if (!ordenSeleccionadaId || cantidadTotalSeleccionada <= 0 || faltaMontoRecibidoItems || faltaReferenciaItems) return;
    if (
      pagoItems.metodoPago === "mixto" &&
      Math.abs(pagoItems.montoEfectivo + pagoItems.montoBanco - (totalSeleccionados + propinaItemsMonto)) > 0.01
    ) {
      setErrorItems(
        `Entre efectivo y banco deben sumar el total${propinaItemsMonto > 0 ? " con propina incluida" : ""} (${formatMoney(totalSeleccionados + propinaItemsMonto)})`,
      );
      return;
    }
    setCobrandoItems(true);
    setErrorItems(null);
    try {
      const cuerpoItems: PagarItemsInput = {
        unidades: Object.entries(cantidadesSeleccionadas)
          .filter(([, cantidad]) => cantidad > 0)
          .map(([itemId, cantidad]) => ({ itemId: Number(itemId), cantidad })),
        ...pagoItems,
        montoRecibidoEfectivo: montoEnEfectivoItems > 0 ? montoRecibidoItems : undefined,
        ...(propinaItemsMonto > 0 ? { propina: propinaItemsMonto, propinaPorcentaje: propinaItemsPorcentaje } : {}),
      };
      const montoBancoItems = montoBancoDe(pagoItems, totalSeleccionados + propinaItemsMonto);
      if (verificacionActiva && montoBancoItems > 0) {
        const pendienteItems = await crearPendienteConClavero(clavero, `items:${ordenSeleccionadaId}`, {
          tipo: "migao_items",
          referenciaId: ordenSeleccionadaId,
          payload: cuerpoItems,
          montoBanco: montoBancoItems,
        });
        setModalPagarItemsAbierto(false);
        setCantidadesSeleccionadas({});
        cerrarCobroTrasPendiente(ordenSeleccionadaId, montoBancoItems, pendienteItems.estado);
        await cargarOrdenes();
        return;
      }
      const resultado = await migaoApi.pagarItems(ordenSeleccionadaId, cuerpoItems);
      // Cobro con parte por banco: el panel de verificación revisa Gmail ya.
      if (pagoItems.metodoPago !== "efectivo") window.dispatchEvent(new Event("verificacion-banco:revisar"));
      setModalPagarItemsAbierto(false);
      setCantidadesSeleccionadas({});
      const sufijoAlertas = resultado.alertasInventario.length > 0 ? ` ${resultado.alertasInventario.join(" ")}` : "";
      setMensaje(
        (resultado.ordenCerrada
          ? `Productos cobrados. Total: ${formatMoney(resultado.total)} — la cuenta quedó cerrada.`
          : resultado.pendienteEntrega
            ? `Productos cobrados. Total: ${formatMoney(resultado.total)} — falta confirmar la entrega del pedido.`
            : `Productos cobrados. Total: ${formatMoney(resultado.total)} — la mesa sigue abierta.`) + sufijoAlertas,
      );
      setPreguntaFacturaOrdenId(ordenSeleccionadaId);
      if (resultado.ordenCerrada) {
        setDetalle(null);
        setOrdenSeleccionadaId(null);
      } else {
        await refrescarDetalle();
      }
      await cargarOrdenes();
    } catch (err) {
      setErrorItems(err instanceof ApiError ? err.message : "No se pudo cobrar los productos seleccionados");
    } finally {
      setCobrandoItems(false);
    }
  }

  // El descuento se aplica ANTES de elegir método de pago: el selector y la
  // calculadora de vuelta siempre trabajan contra el total ya descontado.
  const totalConDescuento = detalle ? detalle.total * (1 - descuentoPorcentaje / 100) : 0;
  // Propina: un solo valor sobre el total de la cuenta (ya con descuento
  // aplicado), sin importar si se divide o no — nunca entra a la validación
  // de mixto en la cuenta DIVIDIDA (ahí cada parte sigue sumando solo su
  // propio subtotal) ni al total que ve Caja General, es dinero aparte del
  // mesero. En el cobro SIMPLE mixto sí hay que tenerla en cuenta al validar
  // efectivo+banco (ver pagoMixtoInvalido): lo que el cliente entrega de
  // verdad incluye la propina, el backend ya separa esa parte antes de
  // registrar el ingreso en Caja General (migao.service.ts::calcularTotalesPorMetodo).
  const propinaMonto =
    propinaPorcentaje === 0
      ? 0
      : propinaPorcentaje === null
        ? propinaMontoCustom
        : redondearA100(totalConDescuento * (propinaPorcentaje / 100));

  // La propina se reparte SIEMPRE en la misma proporción efectivo/banco en la
  // que de verdad se pagó la cuenta (lo calcula el backend, ver
  // migao.service.ts::calcularTotalesPorMetodo) — cubre pago simple puro,
  // simple mixto y cuenta dividida con partes de cualquier método. Solo
  // queda a elección manual del cajero cuando es "administrativo": ahí no
  // hay un pago real del que derivar la proporción.
  const propinaEsAutomatica = !esAdministrativo;

  const pagoMixtoInvalido =
    !esAdministrativo &&
    pago.metodoPago === "mixto" &&
    detalle !== null &&
    Math.abs(pago.montoEfectivo + pago.montoBanco - (totalConDescuento + propinaMonto)) > 0.01;

  // Cuánto de este cobro va en efectivo de verdad — mismo cálculo que el
  // `aPagar` de la CalculadoraVuelta de abajo, reutilizado acá para poder
  // exigir "Recibí" antes de dejar cobrar (backend también lo valida, ver
  // migao.service.ts::exigirMontoRecibidoEfectivo).
  const montoEnEfectivoSimple =
    esAdministrativo || pago.metodoPago === "banco"
      ? 0
      : pago.metodoPago === "mixto"
        ? pago.montoEfectivo
        : montoEfectivoRequerido(pago, totalConDescuento) + propinaMonto;
  const faltaMontoRecibido = montoEnEfectivoSimple > 0 && montoRecibido < montoEnEfectivoSimple;
  const faltaReferencia = !esAdministrativo && faltaReferenciaBanco(pago);

  /** Trae la factura recién generada y la ofrece para imprimir de una vez —
   *  si falla, solo se avisa aparte, nunca deshace el cobro (ya se cerró). */
  async function abrirFacturaTrasCobro(ordenId: string) {
    try {
      const factura = await migaoApi.obtenerFactura(ordenId);
      setReciboFactura(facturaAReciboProps(factura));
      setErrorFactura(null);
    } catch (err) {
      setErrorFactura(err instanceof ApiError ? err.message : "No se pudo generar la factura para imprimir");
    }
  }

  /** Tras dejar un cobro "listo para verificación": se cierra la vista de cobro sin dejarla minimizada
   *  (la cuenta queda con su ⏳ en la lista y bloqueada en el servidor hasta que llegue la transferencia). */
  function cerrarCobroTrasPendiente(ordenId: string, montoBanco: number, estado: EstadoPendiente) {
    descartar(ordenId);
    setMensaje(
      yaRegistradoORevision(estado)
        ? AVISO_YA_REGISTRADO
        : `⏳ Esperando la transferencia de ${formatMoney(montoBanco)}. La factura se imprime después desde el historial.`,
    );
    setDetalle(null);
    setOrdenSeleccionadaId(null);
    reiniciarDivision();
  }

  async function cerrarYCobrar() {
    if (!ordenSeleccionadaId || pagoMixtoInvalido || faltaMontoRecibido || faltaReferencia) return;
    setCobrando(true);
    setError(null);
    setMensaje(null);
    try {
      const pagoConRecibido = esAdministrativo
        ? ({ metodoPago: "administrativo" } as const)
        : { ...pago, montoRecibidoEfectivo: montoEnEfectivoSimple > 0 ? montoRecibido : undefined };
      const descuentoCierre = descuentoPorcentaje > 0 ? descuentoPorcentaje : undefined;
      const propinaCierre = propinaMonto > 0 ? { propina: propinaMonto, propinaPorcentaje, propinaMetodoPago } : undefined;
      const montoBancoCierre = esAdministrativo ? 0 : montoBancoDe(pago, totalConDescuento + propinaMonto);
      if (verificacionActiva && montoBancoCierre > 0) {
        // Parte por banco: queda "listo para verificación" y se cobra al llegar la transferencia.
        const pendienteCierre = await crearPendienteConClavero(clavero, `cerrar:${ordenSeleccionadaId}`, {
          tipo: "migao_cerrar",
          referenciaId: ordenSeleccionadaId,
          payload: { dividir: false, ...pagoConRecibido, descuentoPorcentaje: descuentoCierre, ...propinaCierre },
          montoBanco: montoBancoCierre,
        });
        cerrarCobroTrasPendiente(ordenSeleccionadaId, montoBancoCierre, pendienteCierre.estado);
        await cargarOrdenes();
        return;
      }
      const resultado = await migaoApi.cerrarOrden(ordenSeleccionadaId, pagoConRecibido, descuentoCierre, propinaCierre);
      const sufijoAlertas =
        resultado.alertasInventario.length > 0 ? ` ${resultado.alertasInventario.join(" ")}` : "";
      if (!esAdministrativo && pago.metodoPago !== "efectivo") window.dispatchEvent(new Event("verificacion-banco:revisar"));
      setMensaje(`Orden cobrada y cerrada. Total: ${formatMoney(resultado.total)}${sufijoAlertas}`);
      setPreguntaFacturaOrdenId(ordenSeleccionadaId);
      setDetalle(null);
      setOrdenSeleccionadaId(null);
      await cargarOrdenes();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cerrar la orden");
    } finally {
      setCobrando(false);
    }
  }

  async function confirmarEntregaDomicilio() {
    if (!ordenSeleccionadaId) return;
    setConfirmandoEntrega(true);
    setError(null);
    try {
      await migaoApi.confirmarEntregaDomicilio(ordenSeleccionadaId);
      setMensaje("Entrega confirmada. La mesa quedó libre.");
      setDetalle(null);
      setOrdenSeleccionadaId(null);
      await cargarOrdenes();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo confirmar la entrega");
    } finally {
      setConfirmandoEntrega(false);
    }
  }

  // Ya no se puede iniciar desde acá (se quitó "Dividir cuenta"/"Pago
  // parcial") — solo queda true si la orden ya traía un cobro de este tipo
  // en marcha de antes (ver seleccionarOrden), para poder terminarlo.
  const usarMotorNuevo = cuenta !== null;

  // Cuánto falta de esta parte en total (mesa + carrito de tienda vinculado,
  // si tiene) — el abono de una parte paga los dos a la vez, repartidos
  // proporcionalmente por el backend (ver registrarAbono).
  function pendienteCombinado(parte: CuentaDetalle["partes"][number]) {
    return parte.pendiente + (parte.tienda?.pendiente ?? 0);
  }

  async function recargarCuenta() {
    if (!ordenSeleccionadaId) return;
    setCuenta(await migaoApi.obtenerCuenta(ordenSeleccionadaId));
  }

  const [quitandoTiendaDe, setQuitandoTiendaDe] = useState<string | null>(null);
  const [confirmandoQuitarTiendaDe, setConfirmandoQuitarTiendaDe] = useState<string | null>(null);
  async function quitarCompraTienda(parteId: string) {
    setQuitandoTiendaDe(parteId);
    setError(null);
    try {
      await migaoApi.quitarCarritoTienda(parteId);
      await recargarCuenta();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo quitar el carrito de tienda");
    } finally {
      setQuitandoTiendaDe(null);
    }
  }

  // Única puerta HOY para entrar al motor de pago parcial/cuenta dividida
  // desde una mesa que arranca sin cobro — sirve igual para dividir entre
  // varios comensales (numPartes>1, no cubierto por este botón) y para una
  // sola parte (pagar el total completo, pero por este motor en vez del
  // cobro simple — necesario, por ejemplo, para poder agregar productos de
  // la tienda: ver docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md,
  // hallazgo I5 de la revisión final — antes de este botón no había ninguna
  // forma de llegar a esta pantalla desde una mesa nueva).
  const [iniciandoCobroPartes, setIniciandoCobroPartes] = useState(false);
  async function iniciarCobroConPartes() {
    if (!ordenSeleccionadaId) return;
    setIniciandoCobroPartes(true);
    setError(null);
    try {
      const cuentaNueva = await migaoApi.iniciarCobro(
        ordenSeleccionadaId,
        { modo: "igual", numPartes: 1 },
        descuentoPorcentaje > 0 ? descuentoPorcentaje : undefined,
      );
      setCuenta(cuentaNueva);
      // Un solo clic: ya que se inició el cobro, abre de una vez el panel
      // para agregar productos de la tienda (no hace falta un segundo clic).
      const primeraParte = cuentaNueva.partes[0];
      if (primeraParte) setParteCarritoTiendaId(primeraParte.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo iniciar el cobro");
    } finally {
      setIniciandoCobroPartes(false);
    }
  }

  // Se resincroniza cada vez que cambia `cuenta` (partes recién creadas, o
  // pendiente ya actualizado tras un abono) — conserva lo que el cajero ya
  // haya escrito si sigue siendo válido (no supera el nuevo pendiente); si
  // no, prellena con el pendiente completo y la propina repartida por igual
  // (atajo por defecto, sigue editable por abono).
  useEffect(() => {
    if (!cuenta) return;
    setAbonoForms((actual) => {
      const nuevo: typeof actual = {};
      const propinaPorParte = cuenta.partes.length > 0 ? Math.round((propinaMonto / cuenta.partes.length) * 100) / 100 : 0;
      for (const parte of cuenta.partes) {
        const previo = actual[parte.id];
        const pendienteTotal = pendienteCombinado(parte);
        // Con tienda pendiente ya no se permite pago parcial (ver
        // registrarAbono en el backend). Con una sola parte tampoco hay nada
        // que "dividir" — se fuerza el monto completo en los dos casos,
        // ignorando lo que el cajero haya escrito antes; solo queda editable
        // cuando de verdad hay varias partes (varios comensales).
        const tieneTiendaPendiente = (parte.tienda?.pendiente ?? 0) > 0.01;
        const pagoUnico = tieneTiendaPendiente || cuenta.partes.length === 1;
        nuevo[parte.id] =
          previo && previo.montoPagarAhora <= pendienteTotal && !pagoUnico
            ? previo
            : {
                pago: previo?.pago ?? { metodoPago: "efectivo" },
                montoPagarAhora: pendienteTotal,
                propina: previo?.propina ?? propinaPorParte,
                montoRecibido: previo?.montoRecibido ?? 0,
              };
      }
      return nuevo;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cuenta]);

  // Con una sola parte no hay nada que "repartir" — toda la propina elegida
  // arriba (¿Agregar propina (servicio)?) es de esa parte, siempre. El efecto
  // de arriba solo resincroniza cuando cambia `cuenta` (no cuando cambia la
  // propina elegida), así que sin esto el selector de propina no actualizaba
  // nada hasta el próximo abono/recarga — hallazgo real de uso.
  useEffect(() => {
    if (!cuenta || cuenta.partes.length !== 1) return;
    const parte = cuenta.partes[0];
    setAbonoForms((actual) => {
      if (!actual[parte.id] || actual[parte.id].propina === propinaMonto) return actual;
      return { ...actual, [parte.id]: { ...actual[parte.id], propina: propinaMonto } };
    });
  }, [propinaMonto, cuenta]);

  function actualizarAbonoForm(
    parteId: string,
    cambios: Partial<{ pago: MetodoPagoValor; montoPagarAhora: number; propina: number; montoRecibido: number }>,
  ) {
    setAbonoForms((actual) => ({ ...actual, [parteId]: { ...actual[parteId], ...cambios } }));
  }

  /** Atajo: reparte la propina total elegida arriba por igual entre TODAS las
   *  partes — solo prellena, cada abono la sigue pudiendo editar después. */
  function repartirPropinaIgual() {
    if (!cuenta || cuenta.partes.length === 0) return;
    const porParte = Math.round((propinaMonto / cuenta.partes.length) * 100) / 100;
    setAbonoForms((actual) => {
      const nuevo = { ...actual };
      for (const parte of cuenta.partes) nuevo[parte.id] = { ...nuevo[parte.id], propina: porParte };
      return nuevo;
    });
  }

  /** Atajo: le asigna la propina COMPLETA a una sola parte, deja las demás en 0. */
  function asignarPropinaCompletaA(parteId: string) {
    if (!cuenta) return;
    setAbonoForms((actual) => {
      const nuevo = { ...actual };
      for (const parte of cuenta.partes) nuevo[parte.id] = { ...nuevo[parte.id], propina: parte.id === parteId ? propinaMonto : 0 };
      return nuevo;
    });
  }

  // Con tienda pendiente, el cobro de esa(s) parte(s) se mueve al panel de
  // abajo (combinado con el carrito) — ver panelInferior más abajo.
  const hayParteConTiendaPendiente = cuenta?.partes.some((p) => (p.tienda?.pendiente ?? 0) > 0.01) ?? false;

  const algunAbonoMixtoInvalido = cuenta
    ? cuenta.partes.some((parte) => {
        const form = abonoForms[parte.id];
        if (!form || form.pago.metodoPago !== "mixto") return false;
        return Math.abs(form.pago.montoEfectivo + form.pago.montoBanco - (form.montoPagarAhora + form.propina)) > 0.01;
      })
    : false;
  const totalAPagarAhora = Object.values(abonoForms).reduce((acc, f) => acc + f.montoPagarAhora, 0);

  // Mismo cálculo que el `aPagar` de la CalculadoraVuelta de cada parte, para
  // poder exigir "Recibí" antes de dejar registrar el/los abono(s).
  function montoEnEfectivoDeAbono(form: { pago: MetodoPagoValor; montoPagarAhora: number; propina: number }) {
    if (form.pago.metodoPago === "banco") return 0;
    if (form.pago.metodoPago === "mixto") return form.pago.montoEfectivo;
    return montoEfectivoRequerido(form.pago, form.montoPagarAhora) + form.propina;
  }
  const algunAbonoSinMontoRecibido = cuenta
    ? cuenta.partes.some((parte) => {
        const form = abonoForms[parte.id];
        if (!form || form.montoPagarAhora <= 0) return false;
        const montoEnEfectivo = montoEnEfectivoDeAbono(form);
        return montoEnEfectivo > 0 && form.montoRecibido < montoEnEfectivo;
      })
    : false;

  const algunAbonoSinReferencia = cuenta
    ? cuenta.partes.some((parte) => {
        const form = abonoForms[parte.id];
        return Boolean(form && form.montoPagarAhora > 0 && faltaReferenciaBanco(form.pago));
      })
    : false;

  /** Registra un abono por cada parte que tenga algo que pagar ahora — puede
   *  ser el pago completo de todas (cierra la orden) o parcial de alguna(s)
   *  (la orden queda en 'pagando' hasta el próximo abono). */
  // Cierre administrativo del cobro en curso (Root/Super Root): dos pasos
  // (confirmar) porque no se puede deshacer desde acá.
  const [confirmandoAdministrativo, setConfirmandoAdministrativo] = useState(false);
  const [propinaAdministrativa, setPropinaAdministrativa] = useState(0);

  async function cerrarCobroAdministrativo() {
    if (!ordenSeleccionadaId || !cuenta) return;
    setCobrando(true);
    setError(null);
    setMensaje(null);
    try {
      const cuentaActual = await migaoApi.cerrarCobroAdministrativo(ordenSeleccionadaId, {
        propina:
          propinaAdministrativa > 0
            ? { monto: propinaAdministrativa, porcentaje: propinaPorcentaje, metodoPago: propinaMetodoPago }
            : undefined,
      });
      setCuenta(cuentaActual);
      const alertas = cuentaActual.alertasInventario ?? [];
      const sufijoAlertas = alertas.length > 0 ? ` ${alertas.join(" ")}` : "";
      setMensaje(`Cuenta cerrada como pago administrativo (no entra a Caja General).${sufijoAlertas}`);
      setPreguntaFacturaOrdenId(ordenSeleccionadaId);
      setPartesTiendaParaFactura(cuentaActual.partes.filter((p) => p.tienda?.estado === "completada").map((p) => p.id));
      setDetalle(null);
      setOrdenSeleccionadaId(null);
      setConfirmandoAdministrativo(false);
      reiniciarDivision();
      await cargarOrdenes();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo cerrar la cuenta como pago administrativo");
    } finally {
      setCobrando(false);
    }
  }

  async function registrarPagos() {
    if (!ordenSeleccionadaId || !cuenta || algunAbonoSinMontoRecibido || algunAbonoSinReferencia) return;
    setCobrando(true);
    setError(null);
    setMensaje(null);
    try {
      let cuentaActual = cuenta;
      let huboBanco = false;
      const totalAbono = (f: { montoPagarAhora: number; propina: number }) => f.montoPagarAhora + f.propina;
      // Solo una parte por banco a la vez, y sola: cada transferencia espera su propio pendiente y
      // la cuenta queda bloqueada mientras tanto (el efectivo se cobra antes).
      const partesBanco = verificacionActiva
        ? cuenta.partes.filter((parte) => {
            const f = abonoForms[parte.id];
            return f && f.montoPagarAhora > 0 && montoBancoDe(f.pago, totalAbono(f)) > 0;
          })
        : [];
      if (partesBanco.length > 1) {
        setError("Con varias transferencias, cobra cada parte por separado");
        return;
      }
      if (
        partesBanco.length === 1 &&
        cuenta.partes.some((parte) => parte !== partesBanco[0] && (abonoForms[parte.id]?.montoPagarAhora ?? 0) > 0)
      ) {
        setError("Cobra primero las partes en efectivo");
        return;
      }
      let pendienteCreado: number | null = null;
      // El peor estado de los pendientes del abono (registrado/revisar = ya estaba hecho).
      let estadoPendiente: EstadoPendiente = "esperando";
      for (const parte of cuenta.partes) {
        const form = abonoForms[parte.id];
        if (!form || form.montoPagarAhora <= 0) continue;
        const propinaInput = form.propina > 0 ? { monto: form.propina, porcentaje: propinaPorcentaje } : undefined;
        const montoEnEfectivo = montoEnEfectivoDeAbono(form);
        const montoRecibidoEfectivo = montoEnEfectivo > 0 ? form.montoRecibido : undefined;
        const input: RegistrarAbonoInput =
          form.pago.metodoPago === "mixto"
            ? {
                metodoPago: "mixto",
                montoEfectivo: form.pago.montoEfectivo,
                montoBanco: form.pago.montoBanco,
                propina: propinaInput,
                montoRecibidoEfectivo,
                ...referenciaBancoPayload(form.pago),
              }
            : {
                metodoPago: form.pago.metodoPago,
                monto: form.montoPagarAhora,
                propina: propinaInput,
                montoRecibidoEfectivo,
                ...referenciaBancoPayload(form.pago),
              };
        const montoBancoAbono = montoBancoDe(form.pago, totalAbono(form));
        if (partesBanco.includes(parte)) {
          const pendienteAbono = await crearPendienteConClavero(clavero, `abono:${parte.id}`, {
            tipo: "migao_abono",
            referenciaId: parte.id,
            payload: input,
            montoBanco: montoBancoAbono,
          });
          pendienteCreado = montoBancoAbono;
          if (yaRegistradoORevision(pendienteAbono.estado)) estadoPendiente = pendienteAbono.estado;
          continue;
        }
        cuentaActual = await migaoApi.registrarAbono(parte.id, input);
        if (form.pago.metodoPago !== "efectivo") huboBanco = true;
      }
      if (pendienteCreado !== null) {
        cerrarCobroTrasPendiente(ordenSeleccionadaId, pendienteCreado, estadoPendiente);
        await cargarOrdenes();
        return;
      }
      if (huboBanco) window.dispatchEvent(new Event("verificacion-banco:revisar"));
      setCuenta(cuentaActual);
      if (cuentaActual.ordenEstado === "cerrada") {
        const alertas = cuentaActual.alertasInventario ?? [];
        const sufijoAlertas = alertas.length > 0 ? ` ${alertas.join(" ")}` : "";
        setMensaje(`Orden cobrada y cerrada. Total: ${formatMoney(Number(cuentaActual.venta.total))}${sufijoAlertas}`);
        setPreguntaFacturaOrdenId(ordenSeleccionadaId);
        setPartesTiendaParaFactura(
          cuentaActual.partes.filter((p) => p.tienda?.estado === "completada").map((p) => p.id),
        );
        setDetalle(null);
        setOrdenSeleccionadaId(null);
        reiniciarDivision();
      } else {
        const pendienteTotal = cuentaActual.partes.reduce((acc, p) => acc + p.pendiente, 0);
        setMensaje(`Quedó pendiente ${formatMoney(pendienteTotal)} — la mesa sigue abierta hasta completarlo.`);
      }
      await cargarOrdenes();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo registrar el pago");
    } finally {
      setCobrando(false);
    }
  }

  // Cobros por banco esperando transferencia (míos + los del estado general si hay permiso).
  const pendientesActivos = (() => {
    const porId = new Map<number, PendienteVista>();
    for (const p of [...(estadoBanco?.pendientes ?? []), ...chipsPendientes]) {
      if (p.estado === "esperando" || p.estado === "registrando") porId.set(p.id, p);
    }
    return [...porId.values()].filter((p) => p.tipo.startsWith("migao_"));
  })();
  const pendienteDeLaOrden = (ordenId: string) => pendientesActivos.find((p) => p.ordenId === ordenId);

  // "Editar" un cobro en revisar: se cancela el pendiente (queda desbloqueada) y se abre la cuenta para cobrarla de nuevo.
  // El pendiente a editar espera a que carguen las órdenes para poder abrir la cuenta.
  const [edicionEnEspera, setEdicionEnEspera] = useState<PendienteVista | null>(null);
  useEdicionPendiente(["migao_cerrar", "migao_items", "migao_abono"], setEdicionEnEspera);
  useEffect(() => {
    if (!edicionEnEspera || loading) return;
    const p = edicionEnEspera;
    setEdicionEnEspera(null);
    void (async () => {
      try {
        await cancelarPendiente(p.id, "Editado para volver a cobrar");
        if (p.ordenId) await seleccionarOrden(p.ordenId);
        setAvisoPendiente("Se canceló el pendiente; vuelve a cobrar la cuenta");
        setMensaje("Se canceló el pendiente; vuelve a cobrar la cuenta");
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "No se pudo cancelar el pendiente");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edicionEnEspera, loading]);

  // ¿Qué haría cada botón? Si crearía un cobro pendiente, se llama "Listo para verificación".
  const cierreEsPendiente =
    verificacionActiva && !esAdministrativo && montoBancoDe(pago, totalConDescuento + propinaMonto) > 0;
  const itemsEsPendiente =
    verificacionActiva && montoBancoDe(pagoItems, totalSeleccionados + propinaItemsMonto) > 0;
  const abonoEsPendiente =
    verificacionActiva &&
    (cuenta?.partes.some((parte) => {
      const f = abonoForms[parte.id];
      return Boolean(f && f.montoPagarAhora > 0 && montoBancoDe(f.pago, f.montoPagarAhora + f.propina) > 0);
    }) ?? false);

  const ordenActual = ordenes.find((o) => o.id === ordenSeleccionadaId);
  const pendienteActual = ordenSeleccionadaId ? pendienteDeLaOrden(ordenSeleccionadaId) : undefined;
  const mostrarCobro = ordenSeleccionadaId !== null;
  // Las órdenes de una mesa de Talleres nunca deben poder cobrarse por el
  // flujo normal de Migao (cerrarOrden/pagarItems) — ese dinero ya se cobró
  // aparte por Caja y se cierra con cerrarOrdenSinCobro desde el módulo
  // talleres. Se filtran acá (en vez de en el fetch) porque ordenes también
  // alimenta ordenActual arriba, que no necesita este filtro: nunca se
  // selecciona una orden que no esté en esta lista.
  const ordenesVisibles = ordenes.filter((o) => !o.mesa_es_taller);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold text-brand-green-700 dark:text-brand-vanilla">Caja Migao</h1>
          {puedeAdministrativo && !mostrarCobro && (
            <>
              <Link
                to="/migao/historial"
                className="rounded-md border border-brand-vanilla-dark px-2 py-1 text-xs font-medium text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
              >
                🧾 Historial
              </Link>
              <Link
                to="/migao/propinas"
                className="rounded-md border border-brand-vanilla-dark px-2 py-1 text-xs font-medium text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
              >
                💵 Propinas
              </Link>
            </>
          )}
        </div>
        <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
          Cobro de mesas/órdenes. Cerrar o cancelar una orden es una acción exclusiva del rol Cajero.
        </p>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {mensaje && <p className="text-sm text-brand-green-700 dark:text-brand-vanilla">{mensaje}</p>}
      {errorFactura && <p className="text-sm text-amber-700 dark:text-amber-400">⚠ {errorFactura}</p>}

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium text-brand-green-700 dark:text-brand-vanilla">
              Órdenes abiertas {ordenesVisibles.length > 0 && <span className="text-brand-ink/50">({ordenesVisibles.length})</span>}
            </h2>
            <div className="flex rounded-lg border border-brand-vanilla-dark p-1 dark:border-brand-green-700">
              {(["lista", "plano"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setVistaOrdenes(v)}
                  className={`rounded-md px-3 py-1 text-sm font-medium capitalize transition-colors ${
                    vistaOrdenes === v
                      ? "bg-brand-green-600 text-white"
                      : "text-brand-ink/70 hover:bg-brand-green-50 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
                  }`}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <p className="rounded-lg border border-brand-vanilla-dark p-8 text-center text-brand-ink/60 dark:border-brand-green-700">
              Cargando...
            </p>
          ) : vistaOrdenes === "plano" ? (
            <div className="flex flex-col gap-6">
              {AREAS_MESA.map((area) => (
                <div
                  key={area.valor}
                  className={`flex flex-col gap-2 rounded-lg border-l-8 p-2 ${area.colorBorde} ${area.colorFondo}`}
                >
                  <h3 className={`text-base font-bold ${area.colorTexto}`}>
                    <span aria-hidden>{area.icon}</span> {area.label}
                  </h3>
                  <FloorPlanCanvas
                    mesas={combinarMesasConOrdenes(
                      mesasLayout.filter((m) => m.piso === area.valor && m.activo && !m.es_taller),
                      ordenesVisibles,
                    )}
                    modo="ver"
                    onSeleccionar={(_mesa, orden) => orden && seleccionarOrden(orden.id)}
                  />
                </div>
              ))}
            </div>
          ) : ordenesVisibles.length === 0 ? (
            <p className="rounded-lg border border-brand-vanilla-dark p-8 text-center text-brand-ink/60 dark:border-brand-green-700">
              No hay órdenes abiertas.
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {ordenesVisibles.map((o) => {
                const estadoCocina = estadoAgregadoOrden(o.id, itemsActivos);
                const area = areaDeMesa(o.mesa_piso);
                return (
                  <button
                    key={o.id}
                    onClick={() => seleccionarOrden(o.id)}
                    className={`rounded-lg p-4 text-left transition-colors hover:brightness-95 dark:hover:brightness-125 ${
                      estadoCocina
                        ? BORDE_POR_ESTADO[estadoCocina]
                        : area
                          ? `border-4 ${area.colorBorde}`
                          : "border-2 border-brand-vanilla-dark dark:border-brand-green-700"
                    } ${area?.colorFondo ?? ""}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 text-lg font-semibold text-brand-ink dark:text-brand-vanilla">
                        Mesa {o.mesa_numero ?? "—"}
                        {area && <span className={`text-sm font-bold ${area.colorTexto}`}> ({area.label})</span>}
                        {o.nombre && (
                          <span className="ml-1 text-sm font-semibold italic text-brand-green-700 dark:text-brand-vanilla">
                            "{o.nombre}"
                          </span>
                        )}
                      </div>
                      {estadoCocina && (
                        <span
                          className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${BADGE_POR_ESTADO[estadoCocina]}`}
                        >
                          {ETIQUETA_POR_ESTADO[estadoCocina]}
                        </span>
                      )}
                    </div>
                    {o.estado === "pagando" &&
                      (() => {
                        // "Pago parcial" solo si de verdad ya se pagó algo —
                        // iniciarCobro pasa la orden a 'pagando' de una vez
                        // (para que esta pantalla la muestre), así que recién
                        // abierta (ej. tras "Agregar compra de la tienda")
                        // todavía no se pagó nada: decirle "pago parcial" ahí
                        // es confuso, no es un pago a medias, es el cobro
                        // recién empezando.
                        const pendiente = Number(o.pendiente_cobro);
                        const yaHuboPago = Number(o.total) - pendiente > 0.01;
                        return (
                          <div
                            className={`mt-1 inline-block rounded-full px-2 py-0.5 text-xs font-bold text-white ${
                              yaHuboPago ? "bg-amber-500" : "bg-sky-600"
                            }`}
                          >
                            {yaHuboPago
                              ? `Pago parcial — falta ${formatMoney(pendiente)}`
                              : `Cobro en curso — ${formatMoney(pendiente)} por cobrar`}
                          </div>
                        );
                      })()}
                    {pendienteDeLaOrden(o.id) && (
                      <div className="mt-1 inline-block rounded-full bg-amber-500 px-2 py-0.5 text-xs font-bold text-white">
                        ⏳ Esperando transferencia {formatMoney(pendienteDeLaOrden(o.id)!.montoBanco)}
                      </div>
                    )}
                    {o.estado === "pendiente_entrega" && (
                      <div className="mt-1 inline-block rounded-full bg-purple-600 px-2 py-0.5 text-xs font-bold text-white">
                        Pendiente confirmación de entrega
                      </div>
                    )}
                    <div className="text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                      {o.mesero_nombre && <span>Mesero: {o.mesero_nombre} · </span>}
                      {o.cliente_nombre && <span>Cliente: {o.cliente_nombre} · </span>}
                      Total {formatMoney(o.total)}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
      </div>

      {mostrarCobro && (
        <Modal
          titulo={ordenActual ? `Mesa ${ordenActual.mesa_numero ?? "—"}` : "Cobro"}
          onCerrar={minimizarActual}
          ancho="sm:w-[760px]"
          accionExtra={
            <button
              onClick={minimizarActual}
              className="rounded-md px-2 py-1 text-sm font-medium text-brand-green-700 hover:bg-brand-green-50 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
            >
              ➖ Minimizar
            </button>
          }
        >
        <div className="flex flex-col gap-4">
          <h2 className="-mt-2 flex items-center gap-2 text-lg font-semibold text-brand-green-700 dark:text-brand-vanilla">
            <span className="flex flex-wrap items-center gap-2">
              {ordenActual?.mesero_nombre && (
                <span className="text-sm font-normal text-brand-ink/60 dark:text-brand-vanilla/60">
                  Mesero: {ordenActual.mesero_nombre}
                </span>
              )}
              {ordenActual?.nombre && (
                <span className="text-sm font-semibold italic text-brand-green-700 dark:text-brand-vanilla">
                  "{ordenActual.nombre}"
                </span>
              )}
            </span>
            {ordenActual && (
              <button
                onClick={() => setNombreAbierto(true)}
                aria-label="Editar nombre de la cuenta"
                title="Editar nombre de la cuenta"
                className="rounded-md px-1.5 py-1 text-sm text-brand-ink/60 hover:bg-brand-green-50 dark:text-brand-vanilla/60 dark:hover:bg-brand-green-700/40"
              >
                ✏️
              </button>
            )}
          </h2>

          {pendienteActual && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span>
                ⏳ Esperando la transferencia de {formatMoney(pendienteActual.montoBanco)}. La cuenta está bloqueada
                hasta que llegue o se cancele el pendiente.
              </span>
              <button
                disabled={cancelandoPendiente}
                onClick={async () => {
                  setCancelandoPendiente(true);
                  setError(null);
                  try {
                    await cancelarPendiente(pendienteActual.id);
                  } catch (err) {
                    setError(err instanceof ApiError ? err.message : "No se pudo cancelar el pendiente");
                  } finally {
                    setCancelandoPendiente(false);
                  }
                }}
                className="rounded-md border border-amber-600 px-2 py-1 text-xs font-semibold hover:bg-amber-100 disabled:opacity-60"
              >
                Cancelar pendiente
              </button>
            </div>
          )}
          {avisoPendiente && <p className="text-sm text-brand-green-700 dark:text-brand-vanilla">{avisoPendiente}</p>}

          {!detalle ? (
            <p className="text-sm text-brand-ink/60">Cargando detalle...</p>
          ) : detalle.orden.estado === "pendiente_entrega" ? (
            // Mesa de domicilio ya cobrada: no hay nada más que pagar, solo
            // falta que Caja confirme que el pedido salió/llegó para cerrar
            // la mesa de verdad (ver cerrarOrdenEstado en el repositorio).
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                {detalle.items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700"
                  >
                    <div className="flex-1 text-base font-medium text-brand-ink dark:text-brand-vanilla">
                      {formatCantidad(item.cantidad)}× {item.producto_nombre}
                    </div>
                    <span className="text-base font-semibold text-brand-ink dark:text-brand-vanilla">
                      {formatMoney(item.subtotal)}
                    </span>
                  </div>
                ))}
              </div>
              <p className="rounded-md bg-purple-50 px-3 py-2 text-sm text-purple-700 dark:bg-purple-950/30 dark:text-purple-300">
                Este pedido ya se cobró (total {formatMoney(detalle.total)}). Falta confirmar que se entregó para
                cerrar la mesa.
              </p>
              {error && <p className="text-sm text-red-600">{error}</p>}
              <button
                onClick={confirmarEntregaDomicilio}
                disabled={confirmandoEntrega}
                className="w-full rounded-md bg-brand-green-700 px-3 py-3 text-base font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
              >
                {confirmandoEntrega ? "Confirmando..." : "Confirmar entrega de pedido"}
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                {detalle.items.map((item) => {
                  const cobrable = item.estado !== "cancelado" && !item.venta_id;
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center justify-between gap-2 rounded-lg border p-3 ${
                        item.es_para_llevar
                          ? "border-amber-400 bg-amber-50 dark:border-amber-600 dark:bg-amber-950/20"
                          : "border-brand-vanilla-dark dark:border-brand-green-700"
                      }`}
                    >
                      {cobrable && (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setCantidadesSeleccionadas((actual) => {
                                const nueva = Math.max(0, (actual[item.id] ?? 0) - 1);
                                const copia = { ...actual };
                                if (nueva <= 0) delete copia[item.id];
                                else copia[item.id] = nueva;
                                return copia;
                              })
                            }
                            disabled={(cantidadesSeleccionadas[item.id] ?? 0) <= 0}
                            className="flex h-7 w-7 items-center justify-center rounded-md border border-brand-vanilla-dark text-base font-bold leading-none text-brand-ink disabled:opacity-30 dark:border-brand-green-700 dark:text-brand-vanilla"
                            aria-label={`Quitar una unidad de ${item.producto_nombre} de la selección`}
                          >
                            −
                          </button>
                          <span className="w-5 text-center text-sm font-semibold tabular-nums text-brand-ink dark:text-brand-vanilla">
                            {cantidadesSeleccionadas[item.id] ?? 0}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setCantidadesSeleccionadas((actual) => ({
                                ...actual,
                                [item.id]: Math.min(Number(item.cantidad), (actual[item.id] ?? 0) + 1),
                              }))
                            }
                            disabled={(cantidadesSeleccionadas[item.id] ?? 0) >= Number(item.cantidad)}
                            className="flex h-7 w-7 items-center justify-center rounded-md border border-brand-vanilla-dark text-base font-bold leading-none text-brand-ink disabled:opacity-30 dark:border-brand-green-700 dark:text-brand-vanilla"
                            aria-label={`Agregar una unidad de ${item.producto_nombre} a la selección`}
                          >
                            +
                          </button>
                        </div>
                      )}
                      <div className="flex-1">
                        <div className="text-base font-medium text-brand-ink dark:text-brand-vanilla">
                          {item.es_para_llevar && "🥡 "}
                          {formatCantidad(item.cantidad)}× {item.producto_nombre}
                        </div>
                        <div className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                          {formatMoney(item.precio_unitario)} c/u
                        </div>
                        {item.observaciones && (
                          <div className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                            ⚠ {item.observaciones}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-3">
                        {item.venta_id ? (
                          <span className="rounded-full bg-brand-green-600 px-2 py-0.5 text-xs font-bold text-white">
                            ✓ Pagado
                          </span>
                        ) : (
                          <EstadoBadge estado={item.estado} />
                        )}
                        <span className="text-base font-semibold text-brand-ink dark:text-brand-vanilla">
                          {formatMoney(item.subtotal)}
                        </span>
                        {cobrable && (
                          <button
                            type="button"
                            onClick={() => setItemEditando(item)}
                            aria-label={`Editar ${item.producto_nombre}`}
                            title="Editar cantidad o quitar"
                            className="rounded-md border border-brand-vanilla-dark px-2 py-1 text-sm dark:border-brand-green-700"
                          >
                            ✏️
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {cantidadTotalSeleccionada > 0 && (
                <div className="flex items-center justify-between gap-2 rounded-lg border-2 border-brand-green-600 bg-brand-green-50 px-3 py-2 dark:bg-brand-green-700/20">
                  <span className="text-sm font-medium text-brand-green-700 dark:text-brand-vanilla">
                    {cantidadTotalSeleccionada} unidad{cantidadTotalSeleccionada === 1 ? "" : "es"} seleccionada
                    {cantidadTotalSeleccionada === 1 ? "" : "s"} — {formatMoney(totalSeleccionados)}
                  </span>
                  <button
                    onClick={abrirModalPagarItems}
                    className="rounded-md bg-brand-green-700 px-3 py-1.5 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600"
                  >
                    Cobrar seleccionados
                  </button>
                </div>
              )}

              <button
                onClick={() => setModalAbierto("para-llevar")}
                className="w-full rounded-md border border-amber-400 px-3 py-2 text-sm font-medium text-amber-700 hover:bg-amber-50 dark:border-amber-600 dark:text-amber-400 dark:hover:bg-amber-950/30"
              >
                🥡 Agregar para llevar
              </button>
              {cuenta && (
                <p className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                  Esta cuenta ya tiene un cobro en marcha — si editas o quitas un producto (✏️ arriba), el total a
                  cobrar se actualiza solo.
                </p>
              )}

              {detalle.items.some((i) => i.estado === "pendiente" || i.estado === "preparando") && (
                <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
                  Todavía hay productos en cocina sin terminar.
                </p>
              )}

              {propinaDecidida ? (
                <div className="flex flex-col gap-2 rounded-lg bg-brand-green-50 px-4 py-3 dark:bg-brand-green-700/20">
                  {descuentoPorcentaje > 0 && (
                    <div className="flex items-center justify-between text-sm text-brand-ink/60 dark:text-brand-vanilla/60">
                      <span>Sin descuento</span>
                      <span className="line-through">{formatMoney(detalle.total)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-base font-medium text-brand-ink dark:text-brand-vanilla">Total</span>
                    <span className="text-3xl font-bold text-brand-green-700 dark:text-brand-vanilla">
                      {formatMoney(totalConDescuento)}
                    </span>
                  </div>
                  {propinaMonto > 0 && (
                    <>
                      <div className="flex items-center justify-between text-sm text-brand-green-700 dark:text-brand-vanilla">
                        <span>+ Propina{propinaPorcentaje ? ` (${propinaPorcentaje}%)` : ""}</span>
                        <span className="font-semibold">{formatMoney(propinaMonto)}</span>
                      </div>
                      <div className="flex items-center justify-between border-t border-brand-green-600/30 pt-2 dark:border-brand-vanilla/30">
                        <span className="text-base font-medium text-brand-ink dark:text-brand-vanilla">
                          Total a cobrar
                        </span>
                        <span className="text-3xl font-bold text-brand-green-700 dark:text-brand-vanilla">
                          {formatMoney(totalConDescuento + propinaMonto)}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <p className="rounded-lg bg-brand-green-50 px-4 py-3 text-sm text-brand-ink/70 dark:bg-brand-green-700/20 dark:text-brand-vanilla/70">
                  Elige abajo si hay propina o no para ver el total de la cuenta.
                </p>
              )}

              <div className="flex items-center gap-2">
                <label className="text-sm text-brand-ink dark:text-brand-vanilla">Descuento %</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="1"
                  value={descuentoPorcentaje || ""}
                  onChange={(e) => setDescuentoPorcentaje(Math.min(100, Math.max(0, Number(e.target.value))))}
                  placeholder="0"
                  className="w-20 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                />
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-sm text-brand-ink dark:text-brand-vanilla">¿Agregar propina (servicio)?</span>
                <div className="flex flex-wrap gap-2">
                  {([0, 5, 10] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        setPropinaPorcentaje(p);
                        setPropinaDecidida(true);
                      }}
                      className={`rounded-md border-2 px-3 py-1.5 text-sm font-medium ${
                        propinaPorcentaje === p
                          ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                          : "border-brand-vanilla-dark text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/20"
                      }`}
                    >
                      {p === 0 ? "Sin propina" : `${p}%`}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setPropinaPorcentaje(null);
                      setPropinaDecidida(true);
                    }}
                    className={`rounded-md border-2 px-3 py-1.5 text-sm font-medium ${
                      propinaPorcentaje === null
                        ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                        : "border-brand-vanilla-dark text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/20"
                    }`}
                  >
                    Otro valor
                  </button>
                </div>
                {propinaPorcentaje === null && (
                  <input
                    type="number"
                    min={0}
                    step="100"
                    autoFocus
                    value={propinaMontoCustom || ""}
                    onChange={(e) => setPropinaMontoCustom(Math.max(0, Number(e.target.value)))}
                    placeholder="Valor de la propina"
                    className="w-40 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                  />
                )}
                {propinaMonto > 0 &&
                  (propinaEsAutomatica ? (
                    // Se reparte sola según cómo se pague la cuenta (efectivo/banco/mixto/
                    // dividida) — nada que elegir acá, lo calcula el backend.
                    <p className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                      La propina se reparte según el método de pago de la cuenta.
                    </p>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                        Pago administrativo — ¿en qué se recibió la propina?
                      </span>
                      {(["efectivo", "banco"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setPropinaMetodoPago(m)}
                          className={`rounded-md border-2 px-2 py-1 text-xs font-medium capitalize ${
                            propinaMetodoPago === m
                              ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                              : "border-brand-vanilla-dark text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/20"
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  ))}
              </div>

              {!usarMotorNuevo && (
                <button
                  type="button"
                  onClick={iniciarCobroConPartes}
                  disabled={iniciandoCobroPartes}
                  className="w-full rounded-md border border-brand-green-700 px-3 py-2 text-sm font-medium text-brand-green-700 hover:bg-brand-green-50 disabled:opacity-60 dark:border-brand-vanilla dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
                >
                  {iniciandoCobroPartes ? "Iniciando..." : "🛍️ Agregar compra de la tienda"}
                </button>
              )}

              {!usarMotorNuevo ? (
                <>
                  {puedeAdministrativo && (
                    <label className="flex items-center gap-2 text-sm text-brand-ink dark:text-brand-vanilla">
                      <input
                        type="checkbox"
                        checked={esAdministrativo}
                        onChange={(e) => setEsAdministrativo(e.target.checked)}
                        className="h-4 w-4"
                      />
                      Pago administrativo (no cuenta en Caja General)
                    </label>
                  )}

                  {esAdministrativo ? (
                    <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:bg-amber-950/30 dark:text-amber-300">
                      ⚠ Esta cuenta no generará ingreso en Caja General — solo queda en el historial administrativo.
                    </p>
                  ) : (
                    <>
                      <label className="-mb-2 block text-xs font-medium">Método de pago</label>
                      {propinaMonto > 0 && pago.metodoPago === "mixto" && (
                        <p className="-mb-2 text-xs text-amber-700 dark:text-amber-400">
                          Incluye la propina: entre efectivo y banco deben sumar {formatMoney(totalConDescuento + propinaMonto)}.
                        </p>
                      )}
                      <SelectorMetodoPago value={pago} onChange={setPago} totalFijo={totalConDescuento + propinaMonto} />

                      {pago.metodoPago !== "banco" && (
                        <>
                          <CalculadoraVuelta
                            aPagar={montoEnEfectivoSimple}
                            recibido={montoRecibido}
                            onChange={setMontoRecibido}
                            esParteDeMixto={pago.metodoPago === "mixto"}
                          />
                        </>
                      )}
                    </>
                  )}

                  <button
                    onClick={cerrarYCobrar}
                    disabled={cobrando || pagoMixtoInvalido || faltaMontoRecibido || faltaReferencia}
                    className="w-full rounded-md bg-brand-green-700 px-3 py-3 text-base font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
                  >
                    {cobrando ? "Cobrando..." : cierreEsPendiente ? "Listo para verificación" : "Cobrar y cerrar orden"}
                  </button>
                </>
              ) : (
                <div className="flex flex-col gap-4 rounded-lg border border-brand-vanilla-dark p-3 dark:border-brand-green-700">
                  {cuenta && (
                    <>
                      {cuenta.partes.length > 1 && propinaMonto > 0 && (
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-brand-ink/70 dark:text-brand-vanilla/70">Propina:</span>
                          <button
                            type="button"
                            onClick={repartirPropinaIgual}
                            className="rounded-md border border-brand-green-700 px-2 py-1 font-medium text-brand-green-700 dark:border-brand-vanilla dark:text-brand-vanilla"
                          >
                            Repartir por igual
                          </button>
                        </div>
                      )}

                      {cuenta.partes.map((parte) => {
                        const form = abonoForms[parte.id];
                        const pendienteParte = pendienteCombinado(parte);
                        const tieneTiendaPendiente = (parte.tienda?.pendiente ?? 0) > 0.01;
                        // Con una sola parte no hay nada que dividir — el
                        // monto completo se bloquea igual que con tienda
                        // pendiente (pedido explícito: ya no debe poder
                        // modificarse ni "dividirse" la cuenta de la mesa
                        // cuando en realidad solo hay un cliente pagando).
                        const pagoUnico = tieneTiendaPendiente || cuenta.partes.length === 1;
                        return (
                          <div
                            key={parte.id}
                            className={
                              parte.tienda
                                ? "flex flex-col gap-3 rounded-lg border border-purple-400 bg-purple-100/40 p-3 dark:border-purple-500 dark:bg-purple-900/20"
                                : "flex flex-col gap-3 border-t border-brand-vanilla-dark pt-3 dark:border-brand-green-700"
                            }
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-medium text-brand-ink dark:text-brand-vanilla">
                                {parte.tienda ? "🛍️ Compra tienda" : `Parte ${parte.indice}`}
                                {parte.modo === "producto" && parte.unidades.length > 0 && (
                                  <span className="ml-1 text-xs font-normal text-brand-ink/60 dark:text-brand-vanilla/60">
                                    ({parte.unidades.map((u) => `${formatCantidad(u.cantidad)}× ${u.productoNombre}`).join(", ")})
                                  </span>
                                )}
                              </span>
                              <div className="flex items-center gap-3 text-xs">
                                {parte.tienda?.estado === "completada" && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      try {
                                        const factura = await migaoApi.obtenerFacturaTiendaDeParte(parte.id);
                                        setReciboFactura(facturaAReciboProps(factura));
                                      } catch {
                                        setErrorFactura("No se pudo generar la factura de tienda para imprimir");
                                      }
                                    }}
                                    className="font-medium text-brand-green-700 hover:underline dark:text-brand-vanilla"
                                  >
                                    Factura tienda
                                  </button>
                                )}
                                {(parte.tienda?.pagado ?? 0) <= 0 && parteCarritoTiendaId !== parte.id && (
                                  <button
                                    type="button"
                                    onClick={() => setParteCarritoTiendaId(parte.id)}
                                    className="rounded-md border border-purple-500 bg-purple-500 px-2.5 py-1 font-semibold text-white shadow-sm hover:bg-purple-600 dark:border-purple-400 dark:bg-purple-600 dark:hover:bg-purple-500"
                                  >
                                    {parte.tienda ? "✏️ Editar tienda" : "+ Agregar producto de la tienda"}
                                  </button>
                                )}
                                {parte.tienda && (parte.tienda.pagado ?? 0) <= 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmandoQuitarTiendaDe(parte.id)}
                                    disabled={quitandoTiendaDe === parte.id}
                                    className="font-medium text-red-600 hover:underline disabled:opacity-60 dark:text-red-400"
                                  >
                                    {quitandoTiendaDe === parte.id ? "Quitando..." : "🗑️ Quitar compra de tienda"}
                                  </button>
                                )}
                              </div>
                            </div>

                            {parteCarritoTiendaId === parte.id && (
                              <IngresoModal
                                embebido
                                vincularMesaInicial={{ ordenId: ordenSeleccionadaId!, parteId: parte.id }}
                                // "Editar tienda" sobre un carrito ya guardado: precarga sus
                                // ítems — vincular siempre REEMPLAZA todo el carrito de la
                                // parte de una vez, así que sin esto se perdería lo ya
                                // guardado al agregar solo lo nuevo y volver a guardar.
                                valoresIniciales={
                                  parte.tienda
                                    ? {
                                        items: parte.tienda.items.map((i) => ({
                                          nombre: i.nombre,
                                          cantidad: i.cantidad,
                                          precioUnitario: i.precioUnitario,
                                          productoId: i.productoId ?? undefined,
                                        })),
                                      }
                                    : undefined
                                }
                                onCerrar={() => setParteCarritoTiendaId(null)}
                                onVinculado={async () => {
                                  await recargarCuenta();
                                  setParteCarritoTiendaId(null);
                                }}
                              />
                            )}

                            {parteCarritoTiendaId !== parte.id && (
                            <div className="flex flex-col gap-3">
                                {pendienteParte <= 0.001 || !form ? (
                                  <p className="text-xs font-medium text-brand-green-700 dark:text-brand-vanilla">
                                    ✓ Pagada por completo
                                  </p>
                                ) : tieneTiendaPendiente ? (
                                  <div className="flex items-center gap-2 rounded-md bg-brand-green-50 px-3 py-2 text-xs dark:bg-brand-green-700/20">
                                    <span className="font-medium text-brand-ink dark:text-brand-vanilla">
                                      🧾 Pago único: {formatMoney(pendienteParte)} (mesa + tienda)
                                    </span>
                                    <span className="text-brand-ink/60 dark:text-brand-vanilla/60">
                                      — el cobro combinado está abajo, junto con el de la tienda.
                                    </span>
                                  </div>
                                ) : (
                                  <>
                                    {pagoUnico ? (
                                      <div className="flex items-center gap-2 rounded-md bg-brand-green-50 px-3 py-2 text-xs dark:bg-brand-green-700/20">
                                        <span className="font-medium text-brand-ink dark:text-brand-vanilla">
                                          🧾 Pago único: {formatMoney(form.montoPagarAhora + form.propina)}
                                        </span>
                                        <span className="text-brand-ink/60 dark:text-brand-vanilla/60">
                                          — una sola parte, no hay nada que dividir
                                          {form.propina > 0 ? " (incluye la propina de arriba)" : ""}.
                                        </span>
                                      </div>
                                    ) : (
                                      <>
                                        <div className="flex flex-wrap items-center gap-2">
                                          <label className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                                            ¿Cuánto se paga ahora?
                                          </label>
                                          <input
                                            type="number"
                                            min={0}
                                            max={pendienteParte}
                                            step="100"
                                            value={form.montoPagarAhora || ""}
                                            onChange={(e) =>
                                              actualizarAbonoForm(parte.id, {
                                                montoPagarAhora: Math.min(pendienteParte, Math.max(0, Number(e.target.value))),
                                              })
                                            }
                                            className="w-32 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1 text-sm text-brand-ink outline-none focus:border-brand-green-600 disabled:opacity-60 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                                          />
                                          <span className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
                                            de {formatMoney(pendienteParte)} pendiente
                                          </span>
                                        </div>

                                        <div className="flex flex-wrap items-center gap-2">
                                          <label className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                                            Propina de este abono
                                          </label>
                                          <input
                                            type="number"
                                            min={0}
                                            step="100"
                                            value={form.propina || ""}
                                            onChange={(e) =>
                                              actualizarAbonoForm(parte.id, { propina: Math.max(0, Number(e.target.value)) })
                                            }
                                            className="w-28 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                                          />
                                          {propinaMonto > 0 && (
                                            <button
                                              type="button"
                                              onClick={() => asignarPropinaCompletaA(parte.id)}
                                              className="text-xs font-medium text-brand-green-700 hover:underline dark:text-brand-vanilla"
                                            >
                                              Asignar propina completa aquí
                                            </button>
                                          )}
                                        </div>
                                      </>
                                    )}

                                    <SelectorMetodoPago
                                      value={form.pago}
                                      onChange={(nuevo) => actualizarAbonoForm(parte.id, { pago: nuevo })}
                                      totalFijo={form.montoPagarAhora + form.propina}
                                    />
                                    {form.pago.metodoPago !== "banco" && (
                                      <CalculadoraVuelta
                                        aPagar={montoEnEfectivoDeAbono(form)}
                                        recibido={form.montoRecibido}
                                        onChange={(valor) => actualizarAbonoForm(parte.id, { montoRecibido: valor })}
                                        esParteDeMixto={form.pago.metodoPago === "mixto"}
                                      />
                                    )}
                                  </>
                                )}
                            </div>
                            )}
                          </div>
                        );
                      })}

                      {/* Mientras se edita el carrito de tienda de alguna parte (el
                          bloque de arriba ya muestra el editor ahí mismo), el
                          resumen combinado queda oculto — recién con el carrito
                          guardado hay algo real que cobrar, no un borrador. */}
                      {!parteCarritoTiendaId && hayParteConTiendaPendiente && (
                        <div className="flex flex-col gap-4 rounded-xl border border-brand-vanilla-dark bg-brand-vanilla p-4 dark:border-brand-green-700 dark:bg-brand-green-900">
                          <h3 className="text-sm font-semibold text-brand-green-700 dark:text-brand-vanilla">
                            💳 Cobro combinado — mesa + tienda
                          </h3>
                          {cuenta.partes
                            .filter((parte) => (parte.tienda?.pendiente ?? 0) > 0.01)
                            .map((parte) => {
                              const form = abonoForms[parte.id];
                              if (!form) return null;
                              return (
                                <div
                                  key={parte.id}
                                  className="flex flex-col gap-3 border-t border-brand-vanilla-dark pt-3 first:border-t-0 first:pt-0 dark:border-brand-green-700"
                                >
                                  <ResumenCuentasParte
                                    parte={parte}
                                    montoPagarAhora={form.montoPagarAhora + form.propina}
                                    indice={cuenta.partes.length > 1 ? parte.indice : undefined}
                                    itemsOrden={detalle?.items}
                                  />
                                  <SelectorMetodoPago
                                    value={form.pago}
                                    onChange={(nuevo) => actualizarAbonoForm(parte.id, { pago: nuevo })}
                                    totalFijo={form.montoPagarAhora + form.propina}
                                  />
                                  {form.pago.metodoPago !== "banco" && (
                                    <CalculadoraVuelta
                                      aPagar={montoEnEfectivoDeAbono(form)}
                                      recibido={form.montoRecibido}
                                      onChange={(valor) => actualizarAbonoForm(parte.id, { montoRecibido: valor })}
                                      esParteDeMixto={form.pago.metodoPago === "mixto"}
                                    />
                                  )}
                                </div>
                              );
                            })}

                          {algunAbonoMixtoInvalido && (
                            <p className="text-xs text-red-600">Alguna parte mixta no cuadra con su monto + propina.</p>
                          )}

                          <button
                            onClick={registrarPagos}
                            disabled={
                              cobrando ||
                              algunAbonoMixtoInvalido ||
                              algunAbonoSinMontoRecibido ||
                              algunAbonoSinReferencia ||
                              totalAPagarAhora <= 0
                            }
                            className="w-full rounded-md bg-brand-green-700 px-3 py-3 text-base font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
                          >
                            {cobrando ? "Cobrando..." : abonoEsPendiente ? "Listo para verificación" : "Registrar pago(s)"}
                          </button>
                        </div>
                      )}

                      {!hayParteConTiendaPendiente && (
                        <>
                          {algunAbonoMixtoInvalido && (
                            <p className="text-xs text-red-600">Alguna parte mixta no cuadra con su monto + propina.</p>
                          )}

                          <button
                            onClick={registrarPagos}
                            disabled={
                              cobrando ||
                              algunAbonoMixtoInvalido ||
                              algunAbonoSinMontoRecibido ||
                              algunAbonoSinReferencia ||
                              totalAPagarAhora <= 0
                            }
                            className="w-full rounded-md bg-brand-green-700 px-3 py-3 text-base font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
                          >
                            {cobrando ? "Cobrando..." : abonoEsPendiente ? "Listo para verificación" : "Registrar pago(s)"}
                          </button>
                        </>
                      )}

                      {puedeAdministrativo && (
                        <div className="flex flex-col gap-2 rounded-md border border-amber-300 p-3 dark:border-amber-700">
                          {!confirmandoAdministrativo ? (
                            <button
                              type="button"
                              onClick={() => {
                                setPropinaAdministrativa(propinaMonto);
                                setConfirmandoAdministrativo(true);
                              }}
                              disabled={cobrando}
                              className="w-full rounded-md border border-amber-500 px-3 py-2 text-sm font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-60 dark:text-amber-300 dark:hover:bg-amber-950/30"
                            >
                              Cerrar como pago administrativo
                            </button>
                          ) : (
                            <>
                              <p className="text-xs text-amber-700 dark:text-amber-300">
                                ⚠ Se cierra TODO lo pendiente de la mesa (
                                {formatMoney(
                                  cuenta.partes.reduce((acc, p) => acc + p.pendiente + (p.tienda?.pendiente ?? 0), 0),
                                )}
                                , mesa y tienda) sin ingreso en Caja General — queda en el historial administrativo.
                                Lo que ya se pagó de verdad no cambia.
                              </p>
                              <label className="flex items-center gap-2 text-xs">
                                <span>Propina (opcional)</span>
                                <input
                                  type="number"
                                  min={0}
                                  value={propinaAdministrativa}
                                  onChange={(e) => setPropinaAdministrativa(Math.max(0, Number(e.target.value)))}
                                  className="w-28 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1 text-sm text-brand-ink dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                                />
                              </label>
                              {propinaAdministrativa > 0 && (
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <span>¿En qué se recibió la propina?</span>
                                  {(["efectivo", "banco"] as const).map((m) => (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() => setPropinaMetodoPago(m)}
                                      className={`rounded-md border-2 px-2 py-1 text-xs font-medium capitalize ${
                                        propinaMetodoPago === m
                                          ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                                          : "border-brand-vanilla-dark text-brand-ink/70 dark:border-brand-green-700 dark:text-brand-vanilla/70"
                                      }`}
                                    >
                                      {m}
                                    </button>
                                  ))}
                                </div>
                              )}
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={cerrarCobroAdministrativo}
                                  disabled={cobrando}
                                  className="flex-1 rounded-md bg-amber-600 px-3 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
                                >
                                  {cobrando ? "Cerrando..." : "Confirmar cierre administrativo"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmandoAdministrativo(false)}
                                  disabled={cobrando}
                                  className="rounded-md border border-brand-vanilla-dark px-3 py-2 text-sm dark:border-brand-green-700"
                                >
                                  Volver
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              <button
                onClick={() => setModalAbierto("cancelar")}
                disabled={cobrando}
                className="w-full rounded-md border border-red-300 px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-60"
              >
                Cancelar orden (cliente ya no quiere pedir)
              </button>
            </>
          )}
        </div>
        </Modal>
      )}

      {confirmandoQuitarTiendaDe && (
        <Modal
          titulo="Quitar compra de tienda"
          onCerrar={() => setConfirmandoQuitarTiendaDe(null)}
          maxWidth="sm:max-w-sm"
          tono="advertencia"
        >
          <p className="mb-4 text-sm text-brand-ink dark:text-brand-vanilla">
            ¿Quitar del todo los productos de la tienda vinculados a esta parte? Se devuelve el stock — la mesa no
            se toca.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => setConfirmandoQuitarTiendaDe(null)}
              className="flex-1 rounded-md border border-brand-vanilla-dark px-4 py-3 font-medium dark:border-brand-green-700"
            >
              Cancelar
            </button>
            <button
              onClick={() => {
                const parteId = confirmandoQuitarTiendaDe;
                setConfirmandoQuitarTiendaDe(null);
                quitarCompraTienda(parteId);
              }}
              className="flex-1 rounded-md bg-red-600 px-4 py-3 font-semibold text-white hover:bg-red-700"
            >
              Sí, quitar
            </button>
          </div>
        </Modal>
      )}

      {modalAbierto === "cancelar" && ordenSeleccionadaId && (
        <CancelarOrdenModal
          ordenId={ordenSeleccionadaId}
          onCerrar={() => setModalAbierto(null)}
          onCancelada={async (mensajeCancelacion) => {
            setMensaje(mensajeCancelacion);
            setDetalle(null);
            setOrdenSeleccionadaId(null);
            await cargarOrdenes();
          }}
        />
      )}

      {nombreAbierto && ordenActual && (
        <EditarNombreOrdenModal
          ordenId={ordenActual.id}
          nombreActual={ordenActual.nombre}
          onCerrar={() => setNombreAbierto(false)}
          onGuardado={cargarOrdenes}
        />
      )}

      {modalPagarItemsAbierto && (
        <Modal titulo="Cobrar productos seleccionados" onCerrar={() => setModalPagarItemsAbierto(false)}>
          <div className="mb-3 flex items-center justify-between text-lg font-bold text-brand-green-700 dark:text-brand-vanilla">
            <span>Total ({cantidadTotalSeleccionada} unidad{cantidadTotalSeleccionada === 1 ? "" : "es"})</span>
            <span>{formatMoney(totalSeleccionados)}</span>
          </div>

          <div className="mb-3 flex flex-col gap-2">
            <span className="text-xs font-medium">Propina (opcional)</span>
            <div className="flex flex-wrap gap-2">
              {([0, 5, 10] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPropinaItemsPorcentaje(p)}
                  className={`rounded-md border-2 px-3 py-1.5 text-sm font-medium ${
                    propinaItemsPorcentaje === p
                      ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                      : "border-brand-vanilla-dark text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/20"
                  }`}
                >
                  {p === 0 ? "Sin propina" : `${p}%`}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setPropinaItemsPorcentaje(null)}
                className={`rounded-md border-2 px-3 py-1.5 text-sm font-medium ${
                  propinaItemsPorcentaje === null
                    ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                    : "border-brand-vanilla-dark text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/20"
                }`}
              >
                Otro valor
              </button>
            </div>
            {propinaItemsPorcentaje === null && (
              <input
                type="number"
                min={0}
                step="100"
                autoFocus
                value={propinaItemsMontoCustom || ""}
                onChange={(e) => setPropinaItemsMontoCustom(Math.max(0, Number(e.target.value)))}
                placeholder="Valor de la propina"
                className="w-40 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
              />
            )}
            {propinaItemsMonto > 0 && (
              <p className="text-xs text-brand-ink/70 dark:text-brand-vanilla/70">
                Propina: {formatMoney(propinaItemsMonto)}
              </p>
            )}
          </div>

          <label className="mb-1 block text-xs font-medium">Método de pago</label>
          <div className="mb-3">
            <SelectorMetodoPago value={pagoItems} onChange={setPagoItems} totalFijo={totalSeleccionados + propinaItemsMonto} />
          </div>

          {pagoItems.metodoPago !== "banco" && (
            <div className="mb-3">
              <CalculadoraVuelta
                aPagar={montoEnEfectivoItems}
                recibido={montoRecibidoItems}
                onChange={setMontoRecibidoItems}
                esParteDeMixto={pagoItems.metodoPago === "mixto"}
              />
            </div>
          )}

          {errorItems && <p className="mb-3 text-sm text-red-600">{errorItems}</p>}

          <button
            onClick={confirmarPagarItems}
            disabled={cobrandoItems || faltaMontoRecibidoItems || faltaReferenciaItems}
            className="w-full rounded-md bg-brand-green-700 px-4 py-3 font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
          >
            {cobrandoItems ? "Cobrando..." : itemsEsPendiente ? "Listo para verificación" : "Cobrar y generar factura"}
          </button>
        </Modal>
      )}

      {modalAbierto === "para-llevar" && ordenSeleccionadaId && (
        <AgregarParaLlevarModal
          ordenId={ordenSeleccionadaId}
          onCerrar={() => setModalAbierto(null)}
          onAgregado={refrescarDetalleYCuenta}
        />
      )}

      {itemEditando && (
        <EditarItemModal
          item={itemEditando}
          onCerrar={() => setItemEditando(null)}
          onGuardar={(cantidad) => guardarCantidadItemMesa(itemEditando.id, cantidad)}
          onCancelarProducto={() => cancelarItemMesa(itemEditando.id)}
        />
      )}

      {preguntaFacturaOrdenId && (
        <Modal titulo="Orden cobrada" onCerrar={() => setPreguntaFacturaOrdenId(null)}>
          <p className="mb-4 text-sm text-brand-ink dark:text-brand-vanilla">¿Deseas imprimir la factura de esta orden?</p>
          <div className="flex gap-2">
            <button
              onClick={() => setPreguntaFacturaOrdenId(null)}
              className="flex-1 rounded-md border border-brand-vanilla-dark px-4 py-2.5 text-sm font-medium text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
            >
              No, gracias
            </button>
            <button
              onClick={async () => {
                const ordenId = preguntaFacturaOrdenId;
                setPreguntaFacturaOrdenId(null);
                await abrirFacturaTrasCobro(ordenId);
              }}
              className="flex-1 rounded-md bg-brand-green-700 px-4 py-2.5 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600"
            >
              Sí, imprimir
            </button>
          </div>
          {/* Venta combinada mesa + Con Sentido — ver hallazgo I12 de la
              revisión final: esta es la única oportunidad de imprimir la
              factura de tienda, el Cajero no tiene con_sentido.ventas.ver. */}
          {partesTiendaParaFactura.map((parteId) => (
            <button
              key={parteId}
              onClick={async () => {
                try {
                  const factura = await migaoApi.obtenerFacturaTiendaDeParte(parteId);
                  setReciboFactura(facturaAReciboProps(factura));
                } catch {
                  setErrorFactura("No se pudo generar la factura de tienda para imprimir");
                }
              }}
              className="mt-2 w-full rounded-md border border-brand-green-700 px-4 py-2.5 text-sm font-semibold text-brand-green-700 hover:bg-brand-green-50 dark:border-brand-vanilla dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
            >
              Imprimir factura de tienda
            </button>
          ))}
        </Modal>
      )}

      {reciboFactura && <ModalImprimir {...reciboFactura} onCerrar={() => setReciboFactura(null)} />}
    </div>
  );
}
