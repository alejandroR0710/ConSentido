import { Pool, PoolClient, pool } from "../../../shared/db/pool";
import { aplicarPendientes } from "../../integracion_ecommerce/ventas_ecommerce";
import { Errors } from "../../../shared/utils/app-error";
import { deltaEcommerce, getProductoParaVenta, reponerStock } from "../../con_sentido/con_sentido.repository";
import { descontarParaVenta, motivoVenta } from "../../con_sentido/stock-venta";
import { encolarDeltaStock, programarEnvio } from "../../integracion_ecommerce/salida";
import { listOrdenesAbiertas } from "../../migao/migao.repository";
import { descomponerPago, exigirMontoRecibidoEfectivo, exigirReferenciaBanco } from "../../../shared/utils/pago-mixto";
import { descomponerPorAreaYMetodo } from "../../../shared/utils/area-pago";
import { calcularEstado } from "../verificacion_banco/verificacion_banco.service";
import * as repo from "./caja.repository";
import {
  AbrirTurnoInput,
  AgregarMovimientoHistoricoInput,
  AnularVentaInput,
  CerrarTurnoInput,
  EditarMetodoPagoMovimientoInput,
  EditarMovimientoHistoricoInput,
  RegistrarBolsilloInput,
  RegistrarEgresoAcumuladoInput,
  RegistrarEgresoInput,
  RegistrarIngresoInput,
} from "./caja.schema";

export async function obtenerTurnoAbierto() {
  return repo.findTurnoAbierto();
}

/**
 * Abre el turno del día con la base que el cajero declare (efectivo/banco).
 * El negocio trabaja día a día: no se hereda nada del cierre anterior. Solo
 * puede haber un turno abierto para todo el negocio a la vez.
 */
export async function abrirTurno(cajeroId: string, input: AbrirTurnoInput) {
  const turnoAbierto = await repo.findTurnoAbierto();
  if (turnoAbierto) {
    throw Errors.conflict("Ya hay un turno de caja abierto. Ciérralo antes de abrir uno nuevo.");
  }

  const turno = await repo.crearTurno(cajeroId, input.montoInicialEfectivo ?? 0, input.montoInicialBanco ?? 0);
  // Ventas del e-commerce que llegaron sin turno abierto entran a este. Un error no impide abrir
  // el turno (ya quedó abierto): queda en el log y el cron reintenta. (ventas_ecommerce también
  // importa este servicio: el ciclo es seguro porque solo se usan las funciones al llamarlas.)
  try {
    await aplicarPendientes();
  } catch (err) {
    console.error("[ventas e-commerce] No se pudieron aplicar las pendientes al abrir el turno", err);
  }
  return turno;
}

export async function cerrarTurno(turnoId: string, input: CerrarTurnoInput) {
  const turno = await repo.getTurnoById(turnoId);
  if (!turno) throw Errors.notFound("Turno de caja no encontrado");
  if (turno.estado === "cerrado") throw Errors.conflict("Este turno ya está cerrado");

  // El frontend ya revisa esto antes de ofrecer el cierre (ver
  // IndicadorTurnoCaja.tsx) y manda a cobrar cada cuenta primero — este es
  // el respaldo del lado del servidor por si el estado cambió justo en el
  // medio (otra cuenta se abrió después de esa revisión).
  const ordenesAbiertas = await listOrdenesAbiertas();
  if (ordenesAbiertas.length > 0) {
    const etiquetas = ordenesAbiertas
      .map((o) => (o.mesa_numero ? `Mesa ${o.mesa_numero}` : o.nombre ?? "cuenta sin mesa"))
      .join(", ");
    throw Errors.conflict(
      `No se puede cerrar el turno: hay ${ordenesAbiertas.length} cuenta(s) abierta(s) en Migao (${etiquetas}). Cierra esas cuentas primero.`,
    );
  }

  const { ingresosEfectivo, egresosEfectivo, ingresosBanco, egresosBanco } =
    await repo.sumMovimientosPorTurno(turnoId);

  const montoFinalCalculadoEfectivo = Number(turno.montoInicialEfectivo) + ingresosEfectivo - egresosEfectivo;
  const montoFinalCalculadoBanco = Number(turno.montoInicialBanco) + ingresosBanco - egresosBanco;

  return repo.cerrarTurno(
    turnoId,
    input.montoFinalDeclaradoEfectivo,
    montoFinalCalculadoEfectivo,
    montoFinalCalculadoBanco,
  );
}

/** Contadores de la verificación de transferencias para el cierre del turno.
 *  Nunca rompe el resumen: si algo falla o la función está apagada, devuelve ceros. */
async function contarVerificacionBancoDelTurno(movimientoIds: number[]) {
  const ceros = { sinPago: 0, sinVerificar: 0 };
  try {
    const estado = await calcularEstado();
    if (!estado.activa) return ceros;
    const ids = new Set(movimientoIds);
    const delTurno = estado.cobros.filter((c) => c.movimientoIds.some((id) => ids.has(Number(id))));
    return {
      sinPago: delTurno.filter((c) => c.estado === "sin_pago").length,
      sinVerificar: delTurno.filter((c) => ["esperando", "ambiguo", "sin_conexion"].includes(c.estado)).length,
    };
  } catch {
    return ceros;
  }
}

export async function obtenerResumenTurno(turnoId: string) {
  const turno = await repo.getTurnoById(turnoId);
  if (!turno) throw Errors.notFound("Turno de caja no encontrado");

  const suma = await repo.sumMovimientosPorTurno(turnoId);
  const saldoEfectivo = Number(turno.montoInicialEfectivo) + suma.ingresosEfectivo - suma.egresosEfectivo;
  const saldoBanco = Number(turno.montoInicialBanco) + suma.ingresosBanco - suma.egresosBanco;
  const movimientos = await repo.listMovimientosPorTurno(turnoId);
  const ingresosPorArea = await repo.sumIngresosPorModuloTurno(turnoId);
  const verificacionBanco = await contarVerificacionBancoDelTurno(movimientos.map((m: { id: number }) => Number(m.id)));

  return {
    turno,
    movimientos,
    verificacionBanco,
    saldos: {
      efectivo: saldoEfectivo,
      banco: saldoBanco,
      general: saldoEfectivo + saldoBanco,
    },
    ingresosPorArea,
    ...suma,
  };
}

async function turnoAbiertoOrThrow(executor: Pool | PoolClient) {
  const turno = await repo.findTurnoAbierto(executor);
  if (!turno) throw Errors.conflict("No hay un turno de caja abierto. Ábrelo antes de registrar movimientos.");
  return turno;
}

/**
 * Registra un ingreso en la caja abierta. Acepta un `executor` (PoolClient) opcional
 * para que otros módulos (ej. Migao al cerrar una orden) lo incluyan en su misma
 * transacción: si el cierre de la orden falla, el ingreso también se revierte.
 *
 * Un ingreso SIN `referenciaEntidad` es manual, registrado directo desde
 * Caja General (el botón "Registrar ingreso") — a diferencia de los que ya
 * vienen con una venta hecha en otro módulo (Migao, Con Sentido...), este
 * genera su PROPIA venta + factura con folio consecutivo (ver
 * registrarIngresoManual), en vez de quedar como un simple comprobante suelto.
 */
export async function registrarIngreso(
  input: RegistrarIngresoInput,
  usuarioId: string,
  executor: Pool | PoolClient = pool,
) {
  if (!input.referenciaEntidad) {
    return registrarIngresoManual(input, usuarioId);
  }
  return insertarMovimientosIngreso(input, usuarioId, executor);
}

/** "mixto" se descompone en 1-2 movimientos ya con método puro (ver
 *  descomponerPago) — nunca se guarda "mixto" como tal en la base. */
async function insertarMovimientosIngreso(input: RegistrarIngresoInput, usuarioId: string, executor: Pool | PoolClient) {
  const turno = await turnoAbiertoOrThrow(executor);
  // moduloOrigenSlug es opcional a nivel de schema (lo exige la venta manual
  // vía `items`, ver registrarIngresoManual) pero esta rama —referenciaEntidad,
  // Migao/propinas/vales/etc., que nunca mandan `items`— sigue necesitándolo
  // top-level tal cual siempre lo hizo.
  if (!input.moduloOrigenSlug) {
    throw Errors.badRequest("moduloOrigenSlug es obligatorio para este tipo de ingreso");
  }
  const moduloOrigenSlug = input.moduloOrigenSlug;
  const partes = descomponerPago(input);
  const descuentoPorcentaje = input.descuentoPorcentaje ?? 0;
  // Autodetectado (2 líneas = de verdad fue mixto, no un "mixto" con un lado
  // en $0 que ya quedó reducido a 1 sola línea) salvo que el llamador ya lo
  // sepa de antemano (ver camposIngreso.esPagoMixto — llamadas internas de
  // Migao, que llegan con cada línea ya decompuesta en método puro).
  const esPagoMixto = input.esPagoMixto ?? partes.length > 1;
  // Punto único para TODO ingreso que viene de otro módulo (Migao, Con
  // Sentido...): si lleva algo por banco, sin la referencia no se registra.
  const referenciaBanco = exigirReferenciaBanco(
    partes.find((p) => p.metodoPago === "banco")?.monto ?? 0,
    input.referenciaBanco,
  );
  const movimientos = [];
  for (const parte of partes) {
    // Si hubo descuento, se guarda también cuánto habría sido esta línea sin
    // descontar (proporcional: el % se aplicó de forma uniforme sobre el
    // monto antes de repartir en efectivo/banco) — solo para mostrar el
    // detalle en el historial de Caja, la suma sigue siendo `parte.monto`.
    const montoSinDescuento = descuentoPorcentaje > 0 ? parte.monto / (1 - descuentoPorcentaje / 100) : undefined;
    movimientos.push(
      await repo.insertIngreso(executor, {
        turnoId: turno.id,
        moduloOrigenSlug,
        monto: parte.monto,
        metodoPago: parte.metodoPago,
        motivo: input.motivo,
        referenciaEntidad: input.referenciaEntidad,
        referenciaId: input.referenciaId,
        usuarioId,
        montoSinDescuento,
        descuentoPorcentaje: descuentoPorcentaje > 0 ? descuentoPorcentaje : undefined,
        esPagoMixto,
        referenciaBanco,
      }),
    );
  }
  return movimientos;
}

/**
 * Ingreso manual sin venta de otro módulo detrás — genera su propia venta +
 * factura con folio consecutivo (mismo criterio que Migao/Con Sentido: la
 * factura se crea apenas se registra, no solo al pedirla para imprimir).
 * `referenciaEntidad` se marca 'caja_ventas' (no 'ventas', que ya usa Migao)
 * para poder distinguir esta venta —sin orden_id, sin venta_items reales—
 * de una venta real de Migao al decidir a qué endpoint de factura pegarle.
 * Todo en una sola transacción: venta, ítems (si los hay), factura, pagos y
 * los movimientos de Caja.
 */
async function registrarIngresoManual(input: RegistrarIngresoInput, usuarioId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const turno = await turnoAbiertoOrThrow(client);

    // Este flujo (sin referenciaEntidad, ver registrarIngreso) ya no acepta
    // el ítem sintético de antes: a partir de este cambio quien venda desde
    // IngresoModal SIEMPRE manda `items` no vacío (el "monto único" se
    // convierte en un item de 1 elemento — ver Task 7), cada uno con su
    // propia área, que es justo lo que hace falta para repartir el pago.
    if (!input.items || input.items.length === 0) {
      throw Errors.badRequest("Debes agregar al menos un ítem para registrar el ingreso");
    }
    const items = input.items;

    const descuentoPorcentaje = input.descuentoPorcentaje ?? 0;
    const partes = descomponerPago(input);
    const totalNeto = partes.reduce((acc, p) => acc + p.monto, 0);
    const totalBruto = descuentoPorcentaje > 0 ? totalNeto / (1 - descuentoPorcentaje / 100) : totalNeto;
    const descuentoMonto = totalBruto - totalNeto;

    // Cada ítem puede ser de una área distinta — se reparte el NETO del pago
    // (lo que de verdad se cobró, post-descuento) proporcional al bruto
    // (cantidad * precioUnitario) de cada ítem, así no importa si el bruto
    // de los ítems (lo que llega en `items`, también usado para la factura
    // y el stock) no coincide centavo a centavo con cómo redondeó el
    // frontend su propio neto.
    //
    // Primero se agrupa por ÁREA (sumando el bruto de sus ítems) y se
    // descartan las áreas sin bruto real (ítems a $0, ej. un regalo) — y
    // DESPUÉS se reparte en centavos ENTEROS con el método del remanente
    // mayor (largest remainder / Hamilton): el piso de la parte
    // proporcional de cada área (nunca negativo: piso de un número positivo
    // nunca es negativo) y luego 1 centavo a la vez —a las áreas con mayor
    // remanente fraccional— hasta agotar la diferencia con totalNeto. A
    // diferencia de "el último ítem en orden de llegada absorbe el
    // residuo" (lo que se intentó primero), este método nunca puede dejar
    // un área en negativo sin importar cómo caigan los redondeos (prueba:
    // cada centavo final es un piso de un número positivo, o ese piso más
    // 1 — jamás una resta): hallazgo real de code review
    // (2026-10-29) con items 10001/10001/0 y descuento 12.5%, donde el área
    // del ítem de $0 (que resultaba ser el último) terminaba absorbiendo un
    // residuo de -$0.01; descomponerPorAreaYMetodo la descartaba (su filtro
    // es monto > 0), la suma quedaba 1 centavo corta del pago, y su propio
    // chequeo de invariante lanzaba el throw sin capturar (500).
    const brutoPorArea = new Map<string, number>();
    for (const item of items) {
      const area = item.moduloOrigenSlug!;
      brutoPorArea.set(area, (brutoPorArea.get(area) ?? 0) + item.cantidad * item.precioUnitario);
    }
    const areasConBruto = [...brutoPorArea].filter(([, bruto]) => bruto > 0);
    const sumaBruto = areasConBruto.reduce((acc, [, bruto]) => acc + bruto, 0);
    // Degenerado: se está cobrando plata real (totalNeto > 0, ya garantizado
    // por el schema) pero NINGÚN ítem vale algo — no hay cómo repartir esa
    // plata entre áreas. Sin este chequeo, `areasConBruto` queda vacío,
    // `lineasPorArea` también, y descomponerPorAreaYMetodo recibe un total
    // de líneas en 0 contra un pago > 0 — su invariante lanza un throw sin
    // capturar (500). Hallazgo real de code review (2026-10-29): items
    // todos a $0 con un monto > 0. Se rechaza limpio en vez de crashear.
    if (sumaBruto <= 0) {
      throw Errors.badRequest(
        "Los ítems deben tener un precio mayor a 0 para poder repartir el ingreso entre áreas",
      );
    }
    const totalCentavos = Math.round(totalNeto * 100);
    const exactos = areasConBruto.map(([, bruto]) => (sumaBruto > 0 ? (bruto * totalCentavos) / sumaBruto : 0));
    const piso = exactos.map((e) => Math.floor(e));
    let faltante = totalCentavos - piso.reduce((a, b) => a + b, 0);
    const porRemanenteDesc = piso
      .map((_, idx) => idx)
      .sort((a, b) => exactos[b] - piso[b] - (exactos[a] - piso[a]));
    const centavosPorArea = [...piso];
    for (let i = 0; i < porRemanenteDesc.length && faltante > 0; i++) {
      centavosPorArea[porRemanenteDesc[i]] += 1;
      faltante--;
    }
    const lineasPorArea = areasConBruto.map(([moduloOrigenSlug], idx) => ({
      moduloOrigenSlug,
      monto: centavosPorArea[idx] / 100,
    }));
    const grupos = descomponerPorAreaYMetodo(lineasPorArea, input);

    // Autodetectado igual que en insertarMovimientosIngreso: 2 líneas = de
    // verdad fue mixto (no un "mixto" con un lado en $0, ya reducido a 1 sola).
    const esPagoMixto = partes.length > 1;
    // Obligatorio si hay efectivo de por medio — ver exigirMontoRecibidoEfectivo.
    const montoRecibidoEfectivo = exigirMontoRecibidoEfectivo(
      partes.find((p) => p.metodoPago === "efectivo")?.monto ?? 0,
      input.montoRecibidoEfectivo,
    );
    const referenciaBanco = exigirReferenciaBanco(
      partes.find((p) => p.metodoPago === "banco")?.monto ?? 0,
      input.referenciaBanco,
    );

    // La venta en sí (tabla `ventas`) sigue llevando UN solo módulo — el del
    // primer ítem como representante. Desde Task 7 (2026-10-29) IngresoModal
    // ya NO manda `moduloOrigenSlug` top-level (el área vive por línea, no
    // una sola vez para todo el ingreso): ese `input.moduloOrigenSlug` de
    // acá casi siempre llega undefined, así que este fallback a
    // `items[0]` es hoy el camino SIEMPRE tomado para todo ingreso de Caja
    // General y todo "Pasar a factura" de una cotización — ya no el caso
    // raro/inalcanzable que era cuando se escribió. El reparto real por
    // área vive en los movimientos de Caja (`grupos`, abajo) y en cada ítem
    // guardado (ver crearIngresoItems) — por eso ningún reporte de dinero
    // por área puede leer `ventas.modulo_id` para un ingreso mixto (ver
    // analytics.repository.ts::getIngresosModulo, que por esto mismo lee
    // `movimientos_caja` en vez de `ventas`); `ventas.modulo_id` acá solo
    // sirve de representante simbólico (ej. a qué factura "parece" pertenecer).
    const venta = await repo.crearVentaManual(client, {
      moduloOrigenSlug: input.moduloOrigenSlug ?? items[0].moduloOrigenSlug!,
      usuarioId,
      subtotal: totalBruto,
      descuento: descuentoMonto,
      descuentoPorcentaje,
      total: totalNeto,
    });
    // Ítems elegidos del autocompletar de productos (catálogo de Con
    // Sentido, ver IngresoModal.tsx): se descuenta su stock acá mismo —
    // igual que una venta registrada desde "Nueva venta" — y, si están
    // sincronizados con el e-commerce, se encola el aviso en la MISMA
    // transacción (si el ingreso se revierte, el aviso también). Sin stock se
    // vende igual: queda en negativo, con observación obligatoria (ver
    // con_sentido/stock-venta.ts). Cada línea guarda su producto, para
    // devolver el stock si se anula.
    const vendidosSincronizados: {
      productId: string;
      variantId: string | null;
      sku: string;
      delta: number;
      observacion: string | null;
    }[] = [];
    const filas: repo.IngresoItemFila[] = [];
    for (const item of items) {
      const fila: repo.IngresoItemFila = {
        nombre: item.nombre,
        cantidad: item.cantidad,
        precioUnitario: item.precioUnitario,
        moduloOrigenSlug: item.moduloOrigenSlug!,
        productoId: null,
        observacionInventario: null,
      };
      filas.push(fila);
      if (!("productoId" in item) || !item.productoId) continue;
      const vendido = await descontarParaVenta(client, {
        productoId: item.productoId,
        cantidad: item.cantidad,
        nombre: item.nombre,
        observacion: item.observacionInventario,
      });
      if (!vendido) continue; // ya no está en el catálogo — no bloquea el ingreso
      const { producto } = vendido;
      fila.productoId = producto.id;
      fila.observacionInventario = vendido.observacion;
      if (producto.ecommerce_product_id) {
        vendidosSincronizados.push({
          productId: producto.ecommerce_product_id,
          variantId: producto.ecommerce_variant_id ?? null,
          sku: producto.sku,
          delta: vendido.deltaEcommerce,
          observacion: vendido.observacion,
        });
      }
    }
    await repo.crearIngresoItems(client, venta.id, filas);

    const factura = await repo.getOrCrearFacturaVenta({ ventaId: venta.id, subtotal: totalBruto, total: totalNeto }, client);

    for (const vendido of vendidosSincronizados) {
      await encolarDeltaStock(client, {
        productId: vendido.productId,
        variantId: vendido.variantId,
        sku: vendido.sku,
        delta: vendido.delta,
        kind: "SALE",
        reason: motivoVenta(`Ingreso Caja General ${factura?.numero ?? venta.id}`, vendido.observacion),
      });
    }

    // Los pagos (tabla `pagos`) reflejan CÓMO pagó el cliente — uno por
    // método real, sin repartir por área (eso es independiente de qué
    // producto compró). El reparto por área vive solo en movimientos_caja,
    // abajo.
    for (const parte of partes) {
      await repo.crearPagoParaVenta(client, {
        ordenId: null,
        ventaId: venta.id,
        metodoPago: parte.metodoPago,
        monto: parte.monto,
        referencia: input.motivo ?? null,
        usuarioId,
        montoRecibidoEfectivo: parte.metodoPago === "efectivo" ? montoRecibidoEfectivo : undefined,
      });
    }

    // Un movimiento de Caja por cada combinación área×método que de verdad
    // tuvo plata (ver descomponerPorAreaYMetodo) — reemplaza el loop viejo
    // de 1 fila por método puro, ahora son hasta 1 fila por área por método.
    const movimientos = [];
    for (const grupo of grupos) {
      const montoSinDescuento = descuentoPorcentaje > 0 ? grupo.monto / (1 - descuentoPorcentaje / 100) : undefined;
      movimientos.push(
        await repo.insertIngreso(client, {
          turnoId: turno.id,
          moduloOrigenSlug: grupo.moduloOrigenSlug,
          monto: grupo.monto,
          metodoPago: grupo.metodoPago,
          motivo: input.motivo,
          referenciaEntidad: "caja_ventas",
          referenciaId: venta.id,
          usuarioId,
          montoSinDescuento,
          descuentoPorcentaje: descuentoPorcentaje > 0 ? descuentoPorcentaje : undefined,
          esPagoMixto,
          referenciaBanco,
        }),
      );
    }

    await client.query("COMMIT");
    if (vendidosSincronizados.length) programarEnvio();
    return { movimientos, venta, factura };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Reimprimir la factura de un ingreso manual de Caja General (ver
 *  registrarIngresoManual) — reconstruye lo imprimible a partir de lo que
 *  quedó guardado, nunca recalcula. */
export async function obtenerFacturaVentaManual(ventaId: string) {
  const detalle = await repo.getVentaManualParaFactura(ventaId);
  if (!detalle) throw Errors.notFound("Venta no encontrada");
  const { venta, items, pagos, motivo } = detalle;
  const factura = await repo.getOrCrearFacturaVenta({
    ventaId: venta.id,
    subtotal: Number(venta.subtotal),
    total: Number(venta.total),
  });

  return {
    numeroFactura: factura.numero as string,
    fecha: venta.created_at,
    moduloOrigenSlug: venta.modulo_origen_slug as string | null,
    usuarioNombre: venta.usuario_nombre as string | null,
    motivo: motivo?.trim() || null,
    items: items.map((i) => ({
      nombre: i.nombre as string,
      sku: (i.sku as string | null) ?? null,
      cantidad: Number(i.cantidad),
      precioUnitario: Number(i.precio_unitario),
      subtotal: Number(i.subtotal),
    })),
    subtotal: Number(venta.subtotal),
    descuentoPorcentaje: Number(venta.descuento_porcentaje),
    descuentoMonto: Number(venta.descuento),
    total: Number(venta.total),
    pagos: pagos.map((p) => ({
      metodoPago: p.metodo_pago as string,
      monto: Number(p.monto),
      referencia: p.referencia as string | null,
    })),
  };
}

/** Entidad/id a los que queda atado un egreso para poder revertirlo después
 *  (ver anularMovimientosPorReferencia / anularEgresoAcumuladoPorReferencia)
 *  — a propósito NUNCA viene del body de un request: si se aceptara del
 *  cliente, cualquiera con `general.caja.registrar_egreso` podría etiquetar
 *  un egreso cualquiera como si fuera de un vale (o una venta) ajena, y
 *  anular esa otra entidad borraría silenciosamente este egreso. Solo lo
 *  pasa código interno del servidor (ej. vales.service.ts) que ya construyó
 *  el valor él mismo. */
export interface ReferenciaEgreso {
  entidad: string;
  id: string;
}

/**
 * Registra un egreso en el turno abierto. Acepta un `executor` (PoolClient)
 * opcional para que otros módulos (ej. Vales) lo incluyan en su misma
 * transacción — mismo criterio que `registrarIngreso`.
 */
export async function registrarEgreso(
  input: RegistrarEgresoInput,
  usuarioId: string,
  executor: Pool | PoolClient = pool,
  referencia?: ReferenciaEgreso,
) {
  const turno = await turnoAbiertoOrThrow(executor);
  const partes = descomponerPago(input);
  const movimientos = [];
  for (const parte of partes) {
    movimientos.push(
      await repo.insertEgreso(executor, {
        turnoId: turno.id,
        categoriaGastoId: input.categoriaGastoId,
        monto: parte.monto,
        metodoPago: parte.metodoPago,
        motivo: input.motivo,
        usuarioId,
        proveedorId: input.proveedorId,
        moduloOrigenSlug: input.moduloOrigenSlug,
        referenciaEntidad: referencia?.entidad,
        referenciaId: referencia?.id,
      }),
    );
  }
  return movimientos;
}

/**
 * "Bolsillo": plata personal/del dueño, no de la operación — queda guardada
 * en movimientos_caja del turno activo (se ve en Movimientos del turno),
 * pero marcada es_bolsillo para que sumMovimientosPorTurno la excluya del
 * cuadre de efectivo/banco de ese turno. Solo resta del Acumulado Total
 * (obtenerAcumuladoTotal ya suma movimientos_caja completo, sin filtrar por
 * es_bolsillo, así que baja sola sin tocar esa consulta). Exclusivo de
 * Root/Super Root (ver caja.routes.ts).
 */
export async function registrarBolsillo(input: RegistrarBolsilloInput, usuarioId: string) {
  const turno = await turnoAbiertoOrThrow(pool);
  const partes = descomponerPago(input);
  const movimientos = [];
  for (const parte of partes) {
    movimientos.push(
      await repo.insertEgreso(pool, {
        turnoId: turno.id,
        categoriaGastoId: input.categoriaGastoId,
        monto: parte.monto,
        metodoPago: parte.metodoPago,
        motivo: input.motivo,
        usuarioId,
        proveedorId: input.proveedorId,
        esBolsillo: true,
      }),
    );
  }
  return movimientos;
}

/** Egreso contra el ACUMULADO TOTAL histórico — a diferencia de
 *  registrarEgreso, no exige ningún turno abierto ni lo toca. Soporta pago
 *  mixto igual que registrarEgreso (se descompone en 1-2 filas puras).
 *  Acepta un `executor` opcional por el mismo motivo que registrarEgreso: un
 *  llamador (ej. Vales) puede necesitar que esto corra dentro de SU MISMA
 *  transacción, para que no quede un egreso huérfano si algo después falla
 *  y hace rollback de lo demás. */
export async function registrarEgresoAcumulado(
  input: RegistrarEgresoAcumuladoInput,
  usuarioId: string,
  executor: Pool | PoolClient = pool,
  referencia?: ReferenciaEgreso,
) {
  const partes = descomponerPago(input);
  const egresos = [];
  for (const parte of partes) {
    egresos.push(
      await repo.insertEgresoAcumulado(executor, {
        categoriaGastoId: input.categoriaGastoId,
        proveedorId: input.proveedorId,
        monto: parte.monto,
        metodoPago: parte.metodoPago,
        motivo: input.motivo,
        usuarioId,
        referenciaEntidad: referencia?.entidad,
        referenciaId: referencia?.id,
      }),
    );
  }
  return egresos;
}

/** Reversa de un egreso acumulado por referencia — ver anularMovimientosPorReferencia
 *  para el caso equivalente de `movimientos_caja` (turno). Sin auditoría
 *  dedicada: `caja_egresos_acumulado` no tiene su propia tabla de ediciones,
 *  y el acumulado total se recalcula siempre en vivo (obtenerAcumuladoTotal),
 *  así que no hay nada más que recalcular después de borrar. */
export async function anularEgresoAcumuladoPorReferencia(
  client: PoolClient,
  referenciaEntidad: string,
  referenciaId: string,
) {
  await repo.borrarEgresosAcumuladoPorReferencia(client, referenciaEntidad, referenciaId);
}

/**
 * "Acumulado total": todo lo que ha entrado y salido de movimientos_caja
 * desde siempre (sin filtrar por turno ni fecha, desde la primera venta que
 * exista), menos los egresos registrados directo contra el acumulado —
 * nunca se guarda un contador aparte, siempre se recalcula en vivo.
 *
 * `egresos` (el detalle que se puede desplegar) mezcla DOS orígenes que
 * restan de este mismo total: caja_egresos_acumulado (Egreso del
 * acumulado) y los movimientos_caja marcados es_bolsillo (Bolsillo) — la
 * suma de arriba YA los incluye a ambos (base.egresos_* ya trae Bolsillo,
 * por venir de movimientos_caja completo), así que acá solo se juntan para
 * mostrar el detalle, sin volver a sumarlos.
 */
export async function obtenerAcumuladoTotal() {
  const [base, egresosAcumulado, egresosBolsillo] = await Promise.all([
    repo.getAcumuladoMovimientosCaja(),
    repo.listEgresosAcumulado(),
    repo.listEgresosBolsillo(),
  ]);
  const egresosAcumuladoEfectivo = egresosAcumulado
    .filter((e) => e.metodo_pago === "efectivo")
    .reduce((acc, e) => acc + Number(e.monto), 0);
  const egresosAcumuladoBanco = egresosAcumulado
    .filter((e) => e.metodo_pago === "banco")
    .reduce((acc, e) => acc + Number(e.monto), 0);

  const ingresosEfectivo = Number(base.ingresos_efectivo);
  const ingresosBanco = Number(base.ingresos_banco);
  const egresosEfectivo = Number(base.egresos_efectivo) + egresosAcumuladoEfectivo;
  const egresosBanco = Number(base.egresos_banco) + egresosAcumuladoBanco;

  const egresos = [
    ...egresosAcumulado.map((e) => ({ ...e, origen: "acumulado" as const })),
    ...egresosBolsillo.map((e) => ({ ...e, origen: "bolsillo" as const })),
  ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  return {
    ingresosEfectivo,
    ingresosBanco,
    egresosEfectivo,
    egresosBanco,
    efectivo: ingresosEfectivo - egresosEfectivo,
    banco: ingresosBanco - egresosBanco,
    egresos,
  };
}

/**
 * Corrección exclusiva de Super Root: cambia el método de pago de un movimiento
 * (ej. una venta de Migao que el cajero cerró marcando "efectivo" cuando en
 * realidad fue "banco"). Solo se permite mientras el turno sigue abierto —
 * un turno cerrado ya tiene su conteo físico de efectivo hecho, y cambiar el
 * método de pago después desajustaría el `monto_final_calculado_efectivo` sin
 * que nadie vuelva a contar la caja.
 */
export async function editarMetodoPagoMovimiento(movimientoId: number, input: EditarMetodoPagoMovimientoInput) {
  const movimiento = await repo.getMovimientoById(movimientoId);
  if (!movimiento) throw Errors.notFound("Movimiento no encontrado");

  const turno = await repo.getTurnoById(movimiento.turnoId);
  if (!turno || turno.estado !== "abierto") {
    throw Errors.conflict("Solo se puede corregir el método de pago de movimientos del turno abierto");
  }

  // El área (modulo_origen_id) solo existe en los ingresos — los egresos se
  // clasifican por categoría de gasto, no por módulo (ver schema.sql).
  if (input.moduloOrigenSlug && movimiento.tipo !== "ingreso") {
    throw Errors.badRequest("Solo se puede corregir el área de un ingreso");
  }

  // Un ingreso que era en EFECTIVO y pasa a tener algo por banco necesita la
  // referencia de la transferencia (los egresos no). Si ya era por banco, esa
  // plata ya estaba declarada: se conserva la referencia que tuviera (puede no
  // tener, si se registró antes de exigirla) sin volver a pedirla.
  const montoBancoNuevo =
    input.metodoPago === "mixto" ? input.montoBanco : input.metodoPago === "banco" ? Number(movimiento.monto) : 0;
  const referenciaBanco =
    movimiento.tipo !== "ingreso"
      ? undefined
      : movimiento.metodoPago === "banco"
        ? (input.referenciaBanco ?? movimiento.referenciaBanco ?? undefined)
        : exigirReferenciaBanco(montoBancoNuevo, input.referenciaBanco);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (input.metodoPago !== "mixto") {
      const actualizado = await repo.actualizarMetodoPagoMovimiento(
        client,
        movimientoId,
        input.metodoPago,
        input.moduloOrigenSlug,
        referenciaBanco,
      );
      if (movimiento.referenciaEntidad === "ventas" && movimiento.referenciaId) {
        await repo.actualizarMetodoPagoPagoPorVenta(client, movimiento.referenciaId, input.metodoPago);
      }
      await client.query("COMMIT");
      return [actualizado];
    }

    // Convertir a mixto: el monto original se reparte en 1-2 líneas ya puras,
    // sin cambiar cuánto se cobró en total (solo cómo se reparte el método).
    const montoOriginal = Number(movimiento.monto);
    if (Math.abs(input.montoEfectivo + input.montoBanco - montoOriginal) > 0.01) {
      throw Errors.badRequest(`La suma de efectivo + banco debe ser igual al monto original (${montoOriginal})`);
    }
    const partes = descomponerPago({
      metodoPago: "mixto",
      montoEfectivo: input.montoEfectivo,
      montoBanco: input.montoBanco,
    });

    if (movimiento.referenciaEntidad === "ventas" && movimiento.referenciaId) {
      // Solo se ofrece "Editar" en el frontend cuando la venta tiene exactamente
      // un pago (ver listOrdenesHistorial) — se revalida aquí antes de tocar nada.
      const pagosVenta = await repo.listPagosPorVenta(client, movimiento.referenciaId);
      if (pagosVenta.length !== 1) {
        throw Errors.conflict("No se puede dividir: esta venta ya no tiene exactamente un pago registrado");
      }
      const [pago] = pagosVenta;
      await repo.borrarPago(client, pago.id);
      for (const parte of partes) {
        await repo.crearPagoParaVenta(client, {
          ordenId: pago.ordenId,
          ventaId: movimiento.referenciaId,
          metodoPago: parte.metodoPago,
          monto: parte.monto,
          referencia: pago.referencia,
          usuarioId: pago.usuarioId,
        });
      }
    }

    await repo.borrarMovimiento(client, movimientoId);
    const nuevos = [];
    for (const parte of partes) {
      nuevos.push(
        await repo.duplicarMovimientoConOtroMetodo(
          client,
          movimiento,
          parte.metodoPago,
          parte.monto,
          input.moduloOrigenSlug,
          referenciaBanco,
        ),
      );
    }

    await client.query("COMMIT");
    return nuevos;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function listarCategoriasGasto() {
  return repo.listCategoriasGasto();
}

export async function crearCategoriaGasto(nombre: string, moduloOrigenSlug?: string) {
  return repo.crearCategoriaGasto(nombre, moduloOrigenSlug);
}

// La categoría del módulo de Vales (creada por su migración, normalmente
// llamada "Vales" pero el nombre ya es libre de cambiar — ver abajo) está
// anclada a ese módulo vía `modulo_id`: vales.service.ts la busca por ese
// anclaje (categoriaGastoValesId), no por el nombre — si se le QUITA el
// módulo (la reasigna a otra área o la deja sin área), crear un vale
// empieza a fallar sin que nada en Caja avise por qué. Renombrarla es
// seguro (spec 2026-12-08: "deveria dejarme poder editar el nombre") — lo
// único protegido es el anclaje al módulo.
const MODULO_PROTEGIDO_VALES = "vales";

export async function actualizarCategoriaGasto(id: number, nombre: string, moduloOrigenSlug?: string) {
  const categorias = await repo.listCategoriasGasto();
  const actual = categorias.find((c) => c.id === id);
  if (actual?.modulo_origen_slug === MODULO_PROTEGIDO_VALES && moduloOrigenSlug !== MODULO_PROTEGIDO_VALES) {
    throw Errors.conflict("La categoría del módulo de Vales no se puede reasignar a otra área (o dejar sin área).");
  }
  return repo.actualizarCategoriaGasto(id, nombre, moduloOrigenSlug);
}

export async function desactivarCategoriaGasto(id: number) {
  const categorias = await repo.listCategoriasGasto();
  const actual = categorias.find((c) => c.id === id);
  if (actual?.modulo_origen_slug === MODULO_PROTEGIDO_VALES) {
    throw Errors.conflict("La categoría del módulo de Vales es de uso interno y no se puede eliminar.");
  }
  return repo.desactivarCategoriaGasto(id);
}

export async function listarProveedores() {
  return repo.listProveedores();
}

export async function listarCajeros() {
  return repo.listCajeros();
}

export async function listarProveedorIdsDeCategoria(categoriaId: number) {
  return repo.listProveedorIdsDeCategoria(categoriaId);
}

export async function anclarProveedoresACategoria(categoriaId: number, proveedorIds: string[]) {
  return repo.anclarProveedoresACategoria(categoriaId, proveedorIds);
}

export async function crearProveedor(nombre: string, contacto?: string, telefono?: string, email?: string) {
  return repo.crearProveedor(nombre, contacto, telefono, email);
}

export async function actualizarProveedor(
  id: string,
  nombre?: string,
  contacto?: string,
  telefono?: string,
  email?: string,
) {
  return repo.actualizarProveedor(id, nombre, contacto, telefono, email);
}

export async function desactivarProveedor(id: string) {
  return repo.desactivarProveedor(id);
}

/**
 * Reset exclusivo de Super Root: NO borra ningún turno ni movimiento previo (el
 * historial queda intacto para los reportes de Caja). Fuerza el cierre del
 * turno abierto sin pedir conteo físico (asume que el declarado coincide con
 * el calculado) y borra por completo sus egresos. El próximo turno arranca con
 * la base que el cajero declare al abrirlo, como cualquier otro día.
 */
export async function resetearCaja() {
  const turnoAbierto = await repo.findTurnoAbierto();
  if (!turnoAbierto) {
    throw Errors.conflict("No hay ningún turno abierto para reiniciar.");
  }

  // Los egresos del turno se borran ANTES de calcular el cierre, para que el
  // monto final calculado ya no los reste (dejaron de existir, no solo de contar).
  const egresosBorrados = await repo.borrarEgresosDelTurno(turnoAbierto.id);

  const { ingresosEfectivo, egresosEfectivo, ingresosBanco, egresosBanco } = await repo.sumMovimientosPorTurno(
    turnoAbierto.id,
  );
  const montoFinalCalculadoEfectivo = Number(turnoAbierto.montoInicialEfectivo) + ingresosEfectivo - egresosEfectivo;
  const montoFinalCalculadoBanco = Number(turnoAbierto.montoInicialBanco) + ingresosBanco - egresosBanco;
  const turnoCerrado = await repo.cerrarTurno(
    turnoAbierto.id,
    montoFinalCalculadoEfectivo,
    montoFinalCalculadoEfectivo,
    montoFinalCalculadoBanco,
  );

  return { turnoCerrado, egresosBorrados };
}

export async function obtenerTurnosPorFecha(fecha: string) {
  return repo.listTurnosPorFecha(fecha);
}

/** Detalle de movimientos de un día del historial — de qué es cada ingreso/
 *  egreso, no solo el total agregado. */
export async function obtenerMovimientosDelDia(fecha: string) {
  return repo.listMovimientosDelDia(fecha);
}

/** Borra permanentemente el historial de movimientos de un día — Super Root. */
export async function borrarHistorialDia(fecha: string) {
  const movimientosBorrados = await repo.borrarMovimientosDelDia(fecha);
  return { movimientosBorrados };
}

/** Borra permanentemente un turno completo (y sus movimientos) — Super Root.
 *  No se permite sobre el turno abierto: para ese caso ya existe "Reiniciar
 *  Caja", que además deja al negocio con un saldo consistente para seguir
 *  operando; borrar el turno abierto a secas dejaría la caja sin turno activo. */
export async function borrarTurno(turnoId: string) {
  const turno = await repo.getTurnoById(turnoId);
  if (!turno) throw Errors.notFound("Turno no encontrado");
  if (turno.estado === "abierto") {
    throw Errors.conflict('No se puede borrar el turno abierto — usa "Reiniciar Caja" para eso.');
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const movimientosBorrados = await repo.borrarMovimientosDeTurno(client, turnoId);
    await repo.borrarTurnoRow(client, turnoId);
    await client.query("COMMIT");
    return { movimientosBorrados };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function obtenerHistorialAnual(anio: number) {
  const dias = await repo.getHistorialDiario(anio);
  return dias.map((d) => ({
    fecha: d.fecha,
    ingresos: Number(d.ingresos),
    egresos: Number(d.egresos),
    neto: Number(d.ingresos) - Number(d.egresos),
    movimientos: Number(d.movimientos),
  }));
}

/** Recalcula monto_final_calculado_efectivo/banco y diferencia_efectivo de un
 *  turno YA cerrado tras un ajuste retroactivo — misma fórmula que el cierre
 *  normal, sin tocar estado/cerrado_en/declarado (ese sí fue un conteo físico
 *  real y no debe cambiar solo porque se corrigió un registro). */
async function recalcularCierreTurno(turnoId: string) {
  const turno = await repo.getTurnoById(turnoId);
  if (!turno) return;
  const { ingresosEfectivo, egresosEfectivo, ingresosBanco, egresosBanco } =
    await repo.sumMovimientosPorTurno(turnoId);
  const calculadoEfectivo = Number(turno.montoInicialEfectivo) + ingresosEfectivo - egresosEfectivo;
  const calculadoBanco = Number(turno.montoInicialBanco) + ingresosBanco - egresosBanco;
  const declarado =
    turno.montoFinalDeclaradoEfectivo !== null ? Number(turno.montoFinalDeclaradoEfectivo) : calculadoEfectivo;
  await repo.actualizarCierreCalculado(turnoId, calculadoEfectivo, calculadoBanco, declarado - calculadoEfectivo);
}

/**
 * Reversa genérica de los movimientos_caja que haya generado una referencia
 * externa (ej. un abono de pedido) — mismo patrón de auditoría que
 * anularVenta: la edición se inserta ANTES de borrar (si se invierte el
 * orden, el DELETE rompe la FK que exige movimientos_caja_ediciones). No
 * toca `ventas`/`pagos`/stock — eso es responsabilidad del módulo que
 * llama (ahí sí varía según qué generó el movimiento). Devuelve los
 * turno_id afectados para que el llamador decida si hace falta recalcular
 * algún cierre ya hecho.
 */
export async function anularMovimientosPorReferencia(
  client: PoolClient,
  referenciaEntidad: string,
  referenciaId: string,
  nota: string,
  usuarioId: string,
): Promise<string[]> {
  const movimientos = await repo.listMovimientosPorReferencia(referenciaEntidad, referenciaId);
  if (movimientos.length === 0) return [];

  for (const m of movimientos) {
    const fecha = new Date(m.created_at).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
    await repo.insertEdicionHistorial(
      {
        movimientoId: m.id,
        fecha,
        accion: "anulado",
        datosAntes: m,
        datosDespues: { estado: "anulada", referencia_entidad: referenciaEntidad, referencia_id: referenciaId },
        nota,
        usuarioId,
      },
      client,
    );
  }

  await repo.borrarMovimientosPorReferencia(client, referenciaEntidad, referenciaId);

  return [...new Set(movimientos.map((m) => m.turno_id as string))];
}

/** Para cada turno YA CERRADO de la lista, recalcula sus totales (uno
 *  abierto no necesita nada: calcula en vivo). Se llama DESPUÉS del COMMIT
 *  de quien anuló algo, nunca dentro de esa misma transacción (mismo
 *  cuidado que anularVenta). */
export async function recalcularCierresSiEstanCerrados(turnoIds: string[]) {
  for (const turnoId of turnoIds) {
    const turno = await repo.getTurnoById(turnoId);
    if (turno?.estado === "cerrado") await recalcularCierreTurno(turnoId);
  }
}

/**
 * Agrega un ingreso/egreso a un día YA cerrado (ej. se olvidó registrar un
 * gasto ese día). Exclusivo de Root/Super Root (general.caja.editar_movimiento).
 * Solo funciona si ese día calendario tiene exactamente un turno y ya está
 * cerrado — si no, no hay forma segura de saber a qué turno atribuirlo.
 */
export async function agregarMovimientoHistorico(
  fecha: string,
  input: AgregarMovimientoHistoricoInput,
  usuarioId: string,
) {
  const turno = await repo.getTurnoCerradoUnicoDelDia(fecha);
  if (!turno) {
    throw Errors.conflict(
      "Solo se puede ajustar un día con exactamente un turno, ya cerrado. Si es el turno de hoy, usa Registrar ingreso/egreso normal.",
    );
  }

  // Mediodía en hora Bogotá (offset fijo -05:00, Colombia no tiene horario de
  // verano): cae de sobra dentro del mismo día calendario en cualquier
  // consulta por día ya existente.
  const createdAt = new Date(`${fecha}T12:00:00-05:00`);

  const movimiento = await repo.insertMovimientoHistorico({
    turnoId: turno.id,
    tipo: input.tipo,
    moduloOrigenSlug: input.moduloOrigenSlug,
    categoriaGastoId: input.tipo === "egreso" ? input.categoriaGastoId : undefined,
    proveedorId: input.tipo === "egreso" ? input.proveedorId : undefined,
    monto: input.monto,
    metodoPago: input.metodoPago,
    motivo: input.motivo,
    usuarioId,
    createdAt,
  });

  await repo.insertEdicionHistorial({
    movimientoId: movimiento.id,
    fecha,
    accion: "creado",
    datosAntes: null,
    datosDespues: movimiento,
    nota: input.nota,
    usuarioId,
  });

  await recalcularCierreTurno(turno.id);

  return movimiento;
}

/**
 * Corrige monto/método/motivo/módulo-o-categoría de un movimiento — funciona
 * con el turno abierto o ya cerrado. Los ingresos ligados a una venta de
 * Migao (referencia_entidad = 'ventas') no se pueden tocar aquí — se
 * desincronizarían con `pagos`; para esos ya existe "Corregir método de
 * pago" (turno abierto) o "Anular venta" (cualquier estado).
 */
export async function editarMovimientoHistorico(
  movimientoId: number,
  input: EditarMovimientoHistoricoInput,
  usuarioId: string,
) {
  const movimiento = await repo.getMovimientoById(movimientoId);
  if (!movimiento) throw Errors.notFound("Movimiento no encontrado");

  if (movimiento.tipo === "ingreso" && movimiento.referenciaEntidad) {
    throw Errors.conflict(
      "Este ingreso viene de una venta/orden — no se puede editar aquí. Usa la corrección de método de pago.",
    );
  }

  const turno = await repo.getTurnoById(movimiento.turnoId);
  if (!turno) throw Errors.notFound("Turno no encontrado");

  // Snapshot en snake_case (mismas llaves que `actualizado`, que viene crudo
  // de la fila de la base vía RETURNING *) para que el historial de cambios
  // pueda comparar antes/después con el mismo nombre de campo.
  const datosAntes = {
    id: movimiento.id,
    tipo: movimiento.tipo,
    monto: movimiento.monto,
    metodo_pago: movimiento.metodoPago,
    motivo: movimiento.motivo,
    modulo_origen_id: movimiento.moduloOrigenId,
    categoria_gasto_id: movimiento.categoriaGastoId,
  };
  const actualizado = await repo.actualizarMovimientoHistorico(movimientoId, {
    monto: input.monto,
    metodoPago: input.metodoPago,
    motivo: input.motivo,
    moduloOrigenSlug: input.moduloOrigenSlug,
    categoriaGastoId: movimiento.tipo === "egreso" ? input.categoriaGastoId : undefined,
    proveedorId: movimiento.tipo === "egreso" ? input.proveedorId : undefined,
  });

  const fecha = new Date(actualizado.created_at).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  await repo.insertEdicionHistorial({
    movimientoId,
    fecha,
    accion: "editado",
    datosAntes,
    datosDespues: actualizado,
    nota: input.nota,
    usuarioId,
  });

  await recalcularCierreTurno(turno.id);

  return actualizado;
}

export async function listarEdicionesDelDia(fecha: string) {
  return repo.listEdicionesDelDia(fecha);
}

/**
 * Anula una venta (Migao o Con Sentido) desde cualquier día del historial de
 * Caja — Root o Super Root, ver general.caja.editar_movimiento. A diferencia
 * de editarMetodoPagoMovimiento y editarMovimientoHistorico (ninguno de los
 * dos toca ingresos ligados a una venta), esta es la única vía para tocar
 * uno, sin importar si el turno ya cerró.
 *
 * "Anular" nunca borra la venta de verdad (queda para auditoría, con
 * estado='anulada'): solo borra sus pagos/movimientos de Caja, así que deja
 * de sumar en los totales pero el registro de qué se vendió sigue existiendo.
 */
export async function anularVenta(movimientoId: number, input: AnularVentaInput, usuarioId: string) {
  const movimiento = await repo.getMovimientoById(movimientoId);
  if (!movimiento) throw Errors.notFound("Movimiento no encontrado");

  if (movimiento.tipo !== "ingreso" || !movimiento.referenciaEntidad || !movimiento.referenciaId) {
    throw Errors.conflict("Este movimiento no corresponde a una venta.");
  }
  // 'caja_ventas': ingreso manual con factura registrado directo desde Caja
  // General (ver caja.service.ts::registrarIngresoManual) — usa la misma
  // tabla `ventas`/anularVentaGenerica que 'ventas' (Migao), solo con un
  // referencia_entidad distinto para no mezclarlas al buscar la factura.
  if (!["ventas", "caja_ventas", "con_sentido_ventas"].includes(movimiento.referenciaEntidad)) {
    throw Errors.conflict("Este tipo de movimiento no se puede anular desde aquí.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Un pago "mixto" pudo dividirse en 2 líneas (efectivo + banco) con el
    // mismo referencia_id — hay que anularlas juntas, no solo la que se clickeó.
    const movimientos = await repo.listMovimientosPorReferencia(movimiento.referenciaEntidad, movimiento.referenciaId);
    if (movimientos.length === 0) throw Errors.notFound("Movimiento no encontrado");

    const esVentaGenerica = movimiento.referenciaEntidad === "ventas" || movimiento.referenciaEntidad === "caja_ventas";
    const ventaAnulada = esVentaGenerica
      ? await repo.anularVentaGenerica(client, movimiento.referenciaId)
      : await repo.anularVentaConSentido(client, movimiento.referenciaId);
    if (!ventaAnulada) {
      throw Errors.conflict("Esta venta ya está anulada o ya no existe.");
    }

    // Lo que la venta descontó del inventario vuelve al stock y, si el producto
    // está sincronizado, se le avisa al e-commerce como devolución — en la
    // MISMA transacción: si la anulación se revierte, la devolución también.
    let hayAvisosEcommerce = false;
    for (const item of await repo.listarStockADevolver(client, movimiento.referenciaEntidad, movimiento.referenciaId)) {
      const producto = await getProductoParaVenta(client, item.productoId);
      if (!producto) continue; // ya no está en el catálogo
      await reponerStock(client, producto.id, item.cantidad);
      // El e-commerce refleja max(stock, 0): devolver una venta que había dejado
      // el producto en negativo solo le suma lo que vuelve a quedar por encima de 0.
      const delta = deltaEcommerce(producto.stock, producto.stock + item.cantidad);
      if (producto.ecommerce_product_id && delta !== 0) {
        await encolarDeltaStock(client, {
          productId: producto.ecommerce_product_id,
          variantId: producto.ecommerce_variant_id ?? null,
          sku: producto.sku,
          delta,
          kind: "RETURN",
          reason: "Anulación de venta en el POS",
        });
        hayAvisosEcommerce = true;
      }
    }

    if (esVentaGenerica) {
      const pagos = await repo.listPagosPorVenta(client, movimiento.referenciaId);
      for (const pago of pagos) {
        await repo.borrarPago(client, pago.id);
      }
    }

    // La auditoría se inserta ANTES de borrar: movimientos_caja_ediciones
    // exige que movimiento_id exista en movimientos_caja al momento del
    // INSERT (la FK se valida contra el estado actual de la transacción, no
    // contra el de antes) — insertarla después del DELETE la rechaza.
    for (const m of movimientos) {
      const fecha = new Date(m.created_at).toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
      await repo.insertEdicionHistorial(
        {
          movimientoId: m.id,
          fecha,
          accion: "anulado",
          datosAntes: m,
          datosDespues: {
            estado: "anulada",
            referencia_entidad: movimiento.referenciaEntidad,
            referencia_id: movimiento.referenciaId,
          },
          nota: input.nota,
          usuarioId,
        },
        client,
      );
    }

    await repo.borrarMovimientosPorReferencia(client, movimiento.referenciaEntidad, movimiento.referenciaId);

    await client.query("COMMIT");
    if (hayAvisosEcommerce) programarEnvio();

    // Solo hace falta recalcular el cierre de turnos que ya estén cerrados
    // (uno abierto calcula sus saldos en vivo, sin nada guardado que arreglar).
    const turnoIds = [...new Set(movimientos.map((m) => m.turno_id as string))];
    for (const turnoId of turnoIds) {
      const turno = await repo.getTurnoById(turnoId);
      if (turno?.estado === "cerrado") await recalcularCierreTurno(turnoId);
    }

    return { venta: ventaAnulada, movimientosAnulados: movimientos.length };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
