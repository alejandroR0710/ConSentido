import { pool } from "../../../shared/db/pool";
import { configBancolombia } from "./config";
import { avisar, avisarVerificacionManual, hora, nombreCorto, pesos, ROLES_ADMIN, ROLES_TODOS } from "./avisos";
import {
  agruparCobros,
  candidatos,
  Cobro,
  emparejarAutomatico,
  EstadoCobro,
  estadoDe,
  PagoLibre,
  REGLAS,
  SIN_CONEXION_MIN,
  TipoCobro,
} from "./emparejamiento";
import { PendienteVista, procesarPendientes, vistasDePendientes } from "./pendientes.service";
import * as repo from "./verificacion_banco.repository";
import type { EntradaGmail } from "./verificacion_banco.schema";

export { avisarVerificacionManual };

export interface CobroVista {
  clave: string;
  movimientoIds: number[];
  monto: number;
  createdAt: string;
  tipo: TipoCobro;
  estado: EstadoCobro;
  usuarioId: string | null;
  pago: { id: number; pagador: string; fechaPago: string; monto: number } | null;
  opciones: { id: number; pagador: string; fechaPago: string }[];
  /** Venta del e-commerce pagada con Wompi: id de la transacción ('' si no vino); null si no. */
  wompi: string | null;
  /** Para los avisos: áreas del cobro, mesa (Migao), nota del cajero y quién lo registró. */
  detalle: { areas: string[]; mesa: string | null; motivo: string | null; usuario: string | null };
}

export interface EstadoVerificacion {
  activa: boolean;
  conexion: { ultimoLatido: string | null; ok: boolean };
  cobros: CobroVista[];
  /** Cobros con pago vinculado (o verificados a mano) de las últimas 24 h. */
  vinculados: CobroVista[];
  pagosSinVincular: { id: number; pagador: string; monto: number; saldo: number; cuenta: string; fechaPago: string }[];
  noReconocidos: { gmailId: string; asunto: string; extracto: string; motivo: string; recibidoEn: string }[];
  pendientes: PendienteVista[];
}

const DIA_MS = 24 * 60 * 60 * 1000;
// Push de "Transferencia sin confirmar" solo hasta 1 h después de vencido el cobro (evita ráfagas de cobros viejos).
const AVISO_SIN_PAGO_MAX_MIN = 60;

/** Ventanas: cobros desde max(config.desde, ahora-24h); pagos libres 3 días antes. */
function ventanas(desdeConfig: Date, ahora: Date) {
  const cobros = new Date(Math.max(desdeConfig.getTime(), ahora.getTime() - DIA_MS));
  return { cobros, pagos: new Date(cobros.getTime() - 3 * DIA_MS) };
}

export async function recibirDeGmail(body: EntradaGmail): Promise<{ guardados: number }> {
  const guardados = await repo.guardarPagos(body.pagos);
  await repo.guardarNoReconocidos(body.noReconocidos);
  await emparejarYAvisar();
  return { guardados };
}

// Una sola corrida a la vez (sin procesos de fondo: solo se dispara desde peticiones). Las acciones
// sobre cobros pendientes que registran (elegir pago, aprobar, reintentar) van en la misma fila,
// para que el emparejamiento no vincule el cobro recién registrado a otro pago mientras tanto.
let enCurso: Promise<void> | null = null;
let ultimoFin = 0;
const RECIENTE_MS = 5000;

function encolar<T>(fn: () => Promise<T>, esEmparejamiento: boolean): Promise<T> {
  const previa = enCurso ?? Promise.resolve();
  const p = previa.then(fn);
  const fin: Promise<void> = p.then(
    () => undefined,
    () => undefined,
  ).then(() => {
    if (esEmparejamiento) ultimoFin = Date.now();
    if (enCurso === fin) enCurso = null;
  });
  enCurso = fin;
  return p;
}

/** Corre el emparejamiento siempre, encadenado detrás de la corrida en vuelo (si la hay). */
export function emparejarYAvisar(): Promise<void> {
  return encolar(emparejarYAvisarUnaVez, true);
}

/** Corre `fn` en la misma fila que el emparejamiento (nunca a la vez que una corrida). No llamar desde dentro de una corrida. */
export function enSerie<T>(fn: () => Promise<T>): Promise<T> {
  return encolar(fn, false);
}

/** Desde el panel: espera la corrida en vuelo; si la última terminó hace < 5 s, no corre otra. */
async function emparejarSiHaceFalta(): Promise<void> {
  if (enCurso) return enCurso;
  if (Date.now() - ultimoFin < RECIENTE_MS) return;
  return emparejarYAvisar();
}

const claveGrupoHuerfano = (h: { id: number; refEntidad: string | null; refId: string | null; cobroCreadoEn: Date | null }) =>
  h.refEntidad && h.refId && h.cobroCreadoEn
    ? `${h.refEntidad}:${h.refId}:${h.cobroCreadoEn.toISOString()}`
    : `vinculo:${h.id}`;

async function emparejarYAvisarUnaVez(): Promise<void> {
  const { desde } = configBancolombia();
  if (!desde) return;
  const ahora = new Date();
  const v = ventanas(desde, ahora);

  // 0. Cobros pendientes de verificación: se registran al llegar su pago (antes del emparejamiento
  //    normal, así el cobro recién registrado ya queda vinculado y no se toma como cobro libre).
  let retenidos = new Set<number>();
  try {
    retenidos = await procesarPendientes(v.cobros);
  } catch (err) {
    console.error("[verificacion_banco] cobros pendientes", err);
  }

  // 1. Vínculos cuyo movimiento se borró. Si la fila se re-creó partida (cerrarTaller: misma
  //    referencia y hora), el vínculo pasa a la hermana sin avisar; si no, un aviso por cobro.
  const huerfanos = await repo.vinculosHuerfanos();
  const sinHermana: typeof huerfanos = [];
  for (const h of huerfanos) {
    const movido =
      h.refEntidad && h.refId && h.cobroCreadoEn
        ? await repo.reasignarVinculoAHermana(h.id, h.refEntidad, h.refId, h.cobroCreadoEn)
        : false;
    if (!movido) sinHermana.push(h);
  }
  if (sinHermana.length > 0) {
    const grupos = new Map<string, typeof huerfanos>();
    for (const h of sinHermana) {
      const k = claveGrupoHuerfano(h);
      const g = grupos.get(k);
      if (g) g.push(h); else grupos.set(k, [h]);
    }
    const pagos = await repo.obtenerPagos([...new Set(sinHermana.map((h) => h.pagoId))]);
    for (const [clave, g] of grupos) {
      const monto = g.reduce((s, h) => s + Math.round(h.monto * 100), 0) / 100;
      for (const pagoId of new Set(g.map((h) => h.pagoId))) {
        await repo.auditarVinculosBorrados(pagoId, {
          cobro: clave,
          vinculos: g.filter((h) => h.pagoId === pagoId).map((h) => ({ id: h.id, monto: h.monto })),
          refEntidad: g[0].refEntidad,
          refId: g[0].refId,
          cobroCreadoEn: g[0].cobroCreadoEn?.toISOString() ?? null,
        });
      }
      if (!(await repo.marcarAlerta(`borrado:${clave}`))) continue;
      const p = pagos.find((x) => x.id === g[0].pagoId);
      await avisar(ROLES_ADMIN, {
        titulo: "🗑️ Se borró un cobro con pago confirmado",
        cuerpo: `Pago de ${p ? nombreCorto(p.pagador) : "un cliente"} por ${pesos(monto)} quedó sin vincular.`,
      });
    }
    await repo.borrarVinculos(sinHermana.map((h) => h.id));
  }

  // 2. Emparejamiento automático (sin los pares desvinculados a mano).
  const cobros = agruparCobros(await repo.listarFilasBanco(v.cobros));
  const excluidos = await repo.listarExclusiones(cobros.flatMap((c) => c.filas.map((f) => f.id)));
  const libres = await repo.listarPagosLibres(v.pagos);
  // Sin los pagos que se le retuvieron a un pendiente por servirle también a un cobro normal.
  const pares = emparejarAutomatico(cobros, libres.filter((p) => !retenidos.has(p.id)), excluidos);
  const emparejados = new Set(pares.map((p) => p.cobroClave));
  for (const par of pares) {
    const cobro = cobros.find((c) => c.clave === par.cobroClave)!;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await repo.crearVinculos(client, par.pagoId, cobro.filas, null);
      await client.query("COMMIT");
      cobro.pagoId = par.pagoId;
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("[verificacion_banco] no se pudo vincular", cobro.clave, err);
    } finally {
      client.release();
    }
  }

  // 3. Cobros vencidos sin pago (los emparejados en esta corrida no cuentan, aunque el INSERT fallara).
  const latido = await repo.obtenerUltimoLatido();
  const pagosActuales = pares.length > 0 ? await repo.listarPagosLibres(v.pagos) : libres;
  for (const c of cobros) {
    if (c.pagoId != null || c.manual || emparejados.has(c.clave)) continue;
    // Solo cobros recientes: los de hace horas no se avisan por push (siguen en "Cobros sin pago").
    if ((ahora.getTime() - c.createdAt.getTime()) / 60000 > REGLAS[c.tipo].venceMin + AVISO_SIN_PAGO_MAX_MIN) continue;
    const ops = candidatos(c, pagosActuales, excluidos).length;
    if (estadoDe(c, ops, ahora, latido) !== "sin_pago") continue;
    if (!(await repo.marcarAlerta(`${c.clave}:sin_pago`))) continue;
    await avisar(ROLES_TODOS, {
      titulo: "⚠️ Transferencia sin confirmar",
      cuerpo: `${pesos(c.monto)} registrado a las ${hora(c.createdAt)} no ha llegado a Bancolombia.`,
    });
  }

  // 4. Sin conexión prolongada con turno abierto.
  if (latido && (ahora.getTime() - latido.getTime()) / 60000 > 15 && (await repo.inicioTurnoAbierto())) {
    if (await repo.marcarAlerta(`sin_conexion:${latido.toISOString()}`)) {
      await avisar(ROLES_ADMIN, {
        titulo: "📡 Sin conexión con Gmail",
        cuerpo: `La verificación de transferencias no recibe datos desde las ${hora(latido)}.`,
      });
    }
  }
}

type DetalleMov = { modulo: string | null; motivo: string | null; usuario: string | null; mesa: string | null };

function detalleDe(ds: (DetalleMov | undefined)[]): CobroVista["detalle"] {
  const v = ds.filter((d): d is DetalleMov => d != null);
  return {
    areas: [...new Set(v.map((d) => d.modulo).filter((x): x is string => !!x))],
    mesa: v.find((d) => d.mesa)?.mesa ?? null,
    motivo: v.find((d) => d.motivo)?.motivo ?? null,
    usuario: v.find((d) => d.usuario)?.usuario ?? null,
  };
}

export async function calcularEstado(): Promise<EstadoVerificacion> {
  const { desde } = configBancolombia();
  if (!desde) {
    return {
      activa: false,
      conexion: { ultimoLatido: null, ok: false },
      cobros: [],
      vinculados: [],
      pagosSinVincular: [],
      noReconocidos: [],
      pendientes: [],
    };
  }

  await emparejarSiHaceFalta();
  const ahora = new Date();
  const v = ventanas(desde, ahora);
  const latido = await repo.obtenerUltimoLatido();
  const cobros: Cobro[] = agruparCobros(await repo.listarFilasBanco(v.cobros));
  const excluidos = await repo.listarExclusiones(cobros.flatMap((c) => c.filas.map((f) => f.id)));
  // Sin el límite móvil de ~4 días: un pago viejo sin vincular sigue a la vista hasta que se vincule o
  // descarte. Solo se excluye lo anterior a la activación (candidatos ya filtra por hora).
  const libres = await repo.listarPagosLibres(new Date(desde.getTime() - 3 * DIA_MS));
  const turno = await repo.inicioTurnoAbierto();

  const pagoIds = [...new Set(cobros.map((c) => c.pagoId).filter((x): x is number => x != null))];
  const info = new Map((await repo.obtenerPagos(pagoIds)).map((p) => [p.id, p]));
  const libresPorId = new Map<number, PagoLibre & { pagador: string; cuenta: string }>(libres.map((p) => [p.id, p]));
  const detalles = await repo.detallesDeMovimientos(cobros.flatMap((c) => c.filas.map((f) => f.id)));
  const iso = (d: Date) => d.toISOString();

  const vistas: CobroVista[] = [];
  const vinculados: CobroVista[] = [];
  for (const c of cobros) {
    const opciones = c.pagoId == null && !c.manual ? candidatos(c, libres, excluidos) : [];
    const estado = estadoDe(c, opciones.length, ahora, latido);
    const confirmado = estado === "confirmado" || estado === "verificado_manual" || estado === "wompi";
    const pi = c.pagoId != null ? info.get(c.pagoId) : undefined;
    const vista: CobroVista = {
      clave: c.clave,
      movimientoIds: c.filas.map((f) => f.id),
      monto: c.monto,
      createdAt: iso(c.createdAt),
      tipo: c.tipo,
      estado,
      usuarioId: c.usuarioId,
      pago: pi ? { id: pi.id, pagador: pi.pagador, fechaPago: iso(pi.fechaPago), monto: pi.monto } : null,
      opciones: opciones.map((o) => ({
        id: o.id,
        pagador: libresPorId.get(o.id)?.pagador ?? "",
        fechaPago: iso(o.fechaPago),
      })),
      detalle: detalleDe(c.filas.map((f) => detalles.get(f.id))),
      wompi: c.wompi,
    };
    // Historial: todos los vinculados de las últimas 24 h (los cobros confirmados solo del turno abierto).
    if (confirmado) vinculados.push(vista);
    if (confirmado && !(turno && c.createdAt >= turno)) continue;
    vistas.push(vista);
  }

  const montos = new Map((await repo.obtenerMontosPagos(libres.map((p) => p.id))).map((p) => [p.id, p.monto]));
  const noRec = await repo.listarNoReconocidos();
  const pendientes = await vistasDePendientes(libres);

  return {
    activa: true,
    conexion: {
      ultimoLatido: latido ? iso(latido) : null,
      ok: !!latido && (ahora.getTime() - latido.getTime()) / 60000 <= SIN_CONEXION_MIN,
    },
    cobros: vistas,
    vinculados,
    pagosSinVincular: libres.map((p) => ({
      id: p.id,
      pagador: p.pagador,
      monto: montos.get(p.id) ?? p.saldo,
      saldo: p.saldo,
      cuenta: p.cuenta,
      fechaPago: iso(p.fechaPago),
    })),
    noReconocidos: noRec.map((n) => ({ ...n, recibidoEn: iso(n.recibidoEn) })),
    pendientes,
  };
}
