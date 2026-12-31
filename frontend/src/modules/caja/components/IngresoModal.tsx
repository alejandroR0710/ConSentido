import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../../shared/api/client";
import { CalculadoraVuelta } from "../../../shared/components/CalculadoraVuelta";
import { Modal } from "../../../shared/components/Modal";
import { ModalImprimir } from "../../../shared/components/ModalImprimir";
import { MoneyInput } from "../../../shared/components/MoneyInput";
import {
  SelectorMetodoPago,
  faltaReferenciaBanco,
  referenciaBancoPayload,
  type MetodoPagoValor,
} from "../../../shared/components/SelectorMetodoPago";
import { formatMoney, redondearA100 } from "../../../shared/format/money";
import {
  useIngresosMinimizados,
  type FormularioIngreso,
  type IngresoMinimizado,
  type LineaIngreso,
  type OrigenIngreso,
} from "../../../shared/ingresosMinimizados/IngresosMinimizadosContext";
import { conSentidoApi, type ProductoConSentido } from "../../con_sentido/api";
import { SelectorMesaVisual } from "../../con_sentido/components/SelectorMesaVisual";
import { BotonFactura } from "../../migao/components/BotonFactura";
import { migaoApi, type CuentaParte, type OrdenItem, type RegistrarAbonoInput } from "../../migao/api";
import { formatCantidad } from "../../migao/format";
import {
  cancelarPendiente,
  crearClavero,
  AVISO_YA_REGISTRADO,
  crearPendienteConClavero,
  montoBancoDe,
  yaRegistradoORevision,
} from "../verificacionBanco/pendientes";
import { useEstadoBanco } from "../verificacionBanco/EstadoBancoContext";
import { cajaApi, type ItemIngresoInput, type RegistrarIngresoResultado } from "../api";
import { SugerenciasProducto } from "./SugerenciasProducto";
import { facturaCajaAReciboProps } from "../factura";
import { preciosConMayorista } from "../../con_sentido/mayorista";

interface IngresoModalProps {
  // De dónde sale este formulario — viaja con el snapshot al minimizar para
  // saber a qué pantalla volver y qué hacer después de registrar (ver
  // IngresosMinimizadosContext.tsx). No aplica en modo embebido (ver abajo).
  origen?: OrigenIngreso;
  onCerrar: () => void;
  // Recibe el resultado del registro — quien abre este modal desde otro
  // lugar (ej. "Pasar a factura" de una cotización) lo necesita para, por
  // ejemplo, dejar un rastro de qué venta salió de ahí. No aplica en modo
  // embebido (ahí nunca se llega al registro normal, solo a vincular).
  onRegistrado?: (resultado: RegistrarIngresoResultado) => Promise<void>;
  // Precarga el formulario — usado para "Pasar a factura" desde una
  // cotización: todo queda editable, esto solo evita volver a escribirlo.
  valoresIniciales?: {
    motivo?: string;
    items?: ItemIngresoInput[];
    descuentoPorcentaje?: number;
  };
  // Pendiente viejo (cobro en "revisar" que se está editando): se cancela justo antes de registrar
  // o de crear el nuevo pendiente.
  cancelarPendienteId?: number;
  // Formulario minimizado que se está restaurando — tiene prioridad sobre
  // valoresIniciales (que solo aplica al abrir en blanco desde una cotización).
  snapshotRestaurado?: IngresoMinimizado;
  // Modo embebido: se usa DENTRO del panel lateral del cobro de una mesa en
  // Migao (ver MigaoPage.tsx) en vez de como su propio popup — sin Modal
  // propio (lo da quien lo embebe), sin selector de módulo/"monto único"
  // (siempre Con Sentido + productos), y con la mesa/parte ya fijas (sin
  // selector de mesa, nunca cambia). El pago combinado de mesa+tienda pasa
  // en otro lado (panelInferior del Modal de la mesa), así que acá nunca se
  // muestra método de pago — "Vincular a la mesa" solo guarda el carrito.
  embebido?: boolean;
  vincularMesaInicial?: { ordenId: string; parteId: string };
  // Se dispara apenas el carrito queda vinculado — reemplaza a la pantalla
  // de éxito propia (que no tiene sentido embebida: quien embebe decide qué
  // mostrar, ej. volver al resumen de la parte).
  onVinculado?: () => void;
  // Tercer botón del selector de modo (junto a "Agregar productos"/"Monto
  // único"): en vez de agregar un tercer modoMonto con su propia lógica de
  // taller acá dentro, delega todo a quien renderiza este modal — ese padre
  // ya tiene su propio estado de qué modal mostrar (ver CajaPage.tsx) y es
  // quien monta NuevaReservaTallerModal. Sin esta prop (resto de parents que
  // embeben IngresoModal, ej. "Pasar a factura"), el botón ni aparece.
  // Recibe el `id` de este formulario (el mismo bajo el que se minimiza al
  // desmontar, ver guardarComoMinimizado abajo) para que el padre pueda
  // volver a restaurarlo si el usuario se devuelve desde el formulario de
  // taller sin terminarlo (spec 2026-12-08: "no tengo manera de devolverme").
  onAbrirReservaTaller?: (idFormularioMinimizado: string) => void;
}

let siguienteKeyLinea = 1;
function lineaVacia(): LineaIngreso {
  return { key: siguienteKeyLinea++, nombre: "", cantidad: 1, precioUnitario: 0 };
}

export function IngresoModal({
  origen = { tipo: "caja" },
  onCerrar,
  onRegistrado,
  valoresIniciales,
  snapshotRestaurado,
  embebido = false,
  vincularMesaInicial,
  onVinculado,
  onAbrirReservaTaller,
  cancelarPendienteId,
}: IngresoModalProps) {
  const { minimizar, descartar } = useIngresosMinimizados();
  // Mismo id si se está restaurando (para que minimizar de nuevo pise la
  // misma entrada en vez de duplicarla). Si no, y el origen es una
  // cotización, un id estable por cotización — abrir "Pasar a factura" dos
  // veces sobre la misma cotización debe pisar la misma entrada minimizada,
  // no crear dos chips para lo mismo. `crypto.randomUUID` no existe fuera de
  // un contexto seguro (ej. acceder por IP/HTTP en la red local) — con un
  // fallback nunca revienta el formulario por eso.
  const [id] = useState(
    () =>
      snapshotRestaurado?.id ??
      (origen.tipo === "cotizacion"
        ? `cotizacion-${origen.cotizacionId}`
        : (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`)),
  );
  const f = snapshotRestaurado?.formulario;
  const tieneItemsIniciales = Boolean(valoresIniciales?.items && valoresIniciales.items.length > 0);
  // "Agregar productos" abre primero (es el flujo más usado); "Monto único"
  // queda como segunda opción para un ingreso suelto sin desglose.
  const [modoMonto, setModoMonto] = useState<"unico" | "productos">(f?.modoMonto ?? "productos");
  // "Monto" siempre es el bruto (antes de descuento); lo que realmente se
  // registra/suma al turno es el neto ya descontado (montoNeto más abajo).
  const [monto, setMonto] = useState(f?.monto ?? 0);
  // Área de modo "Monto único" — equivalente al moduloOrigenSlug por línea del
  // modo "productos", pero para el único item sintético que se manda en este
  // modo (ver registrar() más abajo). "" = todavía sin elegir, el cajero
  // siempre elige (nunca hay default).
  const [areaMontoUnico, setAreaMontoUnico] = useState<"insumos" | "talleres" | "con_sentido" | "">(
    f?.areaMontoUnico ?? "",
  );
  const [lineas, setLineas] = useState<LineaIngreso[]>(
    f
      // Re-clavar las keys con el contador de ESTA sesión: las que traía el
      // snapshot pueden venir de antes de un refresh de página, y el
      // contador reinicia en 1 en cada carga — sin esto, una línea nueva
      // agregada después podía terminar con la misma key que una restaurada.
      ? f.lineas.map((l) => ({ ...l, key: siguienteKeyLinea++ }))
      : tieneItemsIniciales
        ? valoresIniciales!.items!.map((i) => ({ key: siguienteKeyLinea++, ...i }))
        : [lineaVacia()],
  );
  const [descuentoPorcentaje, setDescuentoPorcentaje] = useState(
    f?.descuentoPorcentaje ?? valoresIniciales?.descuentoPorcentaje ?? 0,
  );
  const [pago, setPago] = useState<MetodoPagoValor>(f?.pago ?? { metodoPago: "efectivo" });
  const [montoRecibido, setMontoRecibido] = useState(f?.montoRecibido ?? 0);
  // Propina del cobro combinado (solo aplica vinculando a mesa desde acá,
  // standalone — ver pagarAhora más abajo). propinaMesaPorcentaje maneja
  // los botones (0/5/10/"Otro valor"); null = monto libre en propinaMesa.
  const [propinaMesa, setPropinaMesa] = useState(0);
  const [propinaMesaPorcentaje, setPropinaMesaPorcentaje] = useState<number | null>(0);
  const [motivo, setMotivo] = useState(f?.motivo ?? valoresIniciales?.motivo ?? "");
  const [registrando, setRegistrando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Venta combinada mesa + Con Sentido — ver
  // docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md.
  // Solo aplica con productos reales de Con Sentido (nunca con un snapshot
  // restaurado/minimizado: se arranca siempre apagado en ese caso, para no
  // dejar un estado a medias si el cajero minimizó justo en el medio).
  const [vincularAMesa, setVincularAMesa] = useState(Boolean(vincularMesaInicial));
  const [ordenIdElegida, setOrdenIdElegida] = useState<string | null>(vincularMesaInicial?.ordenId ?? null);
  // Todas las partes reales de esa mesa (con sus montos) — null = todavía
  // no se consultó. Se guardan completas (no solo id/índice) para poder
  // mostrar el panel resumen de "cuánto debe la mesa" al costado.
  const [todasLasPartes, setTodasLasPartes] = useState<CuentaParte[] | null>(null);
  const [parteIdElegida, setParteIdElegida] = useState<string | null>(vincularMesaInicial?.parteId ?? null);
  // Productos ya pedidos en esa mesa — solo para mostrarlos en el panel
  // resumen junto a lo que debe la mesa (ver ResumenCuentasParte).
  const [itemsOrdenElegida, setItemsOrdenElegida] = useState<OrdenItem[]>([]);
  const partesDeLaMesa = (todasLasPartes?.length ?? 0) > 1 ? todasLasPartes! : [];
  // Mesa recién elegida, sin cobro iniciado todavía (todasLasPartes === []):
  // vincularMesa le crea una sola parte en el momento (numPartes:1) — acá se
  // simula cómo va a quedar esa parte (nada pagado, debe el total actual de
  // la orden), solo para poder mostrar el resumen antes de vincular. El id
  // vacío es intencional: nunca se usa para pegarle al backend, el parteId
  // real sale de la respuesta de vincularMesa.
  const totalOrdenElegida = itemsOrdenElegida
    .filter((i) => i.estado !== "cancelado")
    .reduce((acc, i) => acc + i.subtotal, 0);
  const parteElegida: CuentaParte | null = !todasLasPartes
    ? null
    : todasLasPartes.length === 1
      ? todasLasPartes[0]
      : todasLasPartes.length > 1
        ? (todasLasPartes.find((p) => p.id === parteIdElegida) ?? null)
        : {
            id: "",
            indice: 1,
            modo: "igual",
            montoDebido: totalOrdenElegida,
            montoPagado: 0,
            pendiente: totalOrdenElegida,
            unidades: [],
            tienda: null,
          };

  useEffect(() => {
    if (!ordenIdElegida) {
      setTodasLasPartes(null);
      setParteIdElegida(null);
      setItemsOrdenElegida([]);
      return;
    }
    migaoApi
      .obtenerCuenta(ordenIdElegida)
      .then((cuenta) => setTodasLasPartes(cuenta.partes))
      .catch(() => setTodasLasPartes([])); // sin cobro iniciado todavía: se crea una sola parte sola al vincular
    migaoApi
      .obtenerDetalle(ordenIdElegida)
      .then((detalle) => setItemsOrdenElegida(detalle.items))
      .catch(() => setItemsOrdenElegida([]));
  }, [ordenIdElegida]);

  // Si la parte elegida ya tiene un carrito de tienda vinculado, vincular
  // desde acá lo pisaría en silencio — primero hay que desvincularlo (o
  // elegir otra parte). Mismo endpoint/acción que "🗑️ Quitar compra de
  // tienda" en el cobro de la mesa en Migao.
  const [desvinculando, setDesvinculando] = useState(false);
  const [confirmandoDesvincular, setConfirmandoDesvincular] = useState(false);
  async function desvincularMesaElegida() {
    if (!parteElegida?.id) return;
    setDesvinculando(true);
    setError(null);
    try {
      await migaoApi.quitarCarritoTienda(parteElegida.id);
      const cuenta = await migaoApi.obtenerCuenta(ordenIdElegida!);
      setTodasLasPartes(cuenta.partes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo quitar el carrito de tienda");
    } finally {
      setDesvinculando(false);
    }
  }

  // Si el formulario abre YA lleno (precargado desde una cotización) o
  // restaurado, "sigue como arrancó" no es lo mismo que "está vacío" — lo que
  // importa para no dejar un chip fantasma es si el cajero cambió algo desde
  // que se montó, sin importar con qué arrancó.
  const primerRenderTocadoRef = useRef(true);
  // Un formulario restaurado ya salió de la barra al abrirlo (restaurar lo
  // quita): si se vuelve a minimizar sin cambiar nada tiene que volver a la
  // barra, no desaparecer. Por eso arranca como "tocado".
  const tocadoRef = useRef(Boolean(snapshotRestaurado));
  useEffect(() => {
    if (primerRenderTocadoRef.current) {
      primerRenderTocadoRef.current = false;
      return;
    }
    tocadoRef.current = true;
  }, [modoMonto, monto, areaMontoUnico, lineas, descuentoPorcentaje, pago, montoRecibido, motivo]);

  // Catálogo de Con Sentido para el autocompletar de "Producto o servicio" —
  // se carga una vez al abrir el modal (mismo listado que usa el e-commerce,
  // con imagen/nombre/precio/sku ya sincronizados, ver con_sentido.repository.ts).
  const [productos, setProductos] = useState<ProductoConSentido[]>([]);
  const [filaEnfocada, setFilaEnfocada] = useState<number | null>(null);
  useEffect(() => {
    conSentidoApi
      .listarProductos()
      .then(setProductos)
      .catch(() => {}); // sin catálogo disponible, el campo sigue funcionando como texto libre
  }, []);

  // Todo ingreso genera su propia factura (ver caja.service.ts::registrarIngresoManual)
  // — al terminar se pregunta si se quiere imprimir, en vez de cerrar de una.
  const [resultado, setResultado] = useState<RegistrarIngresoResultado | null>(null);
  const [recibo, setRecibo] = useState<ReturnType<typeof facturaCajaAReciboProps> | null>(null);
  const [cargandoFactura, setCargandoFactura] = useState(false);
  const [errorFactura, setErrorFactura] = useState<string | null>(null);

  const lineasValidas = lineas.filter((l) => l.nombre.trim().length > 0 && l.cantidad > 0);

  // Sin stock suficiente se vende igual: el inventario queda en negativo y hay
  // que explicar por qué no cuadró (mismo criterio que NuevaVentaModal).
  const cantidadEnLineas = (productoId: string) =>
    lineas.filter((l) => l.productoId === productoId).reduce((acc, l) => acc + l.cantidad, 0);
  const stockResultante = (linea: LineaIngreso) => {
    if (!linea.productoId) return null;
    const producto = productos.find((p) => p.id === linea.productoId);
    return producto ? Number(producto.stock) - cantidadEnLineas(linea.productoId) : null;
  };
  const faltaStock = (linea: LineaIngreso) => {
    const resultante = stockResultante(linea);
    return resultante !== null && resultante < 0;
  };
  const faltaObservacion = lineasValidas.some((l) => faltaStock(l) && !l.observacionInventario?.trim());
  // Cada línea reparte su pago a su propia área (ver
  // caja.service.ts::registrarIngresoManual) — sin elegirla en TODAS las
  // líneas válidas no hay cómo registrar el ingreso. No aplica vinculando a
  // una mesa (fuera de alcance, ver el select oculto más abajo).
  const faltaAreaLineas = lineasValidas.some((l) => !l.moduloOrigenSlug);
  // Precio mayorista (ver con_sentido/mayorista.ts): se recalcula con cada cambio de las líneas,
  // sumando las del mismo producto. `precioDe` es el precio que de verdad se cobra en cada línea.
  const productoDe = (linea: LineaIngreso) =>
    linea.productoId ? productos.find((p) => p.id === linea.productoId) : undefined;
  const precios = preciosConMayorista(
    lineas.map((l) => {
      const producto = productoDe(l);
      return {
        grupo: producto ? producto.grupo : null,
        cantidad: l.cantidad,
        precioNormal: producto ? producto.precio : l.precioUnitario,
        precioMayorista: producto?.precio_mayorista ?? null,
        mayoristaDesde: producto?.mayorista_desde ?? null,
        precioManual: l.precioManual ?? false,
      };
    }),
  );
  const precioDe = (linea: LineaIngreso) =>
    precios[lineas.findIndex((l) => l.key === linea.key)]?.precio ?? linea.precioUnitario;
  const esMayorista = (linea: LineaIngreso) =>
    precios[lineas.findIndex((l) => l.key === linea.key)]?.esMayorista ?? false;
  const totalLineas = lineasValidas.reduce((acc, l) => acc + l.cantidad * precioDe(l), 0);
  const montoBruto = modoMonto === "productos" ? totalLineas : monto;
  const montoNeto = montoBruto * (1 - descuentoPorcentaje / 100);
  // Vinculando a una mesa desde acá (standalone, no embebido en Migao), el
  // mismo formulario de pago cobra TODO de una vez: lo que ya debía la mesa
  // + este carrito + propina — un solo abono, dos facturas separadas (ver
  // docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md).
  // Embebido en Migao, en cambio, el pago sigue pasando aparte (panel de
  // abajo del cobro de la mesa) — acá solo se guarda el carrito.
  const pagarAhora = vincularAMesa && !embebido;
  const pendienteMesaElegida = parteElegida?.pendiente ?? 0;
  const totalCombinadoMesa = pendienteMesaElegida + montoNeto + propinaMesa;
  const totalAPagar = pagarAhora ? totalCombinadoMesa : montoNeto;
  const mixtoInvalido = pago.metodoPago === "mixto" && Math.abs(pago.montoEfectivo + pago.montoBanco - totalAPagar) > 0.01;
  // Cuánto de este ingreso va en efectivo de verdad — obligatorio indicar
  // cuánto entregó el cliente para calcular la vuelta (backend también lo
  // valida, ver caja.service.ts::exigirMontoRecibidoEfectivo).
  const montoEnEfectivo = pago.metodoPago === "mixto" ? pago.montoEfectivo : pago.metodoPago === "efectivo" ? totalAPagar : 0;
  const faltaMontoRecibido = montoEnEfectivo > 0 && montoRecibido < montoEnEfectivo;
  // Vinculando a una mesa: igual que un ingreso normal, cada línea puede ser
  // un producto real del catálogo (descuenta stock y sincroniza con la
  // tienda en línea) o texto libre (sin esos controles, precio a mano) — y
  // hace falta haber elegido una mesa. Embebido, no se valida método de pago
  // ni monto (acá no se cobra nada todavía); standalone (pagarAhora), sí —
  // ver docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md.
  const faltaElegirParte = partesDeLaMesa.length > 1 && !parteIdElegida;
  const puedeRegistrar = vincularAMesa
    ? lineasValidas.length > 0 &&
      !faltaObservacion &&
      ordenIdElegida !== null &&
      todasLasPartes !== null &&
      !faltaElegirParte &&
      // Ya hay un carrito vinculado a esa parte: desde Caja no se puede
      // pisar en silencio — hay que desvincularlo primero (ver botón abajo)
      // o elegir otra parte. Embebido en el cobro de la mesa ("Editar
      // tienda") sí: reemplazar ese carrito es justo lo que se está haciendo
      // (migaoApi.vincularCarritoTienda lo reemplaza, ver registrar()).
      // Antes esto también aplicaba embebido y el botón "Vincular a la mesa"
      // quedaba deshabilitado al editar (hallazgo real 2026-10-25).
      (embebido || !parteElegida?.tienda) &&
      (!pagarAhora ||
        (totalCombinadoMesa > 0 && !mixtoInvalido && !faltaMontoRecibido && !faltaReferenciaBanco(pago)))
    : montoNeto > 0 &&
      !mixtoInvalido &&
      !faltaMontoRecibido &&
      !faltaReferenciaBanco(pago) &&
      (modoMonto === "unico"
        ? areaMontoUnico !== ""
        : lineasValidas.length > 0 && !faltaObservacion && !faltaAreaLineas);

  function actualizarLinea(key: number, cambios: Partial<LineaIngreso>) {
    setLineas((actual) => actual.map((l) => (l.key === key ? { ...l, ...cambios } : l)));
  }

  // Siempre queda al menos una línea: si es la única, la ✕ la deja en blanco en vez de quitarla
  // (antes la ✕ quedaba deshabilitada y un producto mal elegido en la primera línea no se podía
  // quitar).
  function quitarLinea(key: number) {
    setLineas((actual) => (actual.length > 1 ? actual.filter((l) => l.key !== key) : [lineaVacia()]));
  }

  // Se marca en cuanto el POST de registrar responde bien, ANTES de esperar
  // a onRegistrado (que puede tardar — ej. marcarCotizacionFacturada) y antes
  // de que el estado resultado llegue a commitearse. Si el modal se cierra en
  // esa ventana, guardarComoMinimizado no debe tratar un ingreso YA
  // registrado como uno a medio llenar — eso duplicaría la venta al
  // restaurarlo y volver a registrar.
  const yaRegistradoRef = useRef(false);
  // Clave de idempotencia del cobro pendiente: una por formulario, los reintentos la reusan.
  const [clavero] = useState(crearClavero);
  const pendienteViejoCanceladoRef = useRef(false);
  // Un edit restaurado desde la barra sigue cancelando el pendiente viejo antes de enviar.
  const cancelarId = cancelarPendienteId ?? snapshotRestaurado?.formulario.cancelarPendienteId;
  async function cancelarPendienteViejo() {
    if (!cancelarId || pendienteViejoCanceladoRef.current) return;
    await cancelarPendiente(cancelarId, "Editado antes de volver a enviarlo");
    pendienteViejoCanceladoRef.current = true;
  }
  // Con vincular+cobrar, la parte ya vinculada se recuerda: un reintento no vuelve a vincular.
  const parteVinculadaRef = useRef<string | null>(null);
  useEffect(() => {
    // Si el carrito o la mesa cambian después de un intento fallido, hay que volver a vincular.
    parteVinculadaRef.current = null;
  }, [lineas, descuentoPorcentaje, ordenIdElegida, parteIdElegida]);
  const { verificacionActiva } = useEstadoBanco();
  // "Pasar a factura": el pendiente lleva la cotización para marcarla facturada al registrarse.
  const origenReal = snapshotRestaurado?.origen ?? origen;
  const extraCotizacion = origenReal.tipo === "cotizacion" ? { cotizacionId: origenReal.cotizacionId } : undefined;
  /** Cobro por banco guardado como pendiente: el formulario se cierra sin quedar minimizado ni mostrar factura. */
  function cerrarTrasPendiente() {
    yaRegistradoRef.current = true;
    descartar(id);
    onCerrar();
  }

  /** La misma clave ya quedó registrada o en revisión: no se minimiza ni se vuelve a mandar; se avisa en el formulario. */
  function avisarYaRegistrado() {
    yaRegistradoRef.current = true;
    descartar(id);
    setError(AVISO_YA_REGISTRADO);
  }

  /** Guarda el formulario tal cual bajo su id — a diferencia de Migao, no hay
   *  nada "fresco" que repedir al backend, así que esto es todo lo que hace
   *  falta para poder restaurarlo después (ver spec 2026-10-11). Se salta si
   *  ya se registró (nada que minimizar) o si el formulario sigue tal cual
   *  arrancó (abrirlo y cerrarlo sin cambiar nada no debe dejar un chip en la
   *  barra, incluso si arrancó precargado desde una cotización). */
  function guardarComoMinimizado() {
    if (embebido || resultado || yaRegistradoRef.current || !tocadoRef.current) return;
    const formulario: FormularioIngreso = {
      modoMonto,
      monto,
      areaMontoUnico,
      lineas,
      descuentoPorcentaje,
      pago,
      montoRecibido,
      motivo,
      cancelarPendienteId: pendienteViejoCanceladoRef.current ? undefined : cancelarId,
    };
    const etiqueta = origen.tipo === "cotizacion" ? `Cotización #${origen.numeroCotizacion}` : "Ingreso";
    minimizar(id, origen, etiqueta, montoNeto, formulario);
  }

  // guardarComoMinimizadoRef siempre apunta a la versión más reciente de la
  // función (cierra sobre el estado del último render) — el cleanup de abajo
  // se registra una sola vez (deps vacías) y solo se dispara al desmontar de
  // verdad, así que no puede leer el closure del primer render.
  const guardarComoMinimizadoRef = useRef(guardarComoMinimizado);
  useEffect(() => {
    guardarComoMinimizadoRef.current = guardarComoMinimizado;
  });

  // Minimizar nunca pierde el progreso sin importar POR QUÉ este modal deja
  // de estar montado: la ✕/fondo oscuro/botón "Minimizar" (los tres llaman a
  // onCerrar sin más), otra restauración que lo reemplaza en la misma
  // pantalla (ver key en CajaPage/CotizacionesPage), o navegar a otra
  // pantalla sin tocar nada explícito.
  useEffect(() => {
    return () => guardarComoMinimizadoRef.current();
  }, []);

  // Por si quedó una entrada minimizada bajo este id de alguna carrera (ej.
  // StrictMode en desarrollo re-disparando el efecto de arriba justo al
  // montar) — una vez que el ingreso quedó registrado, nunca debe quedar un
  // chip para él en la barra.
  useEffect(() => {
    if (resultado) descartar(id);
  }, [resultado, id, descartar]);

  const [vinculadoOk, setVinculadoOk] = useState(false);
  // Resultado del cobro combinado (pagarAhora) — ventaId de la mesa + parteId
  // de la tienda, lo que hace falta para ofrecer las dos facturas por
  // separado con BotonFactura.
  const [cobradoOk, setCobradoOk] = useState<{ ventaMesaId: string; parteId: string } | null>(null);

  async function registrar() {
    if (!puedeRegistrar) return;
    setRegistrando(true);
    setError(null);

    if (vincularAMesa) {
      try {
        const itemsVinculo = lineasValidas.map((l) => ({
          productoId: l.productoId,
          nombre: l.productoId ? undefined : l.nombre.trim(),
          cantidad: l.cantidad,
          precioUnitario: precioDe(l),
          observacionInventario: faltaStock(l) ? l.observacionInventario?.trim() : undefined,
        }));
        let parteIdFinal: string;
        if (parteVinculadaRef.current) {
          parteIdFinal = parteVinculadaRef.current;
        } else if (embebido && vincularMesaInicial) {
          // Embebido en el cobro de una mesa en Migao: siempre reemplaza el
          // carrito de ESTA parte (ya elegida, no hay selector acá) — a
          // diferencia de conSentidoApi.vincularMesa (Puerta 2, pensada para
          // un primer vínculo desde fuera de Migao), este endpoint no
          // rechaza cuando ya existe un carrito, porque reemplazarlo es
          // justo lo que "Editar tienda" / quitar un producto necesita.
          await migaoApi.vincularCarritoTienda(vincularMesaInicial.parteId, {
            items: itemsVinculo,
            descuentoPorcentaje: descuentoPorcentaje > 0 ? descuentoPorcentaje : undefined,
          });
          parteIdFinal = vincularMesaInicial.parteId;
        } else {
          const vinculo = await conSentidoApi.vincularMesa({
            ordenId: ordenIdElegida!,
            parteId: parteIdElegida ?? undefined,
            items: itemsVinculo,
            descuentoPorcentaje: descuentoPorcentaje > 0 ? descuentoPorcentaje : undefined,
          });
          parteIdFinal = vinculo.parteId;
        }
        parteVinculadaRef.current = parteIdFinal;

        if (pagarAhora) {
          // Un solo abono que liquida mesa + tienda juntas — misma mecánica
          // que "Registrar pago(s)" en el cobro de la mesa en Migao, solo
          // que entrando desde acá en vez de desde allá.
          const montoRecibidoEfectivo = montoEnEfectivo > 0 ? montoRecibido : undefined;
          const propinaInput = propinaMesa > 0 ? { monto: propinaMesa } : undefined;
          const cuerpoAbono: RegistrarAbonoInput =
            pago.metodoPago === "mixto"
              ? {
                  metodoPago: "mixto",
                  montoEfectivo: pago.montoEfectivo,
                  montoBanco: pago.montoBanco,
                  propina: propinaInput,
                  montoRecibidoEfectivo,
                  ...referenciaBancoPayload(pago),
                }
              : {
                  metodoPago: pago.metodoPago,
                  // Sin la propina: el backend la suma aparte (propina.monto) y el abono no puede superar lo pendiente.
                  monto: totalCombinadoMesa - propinaMesa,
                  propina: propinaInput,
                  montoRecibidoEfectivo,
                  ...referenciaBancoPayload(pago),
                };
          await cancelarPendienteViejo();
          const montoBancoAbono = montoBancoDe(pago, totalCombinadoMesa);
          if (verificacionActiva && montoBancoAbono > 0) {
            const pendienteAbono = await crearPendienteConClavero(clavero, "unico", {
              tipo: "migao_abono",
              referenciaId: parteIdFinal,
              payload: cuerpoAbono,
              montoBanco: montoBancoAbono,
            });
            if (yaRegistradoORevision(pendienteAbono.estado)) {
              avisarYaRegistrado();
              return;
            }
            cerrarTrasPendiente();
            return;
          }
          const cuentaActual = await migaoApi.registrarAbono(parteIdFinal, cuerpoAbono);
          yaRegistradoRef.current = true;
          if (pago.metodoPago !== "efectivo") window.dispatchEvent(new Event("verificacion-banco:revisar"));
          setCobradoOk({ ventaMesaId: cuentaActual.venta.id, parteId: parteIdFinal });
          return;
        }

        yaRegistradoRef.current = true;
        if (onVinculado) {
          onVinculado();
        } else {
          setVinculadoOk(true);
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "No se pudo vincular el carrito a la mesa");
      } finally {
        setRegistrando(false);
      }
      return;
    }

    try {
      // Siempre se manda `items` no vacío (ya no hay un moduloOrigenSlug
      // top-level para todo el ingreso, ver registrarIngresoSchema en el
      // backend — Task 6): en modo "único" se sintetiza un solo item con el
      // área elegida en areaMontoUnico (puedeRegistrar ya garantiza que no
      // está vacía acá abajo).
      const items =
        modoMonto === "productos"
          ? lineasValidas.map((l) => ({
              nombre: l.nombre.trim(),
              cantidad: l.cantidad,
              precioUnitario: precioDe(l),
              productoId: l.productoId,
              moduloOrigenSlug: l.moduloOrigenSlug,
              observacionInventario: faltaStock(l) ? l.observacionInventario?.trim() : undefined,
            }))
          : [
              {
                // El ítem sintético usa el motivo como nombre, pero nombre
                // tiene tope de 150 (itemIngresoSchema, igual que cualquier
                // otro "nombre" de la app) y el motivo NO lo tiene a propósito
                // — se trunca solo acá, nunca se pierde lo que se guarda como
                // motivo (eso va completo y sin límite).
                nombre: (motivo.trim() || "Ingreso registrado").slice(0, 150),
                cantidad: 1,
                precioUnitario: monto,
                moduloOrigenSlug: areaMontoUnico as "insumos" | "talleres" | "con_sentido",
              },
            ];
      const montoRecibidoEfectivo = montoEnEfectivo > 0 ? montoRecibido : undefined;
      const cuerpoIngreso = {
        motivo: motivo.trim() || undefined,
        descuentoPorcentaje: descuentoPorcentaje > 0 ? descuentoPorcentaje : undefined,
        items,
        ...(pago.metodoPago === "mixto"
          ? { ...pago, montoRecibidoEfectivo }
          : { metodoPago: pago.metodoPago, monto: montoNeto, montoRecibidoEfectivo }),
        ...referenciaBancoPayload(pago),
      };
      await cancelarPendienteViejo();
      const montoBancoIngreso = montoBancoDe(pago, montoNeto);
      if (verificacionActiva && montoBancoIngreso > 0) {
        const pendienteIngreso = await crearPendienteConClavero(clavero, "unico", {
          tipo: "caja_ingreso",
          payload: cuerpoIngreso,
          montoBanco: montoBancoIngreso,
          extra: extraCotizacion,
        });
        if (yaRegistradoORevision(pendienteIngreso.estado)) {
          avisarYaRegistrado();
          return;
        }
        cerrarTrasPendiente();
        return;
      }
      const creado = await cajaApi.registrarIngreso(cuerpoIngreso);
      // Antes de esperar onRegistrado (puede tardar) y antes de que
      // setResultado llegue a commitearse — si el modal se desmonta en el
      // medio, guardarComoMinimizado ya no debe guardar nada bajo este id.
      yaRegistradoRef.current = true;
      if (pago.metodoPago !== "efectivo") window.dispatchEvent(new Event("verificacion-banco:revisar"));
      await onRegistrado?.(creado);
      setResultado(creado);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "No se pudo registrar el ingreso");
    } finally {
      setRegistrando(false);
    }
  }

  async function imprimirFactura() {
    if (!resultado) return;
    setCargandoFactura(true);
    setErrorFactura(null);
    try {
      setRecibo(facturaCajaAReciboProps(await cajaApi.obtenerFacturaVenta(resultado.venta.id)));
    } catch (err) {
      setErrorFactura(err instanceof ApiError ? err.message : "No se pudo generar la factura");
    } finally {
      setCargandoFactura(false);
    }
  }

  if (cobradoOk) {
    return (
      <Modal titulo="Cobro registrado" onCerrar={onCerrar}>
        <p className="mb-4 text-sm text-brand-ink dark:text-brand-vanilla">
          Se cobró la mesa y la tienda juntas, en un solo pago — quedan dos facturas separadas, una por cada una.
        </p>
        <div className="mb-4 flex gap-2">
          <BotonFactura
            origen={{ tipo: "venta", id: cobradoOk.ventaMesaId }}
            etiqueta="Factura de la mesa"
            className="flex-1 rounded-md border border-brand-vanilla-dark px-4 py-2.5 text-sm font-medium text-brand-ink hover:bg-brand-green-50 disabled:opacity-60 dark:border-brand-green-700 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
          />
          <BotonFactura
            origen={{ tipo: "parte_tienda", id: cobradoOk.parteId }}
            etiqueta="Factura de la tienda"
            className="flex-1 rounded-md border border-brand-vanilla-dark px-4 py-2.5 text-sm font-medium text-brand-ink hover:bg-brand-green-50 disabled:opacity-60 dark:border-brand-green-700 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
          />
        </div>
        <button
          onClick={onCerrar}
          className="w-full rounded-md bg-brand-green-700 px-4 py-2.5 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600"
        >
          Listo
        </button>
      </Modal>
    );
  }

  if (vinculadoOk) {
    return (
      <Modal titulo="Productos vinculados a la mesa" onCerrar={onCerrar}>
        <p className="mb-4 text-sm text-brand-ink dark:text-brand-vanilla">
          Quedaron vinculados a la mesa — se cobran junto con su cuenta, no acá. La factura de estos productos se
          genera cuando se termine de pagar esa cuenta desde Migao.
        </p>
        <button
          onClick={onCerrar}
          className="w-full rounded-md bg-brand-green-700 px-4 py-2.5 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600"
        >
          Listo
        </button>
      </Modal>
    );
  }

  if (resultado) {
    return (
      <>
        <Modal titulo="Ingreso registrado" onCerrar={onCerrar}>
          <p className="mb-1 text-sm text-brand-ink dark:text-brand-vanilla">
            Se registró correctamente — factura{" "}
            <span className="font-mono font-semibold text-brand-green-700 dark:text-brand-vanilla">
              {resultado.factura.numero}
            </span>
          </p>
          <p className="mb-4 text-sm text-brand-ink/70 dark:text-brand-vanilla/70">¿Deseas imprimirla?</p>
          {errorFactura && <p className="mb-3 text-sm text-red-600">{errorFactura}</p>}
          <div className="flex gap-2">
            <button
              onClick={onCerrar}
              className="flex-1 rounded-md border border-brand-vanilla-dark px-4 py-2.5 text-sm font-medium text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
            >
              No, gracias
            </button>
            <button
              onClick={imprimirFactura}
              disabled={cargandoFactura}
              className="flex-1 rounded-md bg-brand-green-700 px-4 py-2.5 text-sm font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
            >
              {cargandoFactura ? "..." : "Sí, imprimir"}
            </button>
          </div>
        </Modal>
        {recibo && <ModalImprimir {...recibo} onCerrar={onCerrar} />}
      </>
    );
  }

  // Todo apilado dentro del mismo modal con scroll cuando se está vinculando
  // a una mesa desde acá, en ese orden: 1) la compra de la tienda (el
  // diálogo mismo, `cuerpo` más abajo), 2) la cuenta de la mesa (solo
  // lectura) y 3) el resumen con el cobro combinado — ver
  // docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md.
  const panelMesaIngreso = vincularAMesa && parteElegida && (
    <div className="mt-4 flex flex-col gap-3 rounded-xl border border-brand-vanilla-dark bg-brand-vanilla-dark p-3 dark:border-brand-green-600 dark:bg-brand-green-700">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-brand-ink/60 dark:text-brand-vanilla/60">
        🍽️ Cuenta de la mesa
      </h4>
      {itemsOrdenElegida.length > 0 ? (
        <ul className="flex flex-col gap-1 rounded-lg bg-brand-vanilla px-3 py-2 text-xs text-brand-ink/70 dark:bg-brand-green-900 dark:text-brand-vanilla/70">
          {itemsOrdenElegida
            .filter((i) => i.estado !== "cancelado")
            .map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2">
                <span className="truncate">
                  {formatCantidad(item.cantidad)}× {item.producto_nombre}
                </span>
              </li>
            ))}
        </ul>
      ) : (
        <p className="text-xs text-brand-ink/50 dark:text-brand-vanilla/50">Sin productos de mesa.</p>
      )}
      <div className="flex items-center justify-between rounded-lg bg-brand-vanilla px-3 py-2 text-sm font-semibold text-brand-ink dark:bg-brand-green-900 dark:text-brand-vanilla">
        <span>Pendiente</span>
        <span>{formatMoney(parteElegida.pendiente)}</span>
      </div>

      {pagarAhora && (
        <div className="mt-auto flex flex-col gap-2">
          <span className="text-xs font-medium text-brand-ink/70 dark:text-brand-vanilla/70">
            ¿Agregar propina (servicio)?
          </span>
          <div className="flex flex-wrap gap-2">
            {([0, 5, 10] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => {
                  setPropinaMesaPorcentaje(p);
                  setPropinaMesa(p === 0 ? 0 : redondearA100(pendienteMesaElegida * (p / 100)));
                }}
                className={`rounded-md border-2 px-3 py-1.5 text-xs font-medium ${
                  propinaMesaPorcentaje === p
                    ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                    : "border-brand-vanilla-dark text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/20"
                }`}
              >
                {p === 0 ? "Sin propina" : `${p}%`}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPropinaMesaPorcentaje(null)}
              className={`rounded-md border-2 px-3 py-1.5 text-xs font-medium ${
                propinaMesaPorcentaje === null
                  ? "border-brand-green-600 bg-brand-green-50 text-brand-green-700 dark:bg-brand-green-700/30 dark:text-brand-vanilla"
                  : "border-brand-vanilla-dark text-brand-ink/70 hover:bg-brand-green-50 dark:border-brand-green-700 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/20"
              }`}
            >
              Otro valor
            </button>
          </div>
          {propinaMesaPorcentaje === null && (
            <input
              type="number"
              min={0}
              step="100"
              value={propinaMesa || ""}
              onChange={(e) => setPropinaMesa(Math.max(0, Number(e.target.value)))}
              placeholder="Monto de propina"
              className="w-32 rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-1 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
            />
          )}
        </div>
      )}
    </div>
  );

  const panelPagoIngreso = vincularAMesa && parteElegida && (
    <div className="mt-4 flex flex-col gap-3 rounded-xl border border-brand-vanilla-dark bg-brand-vanilla p-4 dark:border-brand-green-700 dark:bg-brand-green-900">
      <h3 className="text-sm font-semibold text-brand-green-700 dark:text-brand-vanilla">
        {pagarAhora ? "💳 Cobro combinado — mesa + tienda" : "Resumen"}
      </h3>
      <div className="flex flex-col gap-1 rounded-lg bg-brand-green-50 px-3 py-2 text-sm dark:bg-brand-green-700/20">
        <div className="flex items-center justify-between text-brand-ink/70 dark:text-brand-vanilla/70">
          <span>Cuenta de la mesa</span>
          <span>{formatMoney(parteElegida.pendiente)}</span>
        </div>
        <div className="flex items-center justify-between text-brand-ink/70 dark:text-brand-vanilla/70">
          <span>Este carrito{descuentoPorcentaje > 0 ? ` (-${descuentoPorcentaje}%)` : ""}</span>
          <span>{formatMoney(montoNeto)}</span>
        </div>
        {pagarAhora && propinaMesa > 0 && (
          <div className="flex items-center justify-between text-brand-ink/70 dark:text-brand-vanilla/70">
            <span>Propina</span>
            <span>{formatMoney(propinaMesa)}</span>
          </div>
        )}
        <div className="flex items-center justify-between font-semibold text-brand-ink dark:text-brand-vanilla">
          <span>{pagarAhora ? "Total a cobrar" : "Quedará pendiente en la mesa"}</span>
          <span>{formatMoney(totalCombinadoMesa)}</span>
        </div>
      </div>

      {pagarAhora && (
        <>
          <SelectorMetodoPago value={pago} onChange={setPago} totalFijo={totalCombinadoMesa} />

          {pago.metodoPago !== "banco" && (
            <CalculadoraVuelta
              aPagar={montoEnEfectivo}
              recibido={montoRecibido}
              onChange={setMontoRecibido}
              esParteDeMixto={pago.metodoPago === "mixto"}
            />
          )}

          {error && <p className="text-sm text-red-600">{error}</p>}

          <button
            onClick={registrar}
            disabled={registrando || !puedeRegistrar}
            className="w-full rounded-md bg-brand-green-700 px-4 py-3 font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
          >
            {registrando
              ? "Cobrando..."
              : verificacionActiva && montoBancoDe(pago, totalCombinadoMesa) > 0
                ? "Listo para verificación"
                : `Cobrar ${formatMoney(totalCombinadoMesa)}`}
          </button>
        </>
      )}
    </div>
  );

  const cuerpo = (
    <>
      {!embebido && (
        <>
          <label className="mb-2 block text-xs font-medium">Monto</label>
          {/* En mobile, 2 columnas en vez de 3 botones iguales apretados en
              una sola fila (el texto de "Registrar taller o experiencia"
              quedaba partido en varias líneas y era difícil de tocar bien) —
              ese botón, más largo, ocupa la fila completa aparte. Desde
              `sm:` vuelve a una sola fila como antes. */}
          <div className="mb-3 grid grid-cols-2 gap-1 rounded-lg border border-brand-vanilla-dark p-1 dark:border-brand-green-700 sm:flex">
            {(
              [
                { valor: "productos" as const, etiqueta: "Agregar productos" },
                { valor: "unico" as const, etiqueta: "Monto único" },
              ]
            ).map((op) => (
              <button
                key={op.valor}
                type="button"
                onClick={() => setModoMonto(op.valor)}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors sm:flex-1 ${
                  modoMonto === op.valor
                    ? "bg-brand-green-600 text-white"
                    : "text-brand-ink/70 hover:bg-brand-green-50 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40"
                }`}
              >
                {op.etiqueta}
              </button>
            ))}
            {/* No es un modoMonto más: cierra ESTE modal y deja que el padre
                (ver CajaPage.tsx) monte NuevaReservaTallerModal en su lugar —
                ese formulario vive entero en su propio archivo. */}
            {onAbrirReservaTaller && (
              <button
                type="button"
                onClick={() => {
                  onCerrar();
                  onAbrirReservaTaller(id);
                }}
                className="col-span-2 rounded-md px-3 py-1.5 text-sm font-medium text-brand-ink/70 transition-colors hover:bg-brand-green-50 dark:text-brand-vanilla/70 dark:hover:bg-brand-green-700/40 sm:flex-1"
              >
                Registrar taller o experiencia
              </button>
            )}
          </div>
        </>
      )}

      {modoMonto === "productos" ? (
        <div className="mb-3">
          <div className="mb-2 flex flex-col gap-2">
            {lineas.map((linea) => (
              // En mobile cada campo ocupa su propia fila en una grilla de 2
              // columnas, con etiqueta chica arriba (sin eso, un número suelto
              // en la fila no dice si es cantidad o precio); el borde separa
              // visualmente una línea de la siguiente. Desde `sm:` vuelve al
              // layout horizontal de siempre (la grilla no estorba: a partir
              // de ahí el contenedor pasa a `flex`, donde grid-cols/col-span
              // no tienen efecto).
              <div
                key={linea.key}
                className="grid grid-cols-2 gap-2 rounded-lg border border-brand-vanilla-dark p-2 dark:border-brand-green-700 sm:flex sm:flex-wrap sm:items-center sm:border-0 sm:p-0"
              >
                <div className="relative col-span-2 min-w-0 sm:flex-1">
                  <input
                    value={linea.nombre}
                    onChange={(e) => actualizarLinea(linea.key, { nombre: e.target.value, productoId: undefined })}
                    onFocus={() => setFilaEnfocada(linea.key)}
                    onBlur={() => setFilaEnfocada((actual) => (actual === linea.key ? null : actual))}
                    placeholder="Producto o servicio"
                    autoComplete="off"
                    className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-3 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                  />
                  {filaEnfocada === linea.key && (
                    <SugerenciasProducto
                      productos={productos}
                      texto={linea.nombre}
                      onSeleccionar={(producto) => {
                        actualizarLinea(linea.key, {
                          nombre: producto.nombre,
                          precioUnitario: producto.precio,
                          precioManual: false,
                          productoId: producto.id,
                          moduloOrigenSlug: producto.areaDefecto,
                        });
                        setFilaEnfocada(null);
                      }}
                    />
                  )}
                </div>
                <div className="sm:w-16">
                  <label className="mb-1 block text-[11px] font-medium text-brand-ink/60 dark:text-brand-vanilla/60 sm:hidden">
                    Cantidad
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={linea.cantidad}
                    onChange={(e) => actualizarLinea(linea.key, { cantidad: Math.max(1, Number(e.target.value)) })}
                    className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                  />
                </div>
                <div className="sm:w-28">
                  <label className="mb-1 block text-[11px] font-medium text-brand-ink/60 dark:text-brand-vanilla/60 sm:hidden">
                    Precio
                  </label>
                  <MoneyInput
                    value={precioDe(linea)}
                    onChange={(v) => actualizarLinea(linea.key, { precioUnitario: v, precioManual: true })}
                    placeholder="Precio"
                    className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
                  />
                </div>
                {/* Cada línea reparte su pago a SU área (ver
                    caja.service.ts::registrarIngresoManual) — se prellena sola
                    al elegir un producto del catálogo (producto.areaDefecto)
                    pero el cajero siempre puede cambiarla; en una línea manual
                    queda sin elegir hasta que el cajero la elige. Oculto
                    vinculando a una mesa (checkbox de abajo / modo embebido):
                    esas líneas van a vincularMesa/vincularCarritoTienda, que
                    no reparten por área (fuera de alcance, decisión 8 del
                    diseño — siempre Con Sentido ahí). */}
                {!vincularAMesa && (
                  <div className="col-span-2 sm:col-span-1 sm:w-32">
                    <label className="mb-1 block text-[11px] font-medium text-brand-ink/60 dark:text-brand-vanilla/60 sm:hidden">
                      Área
                    </label>
                    <select
                      value={linea.moduloOrigenSlug ?? ""}
                      onChange={(e) =>
                        actualizarLinea(linea.key, {
                          moduloOrigenSlug: e.target.value
                            ? (e.target.value as "insumos" | "talleres" | "con_sentido")
                            : undefined,
                        })
                      }
                      className={`w-full rounded-md border bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:bg-brand-green-900 dark:text-brand-vanilla ${
                        linea.moduloOrigenSlug || !lineasValidas.includes(linea)
                          ? "border-brand-vanilla-dark dark:border-brand-green-700"
                          : "border-red-400 dark:border-red-500"
                      }`}
                    >
                      <option value="" disabled>
                        Elegir área...
                      </option>
                      <option value="insumos">📦 Insumos</option>
                      <option value="talleres">🔧 Talleres</option>
                      <option value="con_sentido">🎨 Con Sentido</option>
                    </select>
                  </div>
                )}
                {/* `sm:contents` deshace esta fila en desktop: total y botón
                    vuelven a ser dos hijos sueltos del `flex` de arriba, como
                    antes — acá abajo son una sola fila para que en mobile
                    queden uno junto al otro en vez de apilados. */}
                <div className="col-span-2 flex items-center justify-between sm:contents">
                  <span className="text-right text-sm text-brand-ink/70 dark:text-brand-vanilla/70 sm:w-24">
                    {esMayorista(linea) && (
                      <span className="block text-[10px] font-semibold text-brand-green-700 dark:text-brand-vanilla">
                        Mayorista
                      </span>
                    )}
                    {formatMoney(linea.cantidad * precioDe(linea))}
                  </span>
                  <button
                    type="button"
                    onClick={() => quitarLinea(linea.key)}
                    className="rounded-md px-2 py-1 text-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                    aria-label={lineas.length === 1 ? "Vaciar línea" : "Quitar línea"}
                  >
                    ✕
                  </button>
                </div>
                {faltaStock(linea) && (
                  <div className="col-span-2 w-full">
                    <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                      ⚠️ En inventario hay {Number(productos.find((p) => p.id === linea.productoId)?.stock)}: quedará en{" "}
                      {stockResultante(linea)}. Explica por qué no cuadra el inventario:
                    </p>
                    <textarea
                      rows={2}
                      maxLength={500}
                      placeholder="Ej.: apareció en bodega, se hizo para esta venta, mala contada…"
                      value={linea.observacionInventario ?? ""}
                      onChange={(e) => actualizarLinea(linea.key, { observacionInventario: e.target.value })}
                      className={`mt-1 w-full rounded-md border bg-brand-vanilla px-3 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:bg-brand-green-900 dark:text-brand-vanilla ${
                        linea.observacionInventario?.trim()
                          ? "border-brand-vanilla-dark dark:border-brand-green-700"
                          : "border-red-400 dark:border-red-500"
                      }`}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setLineas((actual) => [...actual, lineaVacia()])}
            className="mb-2 text-sm text-brand-green-700 hover:underline dark:text-brand-vanilla"
          >
            + Agregar línea
          </button>
          <div className="flex items-center justify-between rounded-md bg-brand-green-50 px-3 py-2 text-base font-bold text-brand-green-700 dark:bg-brand-green-700/20 dark:text-brand-vanilla">
            <span>Total</span>
            <span>{formatMoney(totalLineas)}</span>
          </div>

          {/* En modo embebido la mesa/parte ya vienen fijas (ver
              vincularMesaInicial) — nunca se elige acá. */}

          {/* Venta combinada mesa + Con Sentido — ver
              docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md.
              Este flujo queda fuera del reparto por área (decisión 8 del
              diseño 2026-10-29-area-por-producto): ya no hay un selector de
              módulo para todo el ingreso, pero vincular a una mesa sigue
              asumiendo siempre Con Sentido — sus items van a
              vincularMesa/vincularCarritoTienda, que no reparten por área. */}
          {!embebido && (
            <div className="mt-3 border-t border-brand-vanilla-dark pt-3 dark:border-brand-green-700">
              <label className="flex items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={vincularAMesa}
                  onChange={(e) => {
                    setVincularAMesa(e.target.checked);
                    setOrdenIdElegida(null);
                  }}
                />
                ¿Vincular estos productos a una mesa? (se cobran junto con su cuenta, no acá)
              </label>
              {vincularAMesa && (
                <div className="mt-2">
                  {ordenIdElegida ? (
                    <div>
                      <p className="text-sm text-brand-ink/70 dark:text-brand-vanilla/70">
                        Mesa elegida.{" "}
                        <button
                          type="button"
                          onClick={() => setOrdenIdElegida(null)}
                          className="text-brand-green-700 underline dark:text-brand-vanilla"
                        >
                          Cambiar
                        </button>
                      </p>
                      {parteElegida?.tienda && (
                        <div className="mt-2 rounded-md border border-amber-400 bg-amber-50 px-3 py-2 dark:border-amber-600 dark:bg-amber-950/20">
                          <p className="mb-2 text-xs text-amber-800 dark:text-amber-300">
                            Esa parte ya tiene productos de la tienda vinculados — para vincular estos hay que
                            quitar primero los que ya tiene (o elegir otra parte, si la cuenta está dividida).
                          </p>
                          <button
                            type="button"
                            onClick={() => setConfirmandoDesvincular(true)}
                            disabled={desvinculando}
                            className="rounded-md border border-red-400 px-2.5 py-1 text-xs font-semibold text-red-600 hover:bg-red-50 disabled:opacity-60 dark:border-red-500 dark:text-red-400 dark:hover:bg-red-950/30"
                          >
                            {desvinculando ? "Quitando..." : "🗑️ Desvincular mesa (quitar su compra de tienda)"}
                          </button>
                        </div>
                      )}
                      {confirmandoDesvincular && (
                        <Modal
                          titulo="Desvincular mesa"
                          onCerrar={() => setConfirmandoDesvincular(false)}
                          maxWidth="sm:max-w-sm"
                          tono="advertencia"
                        >
                          <p className="mb-4 text-sm text-brand-ink dark:text-brand-vanilla">
                            ¿Quitar del todo los productos de la tienda vinculados a esa parte? Se devuelve el
                            stock — la mesa no se toca.
                          </p>
                          <div className="flex gap-2">
                            <button
                              onClick={() => setConfirmandoDesvincular(false)}
                              className="flex-1 rounded-md border border-brand-vanilla-dark px-4 py-3 font-medium dark:border-brand-green-700"
                            >
                              Cancelar
                            </button>
                            <button
                              onClick={() => {
                                setConfirmandoDesvincular(false);
                                desvincularMesaElegida();
                              }}
                              className="flex-1 rounded-md bg-red-600 px-4 py-3 font-semibold text-white hover:bg-red-700"
                            >
                              Sí, desvincular
                            </button>
                          </div>
                        </Modal>
                      )}
                      {partesDeLaMesa.length > 1 && (
                        <div className="mt-2">
                          <p className="mb-1 text-xs font-medium">
                            Esta mesa tiene la cuenta dividida — ¿a cuál parte se vincula?
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {partesDeLaMesa.map((parte) => (
                              <button
                                key={parte.id}
                                type="button"
                                onClick={() => setParteIdElegida(parte.id)}
                                className={`rounded-md border px-3 py-1 text-xs font-medium ${
                                  parteIdElegida === parte.id
                                    ? "border-brand-green-700 bg-brand-green-100 text-brand-green-700 dark:bg-brand-green-700/40 dark:text-brand-vanilla"
                                    : "border-brand-vanilla-dark text-brand-ink/70 dark:border-brand-green-700 dark:text-brand-vanilla/70"
                                }`}
                              >
                                Parte {parte.indice}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <SelectorMesaVisual onElegirMesa={setOrdenIdElegida} />
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="mb-3 flex flex-col gap-2 sm:flex-row">
          <MoneyInput
            value={monto}
            onChange={setMonto}
            className="w-full rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla sm:flex-1"
          />
          {/* Mismo criterio que el área por línea del modo "productos": el
              cajero siempre elige, nunca hay default (ver LineaIngreso.moduloOrigenSlug). */}
          <select
            value={areaMontoUnico}
            onChange={(e) => setAreaMontoUnico(e.target.value as "insumos" | "talleres" | "con_sentido" | "")}
            className={`w-full rounded-md border bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:bg-brand-green-900 dark:text-brand-vanilla sm:w-36 ${
              areaMontoUnico ? "border-brand-vanilla-dark dark:border-brand-green-700" : "border-red-400 dark:border-red-500"
            }`}
          >
            <option value="" disabled>
              Elegir área...
            </option>
            <option value="insumos">📦 Insumos</option>
            <option value="talleres">🔧 Talleres</option>
            <option value="con_sentido">🎨 Con Sentido</option>
          </select>
        </div>
      )}

      {/* El descuento es exclusivo de Migao (cobro de mesa): en el registro
          de ingreso normal de Caja no se ofrece. */}
      {embebido && (
        <div className="mb-3 flex items-center gap-2">
          <label className="text-xs font-medium">Descuento %</label>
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
          {descuentoPorcentaje > 0 && (
            <span className="text-xs text-brand-ink/60 dark:text-brand-vanilla/60">
              A registrar: {formatMoney(montoNeto)}
            </span>
          )}
        </div>
      )}

      {!vincularAMesa && (
        <>
          <label className="mb-1 block text-xs font-medium">Método</label>
          <div className="mb-3">
            <SelectorMetodoPago value={pago} onChange={setPago} totalFijo={montoNeto} />
          </div>

          <label className="mb-1 block text-xs font-medium">Motivo (opcional)</label>
          <textarea
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            rows={3}
            className="mb-4 w-full resize-y rounded-md border border-brand-vanilla-dark bg-brand-vanilla px-2 py-2 text-sm text-brand-ink outline-none focus:border-brand-green-600 dark:border-brand-green-700 dark:bg-brand-green-900 dark:text-brand-vanilla"
          />

          {pago.metodoPago !== "banco" && (
            <div className="mb-3">
              <CalculadoraVuelta
                aPagar={montoEnEfectivo}
                recibido={montoRecibido}
                onChange={setMontoRecibido}
                esParteDeMixto={pago.metodoPago === "mixto"}
              />
            </div>
          )}
        </>
      )}

      {/* Pagando ahora (vinculando a mesa desde acá), el cobro y su botón
          viven más abajo, en panelPagoIngreso (apilado dentro de este mismo
          modal) — acá no se duplica. */}
      {!(pagarAhora && parteElegida) && (
        <>
          {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

          <button
            onClick={registrar}
            disabled={registrando || !puedeRegistrar}
            className="w-full rounded-md bg-brand-green-700 px-4 py-3 font-semibold text-brand-vanilla hover:bg-brand-green-600 disabled:opacity-60"
          >
            {registrando
              ? "Guardando..."
              : vincularAMesa
                ? "Vincular a la mesa"
                : verificacionActiva && montoBancoDe(pago, montoNeto) > 0
                  ? "Listo para verificación"
                  : "Registrar ingreso"}
          </button>
        </>
      )}
    </>
  );

  if (embebido) {
    return (
      <div className="flex h-full flex-1 flex-col gap-3 rounded-xl border border-brand-vanilla-dark bg-brand-vanilla-dark p-3 dark:border-brand-green-600 dark:bg-brand-green-700">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-brand-ink/60 dark:text-brand-vanilla/60">
            Agregar productos de la tienda
          </h4>
          <button
            type="button"
            onClick={onCerrar}
            aria-label="Cancelar"
            className="text-xs font-medium text-brand-ink/60 hover:underline dark:text-brand-vanilla/60"
          >
            ✕ Cancelar
          </button>
        </div>
        <div className="flex-1 overflow-y-auto rounded-lg bg-brand-vanilla p-3 dark:bg-brand-green-900">{cuerpo}</div>
      </div>
    );
  }

  return (
    <Modal
      titulo="Registrar ingreso"
      onCerrar={onCerrar}
      ancho="sm:w-[60vw]"
      accionExtra={
        <button
          type="button"
          onClick={onCerrar}
          className="rounded-md px-2 py-1 text-sm font-medium text-brand-green-700 hover:bg-brand-green-50 dark:text-brand-vanilla dark:hover:bg-brand-green-700/40"
        >
          ➖ Minimizar
        </button>
      }
    >
      {cuerpo}
      {panelMesaIngreso}
      {panelPagoIngreso}
    </Modal>
  );
}
