export type TipoCobro = "mostrador" | "distancia";
export type EstadoCobro =
  | "confirmado"
  | "verificado_manual"
  | "wompi"
  | "esperando"
  | "ambiguo"
  | "sin_pago"
  | "sin_conexion";

export interface FilaBanco {
  id: number;
  monto: number;
  createdAt: Date;
  moduloSlug: string | null;
  refEntidad: string | null;
  refId: string | null;
  usuarioId: string | null;
  pagoId: number | null;
  manual: boolean;
  /** Venta del e-commerce pagada con Wompi: id de la transacción ('' si no vino); null si no. */
  wompi?: string | null;
}

export interface Cobro {
  clave: string;
  filas: FilaBanco[];
  monto: number;
  createdAt: Date;
  tipo: TipoCobro;
  usuarioId: string | null;
  pagoId: number | null;
  manual: boolean;
  wompi: string | null;
}

export interface PagoLibre {
  id: number;
  saldo: number;
  fechaPago: Date;
}

export const REGLAS: Record<TipoCobro, { antesMin: number; despuesMin: number; venceMin: number }> = {
  mostrador: { antesMin: 30, despuesMin: 10, venceMin: 15 },
  distancia: { antesMin: 4320, despuesMin: 10, venceMin: 120 },
};

export const SIN_CONEXION_MIN = 5;

const MIN_MS = 60000;
const centavos = (n: number) => Math.round(n * 100);

/** Entidades cuyo cobro se hace a distancia (abono de pedido, cobro de vale, abono/saldo de taller). */
// Las ventas del e-commerce también: el cliente pagó en línea, a veces horas antes de que entren a Caja.
const ENTIDADES_DISTANCIA = new Set(["pedido_abonos", "vales_cobro", "reserva_taller", "ecommerce_ventas"]);

/**
 * La entidad manda: un abono de pedido se reparte por área (slug migao, con_sentido…) y un
 * taller cerrado pasa a slug talleres/migao, pero siguen siendo cobros a distancia.
 * Sin entidad conocida se usa el área de origen.
 */
export function tipoDeModulo(refEntidad: string | null, slug: string | null): TipoCobro {
  if (refEntidad && ENTIDADES_DISTANCIA.has(refEntidad)) return "distancia";
  return slug === "pedidos" || slug === "vales" || slug === "anticipos_talleres" ? "distancia" : "mostrador";
}

export function agruparCobros(filas: FilaBanco[]): Cobro[] {
  const grupos = new Map<string, FilaBanco[]>();
  for (const f of filas) {
    const clave = f.refEntidad && f.refId
      ? `${f.refEntidad}:${f.refId}:${f.createdAt.toISOString()}`
      : `mov:${f.id}`;
    const g = grupos.get(clave);
    if (g) g.push(f); else grupos.set(clave, [f]);
  }
  return [...grupos.entries()].map(([clave, fs]) => ({
    clave,
    filas: fs,
    monto: fs.reduce((s, f) => s + centavos(f.monto), 0) / 100,
    createdAt: fs[0].createdAt,
    tipo: tipoDeModulo(fs[0].refEntidad, fs[0].moduloSlug),
    usuarioId: fs[0].usuarioId,
    pagoId: fs.find((f) => f.pagoId != null)?.pagoId ?? null,
    manual: fs.some((f) => f.manual),
    wompi: fs.find((f) => f.wompi != null)?.wompi ?? null,
  }));
}

/** Pares (movimiento, pago) desvinculados a mano: clave `${movimientoId}:${pagoId}`. */
export type Exclusiones = Set<string>;
const SIN_EXCLUSIONES: Exclusiones = new Set();
export const claveExclusion = (movimientoId: number, pagoId: number) => `${movimientoId}:${pagoId}`;

export function candidatos(cobro: Cobro, pagos: PagoLibre[], excluidos: Exclusiones = SIN_EXCLUSIONES): PagoLibre[] {
  const r = REGLAS[cobro.tipo];
  const t = cobro.createdAt.getTime();
  const desde = t - r.antesMin * MIN_MS;
  const hasta = t + r.despuesMin * MIN_MS;
  const m = centavos(cobro.monto);
  return pagos.filter((p) => {
    const f = p.fechaPago.getTime();
    if (centavos(p.saldo) !== m || f < desde || f > hasta) return false;
    return !cobro.filas.some((fila) => excluidos.has(claveExclusion(fila.id, p.id)));
  });
}

export function emparejarAutomatico(
  cobros: Cobro[],
  pagos: PagoLibre[],
  excluidos: Exclusiones = SIN_EXCLUSIONES,
): { cobroClave: string; pagoId: number }[] {
  const libres = cobros.filter((c) => c.pagoId == null && !c.manual);
  const pagosOk = pagos.filter((p) => centavos(p.saldo) > 0);
  const porCobro = new Map<string, PagoLibre[]>();
  const porPago = new Map<number, number>();
  for (const c of libres) {
    const cand = candidatos(c, pagosOk, excluidos);
    porCobro.set(c.clave, cand);
    for (const p of cand) porPago.set(p.id, (porPago.get(p.id) ?? 0) + 1);
  }
  const res: { cobroClave: string; pagoId: number }[] = [];
  for (const c of libres) {
    const cand = porCobro.get(c.clave) ?? [];
    if (cand.length === 1 && porPago.get(cand[0].id) === 1) res.push({ cobroClave: c.clave, pagoId: cand[0].id });
  }
  return res;
}

export function estadoDe(cobro: Cobro, opciones: number, ahora: Date, ultimoLatido: Date | null): EstadoCobro {
  if (cobro.wompi != null) return "wompi";
  if (cobro.manual) return "verificado_manual";
  if (cobro.pagoId != null) return "confirmado";
  if (opciones >= 1) return "ambiguo";
  const transcurrido = (ahora.getTime() - cobro.createdAt.getTime()) / MIN_MS;
  if (transcurrido <= REGLAS[cobro.tipo].venceMin) return "esperando";
  if (!ultimoLatido || (ahora.getTime() - ultimoLatido.getTime()) / MIN_MS > SIN_CONEXION_MIN) return "sin_conexion";
  return "sin_pago";
}
