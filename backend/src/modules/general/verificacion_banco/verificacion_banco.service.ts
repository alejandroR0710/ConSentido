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
  new Intl.DateTimeFormat("es-CO", { timeZone: ZONA, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);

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
  await repo.registrarLatido();
  await emparejarYAvisar();
  return { guardados };
}

export async function emparejarYAvisar(): Promise<void> {
  const { desde } = configBancolombia();
  if (!desde) return;
  const ahora = new Date();
  const v = ventanas(desde, ahora);

  // 1. Cobros borrados que tenían pago confirmado.
  const huerfanos = await repo.vinculosHuerfanos();
  if (huerfanos.length > 0) {
    const pagos = await repo.obtenerPagos([...new Set(huerfanos.map((h) => h.pagoId))]);
    for (const h of huerfanos) {
      if (!(await repo.marcarAlerta(`borrado:${h.id}`))) continue;
      const p = pagos.find((x) => x.id === h.pagoId);
      await avisar(ROLES_ADMIN, {
        titulo: "🗑️ Se borró un cobro con pago confirmado",
        cuerpo: `Pago de ${p ? nombreCorto(p.pagador) : "un cliente"} por ${pesos(h.monto)} quedó sin vincular.`,
      });
    }
    await repo.borrarVinculos(huerfanos.map((h) => h.id));
  }

  // 2. Emparejamiento automático.
  const cobros = agruparCobros(await repo.listarFilasBanco(v.cobros));
  const libres = await repo.listarPagosLibres(v.pagos);
  const pares = emparejarAutomatico(cobros, libres);
  for (const par of pares) {
    const cobro = cobros.find((c) => c.clave === par.cobroClave)!;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await repo.crearVinculos(
        client,
        par.pagoId,
        cobro.filas.map((f) => ({ movimientoId: f.id, monto: f.monto, refEntidad: f.refEntidad, refId: f.refId })),
        null,
      );
      await client.query("COMMIT");
      cobro.pagoId = par.pagoId;
    } catch (err) {
      await client.query("ROLLBACK");
      console.error("[verificacion_banco] no se pudo vincular", cobro.clave, err);
    } finally {
      client.release();
    }
  }

  // 3. Cobros vencidos sin pago.
  const latido = await repo.obtenerUltimoLatido();
  const pagosActuales = pares.length > 0 ? await repo.listarPagosLibres(v.pagos) : libres;
  for (const c of cobros) {
    if (c.pagoId != null || c.manual) continue;
    const ops = candidatos(c, pagosActuales).length;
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

  await emparejarYAvisar();
  const ahora = new Date();
  const v = ventanas(desde, ahora);
  const latido = await repo.obtenerUltimoLatido();
  const cobros: Cobro[] = agruparCobros(await repo.listarFilasBanco(v.cobros));
  const libres = await repo.listarPagosLibres(v.pagos);
  const turno = await repo.inicioTurnoAbierto();

  const pagoIds = [...new Set(cobros.map((c) => c.pagoId).filter((x): x is number => x != null))];
  const info = new Map((await repo.obtenerPagos(pagoIds)).map((p) => [p.id, p]));
  const libresPorId = new Map<number, PagoLibre & { pagador: string; cuenta: string }>(libres.map((p) => [p.id, p]));
  const iso = (d: Date) => d.toISOString();

  const vistas: CobroVista[] = [];
  for (const c of cobros) {
    const opciones = c.pagoId == null && !c.manual ? candidatos(c, libres) : [];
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
