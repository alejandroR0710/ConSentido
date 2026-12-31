import * as repo from "./analytics.repository";
import type { AnalyticsConSentido, AnalyticsInsumos, AnalyticsPedidos, AnalyticsTalleres } from "./analytics.types";

// Compartido entre el resumen de Bolsillo dentro de "Resumen General" y el
// step independiente de Bolsillo — misma forma de dato, cada vista usa los
// campos que necesita (el resumen no muestra usuario_nombre, el step sí).
function mapMovimientoBolsillo(b: Awaited<ReturnType<typeof repo.getMovimientosBolsillo>>[number]) {
  return {
    id: b.id,
    monto: Number(b.monto),
    metodo_pago: b.metodo_pago,
    motivo: b.motivo,
    created_at: b.created_at,
    categoria_nombre: b.categoria_nombre,
    proveedor_nombre: b.proveedor_nombre,
    usuario_nombre: b.usuario_nombre,
  };
}

/**
 * Analíticas generales: resumen de movimientos de caja por todas las áreas
 */
export async function obtenerAnalyticsGeneral(desde: string, hasta: string) {
  const [movimientosPorModulo, totales, bolsillo] = await Promise.all([
    repo.getMovimientosPorModulo(desde, hasta),
    repo.getTotalesMovimientos(desde, hasta),
    repo.getMovimientosBolsillo(desde, hasta),
  ]);

  // Totales reales del rango — NO la suma de `movimientosPorModulo`: esa
  // vista excluye moduloId=1 y cualquier movimiento sin área asignada (la
  // gran mayoría de los egresos), así que sumarla dejaba "Egresos totales"
  // en $0 aunque sí hubiera egresos reales (ver getTotalesMovimientos).
  const total_ingresos = Number(totales.ingresos);
  const total_egresos = Number(totales.egresos);

  return {
    resumenGeneral: {
      ingresos_totales: total_ingresos,
      egresos_totales: total_egresos,
      saldo_neto: total_ingresos - total_egresos,
    },
    porModulo: movimientosPorModulo.map((m) => ({
      modulo_id: m.modulo_id,
      modulo_nombre: m.modulo_nombre,
      ingresos: Number(m.ingresos),
      egresos: Number(m.egresos),
      saldo_neto: Number(m.ingresos) - Number(m.egresos),
      // efectivo/banco = ingresos por método de pago (nombres de siempre).
      efectivo: Number(m.efectivo),
      banco: Number(m.banco),
      egresos_efectivo: Number(m.egresos_efectivo),
      egresos_banco: Number(m.egresos_banco),
    })),
    bolsillo: bolsillo.map(mapMovimientoBolsillo),
  };
}

/**
 * Step independiente de Bolsillo: el detalle completo de movimientos del
 * rango (no se recorta a los de "Resumen General"), más los mismos montos
 * agrupados por categoría y por proveedor para que el frontend pueda
 * alternar cómo organizarlos sin volver a pedirle nada al backend.
 */
export async function obtenerAnalyticsBolsillo(desde: string, hasta: string) {
  const movimientos = await repo.getMovimientosBolsillo(desde, hasta);
  const detalle = movimientos.map(mapMovimientoBolsillo);

  const total = detalle.reduce((acc, m) => acc + m.monto, 0);

  const porCategoria = agruparPorEtiqueta(detalle, (m) => m.categoria_nombre);
  const porProveedor = agruparPorEtiqueta(detalle, (m) => m.proveedor_nombre ?? "Sin proveedor");

  return { total, detalle, porCategoria, porProveedor };
}

function agruparPorEtiqueta<T extends { monto: number }>(items: T[], etiquetaDe: (item: T) => string) {
  const totales = new Map<string, { cantidad: number; total: number }>();
  for (const item of items) {
    const etiqueta = etiquetaDe(item);
    const actual = totales.get(etiqueta) ?? { cantidad: 0, total: 0 };
    actual.cantidad += 1;
    actual.total += item.monto;
    totales.set(etiqueta, actual);
  }
  return Array.from(totales.entries())
    .map(([etiqueta, v]) => ({ etiqueta, cantidad: v.cantidad, total: v.total }))
    .sort((a, b) => b.total - a.total);
}

/**
 * Analíticas de Migao (prioridad actual): pedidos, ganancias, comensales/
 * clientes, desempeño por mesero, y tiempos de Cocina/entrega. Los demás
 * módulos (Insumos, Talleres, Con Sentido, Pedidos) todavía no tienen datos
 * operativos reales que analizar — se agregan cuando existan.
 */
export async function obtenerAnalyticsMigao(desde: string, hasta: string) {
  const [pedidos, ganancias, ingresosPorMetodo, administrativo, meseros, cocina, entrega] = await Promise.all([
    repo.getResumenPedidos(desde, hasta),
    repo.getGanancias(desde, hasta),
    repo.getIngresosPorMetodoPago(desde, hasta),
    repo.getResumenAdministrativo(desde, hasta),
    repo.getParametrosMeseros(desde, hasta),
    repo.getParametrosCocina(desde, hasta),
    repo.getTiempoEntrega(desde, hasta),
  ]);

  const efectivo = Number(ingresosPorMetodo.efectivo);
  const banco = Number(ingresosPorMetodo.banco);
  const ingresos = efectivo + banco;
  const costos = Number(ganancias.costos);

  return {
    pedidos: {
      cerradas: Number(pedidos.cerradas),
      canceladas: Number(pedidos.canceladas),
      comensales: Number(pedidos.comensales),
      clientesUnicos: Number(pedidos.clientes_unicos),
    },
    ganancias: {
      ingresos,
      efectivo,
      banco,
      costos,
      ganancia: ingresos - costos,
      itemsVendidos: Number(ganancias.items_vendidos),
    },
    meseros: meseros.map((m) => ({
      meseroId: m.mesero_id,
      meseroNombre: m.mesero_nombre,
      ordenes: Number(m.ordenes),
      totalVendido: Number(m.total_vendido),
      tiempoPromedioMin: m.tiempo_promedio_min !== null ? Number(m.tiempo_promedio_min) : null,
      canceladas: Number(m.canceladas),
    })),
    cocina: {
      itemsPreparados: Number(cocina.items_preparados),
      tiempoPromedioMin: cocina.tiempo_promedio_min !== null ? Number(cocina.tiempo_promedio_min) : null,
    },
    entrega: {
      itemsEntregados: Number(entrega.items_entregados),
      tiempoPromedioMin: entrega.tiempo_promedio_min !== null ? Number(entrega.tiempo_promedio_min) : null,
    },
    administrativo: {
      cuentas: Number(administrativo.cuentas),
      total: Number(administrativo.total),
    },
  };
}

export async function obtenerAnalyticsConSentido(desde: string, hasta: string): Promise<AnalyticsConSentido> {
  const [ingresos, ingresosPorMetodo, ventasPorCategoria, productosTop] = await Promise.all([
    repo.getIngresosConSentido(desde, hasta),
    repo.getIngresosPorMetodoPagoConSentido(desde, hasta),
    repo.getVentasPorCategoriaConSentido(desde, hasta),
    repo.getProductosTopConSentido(desde, hasta, 5),
  ]);
  // Con Sentido no vincula sus ventas a un cliente (son ventas de mostrador,
  // ver con_sentido_venta_items) — no hay de dónde sacar "clientes frecuentes"
  // reales todavía, así que queda vacío en vez de inventar datos.
  const clientes: { cliente_nombre: string; compras: string; total: string }[] = [];

  // "ingresos" sale de movimientos_caja (efectivo+banco), no de sumar
  // con_sentido_ventas.monto: así incluye también los ingresos que alguien
  // registró a mano desde Caja General con área "Con Sentido" (mismo
  // criterio que ganancias.ingresos en Migao) — ventasCount/categoría/top sí
  // se quedan acotados a ventas reales con ítems, un ingreso manual no los tiene.
  const efectivo = Number(ingresosPorMetodo.efectivo || 0);
  const banco = Number(ingresosPorMetodo.banco || 0);

  return {
    ingresos: efectivo + banco,
    efectivo,
    banco,
    ventasCount: Number(ingresos.cantidad || 0),
    ventasPorCategoria: ventasPorCategoria.map((v) => ({
      categoria: v.categoria,
      cantidad: Number(v.cantidad),
      total: Number(v.total),
    })),
    productosTopVendidos: productosTop.map((p) => ({
      productoNombre: p.producto_nombre,
      cantidadVendida: Number(p.cantidad),
      ingresoTotal: Number(p.total),
    })),
    clientesFrecuentes: clientes.map((c) => ({
      clienteNombre: c.cliente_nombre,
      compras: Number(c.compras),
      totalGastado: Number(c.total),
    })),
  };
}

export async function obtenerAnalyticsInsumos(desde: string, hasta: string): Promise<AnalyticsInsumos> {
  const [ingresos, productosVendidos, costos] = await Promise.all([
    repo.getIngresosModulo(2, desde, hasta),
    repo.getProductosTopVendidos(2, desde, hasta, 10),
    repo.getCostosModulo(2, desde, hasta),
  ]);

  const totalCostos = Number(costos.total_costos || 0);
  const totalIngresos = Number(ingresos.total || 0);
  const ganancia = totalIngresos - totalCostos;

  return {
    ingresos: totalIngresos,
    costos: totalCostos,
    ganancia,
    margenNeto: totalIngresos > 0 ? Math.round((ganancia / totalIngresos) * 100) : 0,
    ventasCount: Number(ingresos.cantidad || 0),
    productosVendidos: productosVendidos.map((p) => ({
      productoNombre: p.producto_nombre,
      cantidadVendida: Number(p.cantidad),
      costo: Number(p.costo || 0),
      precio: Number(p.precio),
      margen: Number(p.precio) - Number(p.costo || 0),
    })),
  };
}

/**
 * Analíticas de Talleres: a diferencia de Insumos (que vende producto con
 * costo/margen), Talleres todavía no tiene una operación de catálogo propia
 * — es solo un área económica a la que ahora se puede etiquetar un ingreso o
 * un egreso (ver Caja General/Pedidos/Con Sentido). Por eso la vista es
 * deliberadamente simple: ingresos, egresos y saldo neto, nada de COGS ni
 * top de productos. moduloId=3 ('talleres', ver modulos en database/mysql/schema.sql).
 */
export async function obtenerAnalyticsTalleres(desde: string, hasta: string): Promise<AnalyticsTalleres> {
  const [ingresos, egresos] = await Promise.all([
    repo.getIngresosModulo(3, desde, hasta),
    repo.getEgresosModulo(3, desde, hasta),
  ]);

  const totalIngresos = Number(ingresos.total || 0);
  const totalEgresos = Number(egresos.total || 0);

  return {
    ingresos: totalIngresos,
    egresos: totalEgresos,
    saldoNeto: totalIngresos - totalEgresos,
  };
}

export async function obtenerAnalyticsPedidos(desde: string, hasta: string): Promise<AnalyticsPedidos> {
  const [pedidos, porEstado, ganancias] = await Promise.all([
    repo.getPedidosResumen(desde, hasta),
    repo.getPedidosPorEstado(desde, hasta),
    repo.getGananciasPedidos(desde, hasta),
  ]);

  return {
    pedidosTotal: Number(pedidos.total),
    ingresoTotal: Number(pedidos.ingreso_total || 0),
    costoTotal: Number(pedidos.costo_total || 0),
    gananciaTotal: Number(ganancias.ganancia_total || 0),
    margenPromedio: Number(ganancias.margen_promedio || 0),
    porEstado: porEstado.map((p) => ({
      estado: p.estado,
      cantidad: Number(p.cantidad),
      ingresoEstimado: Number(p.ingreso_estimado || 0),
    })),
    proximas_entregas: pedidos.proximas_entregas || [],
  };
}
