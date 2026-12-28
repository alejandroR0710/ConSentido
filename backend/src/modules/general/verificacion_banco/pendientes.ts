import { agruparCobros, type FilaBanco, type PagoLibre } from "./emparejamiento";

const MIN_MS = 60000;
const ANTES_MIN = 30;
const DESPUES_MIN = 10;
const centavos = (n: number) => Math.round(n * 100);

/** Monto del pendiente vs saldo del pago: iguales en centavos o, con centavos, igual a su redondeo a pesos. */
export function montoCoincide(saldo: number, montoBanco: number): boolean {
  const m = centavos(montoBanco);
  const s = centavos(saldo);
  return s === m || (m % 100 !== 0 && s === Math.round(montoBanco) * 100);
}

export interface PendienteBanco {
  montoBanco: number;
  creadoEn: Date;
}

/** Pagos libres (saldo > 0) con el mismo monto (en centavos) y fecha dentro de [creadoEn − 30 min, creadoEn + 10 min]. */
export function candidatosDePendiente(p: PendienteBanco, pagos: PagoLibre[]): PagoLibre[] {
  const t = p.creadoEn.getTime();
  const desde = t - ANTES_MIN * MIN_MS;
  const hasta = t + DESPUES_MIN * MIN_MS;
  return pagos.filter((pago) => {
    const f = pago.fechaPago.getTime();
    const saldo = centavos(pago.saldo);
    // La transferencia llega en pesos enteros: un monto con centavos también casa con su redondeo.
    return saldo > 0 && montoCoincide(pago.saldo, p.montoBanco) && f >= desde && f <= hasta;
  });
}

/**
 * Par solo si el pendiente tiene exactamente un candidato y ese pago es candidato de exactamente
 * un pendiente. `ambiguos` son los pendientes con candidatos que no quedaron emparejados.
 */
export function emparejarPendientes(
  pendientes: { id: number; montoBanco: number; creadoEn: Date }[],
  pagos: PagoLibre[],
): { pares: { pendienteId: number; pagoId: number }[]; ambiguos: number[] } {
  const porPendiente = new Map<number, PagoLibre[]>();
  const porPago = new Map<number, number>();
  for (const p of pendientes) {
    const cand = candidatosDePendiente(p, pagos);
    porPendiente.set(p.id, cand);
    for (const c of cand) porPago.set(c.id, (porPago.get(c.id) ?? 0) + 1);
  }
  const pares: { pendienteId: number; pagoId: number }[] = [];
  const ambiguos: number[] = [];
  for (const p of pendientes) {
    const cand = porPendiente.get(p.id) ?? [];
    if (cand.length === 1 && porPago.get(cand[0].id) === 1) {
      pares.push({ pendienteId: p.id, pagoId: cand[0].id });
    } else if (cand.length >= 1) {
      ambiguos.push(p.id);
    }
  }
  return { pares, ambiguos };
}

/**
 * Filas de banco que escribió el registro de un pendiente:
 * - el cobro (misma referencia y hora) por el monto exacto, o todas las libres si suman exacto;
 * - con un pago apartado (`tope` = su saldo), también las filas libres que suman menos que el monto
 *   del pendiente (la propina de Migao va a migao_propinas, no a caja): lo que sobra queda en el pago.
 *   Si se conoce la referencia del registro (`deReferencia`), solo cuentan las filas con esa referencia.
 * null si no se puede saber con certeza.
 */
export function filasDelRegistro(
  filas: FilaBanco[],
  montoBanco: number,
  opts: { tope?: number | null; deReferencia?: ((f: FilaBanco) => boolean) | null } = {},
): FilaBanco[] | null {
  const libres = filas.filter((f) => f.pagoId == null && !f.manual);
  if (libres.length === 0) return null;
  const m = centavos(montoBanco);
  const suma = (fs: FilaBanco[]) => fs.reduce((s, f) => s + centavos(f.monto), 0);
  const exactos = agruparCobros(libres).filter((c) => centavos(c.monto) === m);
  if (exactos.length === 1) return exactos[0].filas;
  if (exactos.length > 1) return null;
  if (suma(libres) === m) return libres;
  if (opts.tope == null) return null;
  const base = opts.deReferencia ? libres.filter(opts.deReferencia) : libres;
  const total = suma(base);
  if (base.length === 0 || total <= 0 || total > m || total > centavos(opts.tope)) return null;
  return base;
}
