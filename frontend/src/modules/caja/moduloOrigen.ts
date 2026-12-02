import type { ModuloOrigenSlug, MovimientoCaja } from "./api";

/** Un pago mixto se guarda como 2 movimientos ya con método puro (ver
 *  backend caja.service.ts::insertarMovimientosIngreso) — esto reconstruye
 *  la etiqueta "Mixta · efectivo"/"Mixta · banco" para mostrarlo en los
 *  historiales, sin que ningún cálculo tenga que dejar de usar el método puro. */
export function labelMetodoPago(
  m: Pick<MovimientoCaja, "metodo_pago" | "es_pago_mixto" | "referencia_banco">,
): string {
  const metodo = m.es_pago_mixto ? `Mixta · ${m.metodo_pago}` : m.metodo_pago;
  return m.referencia_banco ? `${metodo} · Ref ${m.referencia_banco}` : metodo;
}

// Con Sentido primero a propósito: es el origen más común de un ingreso
// registrado a mano desde acá (Migao casi siempre cobra desde su propia
// pantalla) — varios formularios usan MODULOS_ORIGEN[0] como valor por
// defecto, así que el orden decide qué área queda pre-seleccionada.
export const MODULOS_ORIGEN: { value: ModuloOrigenSlug; label: string; icon: string }[] = [
  { value: "con_sentido", label: "Con Sentido", icon: "🎨" },
  { value: "migao", label: "Migao (POS)", icon: "🍽️" },
  { value: "talleres", label: "Talleres", icon: "🔧" },
  { value: "pedidos", label: "Pedidos", icon: "🚚" },
  { value: "insumos", label: "Insumos", icon: "📦" },
  { value: "general", label: "General", icon: "📊" },
];

export const LABEL_POR_MODULO_SLUG: Record<string, string> = {
  ...Object.fromEntries(MODULOS_ORIGEN.map((m) => [m.value, m.label])),
  // "anticipos_talleres" (como "vales") no es seleccionable en los
  // formularios — el backend lo asigna solo al abono/saldo de una reserva de
  // Talleres (ver talleres.service.ts::crearReserva/cobrarSaldo), nunca algo
  // que un cajero elija a mano. Solo necesita una etiqueta legible para que
  // los desgloses/impresos de Caja no muestren el slug crudo mientras la
  // reserva no se cierra (cerrarTaller lo reclasifica a "talleres"/"migao").
  anticipos_talleres: "Anticipos de Talleres",
};

/** Agrupa movimientos de un tipo (ingreso/egreso) sumando por su origen (área
 *  o categoría de gasto), para mostrar de qué se compone el total — no solo
 *  la suma. Usado tanto para el desglose en pantalla como para armar el
 *  resumen imprimible de un día/turno (ver caja/factura.ts). */
export function agruparPorEtiqueta(movimientos: MovimientoCaja[], tipo: "ingreso" | "egreso") {
  const porEtiqueta = new Map<string, number>();
  for (const m of movimientos) {
    if (m.tipo !== tipo || m.es_bolsillo) continue;
    const etiqueta =
      tipo === "ingreso"
        ? (m.modulo_origen_slug ? (LABEL_POR_MODULO_SLUG[m.modulo_origen_slug] ?? m.modulo_origen_slug) : "Otro")
        : (m.categoria_gasto_nombre ?? "Otro");
    porEtiqueta.set(etiqueta, (porEtiqueta.get(etiqueta) ?? 0) + Number(m.monto));
  }
  return Array.from(porEtiqueta.entries()).sort((a, b) => b[1] - a[1]);
}

export interface ResumenAreaActual {
  slug: ModuloOrigenSlug;
  label: string;
  icon: string;
  ingresosEfectivo: number;
  ingresosBanco: number;
  egresos: number;
}

// Las 3 áreas operativas actuales — ver encabezado de "Movimientos del
// turno" en CajaPage.tsx. Pedidos/Insumos/General no se muestran ahí (poco
// movimiento propio o son más bien transversales).
const AREAS_RESUMEN_TURNO: ModuloOrigenSlug[] = ["migao", "con_sentido", "talleres"];

/** Desglose de ingresos (efectivo/banco) y egresos por cada una de las 3
 *  áreas operativas, a partir de los movimientos ya cargados (sin ir al
 *  backend) — un egreso cuenta para un área solo si trae su propio
 *  modulo_origen_slug (igual que un ingreso, que siempre lo trae). */
export function resumenPorAreaActual(movimientos: MovimientoCaja[]): ResumenAreaActual[] {
  return AREAS_RESUMEN_TURNO.map((slug) => {
    const deArea = movimientos.filter((m) => m.modulo_origen_slug === slug && !m.es_bolsillo);
    const meta = MODULOS_ORIGEN.find((m) => m.value === slug)!;
    return {
      slug,
      label: meta.label,
      icon: meta.icon,
      ingresosEfectivo: deArea
        .filter((m) => m.tipo === "ingreso" && m.metodo_pago === "efectivo")
        .reduce((sum, m) => sum + Number(m.monto), 0),
      ingresosBanco: deArea
        .filter((m) => m.tipo === "ingreso" && m.metodo_pago === "banco")
        .reduce((sum, m) => sum + Number(m.monto), 0),
      egresos: deArea.filter((m) => m.tipo === "egreso").reduce((sum, m) => sum + Number(m.monto), 0),
    };
  });
}

/** Igual que `agruparPorEtiqueta`, pero además desglosa cuánto de cada
 *  etiqueta entró en efectivo vs. banco — usado en el resumen del día del
 *  calendario de Historial de Caja, donde no basta con saber cuánto reunió
 *  cada área sino en qué se recibió. */
export function agruparPorEtiquetaConMetodo(movimientos: MovimientoCaja[], tipo: "ingreso" | "egreso") {
  const porEtiqueta = new Map<string, { total: number; efectivo: number; banco: number }>();
  for (const m of movimientos) {
    if (m.tipo !== tipo || m.es_bolsillo) continue;
    const etiqueta =
      tipo === "ingreso"
        ? (m.modulo_origen_slug ? (LABEL_POR_MODULO_SLUG[m.modulo_origen_slug] ?? m.modulo_origen_slug) : "Otro")
        : (m.categoria_gasto_nombre ?? "Otro");
    const actual = porEtiqueta.get(etiqueta) ?? { total: 0, efectivo: 0, banco: 0 };
    const monto = Number(m.monto);
    actual.total += monto;
    if (m.metodo_pago === "efectivo") actual.efectivo += monto;
    else actual.banco += monto;
    porEtiqueta.set(etiqueta, actual);
  }
  return Array.from(porEtiqueta.entries())
    .map(([etiqueta, datos]) => ({ etiqueta, ...datos }))
    .sort((a, b) => b.total - a.total);
}

/** Igual que `agruparPorEtiqueta`, pero agrupando SIEMPRE por área
 *  (modulo_origen_slug), sin importar el tipo — a diferencia de
 *  `agruparPorEtiqueta`, que para un egreso usa su categoría de gasto. Un
 *  egreso que no trae área propia (p. ej. "Egreso acumulado", que no tiene
 *  ese campo) cae en "Sin área". Usado donde interesa ver egresos por área
 *  en vez de por categoría (ver CajaHistorialPage.tsx). */
export function agruparPorArea(movimientos: MovimientoCaja[], tipo: "ingreso" | "egreso") {
  const porArea = new Map<string, number>();
  for (const m of movimientos) {
    if (m.tipo !== tipo || m.es_bolsillo) continue;
    const etiqueta = m.modulo_origen_slug ? (LABEL_POR_MODULO_SLUG[m.modulo_origen_slug] ?? m.modulo_origen_slug) : "Sin área";
    porArea.set(etiqueta, (porArea.get(etiqueta) ?? 0) + Number(m.monto));
  }
  return Array.from(porArea.entries()).sort((a, b) => b[1] - a[1]);
}
