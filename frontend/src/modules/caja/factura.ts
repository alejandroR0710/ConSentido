import type { ReciboDetalleMovimiento, ReciboEtiquetaMonto, ReciboImprimibleProps } from "../../shared/components/ReciboImprimible";
import type { FacturaVentaManual, MovimientoCaja, ResumenTurno } from "./api";
import { LABEL_POR_MODULO_SLUG } from "./moduloOrigen";

/** Mismo criterio de nombre en los dos recibos que muestran un movimiento
 *  (comprobante suelto y detalle dentro del resumen): el origen para
 *  ingresos, la categoría de gasto para egresos. */
function conceptoDeMovimiento(m: MovimientoCaja): string {
  return m.tipo === "ingreso"
    ? (m.modulo_origen_slug ? (LABEL_POR_MODULO_SLUG[m.modulo_origen_slug] ?? m.modulo_origen_slug) : "Ingreso")
    : (m.categoria_gasto_nombre ?? "Egreso");
}

/** Comprobante suelto de un movimiento de Caja que NO es una venta (egreso,
 *  ingreso manual, etc.) — se arma con lo que ya trae el movimiento, sin
 *  ninguna llamada a la API (a diferencia de la factura de una venta, acá no
 *  hay ítems que reconstruir). */
export function movimientoAReciboProps(m: MovimientoCaja): Omit<ReciboImprimibleProps, "anchoMm"> {
  const concepto = conceptoDeMovimiento(m);

  const camposEncabezado: { etiqueta: string; valor: string }[] = [];
  if (m.motivo) camposEncabezado.push({ etiqueta: "Motivo", valor: m.motivo });
  if (m.proveedor_nombre) camposEncabezado.push({ etiqueta: "Proveedor", valor: m.proveedor_nombre });
  camposEncabezado.push({ etiqueta: "Método", valor: m.metodo_pago });
  // Info extra que no se captura en ningún modal (BolsilloModal/EgresoModal),
  // sale sola de la sesión de quien lo registró — spec 2026-12-08.
  if (m.usuario_nombre) camposEncabezado.push({ etiqueta: "Registrado por", valor: m.usuario_nombre });

  const monto = Number(m.monto);
  return {
    tipo: "movimiento",
    variante: m.tipo,
    folio: String(m.id),
    fecha: m.created_at,
    camposEncabezado,
    items: [{ nombre: concepto, cantidad: 1, precioUnitario: monto, subtotal: monto }],
    total: monto,
  };
}

/** Factura de un ingreso manual registrado desde Caja General (modo "Monto
 *  único" o "Agregar productos") — a diferencia de movimientoAReciboProps,
 *  esta SÍ requiere una llamada a la API (cajaApi.obtenerFacturaVenta), trae
 *  folio consecutivo (F-000123) y el detalle real de ítems si los hubo. */
export function facturaCajaAReciboProps(factura: FacturaVentaManual): Omit<ReciboImprimibleProps, "anchoMm"> {
  const camposEncabezado: { etiqueta: string; valor: string }[] = [
    {
      etiqueta: "Origen",
      valor: factura.moduloOrigenSlug ? (LABEL_POR_MODULO_SLUG[factura.moduloOrigenSlug] ?? factura.moduloOrigenSlug) : "—",
    },
  ];
  // "Monto único": un solo ítem sintético cuyo nombre ES el motivo (ver
  // IngresoModal.tsx) — no es un producto de verdad, así que en vez de
  // forzarlo en la tabla de ítems (una fila angosta, mal para un texto
  // largo) se muestra como descripción a todo el ancho y el valor aparte,
  // en el total de siempre (ver ReciboImprimible.tsx::descripcionLarga).
  const motivoEsLaLinea = factura.items.length === 1 && factura.items[0].nombre === factura.motivo;
  if (factura.motivo && !motivoEsLaLinea) camposEncabezado.push({ etiqueta: "Motivo", valor: factura.motivo });
  if (factura.usuarioNombre) camposEncabezado.push({ etiqueta: "Registrado por", valor: factura.usuarioNombre });

  return {
    tipo: "factura",
    folio: factura.numeroFactura,
    fecha: factura.fecha,
    camposEncabezado,
    descripcionLarga: motivoEsLaLinea ? factura.motivo : undefined,
    items: motivoEsLaLinea
      ? undefined
      : factura.items.map((item) => ({
          nombre: item.nombre,
          sku: item.sku,
          cantidad: item.cantidad,
          precioUnitario: item.precioUnitario,
          subtotal: item.subtotal,
        })),
    subtotal: factura.subtotal,
    descuentoPorcentaje: factura.descuentoPorcentaje,
    descuentoMonto: factura.descuentoMonto,
    pagos: factura.pagos.map((pago) => ({ metodoPago: pago.metodoPago, monto: pago.monto })),
    total: factura.total,
  };
}

/** Totalizado imprimible de un día o un turno — listado detallado movimiento
 *  por movimiento (hora, concepto, método, factura si aplica) seguido del
 *  desglose por área/categoría (mismo `[etiqueta, monto][]` que ya calcula
 *  `agruparPorEtiqueta` en las pantallas de Caja) y el balance final. */
export function resumenAReciboProps(params: {
  fecha: string;
  camposEncabezado: { etiqueta: string; valor: string }[];
  movimientos: MovimientoCaja[];
  ingresos: ReciboEtiquetaMonto[];
  egresos: ReciboEtiquetaMonto[];
  acumulado?: ReciboEtiquetaMonto[];
}): Omit<ReciboImprimibleProps, "anchoMm"> {
  const movimientosOrdenados = [...params.movimientos].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  const movimientosDetalle: ReciboDetalleMovimiento[] = movimientosOrdenados.map((m) => ({
    hora: new Date(m.created_at).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" }),
    concepto: conceptoDeMovimiento(m),
    metodoPago: m.metodo_pago,
    tipo: m.tipo,
    monto: Number(m.monto),
    numeroFactura: m.numero_factura,
  }));

  return {
    tipo: "resumen",
    fecha: params.fecha,
    camposEncabezado: params.camposEncabezado,
    movimientosDetalle,
    resumenIngresos: params.ingresos,
    resumenEgresos: params.egresos,
    resumenAcumulado: params.acumulado,
  };
}

/** Los mismos 3 totales que muestran las tarjetas de CajaPage (sin propinas,
 *  que nunca cuentan para el cuadre de Caja). Si se pasa `propinasEfectivo`
 *  (plata del mesero/personal, aparte del cuadre), se agrega al final una
 *  4ta línea con el efectivo sumando esa propina — mismo "Con propina del
 *  día" que ya se ve en pantalla, ahora también en el resumen imprimible. */
export function acumuladoDelTurno(resumen: ResumenTurno, propinasEfectivo?: number): ReciboEtiquetaMonto[] {
  const lineas: ReciboEtiquetaMonto[] = [
    { etiqueta: "Ganancia en efectivo", monto: resumen.ingresosEfectivo - resumen.egresosEfectivo },
    { etiqueta: "Banco", monto: resumen.saldos.banco },
    { etiqueta: "Total general", monto: resumen.saldos.general },
  ];
  if (propinasEfectivo) {
    lineas.push({
      etiqueta: "Efectivo con propinas",
      monto: resumen.ingresosEfectivo - resumen.egresosEfectivo + propinasEfectivo,
    });
  }
  return lineas;
}

/**
 * Acta de entrega de turno y caja entre dos personas, SIN cerrar el
 * turno — el efectivo contado por cada una va en blanco en el papel (lo
 * escriben a mano al momento de entregar/recibir), nunca pre-llenado por
 * el sistema: es justamente lo que confirma el conteo físico contra lo
 * que la pantalla de Caja ya muestra. Disponible para cualquiera que
 * pueda ver "Caja General" (Cajero incluido, a diferencia de "Imprimir
 * resumen del turno").
 */
export function entregaTurnoAReciboProps(params: {
  turnoAbiertoEn: string;
  entregadoPorNombre: string;
  recibidoPorNombre: string;
  observaciones?: string;
}): Omit<ReciboImprimibleProps, "anchoMm"> {
  return {
    tipo: "entrega_turno",
    fecha: new Date().toISOString(),
    camposEncabezado: [{ etiqueta: "Turno abierto", valor: params.turnoAbiertoEn }],
    entregadoPorNombre: params.entregadoPorNombre,
    recibidoPorNombre: params.recibidoPorNombre,
    observaciones: params.observaciones,
  };
}
