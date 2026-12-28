import type { PagoLibre } from "./emparejamiento";

const MIN_MS = 60000;
const ANTES_MIN = 30;
const DESPUES_MIN = 10;
const centavos = (n: number) => Math.round(n * 100);

export interface PendienteBanco {
  montoBanco: number;
  creadoEn: Date;
}

/** Pagos libres (saldo > 0) con el mismo monto (en centavos) y fecha dentro de [creadoEn − 30 min, creadoEn + 10 min]. */
export function candidatosDePendiente(p: PendienteBanco, pagos: PagoLibre[]): PagoLibre[] {
  const t = p.creadoEn.getTime();
  const desde = t - ANTES_MIN * MIN_MS;
  const hasta = t + DESPUES_MIN * MIN_MS;
  const m = centavos(p.montoBanco);
  return pagos.filter((pago) => {
    const f = pago.fechaPago.getTime();
    const saldo = centavos(pago.saldo);
    return saldo > 0 && saldo === m && f >= desde && f <= hasta;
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
