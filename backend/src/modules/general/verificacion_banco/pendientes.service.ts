import { ZodError, ZodTypeAny } from "zod";
import { pool, type PoolClient } from "../../../shared/db/pool";
import { tienePermiso } from "../../../shared/middlewares/rbac.middleware";
import { Errors } from "../../../shared/utils/app-error";
import * as cajaService from "../caja/caja.service";
import { registrarIngresoSchema } from "../caja/caja.schema";
import * as migaoService from "../../migao/migao.service";
import { cerrarOrdenSchema, pagarItemsSchema, registrarAbonoSchema } from "../../migao/migao.schema";
import * as conSentidoService from "../../con_sentido/con_sentido.service";
import { registrarVentaSchema } from "../../con_sentido/con_sentido.schema";
import { avisar, avisarVerificacionManual, hora, nombreCorto, pesos, ROLES_ADMIN, ROLES_TODOS } from "./avisos";
import { configBancolombia } from "./config";
import { agruparCobros, candidatos, type FilaBanco, type PagoLibre } from "./emparejamiento";
import { candidatosDePendiente, emparejarPendientes, filasDelRegistro, montoCoincide } from "./pendientes";
import * as pRepo from "./pendientes.repository";
import type { EstadoPendiente, PendienteFila, TipoPendiente } from "./pendientes.repository";
import type { CrearPendienteInput } from "./pendientes.schema";
import { revisarGmailAhora } from "./script_gmail";
import * as repo from "./verificacion_banco.repository";

export interface PendienteVista {
  id: number;
  tipo: TipoPendiente;
  referenciaId: string | null;
  montoBanco: number;
  creadoEn: string;
  estado: EstadoPendiente;
  usuarioId: string;
  usuarioNombre: string;
  error: string | null;
  opciones: { id: number; pagador: string; fechaPago: string }[];
  pago: { id: number; pagador: string; fechaPago: string } | null;
  etiqueta: string;
  /** Cuerpo guardado: para "editar y reintentar" el frontend cancela y vuelve a crear con el formulario lleno. */
  payload: unknown;
  /** Orden de Migao (la propia o la de la parte); null en Caja y Con Sentido. */
  ordenId: string | null;
  /** Registrado con error (vincular/verificar a mano) cuyo cobro aún no tiene pago ni verificación. */
  sinVincular: boolean;
}

export type ResultadoEjecucion = "registrado" | "revisar" | "no_disponible" | "pago_no_libre" | "tiene_pago";

const MIN_MS = 60000;
const DIA_MS = 24 * 60 * MIN_MS;
/** Revisión rápida de Gmail desde /mios solo para cobros esperando de los últimos 20 min. */
const REVISAR_RAPIDO_MAX_MIN = 20;
const ALARMA_MIN = 15;
const centavos = (n: number) => Math.round(n * 100);

export const NOTA_AUTOMATICO = "registro automático al confirmar transferencia";
const NOTA_MANUAL = "registro al aprobar a mano el cobro pendiente";
export const SIN_COBRO_PAGO = "registrado; vincular a mano";
const SIN_COBRO_MANUAL = "registrado; verificar a mano";
const REGISTRANDO_HUERFANO = "verificar en el historial si se registró";

const TIPOS_MIGAO: TipoPendiente[] = ["migao_cerrar", "migao_items", "migao_abono"];

/** Cómo se registra cada tipo: el mismo servicio que habría llamado el botón, como la cajera original. */
export const EJECUTORES: Record<
  TipoPendiente,
  {
    permiso: string;
    schema: ZodTypeAny;
    ejecutar(p: PendienteFila): Promise<unknown>;
    /** Ids de los movimientos por banco que devolvió el servicio (si los devuelve). */
    idsBanco?(resultado: unknown): number[] | null;
  }
> = {
  caja_ingreso: {
    permiso: "general.caja.registrar_ingreso",
    schema: registrarIngresoSchema,
    ejecutar: (p) => cajaService.registrarIngreso(registrarIngresoSchema.parse(p.payload), p.usuarioId),
    // Ingreso manual → { movimientos, venta, factura }; con referenciaEntidad → movimientos[].
    idsBanco: (r: any) => {
      const movs = Array.isArray(r) ? r : Array.isArray(r?.movimientos) ? r.movimientos : null;
      if (!movs) return null;
      return movs.filter((m: any) => m?.metodo_pago === "banco" && m?.id != null).map((m: any) => Number(m.id));
    },
  },
  migao_cerrar: {
    permiso: "migao.ordenes.cerrar",
    schema: cerrarOrdenSchema,
    ejecutar: (p) =>
      migaoService.cerrarOrden(referencia(p), cerrarOrdenSchema.parse(p.payload), p.usuarioId, p.rolIds),
  },
  migao_items: {
    permiso: "migao.ordenes.cerrar",
    schema: pagarItemsSchema,
    ejecutar: (p) => migaoService.pagarItems(referencia(p), pagarItemsSchema.parse(p.payload), p.usuarioId),
  },
  migao_abono: {
    permiso: "migao.ordenes.cerrar",
    schema: registrarAbonoSchema,
    // referenciaId es la parte de la cuenta dividida.
    ejecutar: (p) => migaoService.registrarAbono(referencia(p), registrarAbonoSchema.parse(p.payload), p.usuarioId),
  },
  con_sentido_venta: {
    permiso: "con_sentido.ventas.crear",
    schema: registrarVentaSchema,
    ejecutar: (p) => conSentidoService.registrarVenta(registrarVentaSchema.parse(p.payload), p.usuarioId),
  },
};

function referencia(p: PendienteFila): string {
  if (!p.referenciaId) throw Errors.badRequest("El cobro pendiente no tiene la cuenta de Migao");
  return p.referenciaId;
}

function mensajeDeError(err: unknown): string {
  if (err instanceof ZodError) return err.issues.map((i) => i.message).join("; ");
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Lo que va por banco según el cuerpo ya validado: `hayBanco` y, en mixto, el monto exacto que debe
 * coincidir con `montoBanco` (en banco puro el total lo calcula el servicio: descuentos, propinas…).
 */
function ladoBanco(payload: any): { hayBanco: boolean; exacto: number | null } {
  if (payload?.dividir === true && Array.isArray(payload.partes)) {
    const conBanco = payload.partes.filter(
      (pt: any) => pt.metodoPago === "banco" || (pt.metodoPago === "mixto" && Number(pt.montoBanco) > 0),
    ).length;
    // Cada parte por banco es una transferencia aparte: un pendiente espera un solo pago.
    if (conBanco > 1) throw Errors.badRequest("Con varias transferencias, cobra cada parte por separado");
    const mixta = payload.partes.find((pt: any) => pt.metodoPago === "mixto" && Number(pt.montoBanco) > 0);
    return { hayBanco: conBanco === 1, exacto: mixta ? Number(mixta.montoBanco) : null };
  }
  if (payload?.metodoPago === "mixto") {
    const m = Number(payload.montoBanco);
    return { hayBanco: m > 0, exacto: m };
  }
  return { hayBanco: payload?.metodoPago === "banco", exacto: null };
}

/** Deja listo un cobro por banco: se guarda sin registrar y se registra cuando llegue la transferencia. */
export async function crearPendienteService(
  input: CrearPendienteInput,
  auth: { usuarioId: string; rolIds: number[] },
): Promise<PendienteVista> {
  if (!configBancolombia().desde) {
    throw Errors.badRequest("La verificación de transferencias de Bancolombia no está activa; registra el cobro normal");
  }
  const ej = EJECUTORES[input.tipo];
  if (!(await tienePermiso(auth.rolIds, ej.permiso))) {
    throw Errors.forbidden(`No tiene el permiso requerido: ${ej.permiso}`);
  }

  // Doble clic / reintento de red: la misma clave devuelve el mismo pendiente.
  const previo = await pRepo.pendientePorClave(input.clave);
  if (previo) {
    if (previo.estado === "cancelado") throw Errors.conflict("Ese cobro fue cancelado; vuelve a intentarlo");
    if (previo.usuarioId !== auth.usuarioId) throw Errors.conflict("Clave de cobro pendiente repetida");
    return (await armarVistas([previo], []))[0];
  }

  const datos = ej.schema.parse(input.payload);
  const banco = ladoBanco(datos);
  if (!banco.hayBanco) throw Errors.badRequest("Este cobro no lleva parte por banco; regístralo normal");
  if (banco.exacto != null && centavos(banco.exacto) !== centavos(input.montoBanco)) {
    throw Errors.badRequest("El monto por banco no coincide con la parte por banco del pago mixto");
  }

  const esMigao = TIPOS_MIGAO.includes(input.tipo);
  const referenciaId = esMigao ? input.referenciaId ?? null : null;
  let ordenId: string | null = null;
  if (esMigao) {
    if (!referenciaId) throw Errors.badRequest("Falta la cuenta de Migao");
    ordenId = input.tipo === "migao_abono" ? await pRepo.ordenDeParte(referenciaId) : referenciaId;
    if (!ordenId) throw Errors.notFound("Cuenta de Migao no encontrada");
  }

  const client = await pool.connect();
  let fila: PendienteFila;
  try {
    await client.query("BEGIN");
    if (ordenId) {
      if (!(await pRepo.bloquearOrden(client, ordenId))) throw Errors.notFound("Cuenta de Migao no encontrada");
      const activo = await pRepo.pendienteActivoDeOrden(ordenId, ["esperando", "registrando"], client);
      if (activo && activo.clave !== input.clave) {
        throw Errors.conflict("Esta cuenta ya tiene un cobro esperando transferencia");
      }
      // Un cobro en revisión puede registrarse al reintentarlo: otro encima cobraría dos veces la cuenta.
      if (await pRepo.pendienteActivoDeOrden(ordenId, ["revisar"], client)) {
        throw Errors.conflict("Esta cuenta tiene un cobro en revisión; resuélvelo primero");
      }
    }
    fila = await pRepo.crearPendiente(
      {
        clave: input.clave,
        tipo: input.tipo,
        referenciaId,
        // Se guarda el cuerpo tal cual llegó; al registrar se vuelve a validar con el schema del tipo.
        payload: input.payload,
        montoBanco: input.montoBanco,
        usuarioId: auth.usuarioId,
        rolIds: auth.rolIds,
        extra: input.extra ?? null,
      },
      client,
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  // "Revisar al instante": pide al Apps Script mirar Gmail ya (nunca lanza).
  void revisarGmailAhora().catch(() => undefined);
  return (await armarVistas([fila], []))[0];
}

/**
 * Corre dentro de la corrida única del emparejamiento: registra los pendientes cuyo pago llegó
 * (coincidencia única en las dos direcciones) y avisa una vez de los que llevan 15 min esperando.
 */
/**
 * Devuelve los pagos que se dejaron sin emparejar porque también le sirven a un cobro normal: el
 * emparejamiento normal tampoco debe tomarlos (los dos lados quedan 🔀 hasta que la cajera elija).
 */
export async function procesarPendientes(desdeCobros?: Date): Promise<Set<number>> {
  const retenidos = new Set<number>();
  const esperando = await pRepo.listarPendientes({ estados: ["esperando"] });
  if (esperando.length === 0) return retenidos;

  const masViejo = Math.min(...esperando.map((p) => p.creadoEn.getTime()));
  const libres = await repo.listarPagosLibres(new Date(masViejo - 30 * MIN_MS));
  const { pares } = emparejarPendientes(esperando, libres);
  const disputados = pares.length > 0 && desdeCobros ? await pagosDeCobrosSinVincular(desdeCobros, libres) : new Set<number>();
  const registrados = new Set<number>();
  for (const par of pares) {
    // El pago también le sirve a un cobro normal sin vincular: queda 🔀 para que la cajera elija.
    if (disputados.has(par.pagoId)) {
      retenidos.add(par.pagoId);
      continue;
    }
    try {
      const r = await ejecutarPendiente(par.pendienteId, par.pagoId);
      if (r === "registrado" || r === "revisar") registrados.add(par.pendienteId);
    } catch (err) {
      console.error("[verificacion_banco] no se pudo registrar el pendiente", par.pendienteId, err);
    }
  }

  const ahora = Date.now();
  for (const p of esperando) {
    if (registrados.has(p.id) || p.alertado) continue;
    if (ahora - p.creadoEn.getTime() < ALARMA_MIN * MIN_MS) continue;
    await pRepo.actualizarPendiente(pool, p.id, { alertado: true });
    if (!(await repo.marcarAlerta(`pendiente:${p.id}:espera`))) continue;
    await avisar(ROLES_TODOS, {
      titulo: "⏳ Transferencia sin llegar",
      cuerpo: `Cobro por banco de ${pesos(p.montoBanco)} esperando transferencia hace ${ALARMA_MIN} min`,
    });
  }
  return retenidos;
}

/** Pagos que son candidatos de algún cobro normal (ya registrado) sin pago ni verificación manual. */
async function pagosDeCobrosSinVincular(desde: Date, libres: PagoLibre[]): Promise<Set<number>> {
  const cobros = agruparCobros(await repo.listarFilasBanco(desde)).filter((c) => c.pagoId == null && !c.manual);
  if (cobros.length === 0) return new Set();
  const excluidos = await repo.listarExclusiones(cobros.flatMap((c) => c.filas.map((f) => f.id)));
  const res = new Set<number>();
  for (const c of cobros) for (const pago of candidatos(c, libres, excluidos)) res.add(pago.id);
  return res;
}

// Pendientes que este proceso está registrando ahora (un `registrando` fuera de aquí quedó a medias).
const enProceso = new Set<number>();

export function estaEnProceso(id: number): boolean {
  return enProceso.has(id);
}

/** Ventas de un abono de Migao leídas ANTES de registrar: la de la parte y la de tienda (venta combinada). */
interface VentasPrevias {
  venta: string | null;
  tienda: string | null;
}

async function ventasPrevias(p: PendienteFila): Promise<VentasPrevias> {
  if (p.tipo !== "migao_abono" || !p.referenciaId) return { venta: null, tienda: null };
  try {
    return {
      venta: await pRepo.ventaDeParte(p.referenciaId),
      tienda: await pRepo.ventaTiendaDeParte(p.referenciaId),
    };
  } catch (err) {
    console.error("[verificacion_banco] no se pudieron leer las ventas de la parte", p.id, err);
    return { venta: null, tienda: null };
  }
}

/**
 * Filas que se sabe que son de este registro por su referencia: la venta de Migao (en un abono también
 * el lado de tienda de esa parte) o la referencia del ingreso de caja. null si no se conoce.
 */
function referenciaDelRegistro(
  p: PendienteFila,
  resultado: unknown,
  previas: VentasPrevias,
): ((f: FilaBanco) => boolean) | null {
  if (p.tipo === "caja_ingreso") {
    const pl = p.payload as any;
    if (!pl?.referenciaEntidad || pl?.referenciaId == null) return null;
    const ent = String(pl.referenciaEntidad);
    const ref = String(pl.referenciaId);
    return (f) => f.refEntidad === ent && f.refId === ref;
  }
  if (p.tipo === "migao_cerrar" || p.tipo === "migao_items") {
    // cerrarOrden/pagarItems no escriben filas de tienda: solo la venta de la mesa.
    const v = (resultado as any)?.venta?.id;
    if (v == null) return null;
    const ventaId = String(v);
    return (f) => f.refEntidad === "ventas" && f.refId === ventaId;
  }
  if (p.tipo === "migao_abono") {
    const { venta, tienda } = previas;
    if (!venta && !tienda) return null;
    return (f) =>
      (venta != null && f.refEntidad === "ventas" && f.refId === venta) ||
      (tienda != null && f.refEntidad === "con_sentido_ventas" && f.refId === tienda);
  }
  return null;
}

/**
 * El servicio falló: ¿alcanzó a escribir el cobro? Cuentan solo las filas nuevas del usuario con la
 * referencia esperada o cuyo cobro (misma referencia y hora) no pasa del monto por banco. Si no se
 * pueden leer, se asume que sí (nunca dejar para reintentar algo que pudo quedar registrado).
 */
async function registroEscrito(p: PendienteFila, desde: Date, previas: VentasPrevias): Promise<boolean> {
  try {
    const libres = (await repo.movimientosBancoDeUsuarioDesde(p.usuarioId, desde)).filter(
      (f) => f.pagoId == null && !f.manual,
    );
    if (libres.length === 0) return false;
    const deRef = referenciaDelRegistro(p, null, previas);
    if (deRef && libres.some(deRef)) return true;
    const m = centavos(p.montoBanco);
    return agruparCobros(libres).some((c) => centavos(c.monto) <= m);
  } catch {
    return true;
  }
}

/**
 * Registra un pendiente. Nunca dos registros: primero lo reclama en una transacción
 * (`esperando` → `registrando` con el pago apartado); el servicio de registro corre aparte (abre su
 * propia transacción); un error lo deja en `revisar` con el pago apartado. Un `registrando` que quede
 * a medias no se reintenta nunca solo.
 *
 * - `pagoId`: pago que lo confirma (automático, elegido o reintento). null con `aprobacion`.
 * - `reintento`: permite partir de `revisar` (reintentar, o elegir pago tras un fallo sin pago).
 *
 * Desde rutas debe llamarse dentro de `enSerie` (fila del emparejamiento).
 */
export async function ejecutarPendiente(
  id: number,
  pagoId: number | null,
  aprobacion?: { usuarioId: string; motivo: string },
  reintento = false,
): Promise<ResultadoEjecucion> {
  const permitidos: EstadoPendiente[] = aprobacion
    ? ["esperando", "revisar"]
    : reintento
      ? ["revisar"]
      : ["esperando"];
  const pago = aprobacion ? null : pagoId;

  // 1. Reclamar.
  let p: PendienteFila;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const f = await pRepo.obtenerPendienteBloqueado(client, id);
    if (!f || !permitidos.includes(f.estado) || enProceso.has(id)) {
      await client.query("ROLLBACK");
      return "no_disponible";
    }
    // Aprobar a mano no aplica si ya llegó su pago (queda apartado): se reintenta o se cancela.
    if (aprobacion && f.pagoId != null) {
      await client.query("ROLLBACK");
      return "tiene_pago";
    }
    if (pago != null && !(await pagoLibrePara(client, pago, f))) {
      await client.query("ROLLBACK");
      return "pago_no_libre";
    }
    await pRepo.marcarRegistrando(client, id, pago);
    await client.query("COMMIT");
    p = { ...f, estado: "registrando", pagoId: pago, error: null };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  enProceso.add(id);
  try {
    // 2. Registrar con el mismo servicio del botón, como la cajera original.
    let desde: Date | null = null;
    let ids: number[] | null = null;
    let resultado: unknown = null;
    // Antes del registro: la venta de tienda de la parte se lee como estaba (el abono la puede cambiar).
    const previas = await ventasPrevias(p);
    try {
      desde = await repo.ahoraDb();
      resultado = await EJECUTORES[p.tipo].ejecutar(p);
      ids = EJECUTORES[p.tipo].idsBanco?.(resultado) ?? null;
    } catch (err) {
      // Algunos servicios hacen COMMIT y luego fallan leyendo la respuesta: si ya escribió filas de
      // banco, el cobro SÍ quedó registrado y no puede quedar para reintentar (sería doble registro).
      const escrito = desde != null && (await registroEscrito(p, desde, previas));
      if (!escrito) {
        // Sin turno abierto, mesa ya cerrada, stock…: queda para revisar, el pago sigue apartado.
        await pRepo.actualizarPendiente(pool, id, {
          estado: "revisar",
          error: mensajeDeError(err).slice(0, 1000),
          resueltoEn: null,
        });
        return "revisar";
      }
      console.error("[verificacion_banco] el registro falló después de escribir; se da por registrado", id, err);
    }

    // Un ingreso que venía de "Pasar a factura" deja la cotización marcada, como habría hecho el formulario.
    const ventaId = (resultado as any)?.venta?.id;
    if (p.tipo === "caja_ingreso" && p.extra?.cotizacionId && ventaId) {
      try {
        await migaoService.marcarCotizacionFacturada(p.extra.cotizacionId, String(ventaId));
      } catch (err) {
        console.error("[verificacion_banco] no se pudo marcar la cotización como facturada", id, err);
      }
    }

    // 3. Amarrar el pago (o la verificación manual) a las filas de banco que creó el registro.
    let nuevas: FilaBanco[] | null = null;
    let deReferencia: ((f: FilaBanco) => boolean) | null = null;
    try {
      const todas = await repo.movimientosBancoDeUsuarioDesde(p.usuarioId, desde!);
      const propias = ids ? todas.filter((f) => ids!.includes(f.id)) : [];
      nuevas = propias.length > 0 ? propias : todas;
      deReferencia = referenciaDelRegistro(p, resultado, previas);
    } catch (err) {
      console.error("[verificacion_banco] no se pudieron leer las filas del registro", id, err);
    }
    let filas: FilaBanco[] | null = null;
    let pagoFinal: number | null = null;
    let cerrado = false;
    for (let intento = 1; intento <= 3 && !cerrado; intento++) {
      pagoFinal = null;
      filas = null;
      const c2 = await pool.connect();
      try {
        await c2.query("BEGIN");
        const actual = await pRepo.obtenerPendienteBloqueado(c2, id);
        if (actual?.estado !== "registrando") {
          console.warn("[verificacion_banco] el pendiente ya no está en registrando al cerrarlo", id, actual?.estado);
        }
        // Con pago apartado se aceptan filas que suman menos (propina de Migao): lo que sobra queda en el pago.
        const saldo = pago != null ? await repo.saldoDePagoBloqueado(c2, pago) : null;
        const otro = pago != null ? await pRepo.pendienteDePago(c2, pago) : null;
        const pagoUsable = !!saldo && !saldo.descartado && (!otro || otro.id === id);
        filas = nuevas
          ? filasDelRegistro(nuevas, p.montoBanco, { tope: pagoUsable ? saldo!.saldo : null, deReferencia })
          : null;
        if (filas && aprobacion) {
          await repo.marcarManual(c2, filas.map((f) => f.id), aprobacion.usuarioId, aprobacion.motivo);
        } else if (filas && pago != null && pagoUsable) {
          const total = filas.reduce((s, f) => s + centavos(f.monto), 0);
          if (centavos(saldo!.saldo) >= total) {
            await repo.crearVinculos(c2, pago, filas, null);
            pagoFinal = pago;
          }
        }
        const amarrado = !!filas && (!!aprobacion || pagoFinal != null);
        await pRepo.actualizarPendiente(c2, id, {
          estado: "registrado",
          // Sin cobro identificable el pago se libera para vincularlo a mano desde Pagos sin vincular.
          pagoId: pagoFinal,
          error: amarrado ? null : aprobacion ? SIN_COBRO_MANUAL : SIN_COBRO_PAGO,
          movimientoIds: filas ? filas.map((f) => f.id) : null,
          resueltoPor: aprobacion?.usuarioId ?? null,
          resueltoEn: new Date(),
          motivo: aprobacion?.motivo ?? null,
        });
        await c2.query("COMMIT");
        cerrado = true;
      } catch (err) {
        await c2.query("ROLLBACK").catch(() => undefined);
        console.error(`[verificacion_banco] no se pudo cerrar el pendiente (intento ${intento})`, id, err);
      } finally {
        c2.release();
      }
    }
    // El cobro SÍ se registró: si no se pudo cerrar queda en `registrando` (a los 2 min se ve para revisar,
    // nunca se reintenta solo).
    if (!cerrado) return "registrado";

    try {
      await repo.auditar(p.usuarioId, "cobro_pendiente_registrado", "cobros_pendientes_banco", String(id), {
        nota: aprobacion ? NOTA_MANUAL : NOTA_AUTOMATICO,
        tipo: p.tipo,
        referenciaId: p.referenciaId,
        montoBanco: p.montoBanco,
        pagoId: pagoFinal,
        movimientoIds: filas ? filas.map((f) => f.id) : null,
        aprobadoPor: aprobacion?.usuarioId ?? null,
        motivo: aprobacion?.motivo ?? null,
      });
      if (aprobacion) {
        await avisarVerificacionManual(
          `pendiente:${id}`,
          await repo.nombreDeUsuario(aprobacion.usuarioId),
          p.montoBanco,
          aprobacion.motivo,
        );
      }
    } catch (err) {
      console.error("[verificacion_banco] auditoría/aviso del pendiente", id, err);
    }
    return "registrado";
  } finally {
    enProceso.delete(id);
  }
}

/** El pago (bloqueado) sigue libre para este pendiente: no descartado, saldo = monto y no apartado por otro. */
async function pagoLibrePara(
  client: Parameters<typeof repo.saldoDePagoBloqueado>[0],
  pagoId: number,
  p: PendienteFila,
): Promise<boolean> {
  const saldo = await repo.saldoDePagoBloqueado(client, pagoId);
  if (!saldo || saldo.descartado || !montoCoincide(saldo.saldo, p.montoBanco)) return false;
  const otro = await pRepo.pendienteDePago(client, pagoId);
  return !otro || otro.id === p.id;
}

/** Vistas de los pendientes activos y de los registrados/cancelados de las últimas 24 h. */
export async function vistasDePendientes(libres: (PagoLibre & { pagador: string })[]): Promise<PendienteVista[]> {
  const activos = await pRepo.listarPendientes({ estados: ["esperando", "registrando", "revisar"] });
  const recientes = await pRepo.listarPendientes({
    estados: ["registrado", "cancelado"],
    desde: new Date(Date.now() - DIA_MS),
  });
  // Registrados con error (vincular/verificar a mano) de los últimos 3 días: siguen a la vista en Pagos
  // sin vincular hasta que su cobro tenga pago (armarVistas calcula `sinVincular`).
  const vistos = new Set(recientes.map((f) => f.id));
  const conError = (
    await pRepo.listarPendientes({ estados: ["registrado"], desde: new Date(Date.now() - 3 * DIA_MS) })
  ).filter((f) => f.error != null && !vistos.has(f.id));
  return armarVistas([...activos, ...recientes, ...conError], libres);
}

/**
 * Pendientes del usuario: activos (esperando/registrando/revisar) y los registrados/cancelados en los
 * últimos 2 min (para mostrar el ✅ un momento). Solo requiere sesión: no depende de general.caja.ver.
 */
export async function vistasDePendientesDeUsuario(usuarioId: string, revisar = false): Promise<PendienteVista[]> {
  if (revisar && configBancolombia().desde) {
    // Con un cobro propio esperando (reciente), se pide al script revisar Gmail ya: al volver, el pago
    // que llegó ya quedó procesado y el cobro sale registrado en esta misma respuesta.
    const esperandoPropios = await pRepo.listarPendientes({ estados: ["esperando"] });
    const corteRevisar = Date.now() - REVISAR_RAPIDO_MAX_MIN * MIN_MS;
    if (esperandoPropios.some((f) => f.usuarioId === usuarioId && f.creadoEn.getTime() >= corteRevisar)) {
      await revisarGmailAhora();
    }
  }
  const activos = await pRepo.listarPendientes({ estados: ["esperando", "registrando", "revisar"] });
  const resueltos = await pRepo.listarPendientes({
    estados: ["registrado", "cancelado"],
    desde: new Date(Date.now() - DIA_MS),
  });
  const corte = Date.now() - 2 * MIN_MS;
  const propios = [
    ...activos.filter((f) => f.usuarioId === usuarioId),
    ...resueltos.filter((f) => f.usuarioId === usuarioId && f.resueltoEn != null && f.resueltoEn.getTime() >= corte),
  ];
  // Con algún `esperando`, se cargan los pagos libres (con pagador) para ofrecer `opciones`: solo desde
  // 30 min antes del más viejo (la ventana de candidatos), como procesarPendientes.
  let libres: (PagoLibre & { pagador: string })[] = [];
  const esperando = propios.filter((f) => f.estado === "esperando");
  if (configBancolombia().desde && esperando.length > 0) {
    const masViejo = Math.min(...esperando.map((f) => f.creadoEn.getTime()));
    libres = await repo.listarPagosLibres(new Date(masViejo - 30 * MIN_MS));
  }
  return armarVistas(propios, libres);
}

async function armarVistas(
  filas: PendienteFila[],
  libres: (PagoLibre & { pagador?: string })[],
): Promise<PendienteVista[]> {
  const nombres = await repo.nombresDeUsuarios(filas.map((f) => f.usuarioId));
  const mesas = await pRepo.mesasDeReferencias(
    filas.filter((f) => TIPOS_MIGAO.includes(f.tipo) && f.referenciaId).map((f) => f.referenciaId!),
  );
  const ordenes = await pRepo.ordenesDeReferencias(
    filas.filter((f) => TIPOS_MIGAO.includes(f.tipo) && f.referenciaId).map((f) => f.referenciaId!),
  );
  const pagos = new Map(
    (await repo.obtenerPagos(filas.map((f) => f.pagoId).filter((x): x is number => x != null))).map((p) => [p.id, p]),
  );
  const pagadores = new Map(libres.map((l) => [l.id, l.pagador ?? ""]));
  const conError = filas.filter((f) => f.estado === "registrado" && f.error != null);
  const resueltos = await repo.movimientosResueltos(conError.flatMap((f) => f.movimientoIds ?? []));
  const iso = (d: Date) => d.toISOString();
  return filas.map((f) => {
    // Un `registrando` reclamado hace más de 2 min (en cualquier proceso) quedó a medias: se muestra
    // para revisar y nunca se reintenta solo.
    const huerfano = f.huerfano && !enProceso.has(f.id);
    const opciones = f.estado === "esperando" ? candidatosDePendiente(f, libres) : [];
    const pi = f.pagoId != null ? pagos.get(f.pagoId) : undefined;
    return {
      id: f.id,
      tipo: f.tipo,
      referenciaId: f.referenciaId,
      montoBanco: f.montoBanco,
      creadoEn: iso(f.creadoEn),
      estado: huerfano ? "revisar" : f.estado,
      usuarioId: f.usuarioId,
      usuarioNombre: nombres.get(f.usuarioId) ?? "",
      error: huerfano ? REGISTRANDO_HUERFANO : f.error,
      opciones: opciones.map((o) => ({ id: o.id, pagador: pagadores.get(o.id) ?? "", fechaPago: iso(o.fechaPago) })),
      pago: pi ? { id: pi.id, pagador: pi.pagador, fechaPago: iso(pi.fechaPago) } : null,
      etiqueta: etiquetaDe(f, mesas),
      payload: f.payload,
      ordenId: (f.referenciaId && ordenes.get(f.referenciaId)) || null,
      sinVincular:
        f.estado === "registrado" &&
        f.error != null &&
        (f.movimientoIds == null || f.movimientoIds.length === 0 || f.movimientoIds.some((m) => !resueltos.has(m))),
    };
  });
}

function etiquetaDe(f: PendienteFila, mesas: Map<string, string>): string {
  if (f.tipo === "caja_ingreso") return "Ingreso";
  if (f.tipo === "con_sentido_venta") return "Venta Con Sentido";
  return (f.referenciaId && mesas.get(f.referenciaId)) || "Cuenta Migao";
}

export async function vistaDePendiente(id: number): Promise<PendienteVista | null> {
  const f = await pRepo.obtenerPendiente(id);
  return f ? (await armarVistas([f], []))[0] : null;
}

// ---------------------------------------------------------------------------
// Acciones manuales sobre un pendiente (las rutas las corren dentro de `enSerie`).

const PERMISO_VERIFICAR = "general.caja.verificar_banco";

async function puedeVerificar(rolIds: number[]): Promise<boolean> {
  return tienePermiso(rolIds, PERMISO_VERIFICAR);
}

/** Quien lo creó o Root / Super Root / Cajero (permiso de verificar transferencias). */
async function exigirCreadorOVerificador(p: PendienteFila, auth: { usuarioId: string; rolIds: number[] }) {
  if (p.usuarioId === auth.usuarioId) return;
  if (!(await puedeVerificar(auth.rolIds))) throw Errors.forbidden("Solo quien dejó el cobro o un cajero puede hacer esto");
}

async function pendienteOError(id: number): Promise<PendienteFila> {
  const p = await pRepo.obtenerPendiente(id);
  if (!p) throw Errors.notFound("Cobro pendiente no encontrado");
  return p;
}

function exigirResultado(r: ResultadoEjecucion): void {
  if (r === "no_disponible") throw Errors.conflict("Este cobro pendiente ya cambió de estado; actualiza la pantalla");
  if (r === "pago_no_libre") throw Errors.conflict("Ese pago ya no está libre");
  if (r === "tiene_pago") throw Errors.conflict("Ya llegó su pago; usa Reintentar o Cancelar");
}

/** Elegir el pago (🔀): candidato de la ventana o del mismo monto en las últimas 24 h, libre. */
export async function elegirPagoPendiente(
  id: number,
  pagoId: number,
  auth: { usuarioId: string; rolIds: number[] },
): Promise<void> {
  const p = await pendienteOError(id);
  await exigirCreadorOVerificador(p, auth);
  const sinPago = p.estado === "revisar" && p.pagoId == null;
  if (p.estado !== "esperando" && !sinPago) throw Errors.conflict("Este cobro pendiente ya no está esperando un pago");
  const hace24h = new Date(Date.now() - DIA_MS);
  const desde = new Date(Math.min(p.creadoEn.getTime() - 30 * MIN_MS, hace24h.getTime()));
  const pago = (await repo.listarPagosLibres(desde)).find((x) => x.id === pagoId);
  if (!pago) throw Errors.badRequest("Ese pago ya no está libre");
  if (!montoCoincide(pago.saldo, p.montoBanco)) throw Errors.badRequest("Ese pago no es del mismo valor que el cobro");
  const enVentana = candidatosDePendiente(p, [pago]).length === 1;
  if (!enVentana && pago.fechaPago < hace24h) throw Errors.badRequest("Ese pago es de hace más de 24 horas");
  const r = await ejecutarPendiente(id, pagoId, undefined, sinPago);
  exigirResultado(r);
  await auditarAccion(auth.usuarioId, "cobro_pendiente_elegir_pago", p, { pagoId, resultado: r });
}

/** Pagos libres del mismo valor que el pendiente: los de su ventana y los de las últimas 24 h. */
export async function pagosLibresDePendiente(
  id: number,
  auth: { usuarioId: string; rolIds: number[] },
): Promise<{ id: number; pagador: string; fechaPago: string }[]> {
  const p = await pendienteOError(id);
  await exigirCreadorOVerificador(p, auth);
  const hace24h = new Date(Date.now() - DIA_MS);
  const desde = new Date(Math.min(p.creadoEn.getTime() - 30 * MIN_MS, hace24h.getTime()));
  return (await repo.listarPagosLibres(desde))
    .filter((x) => montoCoincide(x.saldo, p.montoBanco))
    .filter((x) => x.fechaPago >= hace24h || candidatosDePendiente(p, [x]).length === 1)
    .map((x) => ({ id: x.id, pagador: x.pagador, fechaPago: x.fechaPago.toISOString() }));
}

async function auditarAccion(
  usuarioId: string,
  accion: string,
  p: PendienteFila,
  extra: Record<string, unknown>,
): Promise<void> {
  try {
    await repo.auditar(usuarioId, accion, "cobros_pendientes_banco", String(p.id), {
      tipo: p.tipo,
      referenciaId: p.referenciaId,
      montoBanco: p.montoBanco,
      ...extra,
    });
  } catch (err) {
    console.error("[verificacion_banco] auditoría del pendiente", p.id, accion, err);
  }
}

/** Aprobar a mano con motivo (Root / Super Root / Cajero; la ruta exige el permiso). Solo sin pago apartado. */
export async function aprobarPendiente(id: number, motivo: string, usuarioId: string): Promise<void> {
  const p = await pendienteOError(id);
  if (p.pagoId != null) exigirResultado("tiene_pago");
  const r = await ejecutarPendiente(id, null, { usuarioId, motivo });
  exigirResultado(r);
  await auditarAccion(usuarioId, "cobro_pendiente_aprobado", p, { motivo, resultado: r });
}

/** Reintentar desde `revisar` con el mismo pago apartado. */
export async function reintentarPendiente(id: number, auth: { usuarioId: string; rolIds: number[] }): Promise<void> {
  const p = await pendienteOError(id);
  await exigirCreadorOVerificador(p, auth);
  if (p.estado === "registrando") {
    throw Errors.conflict(
      p.huerfano
        ? "Este cobro quedó a medias: verifica en el historial si se registró antes de cancelarlo"
        : "Se está registrando, espera un momento",
    );
  }
  if (p.estado !== "revisar") throw Errors.conflict("Solo se puede reintentar un cobro en revisión");
  if (p.pagoId == null) throw Errors.badRequest("Este cobro no tiene un pago apartado; elige el pago o apruébalo a mano");
  const r = await ejecutarPendiente(id, p.pagoId, undefined, true);
  exigirResultado(r);
  await auditarAccion(auth.usuarioId, "cobro_pendiente_reintentado", p, { pagoId: p.pagoId, resultado: r });
}

/** Cancelar (quien lo creó o Root / Super Root / Cajero). Libera el pago apartado. */
export async function cancelarPendiente(
  id: number,
  motivo: string | undefined,
  auth: { usuarioId: string; rolIds: number[] },
): Promise<void> {
  const client = await pool.connect();
  let p: PendienteFila;
  try {
    await client.query("BEGIN");
    const f = await pRepo.obtenerPendienteBloqueado(client, id);
    if (!f) throw Errors.notFound("Cobro pendiente no encontrado");
    await exigirCreadorOVerificador(f, auth);
    if (enProceso.has(id) || (f.estado === "registrando" && !f.huerfano)) {
      throw Errors.conflict("Se está registrando, espera un momento");
    }
    // `registrando` aquí = quedó a medias (se muestra para revisar); se puede cancelar tras mirar el historial.
    if (!["esperando", "revisar", "registrando"].includes(f.estado)) {
      throw Errors.conflict("Este cobro pendiente ya no se puede cancelar");
    }
    await pRepo.actualizarPendiente(client, id, {
      estado: "cancelado",
      pagoId: null,
      resueltoPor: auth.usuarioId,
      resueltoEn: new Date(),
      motivo: motivo?.trim() || null,
    });
    await client.query("COMMIT");
    p = f;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  await repo
    .auditar(auth.usuarioId, "cobro_pendiente_cancelado", "cobros_pendientes_banco", String(id), {
      tipo: p.tipo,
      referenciaId: p.referenciaId,
      montoBanco: p.montoBanco,
      estadoAnterior: p.estado,
      pagoLiberado: p.pagoId,
      motivo: motivo?.trim() || null,
    })
    .catch((err) => console.error("[verificacion_banco] auditoría de cancelación", id, err));
}

// ---------------------------------------------------------------------------
// Cambiar el pago amarrado a un cobro (dos transferencias del mismo valor el mismo minuto).

/** Cobro para corregir su pago: todas las filas de banco amarradas al mismo pago. */
interface CobroAmarrado {
  filas: FilaBanco[];
  monto: number;
  pagoId: number | null;
  createdAt: Date;
}

const etiquetaCobro = (c: CobroAmarrado) => `Cobro de las ${hora(c.createdAt)}`;

function armarCobro(filas: FilaBanco[], pagoId: number | null): CobroAmarrado | null {
  if (filas.length === 0) return null;
  return {
    filas,
    monto: filas.reduce((s, f) => s + centavos(f.monto), 0) / 100,
    pagoId,
    createdAt: new Date(Math.min(...filas.map((f) => f.createdAt.getTime()))),
  };
}

/** Las filas de banco amarradas al pago. */
async function cobroDePago(client: PoolClient, pagoId: number): Promise<CobroAmarrado | null> {
  const movs = await repo.movimientosDePago(client, pagoId);
  if (movs.length === 0) return null;
  return armarCobro((await repo.filasDeCobros(client, movs)).filter((f) => movs.includes(f.id)), pagoId);
}

/** Cobro del movimiento: si tiene pago, todas las filas de ese pago; si no, sus hermanas (tolerancia 1 ms). */
async function cobroDeMovimiento(client: PoolClient, movimientoId: number): Promise<CobroAmarrado | null> {
  const semilla = await repo.filasDeCobros(client, [movimientoId]);
  const propia = semilla.find((f) => f.id === movimientoId);
  if (!propia) return null;
  if (propia.pagoId != null) return cobroDePago(client, propia.pagoId);
  return armarCobro(semilla.filter((f) => f.pagoId == null), null);
}

/** Pagos de las últimas 24 h con el mismo monto que el cobro (sin el suyo ni los apartados sin cobro). */
export async function pagosMismoMonto(movimientoId: number): Promise<
  {
    id: number;
    pagador: string;
    fechaPago: string;
    cobroVinculado: { movimientoIds: number[]; etiqueta: string } | null;
  }[]
> {
  const client = await pool.connect();
  try {
    const cobro = await cobroDeMovimiento(client, movimientoId);
    if (!cobro) throw Errors.notFound("Cobro no encontrado");
    const pagos = await repo.pagosDeMontoDesde(cobro.monto, new Date(Date.now() - DIA_MS));
    const res = [];
    for (const p of pagos) {
      if (p.id === cobro.pagoId) continue;
      if (p.movimientoIds.length === 0 && p.apartado) continue;
      let cobroVinculado: { movimientoIds: number[]; etiqueta: string } | null = null;
      if (p.movimientoIds.length > 0) {
        const otro = await cobroDePago(client, p.id);
        cobroVinculado = otro
          ? { movimientoIds: otro.filas.map((f) => f.id), etiqueta: etiquetaCobro(otro) }
          : { movimientoIds: p.movimientoIds, etiqueta: "Otro cobro" };
      }
      res.push({ id: p.id, pagador: p.pagador, fechaPago: p.fechaPago.toISOString(), cobroVinculado });
    }
    return res;
  } finally {
    client.release();
  }
}

/**
 * Corrige qué pago quedó amarrado a un cobro. Pago libre: se mueve el vínculo y el anterior queda libre.
 * Pago amarrado a otro cobro del mismo monto: se intercambian. Todo en una transacción con FOR UPDATE
 * sobre los dos pagos; sin exclusiones (es una corrección, no un "no es este").
 */
export async function cambiarPagoDeCobro(movimientoId: number, pagoId: number, usuarioId: string): Promise<void> {
  const client = await pool.connect();
  let aviso: { monto: number; antes: string; despues: string };
  let detalle: Record<string, unknown>;
  try {
    await client.query("BEGIN");
    const cobro = await cobroDeMovimiento(client, movimientoId);
    if (!cobro) throw Errors.notFound("Cobro no encontrado");
    const anterior = cobro.pagoId;
    if (anterior == null) throw Errors.badRequest("Ese cobro no tiene un pago vinculado");
    if (anterior === pagoId) throw Errors.badRequest("Ese pago ya es el del cobro");

    const pagos = await repo.pagosBloqueados(client, [anterior, pagoId]);
    const nuevo = pagos.get(pagoId);
    const viejo = pagos.get(anterior);
    if (!nuevo) throw Errors.notFound("Pago no encontrado");
    if (nuevo.descartado) throw Errors.badRequest("Ese pago fue descartado");
    if (!montoCoincide(nuevo.monto, cobro.monto)) throw Errors.badRequest("Ese pago no es del mismo valor que el cobro");
    if (nuevo.fechaPago.getTime() < Date.now() - DIA_MS) {
      throw Errors.badRequest("Solo se puede cambiar por un pago de las últimas 24 horas");
    }

    const pendViejo = await pRepo.pendienteDePago(client, anterior);
    const pendNuevo = await pRepo.pendienteDePago(client, pagoId);
    const movsNuevo = await repo.movimientosDePago(client, pagoId);
    let otro: CobroAmarrado | null = null;
    if (movsNuevo.length === 0) {
      if (pendNuevo) throw Errors.badRequest("Ese pago está apartado por un cobro pendiente");
    } else {
      // Intercambio: los dos pagos y los dos cobros deben ser del mismo valor, cada pago en un solo cobro.
      if (!viejo || !montoCoincide(viejo.monto, cobro.monto)) {
        throw Errors.badRequest("Solo se pueden intercambiar pagos del mismo valor que el cobro");
      }
      const g = await cobroDePago(client, pagoId);
      if (!g || !montoCoincide(viejo.monto, g.monto) || !montoCoincide(nuevo.monto, g.monto) || g.filas.length !== movsNuevo.length) {
        throw Errors.badRequest("Ese pago está amarrado a un cobro de otro valor; no se puede intercambiar");
      }
      otro = g;
    }

    const movs = cobro.filas.map((f) => f.id);
    const movsOtro = otro ? otro.filas.map((f) => f.id) : [];
    await repo.borrarVinculoDeCobro(client, movs);
    if (otro) await repo.borrarVinculoDeCobro(client, movsOtro);
    await repo.crearVinculos(client, pagoId, cobro.filas, usuarioId);
    await repo.borrarExclusiones(client, movs, pagoId);
    if (otro) {
      await repo.crearVinculos(client, anterior, otro.filas, usuarioId);
      await repo.borrarExclusiones(client, movsOtro, anterior);
    }
    // pago_id es único entre pendientes: primero se suelta el del cobro, luego se reasignan.
    if (pendViejo) await pRepo.actualizarPendiente(client, pendViejo.id, { pagoId: null });
    if (otro && pendNuevo) await pRepo.actualizarPendiente(client, pendNuevo.id, { pagoId: anterior });
    if (pendViejo) await pRepo.actualizarPendiente(client, pendViejo.id, { pagoId });
    await client.query("COMMIT");

    aviso = {
      monto: cobro.monto,
      antes: viejo ? nombreCorto(viejo.pagador) : "otro pago",
      despues: nombreCorto(nuevo.pagador),
    };
    detalle = {
      movimientoIds: movs,
      pagoAnterior: anterior,
      pagoNuevo: pagoId,
      intercambioCon: otro ? movsOtro : null,
      pendientes: [pendViejo?.id ?? null, otro ? pendNuevo?.id ?? null : null].filter((x) => x != null),
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  try {
    await repo.auditar(usuarioId, "cambiar_pago_cobro", "movimientos_caja", String(movimientoId), detalle);
  } catch (err) {
    console.error("[verificacion_banco] auditoría de cambiar pago", movimientoId, err);
  }
  await avisar(ROLES_ADMIN, {
    titulo: "🔁 Se cambió el pago de un cobro",
    cuerpo: `Se cambió el pago de un cobro de ${pesos(aviso.monto)}: ${aviso.antes} → ${aviso.despues}`,
  });
}
