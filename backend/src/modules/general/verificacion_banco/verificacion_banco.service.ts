import { pool } from "../../../shared/db/pool";
import { enviarATodosDeRol, PayloadNotificacion } from "../notificaciones/notificaciones.service";
import { configBancolombia } from "./config";
import {
  agruparCobros,
  candidatos,
  Cobro,
  emparejarAutomatico,
  EstadoCobro,
  estadoDe,
  PagoLibre,
  SIN_CONEXION_MIN,
  TipoCobro,
} from "./emparejamiento";
import * as repo from "./verificacion_banco.repository";
import type { EntradaGmail } from "./verificacion_banco.schema";

export interface CobroVista {
  clave: string;
  movimientoIds: number[];
  monto: number;
  createdAt: string;
  tipo: TipoCobro;
  estado: EstadoCobro;
  usuarioId: string | null;
  pago: { id: number; pagador: string; fechaPago: string } | null;
  opciones: { id: number; pagador: string; fechaPago: string }[];
}

export interface EstadoVerificacion {
  activa: boolean;
  conexion: { ultimoLatido: string | null; ok: boolean };
  cobros: CobroVista[];
  pagosSinVincular: { id: number; pagador: string; monto: number; saldo: number; cuenta: string; fechaPago: string }[];
  noReconocidos: { gmailId: string; asunto: string; extracto: string; motivo: string; recibidoEn: string }[];
}

const DIA_MS = 24 * 60 * 60 * 1000;
const ZONA = "America/Bogota";
const ROLES_TODOS = ["Root", "Super Root", "Cajero"];
const ROLES_ADMIN = ["Root", "Super Root"];

const pesos = (n: number) => "$" + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
const hora = (d: Date) =>
  new Intl.DateTimeFormat("es-CO", { timeZone: ZONA, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

function nombreCorto(n: string): string {
  const t = n.trim().split(/\s+/);
  return t.length >= 3 ? `${t[0]} ${t[2]}` : n.trim();
}

async function avisar(roles: string[], payload: PayloadNotificacion): Promise<void> {
  for (const rol of roles) {
    try {
      await enviarATodosDeRol(rol, payload);
    } catch (err) {
      console.error("[verificacion_banco] push falló", rol, err);
    }
  }
}

/** Aviso de verificación manual (lo usa la ruta de verificar a mano). */
export async function avisarVerificacionManual(
  clave: string,
  usuario: string,
  monto: number,
  motivo: string,
): Promise<void> {
  if (!(await repo.marcarAlerta(`manual:${clave}`))) return;
  await avisar(ROLES_ADMIN, { titulo: "✋ Cobro verificado a mano", cuerpo: `${usuario} verificó ${pesos(monto)}: ${motivo}` });
}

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

// Una sola corrida a la vez (sin procesos de fondo: solo se dispara desde peticiones).
let enCurso: Promise<void> | null = null;
let ultimoFin = 0;
const RECIENTE_MS = 5000;

/** Corre el emparejamiento siempre, encadenado detrás de la corrida en vuelo (si la hay). */
export function emparejarYAvisar(): Promise<void> {
  const previa = enCurso;
  const p = (previa ? previa.catch(() => undefined) : Promise.resolve())
    .then(() => emparejarYAvisarUnaVez())
    .finally(() => {
      ultimoFin = Date.now();
      if (enCurso === p) enCurso = null;
    });
  enCurso = p;
  return p;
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
  const pares = emparejarAutomatico(cobros, libres, excluidos);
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

export async function calcularEstado(): Promise<EstadoVerificacion> {
  const { desde } = configBancolombia();
  if (!desde) {
    return { activa: false, conexion: { ultimoLatido: null, ok: false }, cobros: [], pagosSinVincular: [], noReconocidos: [] };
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
  const iso = (d: Date) => d.toISOString();

  const vistas: CobroVista[] = [];
  for (const c of cobros) {
    const opciones = c.pagoId == null && !c.manual ? candidatos(c, libres, excluidos) : [];
    const estado = estadoDe(c, opciones.length, ahora, latido);
    const confirmado = estado === "confirmado" || estado === "verificado_manual";
    // Los confirmados solo se muestran si son del turno abierto.
    if (confirmado && !(turno && c.createdAt >= turno)) continue;
    const pi = c.pagoId != null ? info.get(c.pagoId) : undefined;
    vistas.push({
      clave: c.clave,
      movimientoIds: c.filas.map((f) => f.id),
      monto: c.monto,
      createdAt: iso(c.createdAt),
      tipo: c.tipo,
      estado,
      usuarioId: c.usuarioId,
      pago: pi ? { id: pi.id, pagador: pi.pagador, fechaPago: iso(pi.fechaPago) } : null,
      opciones: opciones.map((o) => ({
        id: o.id,
        pagador: libresPorId.get(o.id)?.pagador ?? "",
        fechaPago: iso(o.fechaPago),
      })),
    });
  }

  const montos = new Map((await repo.obtenerMontosPagos(libres.map((p) => p.id))).map((p) => [p.id, p.monto]));
  const noRec = await repo.listarNoReconocidos();

  return {
    activa: true,
    conexion: {
      ultimoLatido: latido ? iso(latido) : null,
      ok: !!latido && (ahora.getTime() - latido.getTime()) / 60000 <= SIN_CONEXION_MIN,
    },
    cobros: vistas,
    pagosSinVincular: libres.map((p) => ({
      id: p.id,
      pagador: p.pagador,
      monto: montos.get(p.id) ?? p.saldo,
      saldo: p.saldo,
      cuenta: p.cuenta,
      fechaPago: iso(p.fechaPago),
    })),
    noReconocidos: noRec.map((n) => ({ ...n, recibidoEn: iso(n.recibidoEn) })),
  };
}
