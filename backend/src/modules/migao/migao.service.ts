import { Pool, PoolClient, pool } from "../../shared/db/pool";
import { Errors } from "../../shared/utils/app-error";
import { tienePermiso } from "../../shared/middlewares/rbac.middleware";
import { descomponerPago, exigirMontoRecibidoEfectivo } from "../../shared/utils/pago-mixto";
import { distribuirIgual } from "../../shared/utils/distribuir";
import * as cajaService from "../general/caja/caja.service";
import * as conSentidoRepo from "../con_sentido/con_sentido.repository";
import * as insumosRepo from "../insumos/insumos.repository";
import { programarEnvio as programarEnvioEcommerce } from "../integracion_ecommerce/salida";
import * as notificacionesService from "../general/notificaciones/notificaciones.service";
import * as inventarioService from "./inventario.service";
import * as repo from "./migao.repository";
import { pendienteActivoDeOrden } from "../general/verificacion_banco/pendientes.repository";
import type { EstadoPendiente } from "../general/verificacion_banco/pendientes.repository";
import {
  AgregarItemInput,
  AsignarGruposProductoInput,
  CambiarMesaInput,
  EditarNombreOrdenInput,
  CerrarCobroAdministrativoInput,
  CerrarOrdenInput,
  CheckItemInput,
  CrearCotizacionInput,
  CrearMesaInput,
  CrearOrdenInput,
  CrearProductoInput,
  EditarItemInput,
  EditarMesaInput,
  EditarProductoInput,
  GrupoOpcionInput,
  IniciarCobroInput,
  PagarItemsInput,
  PosicionMesaInput,
  RegistrarAbonoInput,
  RepartirPropinasInput,
} from "./migao.schema";

// Quiénes deben enterarse de un aviso de stock (bajo o agotado) sin importar
// quién haya sido el mesero/cocina que disparó el consumo — Root/Super Root
// porque administran el negocio, Cocina porque administra el inventario
// (ver migao.inventario.administrar).
const ROLES_ALERTA_INVENTARIO = ["Root", "Super Root", "Cocina"];

/** Avisa por push a los roles de arriba cuando un consumo de inventario deja
 *  algo en negativo — nunca lanza, nunca bloquea el flujo de la orden. */
function notificarAlertasInventario(alertas: string[]) {
  if (alertas.length === 0) return;
  const cuerpo = alertas.join(" ");
  for (const rol of ROLES_ALERTA_INVENTARIO) {
    notificacionesService
      .enviarATodosDeRol(rol, { titulo: "⚠ Stock de inventario", cuerpo, url: "/migao/inventario" })
      .catch(() => {});
  }
}

/**
 * Consumo de inventario "de rescate": se llama justo antes de que una orden
 * quede en estado 'cerrada' por CUALQUIERA de sus 3 caminos (cerrarOrden,
 * pagarItems, registrarAbono). Cualquier ítem no cancelado que todavía no
 * hubiera consumido su inventario (nunca llegó a "listo" en Cocina, y no es
 * un cargo "para llevar" que ya se consume al agregarse) lo hace ahora — es
 * el último momento posible: en cuanto la orden pase a 'cerrada', ese ítem
 * desaparece para siempre de la cola de Cocina (ver
 * migao.repository.ts::listItemsCocina, que excluye órdenes cerradas) y
 * jamás podría volver a marcarse "listo". Sin este rescate, ese consumo
 * simplemente nunca se registraba (fuga real encontrada en producción:
 * inventario de queso/amasijos apareciendo con más stock del que en realidad
 * quedaba).
 */
// exigirMontoRecibidoEfectivo ahora vive en shared/utils/pago-mixto.ts —
// también lo usa caja.service.ts::registrarIngresoManual (ingreso manual de
// Caja General), que tiene la misma regla.

async function aplicarConsumoFaltanteAlCerrar(
  client: PoolClient,
  items: { id: number | string; producto_id: string; cantidad: string | number; estado: string; es_para_llevar: boolean }[],
  usuarioId: string,
): Promise<string[]> {
  const alertas: string[] = [];
  for (const item of items) {
    if (item.estado === "cancelado") continue;
    const yaConsumido = item.estado === "listo" || item.estado === "servido" || item.es_para_llevar;
    if (yaConsumido) continue;
    alertas.push(
      ...(await inventarioService.aplicarConsumoPorProducto(
        client,
        item.producto_id,
        Number(item.cantidad),
        usuarioId,
        Number(item.id),
      )),
    );
  }
  return alertas;
}

/** Mientras una cuenta espera su transferencia, el servidor no deja modificarla. */
export async function asegurarSinPendiente(
  ordenId: string, estados: EstadoPendiente[],
  client?: PoolClient,
): Promise<void> {
  if (await pendienteActivoDeOrden(ordenId, estados, client)) {
    throw Errors.conflict("Esta cuenta está esperando una transferencia; cancela el pendiente para modificarla");
  }
}

export async function listarCategorias() {
  return repo.listCategoriasProducto();
}

export async function crearCategoria(nombre: string) {
  return repo.crearCategoriaProducto(nombre);
}

export async function listarMesas() {
  return repo.listMesas();
}

export async function crearMesa(input: CrearMesaInput) {
  return repo.crearMesaConLayout(input);
}

export async function moverMesa(id: number, input: PosicionMesaInput) {
  const actualizada = await repo.actualizarPosicionMesa(id, input);
  if (!actualizada) throw Errors.notFound("Mesa no encontrada");
  return actualizada;
}

export async function editarMesa(id: number, input: EditarMesaInput) {
  try {
    const actualizada = await repo.actualizarDetalleMesa(id, input);
    if (!actualizada) throw Errors.notFound("Mesa no encontrada");
    return actualizada;
  } catch (err) {
    if (err instanceof Error && (err as { code?: string }).code === "23505") {
      throw Errors.conflict("Ya existe una mesa con ese número en esa área");
    }
    throw err;
  }
}

/** Borrado real — solo funciona si la mesa nunca fue referenciada por ninguna
 *  orden (abierta o histórica); si no, usa "Desactivar" (editarMesa con
 *  activo:false) para ocultarla del plano sin romper el historial. */
export async function eliminarMesa(id: number) {
  try {
    const borrada = await repo.eliminarMesa(id);
    if (!borrada) throw Errors.notFound("Mesa no encontrada");
  } catch (err) {
    if (err instanceof Error && (err as { code?: string }).code === "23503") {
      throw Errors.conflict(
        'No se puede eliminar: ya tiene órdenes asociadas. Usa "Desactivar" en su lugar.',
      );
    }
    throw err;
  }
}

export async function listarOrdenesAbiertas() {
  return repo.listOrdenesAbiertas();
}

/**
 * Historial que ve el Cajero: órdenes cerradas/canceladas + ingresos manuales de
 * Migao registrados desde Caja (ventas que no pasaron por crear/cerrar una
 * orden), todo junto y ordenado por fecha. El historial acotado por mesero
 * (`meseroId` presente) NO incluye los ingresos manuales — un ingreso manual no
 * tiene mesero asociado, así que no aplica "mi historial" para ellos.
 */
export async function listarHistorialOrdenes(meseroId?: string) {
  const ordenes = await repo.listOrdenesHistorial(meseroId);
  const entradasOrdenes = ordenes.map((o) => ({ tipo: "orden" as const, ...o }));

  if (meseroId) return entradasOrdenes;

  const ingresosManuales = await repo.listIngresosManualesMigao();
  const entradasIngresos = ingresosManuales.map((i) => ({
    tipo: "ingreso_manual" as const,
    id: i.id,
    created_at: i.created_at,
    closed_at: i.created_at,
    monto: i.monto,
    motivo: i.motivo,
    metodo_pago: i.metodo_pago,
    usuario_nombre: i.usuario_nombre,
  }));

  return [...entradasOrdenes, ...entradasIngresos].sort(
    (a, b) => new Date(b.closed_at).getTime() - new Date(a.closed_at).getTime(),
  );
}

/** Historial de cuentas cerradas con pago "administrativo" — separado del
 *  historial normal porque no representan dinero real en Caja General. */
export async function listarHistorialAdministrativo() {
  return repo.listOrdenesHistorialAdministrativo();
}

/** Historial de órdenes canceladas — separado del historial normal porque
 *  nunca generaron un peso, con el detalle completo de qué se había pedido. */
export async function listarHistorialCancelado() {
  return repo.listOrdenesHistorialCancelado();
}

export async function listarPropinas() {
  return repo.listPropinas();
}

/** Pendiente de repartir por día, efectivo y banco desglosados — el panel de
 *  reparto lo usa para dejar elegir qué días concretos (una semana completa
 *  o sueltos) entran en el reparto. */
export async function listarPendientesPropinasPorDia() {
  return repo.listPendientesPropinasPorDia();
}

/** Propinas de HOY, efectivo y banco — usado en el resumen de Caja General
 *  (cuadro aparte, esta plata nunca cuenta para el cuadre de Caja). */
export async function obtenerPropinasDeHoy() {
  return repo.sumPropinasDeHoy();
}

/** Reparte (liquida) las propinas pendientes — un solo reparto cubre
 *  efectivo y banco a la vez, cada `entrega` elige su propio método de pago
 *  (en qué se le entrega a ESA persona, sin importar en qué método vino la
 *  propina original). Si `fechas` viene, solo cuenta lo pendiente de esos
 *  días (hora Colombia); si no, es TODO lo pendiente (comportamiento
 *  original). Nunca borra migao_propinas: las marca como liquidadas, así el
 *  "pendiente por repartir" de esos días baja sin perder el historial de
 *  cada propina individual. La suma de las entregas en efectivo tiene que
 *  dar EXACTAMENTE el pendiente en efectivo, y lo mismo para banco — cada
 *  método sigue cuadrando aparte, aunque el reparto sea uno solo. */
export async function repartirPropinas(usuarioId: string, input: RepartirPropinasInput) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const pendiente = await repo.sumPropinasPendientes(client, input.fechas);
    if (pendiente.efectivo <= 0 && pendiente.banco <= 0) {
      throw Errors.conflict(
        `No hay propinas pendientes${input.fechas?.length ? " en los días seleccionados" : ""} por repartir`,
      );
    }

    const sumaEfectivo = input.entregas.filter((e) => e.metodoPago === "efectivo").reduce((acc, e) => acc + e.monto, 0);
    const sumaBanco = input.entregas.filter((e) => e.metodoPago === "banco").reduce((acc, e) => acc + e.monto, 0);
    if (Math.abs(sumaEfectivo - pendiente.efectivo) > 0.01) {
      throw Errors.badRequest(
        `Las entregas en efectivo (${sumaEfectivo}) deben sumar igual al pendiente en efectivo (${pendiente.efectivo})`,
      );
    }
    if (Math.abs(sumaBanco - pendiente.banco) > 0.01) {
      throw Errors.badRequest(
        `Las entregas en banco (${sumaBanco}) deben sumar igual al pendiente en banco (${pendiente.banco})`,
      );
    }

    const fechasOrdenadas = input.fechas?.length ? [...input.fechas].sort() : null;
    const liquidacion = await repo.crearLiquidacionPropinas(client, {
      montoEfectivo: pendiente.efectivo,
      montoBanco: pendiente.banco,
      nota: input.nota,
      usuarioId,
      fechaDesde: fechasOrdenadas?.[0] ?? null,
      fechaHasta: fechasOrdenadas?.at(-1) ?? null,
    });

    await repo.marcarPropinasLiquidadas(client, {
      liquidacionId: liquidacion.id,
      fechas: input.fechas,
    });

    const entregas = [];
    for (const entrega of input.entregas) {
      entregas.push(
        await repo.crearEntregaPropina(client, {
          liquidacionId: liquidacion.id,
          nombrePersona: entrega.nombrePersona,
          metodoPago: entrega.metodoPago,
          monto: entrega.monto,
          fechaEntrega: entrega.fechaEntrega,
          motivo: entrega.motivo,
          usuarioId,
        }),
      );
    }

    await client.query("COMMIT");
    return { ...liquidacion, entregas };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Historial de a quién se le entregó cuánto, en todas las liquidaciones —
 *  pantalla aparte del historial de propinas individuales por cuenta. */
export async function listarEntregasPropinas() {
  return repo.listEntregasPropinas();
}

/** Cuánto entró de Migao por día y método de pago (efectivo/banco) — para
 *  agrupar el historial de órdenes por día con su propio subtotal. */
export async function obtenerResumenDiarioIngresos() {
  const dias = await repo.getResumenDiarioIngresos();
  return dias.map((d) => ({
    fecha: d.fecha,
    efectivo: Number(d.efectivo),
    banco: Number(d.banco),
  }));
}

export async function listarProductos() {
  return repo.listProductosMigao();
}

export interface ProductoCotizable {
  id: string;
  nombre: string;
  precio: number;
  origen: "migao" | "con_sentido" | "insumos";
}

/**
 * Buscador de "producto o servicio" para una línea de Cotización: combina
 * los 3 catálogos de la plataforma (Migao, Con Sentido, Insumos) en una sola
 * lista — a diferencia de `listarProductos` (solo el menú de Migao), que es
 * lo que usan las órdenes reales. Los insumos no tienen precio de venta
 * (solo costo); se usa su costo como punto de partida, el campo sigue
 * siendo editable a mano en la línea de la cotización.
 */
export async function listarProductosCotizables(): Promise<ProductoCotizable[]> {
  const [migao, conSentido, insumos] = await Promise.all([
    repo.listProductosMigao(),
    conSentidoRepo.listProductos(),
    insumosRepo.listInsumos(),
  ]);

  const combinados: ProductoCotizable[] = [
    ...migao.map((p): ProductoCotizable => ({ id: p.id, nombre: p.nombre, precio: Number(p.precio), origen: "migao" })),
    ...conSentido.map((p): ProductoCotizable => ({ id: p.id, nombre: p.nombre, precio: Number(p.precio), origen: "con_sentido" })),
    ...insumos.map((i): ProductoCotizable => ({ id: i.id, nombre: i.nombre, precio: Number(i.costoUnitario), origen: "insumos" })),
  ];

  return combinados.sort((a, b) => a.nombre.localeCompare(b.nombre));
}

/** Solo los productos marcados como cargo de "para llevar" — lo que ve el
 *  Cajero al cobrar (no tiene acceso al catálogo completo, ver
 *  agregarCargoParaLlevar). */
export async function listarProductosParaLlevar() {
  return repo.listProductosParaLlevar();
}

export async function crearProducto(input: CrearProductoInput) {
  return repo.crearProductoMigao(input);
}

export async function listarProductosAdmin() {
  return repo.listProductosMigaoAdmin();
}

export async function editarProducto(id: string, input: EditarProductoInput) {
  const producto = await repo.actualizarProductoMigao(id, input);
  if (!producto) throw Errors.notFound("Producto no encontrado");
  return producto;
}

/** Catálogo reutilizable de grupos de variantes/adicionales (ej. "Sabores de
 *  helado") — se administra desde la pantalla de Producto, igual permisos
 *  que el catálogo de productos (spec 2026-12-13). */
export async function listarGruposOpciones() {
  return repo.listGruposOpciones();
}

export async function crearGrupoOpciones(input: GrupoOpcionInput) {
  return repo.crearGrupoOpciones(input.nombre, input.tipo, input.opciones);
}

export async function editarGrupoOpciones(id: string, input: GrupoOpcionInput) {
  const grupo = await repo.actualizarGrupoOpciones(id, input.nombre, input.tipo, input.opciones);
  if (!grupo) throw Errors.notFound("Grupo no encontrado");
  return grupo;
}

export async function desactivarGrupoOpciones(id: string) {
  await repo.desactivarGrupoOpciones(id);
}

export async function obtenerGruposDeProducto(productoId: string) {
  return repo.listGruposDeProducto(productoId);
}

export async function guardarGruposDeProducto(productoId: string, input: AsignarGruposProductoInput) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await repo.reemplazarGruposDeProducto(client, productoId, input.grupoIds);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** A partir de los ids de opciones_grupo que mandó el mesero, calcula el
 *  recargo real sumando precio_extra VIGENTE en la base de datos (nunca un
 *  precio mandado por el cliente) y arma las filas listas para guardar en
 *  orden_item_opciones una vez exista el ítem. */
async function resolverOpcionesElegidas(opcionesIds: string[] | undefined, executor: Pool | PoolClient) {
  if (!opcionesIds || opcionesIds.length === 0) {
    return { recargo: 0, filas: [] as Parameters<typeof repo.insertarOpcionesDeItem>[2] };
  }
  const opciones = await repo.getOpcionesPorIds(opcionesIds, executor);
  const recargo = opciones.reduce((acc, o) => acc + Number(o.precio_extra), 0);
  const filas = opciones.map((o) => ({
    opcionId: o.id as string,
    grupoNombre: o.grupo_nombre as string,
    opcionNombre: o.opcion_nombre as string,
    tipo: o.tipo as string,
    precioExtra: Number(o.precio_extra),
  }));
  return { recargo, filas };
}

export async function actualizarImagenProducto(id: string, imagenUrl: string) {
  const producto = await repo.actualizarImagenProductoMigao(id, imagenUrl);
  if (!producto) throw Errors.notFound("Producto no encontrado");
  return producto;
}

/**
 * El mesero arma todo el pedido (mesa + productos) antes de que exista nada en
 * la base: la orden y todos sus ítems se crean juntos, en una sola transacción,
 * recién cuando confirma. La mesa se resuelve/crea por número.
 *
 * Si la mesa ya existe marcada `administrativa` (Editor de mesas), solo quien
 * tenga `migao.mesas.usar_administrativa` (Root/Super Root) puede abrir una
 * orden en ella — Mesero/Cajero no, aunque escriban su número a mano.
 */
export async function crearOrden(meseroId: string, rolIds: number[], input: CrearOrdenInput) {
  const mesa = await repo.getOrCreateMesaPorNumero(input.mesaNumero, input.piso);
  if (mesa.administrativa && !(await tienePermiso(rolIds, "migao.mesas.usar_administrativa"))) {
    throw Errors.forbidden("Esta mesa es exclusiva de Root/Super Root");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orden = await repo.crearOrden(meseroId, mesa.id, input.clienteId, input.numeroPersonas, client);

    for (const item of input.items) {
      const { recargo, filas } = await resolverOpcionesElegidas(item.opcionesIds, client);
      const nuevoItem = await repo.agregarItem(
        orden.id,
        item.productoId,
        item.cantidad,
        item.precioUnitario + recargo,
        item.observaciones,
        client,
      );
      if (filas.length > 0) await repo.insertarOpcionesDeItem(client, nuevoItem.id, filas);
      await repo.insertHistorial(client, {
        ordenId: orden.id,
        ordenItemId: nuevoItem.id,
        accion: "item_agregado",
        detalle: { cantidad: item.cantidad, precioUnitario: item.precioUnitario + recargo },
        usuarioId: meseroId,
      });
      // El consumo de inventario ya NO pasa acá: se descuenta recién cuando
      // Cocina marca el producto como "listo" (ver marcarOrdenLista) — ahí
      // es cuando de verdad se usó el ingrediente, no al solo pedirlo.
    }

    await client.query("COMMIT");
    // Aviso push a Cocina (aunque tenga la pestaña cerrada) — nunca debe
    // romper la creación de la orden si el push falla.
    notificacionesService
      .enviarATodosDeRol("Cocina", { titulo: "Pedido nuevo", cuerpo: `Mesa ${mesa.numero}`, url: "/cocina" })
      .catch(() => {});
    return { ...orden, alertasInventario: [] as string[] };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function agregarItem(
  ordenId: string,
  input: AgregarItemInput,
  usuarioId: string,
  notificarCocina = true,
  // Los productos "para llevar" (envases) nunca pasan por Cocina — se quedan
  // en 'pendiente' para siempre (ver el filtro es_para_llevar en
  // listItemsCocina), así que nunca llegarían a "listo" para descontar ahí.
  // Para esos, el consumo se aplica de una vez al agregarlos.
  consumirInmediato = false,
) {
  const orden = await repo.getOrdenById(ordenId);
  if (!orden) throw Errors.notFound("Orden no encontrada");
  await asegurarSinPendiente(ordenId, ["esperando", "registrando"]);
  if (orden.estado === "cerrada" || orden.estado === "cancelada") {
    throw Errors.conflict("No se pueden agregar productos a una orden cerrada o cancelada");
  }

  const client = await pool.connect();
  let item;
  let alertasInventario: string[] = [];
  try {
    await client.query("BEGIN");
    const { recargo, filas } = await resolverOpcionesElegidas(input.opcionesIds, client);
    const precioFinal = input.precioUnitario + recargo;
    item = await repo.agregarItem(ordenId, input.productoId, input.cantidad, precioFinal, input.observaciones, client);
    if (filas.length > 0) await repo.insertarOpcionesDeItem(client, item.id, filas);
    await repo.insertHistorial(client, {
      ordenId,
      ordenItemId: item.id,
      accion: "item_agregado",
      detalle: { cantidad: input.cantidad, precioUnitario: precioFinal },
      usuarioId,
    });
    if (consumirInmediato) {
      alertasInventario = await inventarioService.aplicarConsumoPorProducto(
        client,
        input.productoId,
        input.cantidad,
        usuarioId,
        item.id,
      );
    }
    // Si esta orden ya tiene un cobro en marcha (motor de partes), el total a
    // cobrar se ajusta en el momento — pedido explícito: poder seguir
    // agregando/quitando productos de la mesa con el cobro ya arrancado.
    await recalcularVentaDesdeOrden(ordenId, client);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  if (notificarCocina) {
    notificacionesService
      .enviarATodosDeRol("Cocina", { titulo: "Pedido nuevo", cuerpo: "Se agregó un producto a una orden", url: "/cocina" })
      .catch(() => {});
  }
  notificarAlertasInventario(alertasInventario);
  return { ...item, alertasInventario };
}

/**
 * Vía acotada para que el Cajero agregue un cargo de "para llevar" al cobrar,
 * sin darle el permiso general de agregar cualquier producto (eso sigue
 * siendo exclusivo del Mesero). Solo acepta productos marcados
 * `es_para_llevar`; para cualquier otro producto responde 400, sin importar
 * qué productoId le manden.
 */
export async function agregarCargoParaLlevar(ordenId: string, input: AgregarItemInput, usuarioId: string) {
  await asegurarSinPendiente(ordenId, ["esperando", "registrando"]);
  const producto = await repo.getProductoMigaoById(input.productoId);
  if (!producto || !producto.es_para_llevar) {
    throw Errors.badRequest('Este producto no está marcado como "para llevar"');
  }
  // No es comida: no debe avisarle a Cocina ni aparecer en su cola (ver el
  // filtro es_para_llevar en migao.repository.ts::listItemsCocina), así que
  // nunca pasará por marcarOrdenLista — el consumo se aplica de una vez.
  return agregarItem(ordenId, input, usuarioId, false, true);
}

/**
 * El mesero corrige un ítem (cantidad) o lo cancela. Cada cambio queda en
 * orden_historial, consultable desde el detalle de la orden. Cocina nunca lee
 * este historial: siempre consulta orden_items en vivo, así que ve la orden
 * ya corregida en su próximo refresco automático.
 */
export async function editarItem(itemId: string, input: EditarItemInput, usuarioId: string) {
  const item = await repo.getItemById(itemId);
  if (!item) throw Errors.notFound("Ítem de orden no encontrado");
  await asegurarSinPendiente(item.orden_id, ["esperando", "registrando"]);
  if (item.estado === "cancelado") throw Errors.conflict("Este ítem ya fue cancelado");
  if (item.estado === "servido") throw Errors.conflict("Este ítem ya fue servido, no se puede editar");

  const orden = await repo.getOrdenById(item.orden_id);
  if (orden && (orden.estado === "cerrada" || orden.estado === "cancelada")) {
    throw Errors.conflict("No se puede editar un ítem de una orden cerrada o cancelada");
  }

  // El consumo de inventario ya se aplicó si Cocina ya marcó este ítem como
  // "listo" (ver marcarOrdenLista), o si es un cargo "para llevar" (esos se
  // consumen de una vez al agregarlos, nunca pasan por Cocina). En cualquier
  // otro estado (pendiente/preparando) todavía no se tocó el inventario, así
  // que no hay nada que revertir aquí: updateItemCantidad deja el ítem en
  // 'pendiente' de nuevo y se consumirá, ya con la cantidad correcta, cuando
  // de verdad llegue a "listo".
  const producto = await repo.getProductoMigaoById(item.producto_id);
  const yaConsumido = item.estado === "listo" || Boolean(producto?.es_para_llevar);

  const client = await pool.connect();
  let actualizado;
  let alertasInventario: string[] = [];
  try {
    await client.query("BEGIN");

    if (input.cancelar) {
      actualizado = await repo.updateItemEstado(itemId, "cancelado", client);
      await repo.insertHistorial(client, {
        ordenId: item.orden_id,
        ordenItemId: Number(itemId),
        accion: "item_cancelado",
        detalle: { cantidadAnterior: item.cantidad },
        usuarioId,
      });
      if (yaConsumido) {
        // Se devuelve TODO lo que ese ítem había consumido (delta negativo =
        // el stock sube).
        alertasInventario = await inventarioService.aplicarConsumoPorProducto(
          client,
          item.producto_id,
          -Number(item.cantidad),
          usuarioId,
          Number(itemId),
        );
      }
    } else if (input.cantidad !== undefined) {
      // undefined (no una observación nueva): un ítem ya cargado no admite
      // tocarle la observación — COALESCE en updateItemCantidad deja la que
      // ya tenía (ver nota en editarItemSchema).
      actualizado = await repo.updateItemCantidad(itemId, input.cantidad, undefined, client);
      await repo.insertHistorial(client, {
        ordenId: item.orden_id,
        ordenItemId: Number(itemId),
        accion: "item_editado",
        detalle: { cantidadAnterior: item.cantidad, cantidadNueva: input.cantidad, estadoAnterior: item.estado },
        usuarioId,
      });
      if (producto?.es_para_llevar) {
        // Estos nunca vuelven a pasar por marcarOrdenLista, así que se ajusta
        // ahora mismo solo el DELTA entre la cantidad vieja y la nueva.
        alertasInventario = await inventarioService.aplicarConsumoPorProducto(
          client,
          item.producto_id,
          input.cantidad - Number(item.cantidad),
          usuarioId,
          Number(itemId),
        );
      } else if (item.estado === "listo") {
        // updateItemCantidad regresa el ítem a 'pendiente': se volverá a
        // preparar y a consumir COMPLETO (ya con la cantidad corregida) la
        // próxima vez que cocina lo marque listo — por eso acá se revierte
        // TODO lo que ya se había consumido, no solo el delta, para no
        // duplicar el descuento cuando eso vuelva a pasar.
        alertasInventario = await inventarioService.aplicarConsumoPorProducto(
          client,
          item.producto_id,
          -Number(item.cantidad),
          usuarioId,
          Number(itemId),
        );
      }
      // Si seguía pendiente/preparando, todavía no se había consumido nada:
      // se consumirá por primera vez, ya con la cantidad correcta, al llegar a "listo".
    } else {
      // Inalcanzable en los hechos: editarItemSchema exige cantidad o
      // cancelar, nunca ninguno de los dos.
      throw Errors.badRequest("Debes indicar una nueva cantidad o cancelar el ítem");
    }

    // Cancelar o cambiar la cantidad de un ítem cambia el total a cobrar —
    // si esta orden tiene un cobro en marcha, se ajusta ahí mismo (ver
    // agregarItem). Una edición que solo toca la observación no afecta
    // ningún monto, así que no hace falta recalcular nada.
    if (input.cancelar || input.cantidad !== undefined) {
      await recalcularVentaDesdeOrden(item.orden_id, client);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  notificarAlertasInventario(alertasInventario);
  return { ...actualizado, alertasInventario };
}

/** El mesero cambia la mesa de una orden ya abierta (ej. los comensales se
 *  cambiaron de mesa). Igual que al crear la orden, la mesa se resuelve/crea
 *  por número — no hace falta que ya exista. Misma restricción de mesa
 *  `administrativa` que `crearOrden` — ver ahí. */
export async function cambiarMesaOrden(ordenId: string, rolIds: number[], input: CambiarMesaInput) {
  const orden = await repo.getOrdenById(ordenId);
  if (!orden) throw Errors.notFound("Orden no encontrada");
  await asegurarSinPendiente(ordenId, ["esperando", "registrando"]);
  if (orden.estado === "cerrada" || orden.estado === "cancelada") {
    throw Errors.conflict("No se puede cambiar la mesa de una orden cerrada o cancelada");
  }
  // Guarda del lado del servidor (revisión final, Fix 2): la orden de un
  // taller nunca se mueve a una mesa normal (esa plata ya entró aparte por
  // Caja como anticipo/saldo — moverla doblaría el cobro), y ninguna orden
  // normal se mueve a la mesa dedicada de un taller (mezclaría su consumo
  // con el de otra cuenta que cerrarTaller no sabe repartir).
  if (orden.mesa_id !== null && (await repo.esMesaDeTaller(orden.mesa_id, pool))) {
    throw Errors.conflict("Esta orden está en la mesa de un taller — no se le puede cambiar la mesa desde aquí");
  }
  const mesa = await repo.getOrCreateMesaPorNumero(input.mesaNumero, input.piso);
  if (mesa.es_taller) {
    throw Errors.conflict("No se puede mover esta cuenta a la mesa de un taller");
  }
  if (mesa.administrativa && !(await tienePermiso(rolIds, "migao.mesas.usar_administrativa"))) {
    throw Errors.forbidden("Esta mesa es exclusiva de Root/Super Root");
  }
  return repo.actualizarMesaOrden(ordenId, mesa.id, input.nombre);
}

/** Caja Migao le pone/cambia/borra el nombre a una cuenta ya abierta (ej.
 *  "Cumpleaños de Juan"), sin necesitar el permiso de cambiar mesa. */
export async function editarNombreOrden(ordenId: string, input: EditarNombreOrdenInput) {
  const orden = await repo.getOrdenById(ordenId);
  if (!orden) throw Errors.notFound("Orden no encontrada");
  if (orden.estado === "cerrada" || orden.estado === "cancelada") {
    throw Errors.conflict("No se puede editar el nombre de una orden cerrada o cancelada");
  }
  return repo.actualizarNombreOrden(ordenId, input.nombre);
}

export async function listarItemsActivos() {
  return repo.listItemsActivos();
}

/** El mesero marca como entregado un ítem que cocina ya dejó "listo". */
export async function entregarItem(itemId: string, usuarioId: string) {
  const item = await repo.getItemById(itemId);
  if (!item) throw Errors.notFound("Ítem de orden no encontrado");
  if (item.estado !== "listo") {
    throw Errors.conflict("Solo se puede marcar como entregado un ítem que ya está listo");
  }
  const actualizado = await repo.updateItemEstado(itemId, "servido");
  await repo.insertHistorial(pool, {
    ordenId: item.orden_id,
    ordenItemId: Number(itemId),
    accion: "item_entregado",
    usuarioId,
  });
  return actualizado;
}

function calcularItemsConSubtotal<T extends { cantidad: string; precio_unitario: string }>(items: T[]) {
  return items.map((i) => ({ ...i, subtotal: Number(i.cantidad) * Number(i.precio_unitario) }));
}

/**
 * Si esta orden tiene un cobro en marcha (motor de partes), recalcula la
 * venta/partes a partir de los productos de mesa ACTUALES — se llama justo
 * después de agregar/editar/cancelar un ítem, en la misma transacción, para
 * que el total a cobrar quede siempre al día con lo que de verdad está en la
 * mesa (pedido explícito: poder seguir ajustando la mesa con el cobro ya
 * arrancado). Si no hay cobro en marcha, no hace nada.
 *
 * Nunca toca lo ya pagado (monto_pagado sale aparte, de la tabla `pagos`):
 * solo cambia monto_debido de cada parte. Si eso deja a una parte con menos
 * deuda que lo que ya pagó, su pendiente queda en $0 (Math.max(0, ...) en
 * getCuentaPorOrden) — no se intenta "devolver" plata ya cobrada.
 *
 * Partes modo 'producto' (ítems asignados a un comensal específico) no se
 * pueden redistribuir solas — un ítem nuevo no tiene dueño claro. Hoy es
 * inalcanzable desde la UI (el botón "Dividir cuenta" ya no existe, ver
 * iniciarCobro), así que esto es un bloqueo defensivo por si vuelve.
 */
async function recalcularVentaDesdeOrden(ordenId: string, client: PoolClient) {
  const venta = await repo.getVentaAbiertaPorOrden(ordenId, client);
  if (!venta) return;

  const partesResult = await client.query(
    `SELECT * FROM migao_cuenta_partes WHERE venta_id = $1 ORDER BY indice ASC FOR UPDATE`,
    [venta.id],
  );
  const partes = partesResult.rows;
  if (partes.some((p) => p.modo === "producto")) {
    throw Errors.conflict(
      "Esta cuenta está dividida por producto asignado a cada comensal — no se pueden editar los productos de la mesa así.",
    );
  }

  const itemsRaw = await repo.getItemsPorOrden(ordenId, client);
  const items = calcularItemsConSubtotal(itemsRaw).filter((i) => i.estado !== "cancelado" && !i.venta_id);
  if (items.length === 0) {
    throw Errors.conflict("No puedes quitar todos los productos de una cuenta con el cobro en marcha");
  }
  const totalBruto = items.reduce((acc, i) => acc + i.subtotal, 0);
  const descuentoPorcentaje = Number(venta.descuento_porcentaje);
  const total = totalBruto * (1 - descuentoPorcentaje / 100);
  const descuentoMonto = totalBruto - total;

  await repo.actualizarVenta(client, venta.id, { subtotal: totalBruto, descuento: descuentoMonto, total });
  await repo.reemplazarVentaItems(
    client,
    venta.id,
    items.map((i) => ({
      productoId: i.producto_id,
      cantidad: Number(i.cantidad),
      precioUnitario: Number(i.precio_unitario),
    })),
  );

  const montos = distribuirIgual(total, partes.length);
  for (const [idx, parte] of partes.entries()) {
    await repo.actualizarMontoDebidoParte(client, parte.id, montos[idx]);
  }
}

/** Suma cuánto vale, en total, lo que una parte se llevó — según las unidades
 *  (posiblemente fracciones de la cantidad de un mismo ítem) que le tocaron. */
function calcularMontoPorUnidades<T extends { id: unknown; precio_unitario: string }>(
  items: T[],
  unidades: { itemId: number; cantidad: number }[],
) {
  return unidades.reduce((acc, u) => {
    const item = items.find((i) => Number(i.id) === u.itemId)!;
    return acc + u.cantidad * Number(item.precio_unitario);
  }, 0);
}

/**
 * Cuánto de la CUENTA (sin la propina) entró de verdad en efectivo vs. en
 * banco — se usa tanto para registrar el ingreso real en Caja General como
 * para repartir la propina en esa misma proporción (ver cerrarOrden). Cubre
 * las 4 formas de pagar: simple puro, simple mixto, dividida (suma cada
 * parte, cada una puede ser pura o mixta) y administrativo (sin pago real, {0,0}).
 *
 * En el cobro simple mixto, lo que el cajero escribe en efectivo/banco es lo
 * que el cliente entregó de verdad — eso incluye la propina si hay (ver
 * migao.schema.ts::cerrarOrdenSchema, ahí se valida que la suma dé
 * total+propina). Por eso acá se reparte `total` proporcional a esos dos
 * montos, en vez de usarlos tal cual: si se usaran tal cual, la propina se
 * colaría como ingreso de Caja General.
 */
function calcularTotalesPorMetodo<T extends { id: unknown; precio_unitario: string }>(
  input: CerrarOrdenInput,
  items: T[],
  total: number,
): { efectivo: number; banco: number } {
  if (input.dividir) {
    let efectivo = 0;
    let banco = 0;
    for (const parte of input.partes) {
      if (parte.metodoPago === "mixto") {
        efectivo += parte.montoEfectivo;
        banco += parte.montoBanco;
      } else {
        const montoParte = calcularMontoPorUnidades(items, parte.unidades);
        if (parte.metodoPago === "efectivo") efectivo += montoParte;
        else banco += montoParte;
      }
    }
    return { efectivo, banco };
  }
  if (input.metodoPago === "mixto") {
    const entregado = input.montoEfectivo + input.montoBanco;
    if (entregado <= 0) return { efectivo: 0, banco: 0 };
    const efectivo = Math.round(total * (input.montoEfectivo / entregado));
    return { efectivo, banco: total - efectivo };
  }
  if (input.metodoPago === "efectivo") return { efectivo: total, banco: 0 };
  if (input.metodoPago === "banco") return { efectivo: 0, banco: total };
  return { efectivo: 0, banco: 0 }; // administrativo: no hay pago real, se maneja aparte
}

export async function listarColaDeCocina() {
  return repo.listItemsCocina();
}

export async function listarHistorialDespachados() {
  return repo.listItemsDespachados();
}

/**
 * Cocina empieza a preparar TODA la orden de una vez (no producto por producto):
 * todo lo que esté "pendiente" en esa orden pasa a "preparando" en un solo paso.
 * Si el mesero agrega un producto nuevo después, vuelve a quedar "pendiente" y
 * este mismo botón lo suma al lote sin afectar lo que ya se estaba preparando.
 */
export async function empezarPreparar(ordenId: string, usuarioId: string) {
  const orden = await repo.getOrdenById(ordenId);
  if (!orden) throw Errors.notFound("Orden no encontrada");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const actualizados = await repo.empezarPreparar(ordenId, client);
    if (actualizados.length === 0) {
      throw Errors.conflict("No hay productos pendientes por empezar a preparar en esta orden");
    }
    // Marca de tiempo para poder calcular después cuánto tarda Cocina en
    // preparar cada producto (ver analytics del Dashboard).
    for (const item of actualizados) {
      await repo.insertHistorial(client, { ordenId, ordenItemId: item.id, accion: "item_preparando", usuarioId });
    }
    await client.query("COMMIT");
    return actualizados;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Cocina marca/desmarca el check de un producto individual mientras se prepara la orden. */
export async function marcarCheckItem(itemId: string, input: CheckItemInput) {
  const item = await repo.getItemById(itemId);
  if (!item) throw Errors.notFound("Ítem de orden no encontrado");
  if (item.estado !== "preparando") {
    throw Errors.conflict("Solo se puede marcar el check de un producto que está en preparación");
  }
  return repo.setCheckItem(itemId, input.listoCocina);
}

/**
 * Marca TODA la orden como lista. Bloqueado hasta que no queden productos
 * pendientes por empezar ni productos en preparación sin su check marcado.
 */
export async function marcarOrdenLista(ordenId: string, usuarioId: string) {
  const orden = await repo.getOrdenById(ordenId);
  if (!orden) throw Errors.notFound("Orden no encontrada");

  const items = await repo.getItemsPorOrden(ordenId);
  // Los cargos "para llevar" (envases) nunca pasan por Cocina — ni aparecen en
  // su cola ni llegan a "preparando" (ver el filtro en empezarPreparar), así
  // que tampoco deben contar acá: de lo contrario esta orden quedaría
  // bloqueada para siempre esperando un check que Cocina jamás puede poner.
  const activos = items.filter(
    (i) => !i.es_para_llevar && i.estado !== "cancelado" && i.estado !== "servido" && i.estado !== "listo",
  );

  if (activos.length === 0) {
    throw Errors.conflict("Esta orden no tiene productos en preparación");
  }
  if (activos.some((i) => i.estado === "pendiente")) {
    throw Errors.conflict("Aún hay productos sin empezar a preparar");
  }
  const sinCheck = activos.filter((i) => !i.listo_cocina);
  if (sinCheck.length > 0) {
    throw Errors.conflict(
      `Faltan ${sinCheck.length} producto(s) por marcar con el check antes de poner la orden en listo`,
    );
  }

  const client = await pool.connect();
  const alertasInventario: string[] = [];
  try {
    await client.query("BEGIN");
    const actualizados = await repo.marcarItemsListos(ordenId, client);
    // Marca de tiempo de cierre para el tiempo de preparación (ver item_preparando arriba).
    for (const item of actualizados) {
      await repo.insertHistorial(client, { ordenId, ordenItemId: item.id, accion: "item_listo", usuarioId });
      // Recién ahora el producto de verdad "salió de cocina": se descuentan
      // sus ingredientes de inventario (si no tiene receta, no hace nada) —
      // nunca bloquea, solo devuelve un aviso si el stock queda en negativo.
      alertasInventario.push(
        ...(await inventarioService.aplicarConsumoPorProducto(
          client,
          item.producto_id,
          Number(item.cantidad),
          usuarioId,
          item.id,
        )),
      );
    }
    await client.query("COMMIT");
    if (orden.mesero_id) {
      notificacionesService
        .enviarAUsuario(orden.mesero_id, { titulo: "Orden lista", cuerpo: "Una orden tuya ya está lista", url: "/mesero" })
        .catch(() => {});
    }
    notificarAlertasInventario(alertasInventario);
    return { items: actualizados, alertasInventario };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Detalle para cobro y para edición del mesero: cada línea con su valor
 * independiente, el total, y el historial de altas/ediciones/cancelaciones
 * registrado para esta orden.
 */
export async function obtenerDetalleOrden(ordenId: string) {
  const orden = await repo.getOrdenById(ordenId);
  if (!orden) throw Errors.notFound("Orden no encontrada");

  const items = await repo.getItemsPorOrden(ordenId);
  const itemsConSubtotal = calcularItemsConSubtotal(items);
  // Los ítems cancelados o ya pagados sueltos (ver pagarItems) se siguen
  // mostrando (para que quede el registro de qué había), pero no deben
  // sumar al total todavía por cobrar.
  const total = itemsConSubtotal
    .filter((i) => i.estado !== "cancelado" && !i.venta_id)
    .reduce((acc, i) => acc + i.subtotal, 0);
  const historial = await repo.getHistorialPorOrden(ordenId);

  return { orden, items: itemsConSubtotal, total, historial };
}

/**
 * Guarda del lado del SERVIDOR (no solo visual) contra cobrar la mesa de un
 * taller por cualquiera de los caminos normales de cobro de Migao
 * (cerrarOrden, pagarItems, cerrarCobroAdministrativo, iniciarCobro,
 * registrarAbono) — esa plata ya entró aparte por Caja (anticipo + saldo) y
 * esa orden se cierra con cerrarOrdenSinCobro desde el módulo `talleres`.
 * Cierra el hueco sin importar qué camino de la UI llegue hasta acá (hoy
 * MigaoPage vía ?orden=<id> desde el aviso de turno; cualquier otro mañana):
 * el filtro de es_taller en MeseroPage/EditorMesasPage/MigaoPage es solo una
 * red de seguridad visual, esta es la que de verdad importa. */
async function rechazarSiMesaDeTaller(mesaId: number | null, executor: Pool | PoolClient) {
  if (mesaId === null) return;
  if (await repo.esMesaDeTaller(mesaId, executor)) {
    throw Errors.conflict(
      "Esta es la mesa de un taller — no se cobra desde aquí. Se cierra desde el módulo de Talleres.",
    );
  }
}

/**
 * Cierra la mesa/orden y cobra. La ruta concede el permiso 'migao.ordenes.cerrar'
 * a Cajero/Root/Super Root (ver rbac.middleware) — el método "administrativo"
 * dentro de este mismo flujo se restringe aparte, solo a Root/Super Root.
 * Venta, pago, ingreso en Caja General y cierre de la orden ocurren en una sola
 * transacción: si algo falla (ej. no hay turno de caja abierto), todo se revierte.
 */
export async function cerrarOrden(ordenId: string, input: CerrarOrdenInput, usuarioId: string, rolIds: number[]) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orden = await repo.getOrdenById(ordenId, client, true);
    if (!orden) throw Errors.notFound("Orden no encontrada");
    await asegurarSinPendiente(ordenId, ["esperando"], client);
    if (orden.estado === "cerrada") throw Errors.conflict("Esta orden ya está cerrada");
    if (orden.estado === "cancelada") throw Errors.conflict("Esta orden fue cancelada");
    await rechazarSiMesaDeTaller(orden.mesa_id, client);
    // Mismo criterio que pagarItems: si ya hay un cobro con partes en marcha
    // (motor de iniciarCobro/registrarAbono — posiblemente con un carrito de
    // tienda vinculado, ver hallazgo C1 de la revisión final), el cobro
    // simple no puede pisarlo.
    if (await repo.existeCobroDivididoAbierto(ordenId)) {
      throw Errors.conflict(
        "Esta cuenta ya se está cobrando con cuenta dividida/pago parcial — termina de cobrarla desde ahí",
      );
    }

    const itemsRaw = await repo.getItemsPorOrden(ordenId, client);
    if (itemsRaw.length === 0) throw Errors.conflict("La orden no tiene productos que cobrar");

    // Los ítems cancelados no se cobran; los ya pagados sueltos (ver
    // pagarItems) tampoco — esta cuenta cobra lo que quede pendiente, sea
    // todo o solo el resto de lo que ya se fue pagando de a poco.
    const items = calcularItemsConSubtotal(itemsRaw).filter((i) => i.estado !== "cancelado" && !i.venta_id);
    if (items.length === 0) throw Errors.conflict("La orden no tiene productos que cobrar");
    const totalBruto = items.reduce((acc, i) => acc + i.subtotal, 0);

    // Rescate de consumo: todo lo que se está cobrando acá queda 'cerrada'
    // al final de esta función — ver aplicarConsumoFaltanteAlCerrar.
    const alertasInventario = await aplicarConsumoFaltanteAlCerrar(client, items, usuarioId);

    // Descuento y "administrativo" solo existen en el cobro SIMPLE (no
    // dividido) — ver comentario en migao.schema.ts::cerrarOrdenSchema.
    const descuentoPorcentaje = !input.dividir ? (input.descuentoPorcentaje ?? 0) : 0;
    const total = totalBruto * (1 - descuentoPorcentaje / 100);
    const descuentoMonto = totalBruto - total;

    if (!input.dividir && input.metodoPago === "administrativo") {
      if (!(await tienePermiso(rolIds, "migao.ordenes.pago_administrativo"))) {
        throw Errors.forbidden("No tiene permiso para cerrar una cuenta como pago administrativo");
      }
    }

    if (input.dividir) {
      // Cada producto se reparte por UNIDADES, no por ítem completo: "2x
      // Americano" puede repartirse 1 unidad a cada persona. La suma de
      // cantidades asignadas a un mismo itemId, entre todas las partes, debe
      // ser EXACTAMENTE su cantidad real — ni de más ni de menos. Se valida
      // ANTES de escribir nada, para no crear una venta a medias.
      const cantidadPorItem = new Map(items.map((i) => [Number(i.id), Number(i.cantidad)]));
      const asignadoPorItem = new Map<number, number>();
      for (const parte of input.partes) {
        for (const u of parte.unidades) {
          if (!cantidadPorItem.has(u.itemId)) {
            throw Errors.badRequest(`El producto ${u.itemId} no pertenece a esta orden o está cancelado`);
          }
          asignadoPorItem.set(u.itemId, (asignadoPorItem.get(u.itemId) ?? 0) + u.cantidad);
        }
      }
      for (const [itemId, cantidadReal] of cantidadPorItem) {
        const asignado = asignadoPorItem.get(itemId) ?? 0;
        if (Math.abs(asignado - cantidadReal) > 0.001) {
          throw Errors.badRequest(
            `El producto ${itemId} debe quedar completamente asignado (cantidad ${cantidadReal}, se asignó ${asignado})`,
          );
        }
      }
      // Si una parte es mixta, sus dos montos deben sumar justo el subtotal de
      // SUS unidades (calculado del lado del servidor, no lo que mande el cliente).
      for (const [idx, parte] of input.partes.entries()) {
        if (parte.metodoPago !== "mixto") continue;
        const montoParte = calcularMontoPorUnidades(items, parte.unidades);
        if (Math.abs(parte.montoEfectivo + parte.montoBanco - montoParte) > 0.01) {
          throw Errors.badRequest(
            `La parte ${idx + 1}: efectivo + banco debe sumar el subtotal de sus productos (${montoParte})`,
          );
        }
      }
    } else if (input.metodoPago === "mixto") {
      // Lo que el cajero escribe acá es lo que el cliente entregó de verdad
      // (efectivo + tarjeta/transferencia) — si hay propina, esa plata
      // también viene incluida en esos dos montos, no solo la cuenta.
      const totalConPropina = total + (input.propina && input.propina > 0 ? input.propina : 0);
      if (Math.abs(input.montoEfectivo + input.montoBanco - totalConPropina) > 0.01) {
        throw Errors.badRequest(
          `La suma de efectivo + banco debe ser igual al total${input.propina ? " con propina incluida" : ""} (${totalConPropina})`,
        );
      }
    }

    const venta = await repo.crearVenta(client, {
      clienteId: orden.cliente_id,
      usuarioId,
      ordenId,
      subtotal: totalBruto,
      descuento: descuentoMonto,
      descuentoPorcentaje,
      total,
    });

    await repo.crearVentaItems(
      client,
      venta.id,
      items.map((i) => ({
        productoId: i.producto_id,
        cantidad: Number(i.cantidad),
        precioUnitario: Number(i.precio_unitario),
      })),
    );

    // Factura: se genera acá mismo, al cerrar, no cuando alguien la pide para
    // imprimir — así CUALQUIER venta ya tiene su número (F-000123) desde el
    // momento en que se cobra, y ese número puede mostrarse de una en el
    // historial sin depender de que alguien haya apretado "Factura" antes
    // (útil para ubicar una venta rápido si llega un reclamo).
    await repo.getOrCrearFactura({ ventaId: venta.id, ordenId, subtotal: totalBruto, total }, client);

    // Propina: se reparte SIEMPRE en la misma proporción efectivo/banco en la
    // que de verdad entró el pago de la cuenta (una cuenta mixta 60%
    // efectivo/40% banco reparte la propina 60/40 también) — nunca hay que
    // preguntarle al cajero, el backend lo calcula solo a partir de cómo se
    // pagó. Puede terminar en 1 o 2 registros (uno por método), sin importar
    // si la cuenta se dividió o no — dinero del mesero, nunca entra a
    // cajaService.registrarIngreso ni a la validación de mixto de arriba.
    // Única excepción: pago "administrativo" no tiene un pago real detrás,
    // ahí sigue siendo el cajero quien elige el método a mano.
    if (input.propina && input.propina > 0) {
      const esAdministrativo = !input.dividir && input.metodoPago === "administrativo";
      if (esAdministrativo) {
        await repo.crearPropina(client, {
          ordenId,
          ventaId: venta.id,
          meseroId: orden.mesero_id,
          usuarioId,
          monto: input.propina,
          porcentaje: input.propinaPorcentaje ?? null,
          metodoPago: input.propinaMetodoPago ?? "efectivo",
        });
      } else {
        const { efectivo: efectivoRecibido, banco: bancoRecibido } = calcularTotalesPorMetodo(input, items, total);
        const totalRecibido = efectivoRecibido + bancoRecibido;
        const propinaEfectivo =
          totalRecibido > 0 ? Math.round((input.propina * efectivoRecibido) / totalRecibido) : input.propina;
        const propinaBanco = input.propina - propinaEfectivo;

        if (propinaEfectivo > 0) {
          await repo.crearPropina(client, {
            ordenId,
            ventaId: venta.id,
            meseroId: orden.mesero_id,
            usuarioId,
            monto: propinaEfectivo,
            porcentaje: input.propinaPorcentaje ?? null,
            metodoPago: "efectivo",
          });
        }
        if (propinaBanco > 0) {
          await repo.crearPropina(client, {
            ordenId,
            ventaId: venta.id,
            meseroId: orden.mesero_id,
            usuarioId,
            monto: propinaBanco,
            porcentaje: input.propinaPorcentaje ?? null,
            metodoPago: "banco",
          });
        }
      }
    }

    if (input.dividir) {
      for (const [idx, parte] of input.partes.entries()) {
        const montoParte = calcularMontoPorUnidades(items, parte.unidades);
        const lineas =
          parte.metodoPago === "mixto"
            ? descomponerPago({ metodoPago: "mixto", montoEfectivo: parte.montoEfectivo, montoBanco: parte.montoBanco })
            : descomponerPago({ metodoPago: parte.metodoPago, monto: montoParte });

        for (const linea of lineas) {
          await repo.crearPago(client, {
            ordenId,
            ventaId: venta.id,
            metodoPago: linea.metodoPago,
            monto: linea.monto,
            referencia: `Cuenta dividida ${idx + 1}/${input.partes.length}`,
            usuarioId,
          });
          await cajaService.registrarIngreso(
            {
              moduloOrigenSlug: "migao",
              monto: linea.monto,
              metodoPago: linea.metodoPago,
              referenciaEntidad: "ventas",
              referenciaId: venta.id,
              esPagoMixto: lineas.length > 1,
              referenciaBanco: parte.referenciaBanco,
            },
            usuarioId,
            client,
          );
        }
      }
    } else if (input.metodoPago === "administrativo") {
      // Sin cajaService.registrarIngreso: esta cuenta NO genera ingreso real en
      // Caja General — queda solo en el historial administrativo (ver
      // listOrdenesHistorialAdministrativo).
      await repo.crearPago(client, {
        ordenId,
        ventaId: venta.id,
        metodoPago: "administrativo",
        monto: total,
        referencia: input.referencia,
        usuarioId,
      });
    } else {
      // Ojo: en mixto, input.montoEfectivo/montoBanco es lo que el cliente
      // entregó de verdad (puede incluir propina) — para Caja General se usa
      // SOLO la porción de la cuenta (calcularTotalesPorMetodo ya la separa),
      // nunca los montos crudos, o la propina se colaría como ingreso.
      const lineas =
        input.metodoPago === "mixto"
          ? (() => {
              const { efectivo, banco } = calcularTotalesPorMetodo(input, items, total);
              return descomponerPago({ metodoPago: "mixto", montoEfectivo: efectivo, montoBanco: banco });
            })()
          : descomponerPago({ metodoPago: input.metodoPago, monto: total });

      // Obligatorio si hay efectivo de por medio — ver exigirMontoRecibidoEfectivo.
      const montoRecibidoEfectivo = exigirMontoRecibidoEfectivo(
        lineas.find((l) => l.metodoPago === "efectivo")?.monto ?? 0,
        input.montoRecibidoEfectivo,
      );

      for (const linea of lineas) {
        await repo.crearPago(client, {
          ordenId,
          ventaId: venta.id,
          metodoPago: linea.metodoPago,
          monto: linea.monto,
          referencia: input.referencia,
          usuarioId,
          montoRecibidoEfectivo: linea.metodoPago === "efectivo" ? montoRecibidoEfectivo : undefined,
        });

        // El % de descuento se pasa tal cual: registrarIngreso ya calcula el
        // "monto sin descuento" proporcional a cada línea (efectivo/banco).
        await cajaService.registrarIngreso(
          {
            moduloOrigenSlug: "migao",
            monto: linea.monto,
            metodoPago: linea.metodoPago,
            referenciaEntidad: "ventas",
            referenciaId: venta.id,
            descuentoPorcentaje: descuentoPorcentaje > 0 ? descuentoPorcentaje : undefined,
            esPagoMixto: lineas.length > 1,
            referenciaBanco: input.referenciaBanco,
          },
          usuarioId,
          client,
        );
      }
    }

    const estadoFinal = await repo.cerrarOrdenEstado(client, ordenId);

    await client.query("COMMIT");
    notificarAlertasInventario(alertasInventario);
    return { orden: { ...orden, estado: estadoFinal }, venta, total, alertasInventario };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Cierra de verdad un pedido de domicilio que ya quedó pagado ('pendiente_entrega')
 * — ver cerrarOrdenEstado en el repositorio, que es donde una mesa `es_domicilio`
 * entra a ese estado en vez de 'cerrada' directo. Mismo permiso que cerrar
 * cualquier cuenta ('migao.ordenes.cerrar'): es la misma persona de Caja quien
 * ya cobró y ahora confirma que el pedido salió/llegó.
 */
export async function confirmarEntregaDomicilio(ordenId: string) {
  const ok = await repo.confirmarEntregaDomicilio(ordenId);
  if (!ok) throw Errors.conflict("Esta orden no está pendiente de confirmación de entrega");
  return { ordenId, estado: "cerrada" as const };
}

/**
 * Cobra solo ALGUNOS productos de una cuenta que sigue abierta — genera su
 * propia venta + factura independiente de esos productos (con su propio
 * número de factura), los marca pagados (orden_items.venta_id) y la mesa
 * sigue aceptando productos nuevos mientras queden ítems sin cobrar. Si con
 * este pago ya no queda nada pendiente, la orden se cierra sola — mismo
 * criterio que el motor de partes, pero item por item en vez de partes
 * fijadas de antemano.
 *
 * No se puede combinar con "dividir cuenta"/"pago parcial" (motor de
 * partes) para la misma orden — ver agregarItem, que sí bloquea ese otro
 * motor si ya se usó, y viceversa esta función revisa lo mismo.
 */
export async function pagarItems(ordenId: string, input: PagarItemsInput, usuarioId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orden = await repo.getOrdenById(ordenId, client, true);
    if (!orden) throw Errors.notFound("Orden no encontrada");
    await asegurarSinPendiente(ordenId, ["esperando"], client);
    if (orden.estado === "cerrada") throw Errors.conflict("Esta orden ya está cerrada");
    if (orden.estado === "cancelada") throw Errors.conflict("Esta orden fue cancelada");
    await rechazarSiMesaDeTaller(orden.mesa_id, client);
    if (await repo.existeCobroDivididoAbierto(ordenId)) {
      throw Errors.conflict("Esta cuenta ya se está cobrando con cuenta dividida/pago parcial — no se puede combinar");
    }

    const itemsRaw = await repo.getItemsPorOrden(ordenId, client);
    const porId = new Map(itemsRaw.map((i) => [Number(i.id), i]));

    // Resuelve cada unidad pedida a la fila que de verdad se va a cobrar: la
    // misma fila si se pide toda su cantidad, o una fila NUEVA (con el resto
    // reducido en el original) si se pide solo una parte — ver
    // repo.duplicarItemParaPago. Así "3x Limonada" puede cobrarse de a 1.
    const idsYaResueltos = new Set<number>();
    const itemsAPagar: (typeof itemsRaw)[number][] = [];
    for (const u of input.unidades) {
      if (idsYaResueltos.has(u.itemId)) {
        throw Errors.badRequest(`El producto ${u.itemId} aparece más de una vez en la selección`);
      }
      idsYaResueltos.add(u.itemId);

      const original = porId.get(u.itemId);
      if (!original) throw Errors.badRequest(`El producto ${u.itemId} no pertenece a esta orden`);
      if (original.estado === "cancelado") throw Errors.badRequest("No se puede cobrar un producto cancelado");
      if (original.venta_id) throw Errors.conflict("Alguno de estos productos ya fue pagado");

      const cantidadDisponible = Number(original.cantidad);
      if (u.cantidad <= 0 || u.cantidad - cantidadDisponible > 0.001) {
        throw Errors.badRequest(
          `Cantidad inválida para "${original.producto_nombre}" (pediste ${u.cantidad}, hay ${cantidadDisponible})`,
        );
      }

      if (Math.abs(u.cantidad - cantidadDisponible) <= 0.001) {
        itemsAPagar.push(original);
      } else {
        const restante = cantidadDisponible - u.cantidad;
        await repo.reducirCantidadItem(original.id, restante, client);
        itemsAPagar.push(await repo.duplicarItemParaPago(original, u.cantidad, client));
      }
    }

    const items = calcularItemsConSubtotal(itemsAPagar);
    const total = items.reduce((acc, i) => acc + i.subtotal, 0);

    if (input.metodoPago === "mixto") {
      const totalConPropina = total + (input.propina && input.propina > 0 ? input.propina : 0);
      if (Math.abs(input.montoEfectivo + input.montoBanco - totalConPropina) > 0.01) {
        throw Errors.badRequest(
          `La suma de efectivo + banco debe ser igual al total${input.propina ? " con propina incluida" : ""} (${totalConPropina})`,
        );
      }
    }

    const venta = await repo.crearVenta(client, {
      clienteId: orden.cliente_id,
      usuarioId,
      ordenId,
      subtotal: total,
      descuento: 0,
      descuentoPorcentaje: 0,
      total,
    });
    await repo.crearVentaItems(
      client,
      venta.id,
      items.map((i) => ({
        productoId: i.producto_id,
        cantidad: Number(i.cantidad),
        precioUnitario: Number(i.precio_unitario),
      })),
    );
    await repo.getOrCrearFactura({ ventaId: venta.id, ordenId, subtotal: total, total }, client);
    await repo.marcarItemsPagados(
      client,
      items.map((i) => Number(i.id)),
      venta.id,
    );

    // Cuánto de LA CUENTA (sin la propina) entró de verdad en efectivo vs.
    // banco — mismo criterio que calcularTotalesPorMetodo en cerrarOrden: en
    // mixto, lo que el cajero escribe es lo que el cliente entregó de
    // verdad (incluye la propina si hay), por eso se reparte `total`
    // proporcional a esos dos montos en vez de usarlos tal cual.
    const { efectivo: efectivoRecibido, banco: bancoRecibido } =
      input.metodoPago === "mixto"
        ? (() => {
            const entregado = input.montoEfectivo + input.montoBanco;
            if (entregado <= 0) return { efectivo: 0, banco: 0 };
            const efectivo = Math.round(total * (input.montoEfectivo / entregado));
            return { efectivo, banco: total - efectivo };
          })()
        : input.metodoPago === "efectivo"
          ? { efectivo: total, banco: 0 }
          : { efectivo: 0, banco: total };

    // Propina: se reparte en esa misma proporción efectivo/banco.
    if (input.propina && input.propina > 0) {
      const totalRecibido = efectivoRecibido + bancoRecibido;
      const propinaEfectivo =
        totalRecibido > 0 ? Math.round((input.propina * efectivoRecibido) / totalRecibido) : input.propina;
      const propinaBanco = input.propina - propinaEfectivo;

      if (propinaEfectivo > 0) {
        await repo.crearPropina(client, {
          ordenId,
          ventaId: venta.id,
          meseroId: orden.mesero_id,
          usuarioId,
          monto: propinaEfectivo,
          porcentaje: input.propinaPorcentaje ?? null,
          metodoPago: "efectivo",
        });
      }
      if (propinaBanco > 0) {
        await repo.crearPropina(client, {
          ordenId,
          ventaId: venta.id,
          meseroId: orden.mesero_id,
          usuarioId,
          monto: propinaBanco,
          porcentaje: input.propinaPorcentaje ?? null,
          metodoPago: "banco",
        });
      }
    }

    const lineas =
      input.metodoPago === "mixto"
        ? descomponerPago({ metodoPago: "mixto", montoEfectivo: efectivoRecibido, montoBanco: bancoRecibido })
        : descomponerPago({ metodoPago: input.metodoPago, monto: total });

    // Obligatorio si hay efectivo de por medio — ver exigirMontoRecibidoEfectivo.
    const montoRecibidoEfectivo = exigirMontoRecibidoEfectivo(
      lineas.find((l) => l.metodoPago === "efectivo")?.monto ?? 0,
      input.montoRecibidoEfectivo,
    );

    for (const linea of lineas) {
      await repo.crearPago(client, {
        ordenId,
        ventaId: venta.id,
        metodoPago: linea.metodoPago,
        monto: linea.monto,
        usuarioId,
        montoRecibidoEfectivo: linea.metodoPago === "efectivo" ? montoRecibidoEfectivo : undefined,
      });
      await cajaService.registrarIngreso(
        {
          moduloOrigenSlug: "migao",
          monto: linea.monto,
          metodoPago: linea.metodoPago,
          referenciaEntidad: "ventas",
          referenciaId: venta.id,
          esPagoMixto: lineas.length > 1,
          referenciaBanco: input.referenciaBanco,
        },
        usuarioId,
        client,
      );
    }

    // Si ya no queda nada pendiente por cobrar (todo lo no cancelado ya
    // tiene venta_id), la orden se cierra sola; si no, sigue abierta para
    // que se le puedan seguir agregando productos (o pasa a 'pagando' si
    // venía 'abierta', mismo badge que el motor de partes).
    const todosLosItems = await repo.getItemsPorOrden(ordenId, client);
    const quedaPendiente = todosLosItems.some((i) => i.estado !== "cancelado" && !i.venta_id);
    let alertasInventario: string[] = [];
    let estadoFinal: "cerrada" | "pendiente_entrega" | null = null;
    if (!quedaPendiente) {
      // Rescate de consumo: acá también puede haber ítems de un pago suelto
      // anterior que se quedaron sin llegar a "listo" — ver
      // aplicarConsumoFaltanteAlCerrar. Se revisan TODOS los no cancelados
      // de la orden, no solo los de este pago, porque la orden se cierra
      // completa.
      alertasInventario = await aplicarConsumoFaltanteAlCerrar(
        client,
        todosLosItems.filter((i) => i.estado !== "cancelado"),
        usuarioId,
      );
      estadoFinal = await repo.cerrarOrdenEstado(client, ordenId);
    } else if (orden.estado === "abierta") {
      await client.query(`UPDATE ordenes SET estado = 'pagando' WHERE id = $1`, [ordenId]);
    }

    await client.query("COMMIT");
    notificarAlertasInventario(alertasInventario);
    return {
      venta,
      total,
      ordenCerrada: estadoFinal === "cerrada",
      pendienteEntrega: estadoFinal === "pendiente_entrega",
      alertasInventario,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Reparte `total` en las partes que pide `division`, validando y calculando
 * cada `montoDebido` del lado del servidor (nunca se confía en lo que mande
 * el cliente). Usada solo por iniciarCobro — una cuenta sin dividir es, acá,
 * una división de 1 sola parte (modo 'igual', numPartes 1).
 */
function calcularPartes<T extends { id: unknown; cantidad: string; precio_unitario: string }>(
  division: IniciarCobroInput["division"],
  items: (T & { subtotal: number })[],
  total: number,
  totalBruto: number,
): { modo: "producto" | "igual"; montoDebido: number; unidades?: { itemId: number; cantidad: number }[] }[] {
  if (division.modo === "igual") {
    return distribuirIgual(total, division.numPartes).map((montoDebido) => ({ modo: "igual" as const, montoDebido }));
  }

  // modo 'producto': misma validación de cerrarOrden dividido — la suma de
  // cantidades asignadas a un mismo itemId, entre todas las partes, debe ser
  // EXACTAMENTE su cantidad real (ni de más ni de menos).
  const cantidadPorItem = new Map(items.map((i) => [Number(i.id), Number(i.cantidad)]));
  const asignadoPorItem = new Map<number, number>();
  for (const parte of division.partes) {
    for (const u of parte.unidades) {
      if (!cantidadPorItem.has(u.itemId)) {
        throw Errors.badRequest(`El producto ${u.itemId} no pertenece a esta orden o está cancelado`);
      }
      asignadoPorItem.set(u.itemId, (asignadoPorItem.get(u.itemId) ?? 0) + u.cantidad);
    }
  }
  for (const [itemId, cantidadReal] of cantidadPorItem) {
    const asignado = asignadoPorItem.get(itemId) ?? 0;
    if (Math.abs(asignado - cantidadReal) > 0.001) {
      throw Errors.badRequest(
        `El producto ${itemId} debe quedar completamente asignado (cantidad ${cantidadReal}, se asignó ${asignado})`,
      );
    }
  }
  // Si hay descuento (solo posible cuando queda 1 sola parte, ver
  // iniciarCobro), se reparte proporcional — montoDebido nunca se calcula
  // directo del precio de lista cuando el total ya viene descontado.
  const escala = totalBruto > 0 ? total / totalBruto : 1;
  return division.partes.map((parte) => ({
    modo: "producto" as const,
    montoDebido: Math.round(calcularMontoPorUnidades(items, parte.unidades) * escala * 100) / 100,
    unidades: parte.unidades,
  }));
}

/**
 * Arranca el cobro de una orden con el motor nuevo de pagos parciales/cuenta
 * dividida por igual — a diferencia de cerrarOrden, esto NO cobra nada
 * todavía: solo fija cómo queda partida la cuenta y crea la venta+factura
 * (mismo criterio de cerrarOrden: la factura ya tiene número desde el primer
 * momento). Idempotente: si la orden ya tiene una venta iniciada, la
 * devuelve tal cual e ignora `input` — la división ya quedó fija la primera
 * vez, así reabrir una orden en 'pagando' nunca la reparte de nuevo.
 */
export async function iniciarCobro(ordenId: string, input: IniciarCobroInput, usuarioId: string) {
  await asegurarSinPendiente(ordenId, ["esperando", "registrando"]);
  const yaExiste = await repo.getVentaAbiertaPorOrden(ordenId);
  if (yaExiste) return repo.getCuentaPorOrden(ordenId);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orden = await repo.getOrdenById(ordenId, client, true);
    if (!orden) throw Errors.notFound("Orden no encontrada");
    if (orden.estado === "cerrada") throw Errors.conflict("Esta orden ya está cerrada");
    if (orden.estado === "cancelada") throw Errors.conflict("Esta orden fue cancelada");
    await rechazarSiMesaDeTaller(orden.mesa_id, client);

    // Alguien pudo haber iniciado el cobro justo antes, entre el check de
    // arriba (sin lock) y este punto (con lock de la orden) — se reconfirma
    // para no crear una venta duplicada por una carrera de doble clic.
    const carrera = await repo.getVentaAbiertaPorOrden(ordenId, client);
    if (carrera) {
      await client.query("COMMIT");
      return repo.getCuentaPorOrden(ordenId);
    }

    const itemsRaw = await repo.getItemsPorOrden(ordenId, client);
    if (itemsRaw.length === 0) throw Errors.conflict("La orden no tiene productos que cobrar");
    // Los ya pagados sueltos (ver pagarItems) no vuelven a entrar acá.
    const items = calcularItemsConSubtotal(itemsRaw).filter((i) => i.estado !== "cancelado" && !i.venta_id);
    if (items.length === 0) throw Errors.conflict("La orden no tiene productos que cobrar");
    const totalBruto = items.reduce((acc, i) => acc + i.subtotal, 0);

    // Igual que cerrarOrden: el descuento solo existe cuando la cuenta queda
    // en 1 sola parte (no tendría sentido descontar una parte de terceros).
    const partesCount = input.division.modo === "igual" ? input.division.numPartes : input.division.partes.length;
    const descuentoPorcentaje = partesCount === 1 ? (input.descuentoPorcentaje ?? 0) : 0;
    const total = totalBruto * (1 - descuentoPorcentaje / 100);
    const descuentoMonto = totalBruto - total;

    const partesInput = calcularPartes(input.division, items, total, totalBruto);

    const venta = await repo.crearVenta(client, {
      clienteId: orden.cliente_id,
      usuarioId,
      ordenId,
      subtotal: totalBruto,
      descuento: descuentoMonto,
      descuentoPorcentaje,
      total,
    });

    await repo.crearVentaItems(
      client,
      venta.id,
      items.map((i) => ({
        productoId: i.producto_id,
        cantidad: Number(i.cantidad),
        precioUnitario: Number(i.precio_unitario),
      })),
    );

    await repo.getOrCrearFactura({ ventaId: venta.id, ordenId, subtotal: totalBruto, total }, client);
    await repo.crearPartes(client, venta.id, partesInput);

    // La cuenta ya quedó partida y a la espera de abonos — el frontend
    // (MigaoPage) solo carga/muestra la pantalla de cobro con partes cuando
    // la orden está en 'pagando', así que hay que marcarla ahora mismo, no
    // recién en el primer abono (ver docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md,
    // hallazgo C1 de la revisión final: sin esto, un cobro iniciado por la
    // Puerta 2 de Con Sentido queda invisible en Migao).
    if (orden.estado === "abierta") {
      await client.query(`UPDATE ordenes SET estado = 'pagando' WHERE id = $1`, [ordenId]);
    }

    await client.query("COMMIT");
    return repo.getCuentaPorOrden(ordenId);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Estado completo de una cuenta en cobro — usado para reabrir una orden en
 *  'pagando' y seguir registrando abonos donde se quedó. */
export async function obtenerCuenta(ordenId: string) {
  const cuenta = await repo.getCuentaPorOrden(ordenId);
  if (!cuenta) throw Errors.notFound("Esta orden no tiene un cobro iniciado");
  return cuenta;
}

/**
 * Registra un abono (pago parcial o el resto final) de una parte de la
 * cuenta. Si con este abono TODAS las partes de la venta quedan pagadas del
 * todo, la orden cierra sola; si no, la orden pasa (o se mantiene) en
 * 'pagando' hasta el próximo abono.
 */
export async function registrarAbono(parteId: string, input: RegistrarAbonoInput, usuarioId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const parteResult = await client.query(
      `SELECT cp.*, v.orden_id, v.id AS venta_id
         FROM migao_cuenta_partes cp
         JOIN ventas v ON v.id = cp.venta_id
        WHERE cp.id = $1 FOR UPDATE`,
      [parteId],
    );
    if (parteResult.rowCount === 0) throw Errors.notFound("Parte de cuenta no encontrada");
    const parte = parteResult.rows[0];
    await asegurarSinPendiente(parte.orden_id, ["esperando"], client);

    const orden = await repo.getOrdenById(parte.orden_id, client, true);
    if (!orden) throw Errors.notFound("Orden no encontrada");
    if (orden.estado === "cerrada") throw Errors.conflict("Esta orden ya está cerrada");
    if (orden.estado === "cancelada") throw Errors.conflict("Esta orden fue cancelada");
    await rechazarSiMesaDeTaller(orden.mesa_id, client);

    const pagadoResult = await client.query(`SELECT COALESCE(SUM(monto), 0) AS pagado FROM pagos WHERE parte_id = $1`, [
      parteId,
    ]);
    const pendiente = Number(parte.monto_debido) - Number(pagadoResult.rows[0].pagado);

    // Carrito de productos Con Sentido vinculado a esta parte (si hay) — ver
    // docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md.
    // El abono se reparte proporcionalmente entre lo que falta de mesa y lo
    // que falta de tienda, para que los dos lados bajen juntos.
    const carritoTienda = await conSentidoRepo.getCarritoTiendaPorParte(parteId, client);
    const pendienteTienda = carritoTienda?.pendiente ?? 0;
    // Math.max(0, ...): un abono anterior puede haber dejado `pendiente` en
    // negativo por unos centavos (redondeo de un descuento porcentual) — sin
    // el clamp, la proporción de tienda podría salir mayor a 1 (hallazgo C3
    // de la revisión final).
    const pendienteTotal = Math.max(0, pendiente) + pendienteTienda;
    if (pendienteTotal <= 0.001) throw Errors.conflict("Esta parte ya está completamente pagada");

    // Igual que cerrarOrden mixto: en un abono mixto, lo que el cajero
    // escribe es lo que el cliente entregó de verdad — si trae propina, esa
    // plata también viene incluida ahí, no solo el abono a la cuenta.
    const montoAbono =
      input.metodoPago === "mixto" ? input.montoEfectivo + input.montoBanco - (input.propina?.monto ?? 0) : input.monto;
    if (montoAbono <= 0) {
      throw Errors.badRequest("El monto del abono debe ser mayor a 0 (revisa la propina incluida)");
    }
    if (montoAbono - pendienteTotal > 0.01) {
      throw Errors.badRequest(
        `El abono (${montoAbono}) no puede superar el pendiente de esta parte (${pendienteTotal})`,
      );
    }
    // Con un carrito de tienda vinculado y pendiente, ya no se permite pago
    // parcial/diferido: el cajero debe pagar mesa + tienda juntos en un solo
    // abono (un solo pago, dos facturas separadas) — pedido explícito tras
    // probar en producción que el reparto proporcional entre varios abonos
    // se sentía como "diferido". Sin tienda pendiente, el reparto en
    // varias partes/abonos de la mesa sigue funcionando igual que siempre.
    if (pendienteTienda > 0.01 && montoAbono < pendienteTotal - 0.01) {
      throw Errors.badRequest(
        "Esta parte tiene productos de la tienda vinculados — hay que pagar mesa y tienda juntos en un solo pago, no se permite un abono parcial",
      );
    }

    // Reparto proporcional: cualquier residuo de redondeo queda del lado de
    // mesa (montoMesaAbono = resta, no un segundo Math.round) para que los
    // dos montos siempre sumen exacto el monto del abono. EXCEPCIÓN: si este
    // abono termina de pagar TODO lo pendiente (combinado), el lado de
    // tienda se asienta en su pendiente EXACTO (con centavos si los tiene,
    // ej. por un descuento porcentual) en vez de una proporción redondeada —
    // si no, un descuento con centavos podía dejar el carrito de tienda
    // eternamente 1-2 centavos corto y nunca marcarse "completada" (hallazgo
    // C3 de la revisión final).
    const esUltimoAbono = montoAbono >= pendienteTotal - 0.01;
    const proporcionTienda = pendienteTotal > 0 ? pendienteTienda / pendienteTotal : 0;
    const montoTiendaAbono = esUltimoAbono
      ? Math.round(pendienteTienda * 100) / 100
      : Math.round(montoAbono * proporcionTienda);
    const montoMesaAbono = montoAbono - montoTiendaAbono;

    // montoMesaAbono puede ser 0 (este abono paga únicamente lo que falta del
    // carrito de tienda, porque la mesa ya se había terminado de pagar antes)
    // — en ese caso no se genera ninguna línea del lado de mesa.
    const lineas =
      montoMesaAbono <= 0
        ? []
        : input.metodoPago === "mixto"
          ? (() => {
              const entregado = input.montoEfectivo + input.montoBanco;
              const efectivo = entregado > 0 ? Math.round(montoMesaAbono * (input.montoEfectivo / entregado)) : 0;
              return descomponerPago({ metodoPago: "mixto", montoEfectivo: efectivo, montoBanco: montoMesaAbono - efectivo });
            })()
          : descomponerPago({ metodoPago: input.metodoPago, monto: montoMesaAbono });

    // Split del lado de tienda — calculado ACÁ (antes de validar el efectivo
    // recibido) para poder exigir/calcular el vuelto sobre el efectivo
    // COMBINADO (mesa + tienda), no solo sobre la porción de mesa. Antes de
    // este fix, un abono en efectivo que pagaba mesa Y tienda a la vez
    // registraba un vuelto inflado (hallazgo I9 de la revisión final).
    const ingresoTienda =
      montoTiendaAbono > 0 && carritoTienda
        ? input.metodoPago === "mixto"
          ? (() => {
              const entregado = input.montoEfectivo + input.montoBanco;
              const efectivo = entregado > 0 ? Math.round(montoTiendaAbono * (input.montoEfectivo / entregado)) : 0;
              return { metodoPago: "mixto" as const, montoEfectivo: efectivo, montoBanco: montoTiendaAbono - efectivo };
            })()
          : { metodoPago: input.metodoPago, monto: montoTiendaAbono }
        : null;
    const efectivoTienda = !ingresoTienda
      ? 0
      : ingresoTienda.metodoPago === "mixto"
        ? ingresoTienda.montoEfectivo
        : ingresoTienda.metodoPago === "efectivo"
          ? ingresoTienda.monto
          : 0;

    const efectivoMesa = lineas.find((l) => l.metodoPago === "efectivo")?.monto ?? 0;
    // Obligatorio si hay efectivo de por medio — ver exigirMontoRecibidoEfectivo.
    const montoRecibidoEfectivo = exigirMontoRecibidoEfectivo(efectivoMesa + efectivoTienda, input.montoRecibidoEfectivo);
    // Vuelto real de TODO el abono (no solo de la porción de mesa) — se
    // registra en la línea de mesa porque es la única que guarda vuelto hoy
    // (con_sentido nunca lo trackeó, ni siquiera en una venta suelta normal).
    const vueltoReal = montoRecibidoEfectivo != null ? montoRecibidoEfectivo - (efectivoMesa + efectivoTienda) : null;

    for (const linea of lineas) {
      await repo.crearPago(client, {
        ordenId: parte.orden_id,
        ventaId: parte.venta_id,
        metodoPago: linea.metodoPago,
        monto: linea.monto,
        referencia: `Abono parte ${parte.indice}`,
        usuarioId,
        parteId,
        montoRecibidoEfectivo:
          linea.metodoPago === "efectivo" && vueltoReal != null ? linea.monto + vueltoReal : undefined,
      });
      await cajaService.registrarIngreso(
        {
          moduloOrigenSlug: "migao",
          monto: linea.monto,
          metodoPago: linea.metodoPago,
          referenciaEntidad: "ventas",
          referenciaId: parte.venta_id,
          esPagoMixto: lineas.length > 1,
          referenciaBanco: input.referenciaBanco,
        },
        usuarioId,
        client,
      );
    }

    // Lado de tienda del mismo abono — ver docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md.
    // Nunca lleva propina (ya confirmado: la propina es solo de la porción de
    // mesa, ver bloque de abajo, que sigue calculándose sobre `lineas`, no
    // sobre esto).
    if (ingresoTienda && carritoTienda) {
      const baseIngresoTienda = {
        moduloOrigenSlug: "con_sentido" as const,
        referenciaEntidad: "con_sentido_ventas" as const,
        referenciaId: carritoTienda.ventaId,
        referenciaBanco: input.referenciaBanco,
      };
      if (ingresoTienda.metodoPago === "mixto") {
        await cajaService.registrarIngreso(
          { ...baseIngresoTienda, metodoPago: "mixto", montoEfectivo: ingresoTienda.montoEfectivo, montoBanco: ingresoTienda.montoBanco },
          usuarioId,
          client,
        );
      } else {
        await cajaService.registrarIngreso(
          { ...baseIngresoTienda, metodoPago: ingresoTienda.metodoPago, monto: ingresoTienda.monto },
          usuarioId,
          client,
        );
      }

      const pagadoPorMetodo = await client.query(
        `SELECT metodo_pago, COALESCE(SUM(monto), 0) AS monto FROM movimientos_caja
          WHERE referencia_entidad = 'con_sentido_ventas' AND referencia_id = $1 GROUP BY metodo_pago`,
        [carritoTienda.ventaId],
      );
      const efectivoAcumulado = Number(pagadoPorMetodo.rows.find((r) => r.metodo_pago === "efectivo")?.monto ?? 0);
      const bancoAcumulado = Number(pagadoPorMetodo.rows.find((r) => r.metodo_pago === "banco")?.monto ?? 0);
      const pagadoTiendaTotal = efectivoAcumulado + bancoAcumulado;

      if (carritoTienda.monto - pagadoTiendaTotal <= 0.01) {
        await conSentidoRepo.marcarCarritoCompletado(client, carritoTienda.ventaId, {
          metodoPago: efectivoAcumulado > 0 && bancoAcumulado > 0 ? "mixto" : efectivoAcumulado > 0 ? "efectivo" : "banco",
          montoEfectivo: efectivoAcumulado,
          montoBanco: bancoAcumulado,
        });
        await conSentidoRepo.getOrCrearFactura(
          {
            ventaId: carritoTienda.ventaId,
            subtotal: carritoTienda.monto + carritoTienda.descuentoMonto,
            total: carritoTienda.monto,
          },
          client,
        );
      }
    }

    if (input.propina && input.propina.monto > 0) {
      const efectivoRecibido = lineas.filter((l) => l.metodoPago === "efectivo").reduce((a, l) => a + l.monto, 0);
      const bancoRecibido = lineas.filter((l) => l.metodoPago === "banco").reduce((a, l) => a + l.monto, 0);
      const totalRecibido = efectivoRecibido + bancoRecibido;
      const propinaEfectivo =
        totalRecibido > 0 ? Math.round((input.propina.monto * efectivoRecibido) / totalRecibido) : input.propina.monto;
      const propinaBanco = input.propina.monto - propinaEfectivo;

      if (propinaEfectivo > 0) {
        await repo.crearPropina(client, {
          ordenId: parte.orden_id,
          ventaId: parte.venta_id,
          meseroId: orden.mesero_id,
          usuarioId,
          monto: propinaEfectivo,
          porcentaje: input.propina.porcentaje ?? null,
          metodoPago: "efectivo",
          parteId,
        });
      }
      if (propinaBanco > 0) {
        await repo.crearPropina(client, {
          ordenId: parte.orden_id,
          ventaId: parte.venta_id,
          meseroId: orden.mesero_id,
          usuarioId,
          monto: propinaBanco,
          porcentaje: input.propina.porcentaje ?? null,
          metodoPago: "banco",
          parteId,
        });
      }
    }

    const todasPartesResult = await client.query(
      `SELECT cp.id, cp.monto_debido, COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.parte_id = cp.id), 0) AS pagado
         FROM migao_cuenta_partes cp WHERE cp.venta_id = $1`,
      [parte.venta_id],
    );
    const todasPartesMesaPagadas = todasPartesResult.rows.every(
      (r) => Number(r.monto_debido) - Number(r.pagado) <= 0.01,
    );
    // No basta con que la mesa esté saldada: si CUALQUIER parte (no solo
    // esta) tiene un carrito de tienda con algo pendiente, la orden no puede
    // cerrarse todavía — si se cerrara, ese carrito quedaría varado para
    // siempre (registrarAbono ya no acepta abonos sobre una orden cerrada).
    // Ver hallazgo C2 de la revisión final.
    let todasPartesTiendaPagadas = true;
    for (const fila of todasPartesResult.rows) {
      const carritoDeEsaParte = await conSentidoRepo.getCarritoTiendaPorParte(fila.id, client);
      if (carritoDeEsaParte && carritoDeEsaParte.pendiente > 0.01) {
        todasPartesTiendaPagadas = false;
        break;
      }
    }
    const todasPagadas = todasPartesMesaPagadas && todasPartesTiendaPagadas;

    let alertasInventario: string[] = [];
    if (todasPagadas) {
      // Rescate de consumo — ver aplicarConsumoFaltanteAlCerrar. Puede haber
      // ítems de partes/abonos anteriores que nunca llegaron a "listo".
      const itemsDeLaOrden = await repo.getItemsPorOrden(parte.orden_id, client);
      alertasInventario = await aplicarConsumoFaltanteAlCerrar(
        client,
        itemsDeLaOrden.filter((i) => i.estado !== "cancelado"),
        usuarioId,
      );
      await repo.cerrarOrdenEstado(client, parte.orden_id);
    } else if (orden.estado === "abierta") {
      await client.query(`UPDATE ordenes SET estado = 'pagando' WHERE id = $1`, [parte.orden_id]);
    }

    await client.query("COMMIT");
    notificarAlertasInventario(alertasInventario);
    return { ...(await repo.getCuentaPorOrden(parte.orden_id)), alertasInventario };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Cierre administrativo del cobro en curso (ver cerrarCobroAdministrativoSchema).
 * Por cada parte de la cuenta: lo que falte de mesa queda como un pago
 * 'administrativo' (sin cajaService.registrarIngreso — no entra a Caja
 * General) y lo que falte del carrito de tienda vinculado se marca saldado de
 * forma administrativa (conSentidoRepo.marcarCarritoAdministrativo). Lo ya
 * abonado de verdad queda tal cual en Caja (opción "a" acordada con el negocio,
 * 2026-10-25): la mesa figura en el historial normal por lo pagado y en el
 * administrativo por lo que se cerró así. El stock de la tienda no se toca: ya
 * se descontó al vincular el carrito.
 */
export async function cerrarCobroAdministrativo(
  ordenId: string,
  input: CerrarCobroAdministrativoInput,
  usuarioId: string,
  rolIds: number[],
) {
  if (!(await tienePermiso(rolIds, "migao.ordenes.pago_administrativo"))) {
    throw Errors.forbidden("No tiene permiso para cerrar una cuenta como pago administrativo");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orden = await repo.getOrdenById(ordenId, client, true);
    if (!orden) throw Errors.notFound("Orden no encontrada");
    await asegurarSinPendiente(ordenId, ["esperando", "registrando"], client);
    if (orden.estado === "cerrada") throw Errors.conflict("Esta orden ya está cerrada");
    if (orden.estado === "cancelada") throw Errors.conflict("Esta orden fue cancelada");
    await rechazarSiMesaDeTaller(orden.mesa_id, client);

    const partesResult = await client.query(
      `SELECT cp.id, cp.indice, cp.monto_debido, cp.venta_id,
              COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.parte_id = cp.id), 0) AS pagado
         FROM migao_cuenta_partes cp
         JOIN ventas v ON v.id = cp.venta_id
        WHERE v.orden_id = $1
        ORDER BY cp.indice
        FOR UPDATE`,
      [ordenId],
    );
    if (partesResult.rowCount === 0) {
      throw Errors.conflict("Esta cuenta no tiene un cobro en curso — usa el pago administrativo del cobro normal");
    }
    const ventaId = partesResult.rows[0].venta_id as string;

    let cerradoAlgo = false;
    for (const parte of partesResult.rows) {
      const pendienteMesa = Number(parte.monto_debido) - Number(parte.pagado);
      if (pendienteMesa > 0.01) {
        await repo.crearPago(client, {
          ordenId,
          ventaId,
          metodoPago: "administrativo",
          monto: Math.round(pendienteMesa * 100) / 100,
          referencia: input.referencia ?? `Pago administrativo parte ${parte.indice}`,
          usuarioId,
          parteId: parte.id,
        });
        cerradoAlgo = true;
      }

      const carrito = await conSentidoRepo.getCarritoTiendaPorParte(parte.id, client);
      if (carrito && carrito.pendiente > 0.01) {
        await conSentidoRepo.marcarCarritoAdministrativo(client, carrito.ventaId);
        await conSentidoRepo.getOrCrearFactura(
          { ventaId: carrito.ventaId, subtotal: carrito.monto + carrito.descuentoMonto, total: carrito.monto },
          client,
        );
        cerradoAlgo = true;
      }
    }
    if (!cerradoAlgo) throw Errors.conflict("Esta cuenta ya está completamente pagada");

    if (input.propina) {
      await repo.crearPropina(client, {
        ordenId,
        ventaId,
        meseroId: orden.mesero_id,
        usuarioId,
        monto: input.propina.monto,
        porcentaje: input.propina.porcentaje ?? null,
        metodoPago: input.propina.metodoPago,
      });
    }

    // Igual que el último abono de registrarAbono: rescate de consumo de
    // inventario de lo que nunca llegó a "listo" y cierre de la orden.
    const itemsDeLaOrden = await repo.getItemsPorOrden(ordenId, client);
    const alertasInventario = await aplicarConsumoFaltanteAlCerrar(
      client,
      itemsDeLaOrden.filter((i) => i.estado !== "cancelado"),
      usuarioId,
    );
    await repo.cerrarOrdenEstado(client, ordenId);

    await client.query("COMMIT");
    notificarAlertasInventario(alertasInventario);
    return { ...(await repo.getCuentaPorOrden(ordenId)), alertasInventario };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Cancela la orden completa (ej. el cliente ya no quiere pedir): cada ítem que
 * todavía no estaba cancelado/servido pasa a "cancelado" (queda registrado en
 * el historial igual que una cancelación individual del mesero) y la orden
 * pasa a "cancelada". Exclusivo del Cajero (ver rbac.middleware), igual que
 * cerrar y cobrar una orden.
 */
export async function cancelarOrden(ordenId: string, usuarioId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const orden = await repo.getOrdenById(ordenId, client, true);
    if (!orden) throw Errors.notFound("Orden no encontrada");
    await asegurarSinPendiente(ordenId, ["esperando", "registrando"], client);
    if (orden.estado === "cerrada") throw Errors.conflict("Esta orden ya está cerrada y cobrada");
    if (orden.estado === "cancelada") throw Errors.conflict("Esta orden ya fue cancelada");
    // Misma guarda que cerrarOrden/pagarItems/cerrarCobroAdministrativo/
    // iniciarCobro/registrarAbono (revisión final, Fix 2): la mesa de un
    // taller no se cancela por este camino — su orden se cierra sin cobro
    // desde el módulo Talleres (cerrarOrdenSinCobro).
    await rechazarSiMesaDeTaller(orden.mesa_id, client);
    // Ya se cobró plata real de esta cuenta (uno o más abonos) — cancelar la
    // orden acá la dejaría "sin cuenta" sin devolver ese dinero. Hay que
    // anular la venta desde Caja General (caja.service.ts::anularVenta), que
    // sí revierte los movimientos de caja correspondientes.
    if ((await repo.existenPagosPorOrden(ordenId)) || (await conSentidoRepo.existenPagosTiendaPorOrden(ordenId))) {
      throw Errors.conflict(
        "Esta cuenta ya tiene pagos registrados (de mesa o de tienda) — para cancelarla, anula la venta desde Caja General",
      );
    }

    const items = await repo.getItemsPorOrden(ordenId, client);
    const alertasInventario: string[] = [];
    for (const item of items) {
      if (item.estado === "cancelado" || item.estado === "servido") continue;
      // Igual que al cancelar un ítem suelto (ver editarItem): si ya había
      // consumido inventario (llegó a "listo" en Cocina, o es un cargo "para
      // llevar" que se consume al agregarse) hay que devolverlo, o el stock
      // queda descontado para siempre por algo que nunca se vendió — fuga
      // real encontrada en producción (ej. queso consumido por una orden que
      // terminó cancelada por completo).
      const yaConsumido = item.estado === "listo" || item.es_para_llevar;
      await repo.updateItemEstado(item.id, "cancelado", client);
      await repo.insertHistorial(client, {
        ordenId,
        ordenItemId: item.id,
        accion: "item_cancelado",
        detalle: { cantidadAnterior: item.cantidad, estadoAnterior: item.estado },
        usuarioId,
      });
      if (yaConsumido) {
        alertasInventario.push(
          ...(await inventarioService.aplicarConsumoPorProducto(
            client,
            item.producto_id,
            -Number(item.cantidad),
            usuarioId,
            Number(item.id),
          )),
        );
      }
    }

    await repo.cancelarOrdenEstado(client, ordenId);

    // Carritos de tienda vinculados a alguna parte de esta orden que todavía
    // no se habían pagado — ya se descartó arriba que tengan algo pagado.
    const huboAvisosEcommerceTienda = await conSentidoRepo.anularCarritosTiendaPorOrden(client, ordenId);

    await client.query("COMMIT");
    if (huboAvisosEcommerceTienda) programarEnvioEcommerce();
    notificarAlertasInventario(alertasInventario);
    return { ...orden, estado: "cancelada", alertasInventario };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Reset exclusivo de Super Root: borra por completo el historial de órdenes
 *  (no hay modo "conservar historial" como en Caja — ver migao.repository.ts). */
export async function resetearOrdenes() {
  return repo.resetearOrdenesCompleto();
}

/** Reinicio total exclusivo de Super Root: borra TODO el historial de Migao y
 *  de Caja General de una sola vez (ver migao.repository.ts). Deja intacto el
 *  catálogo (productos, categorías), usuarios y roles/permisos. */
export async function reiniciarTodo() {
  return repo.reiniciarTodoCompleto();
}

/**
 * Reconstruye la factura imprimible de una orden ya cobrada a partir de lo
 * que quedó guardado al cerrarla (ventas/venta_items/pagos/migao_propinas) —
 * nunca recalcula ni vuelve a tocar esa transacción, solo la lee. La primera
 * vez que se pide se le asigna un número de factura (get-or-create, ver
 * migao.repository.ts::getOrCrearFactura); reimprimir después trae el mismo número.
 */
/** Construye lo imprimible a partir de una venta y su orden YA resueltas —
 *  compartido por obtenerFacturaOrden (venta más reciente de la orden) y
 *  obtenerFacturaVenta (una venta puntual, ej. una de varias facturas
 *  parciales de pagarItems) para que cada una arme la factura de la venta
 *  exacta que le pidieron, sin volver a re-resolver por ordenId (una orden
 *  puede tener varias ventas: pagos de productos sueltos + el cierre final). */
async function construirFacturaDeVenta(venta: Record<string, unknown>, orden: Record<string, unknown>) {
  const ventaId = venta.id as string;
  const [items, pagos, propina, factura] = await Promise.all([
    repo.getVentaItems(ventaId),
    repo.getPagosPorVenta(ventaId),
    repo.getPropinaPorVenta(ventaId),
    repo.getOrCrearFactura({
      ventaId,
      ordenId: orden.id as string,
      subtotal: Number(venta.subtotal),
      total: Number(venta.total),
    }),
  ]);

  return {
    numeroFactura: factura.numero as string,
    fecha: (orden.closed_at as string | null) ?? (venta.created_at as string),
    mesaNumero: orden.mesa_numero as string | null,
    mesaPiso: orden.mesa_piso as number | null,
    meseroNombre: orden.mesero_nombre as string | null,
    comensalNumero: orden.comensal_numero as number,
    items: items.map((i) => ({
      productoNombre: i.producto_nombre as string,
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
    propina: propina
      ? {
          monto: Number(propina.monto),
          porcentaje: propina.porcentaje !== null ? Number(propina.porcentaje) : null,
          metodoPago: propina.metodo_pago as "efectivo" | "banco",
        }
      : null,
  };
}

/**
 * Reconstruye la factura imprimible de una orden ya cobrada a partir de lo
 * que quedó guardado al cerrarla (ventas/venta_items/pagos/migao_propinas) —
 * nunca recalcula ni vuelve a tocar esa transacción, solo la lee. La primera
 * vez que se pide se le asigna un número de factura (get-or-create, ver
 * migao.repository.ts::getOrCrearFactura); reimprimir después trae el mismo número.
 * Si la orden tuvo varias ventas (pagos de productos sueltos, ver
 * pagarItems), esta trae la MÁS RECIENTE — para una factura parcial anterior
 * puntual hay que pedirla por su propio venta_id (obtenerFacturaVenta).
 */
export async function obtenerFacturaOrden(ordenId: string) {
  const [orden, venta] = await Promise.all([repo.getOrdenParaFactura(ordenId), repo.getVentaPorOrdenId(ordenId)]);
  if (!orden) throw Errors.notFound("Orden no encontrada");
  if (!venta) throw Errors.notFound("Esta orden todavía no tiene una venta cobrada que facturar");
  return construirFacturaDeVenta(venta, orden);
}

/** Reimprimir la factura de UNA venta puntual (ej. una de varias facturas
 *  parciales de pagarItems, o desde Caja General donde los movimientos
 *  guardan el venta_id, no el orden_id) — a diferencia de
 *  obtenerFacturaOrden, nunca ambigua entre varias ventas de la misma orden. */
export async function obtenerFacturaVenta(ventaId: string) {
  const ordenId = await repo.getOrdenIdPorVentaId(ventaId);
  if (!ordenId) throw Errors.notFound("Esta venta no corresponde a una orden de Migao");
  const [orden, venta] = await Promise.all([repo.getOrdenParaFactura(ordenId), repo.getVentaPorId(ventaId)]);
  if (!orden) throw Errors.notFound("Orden no encontrada");
  if (!venta) throw Errors.notFound("Venta no encontrada");
  return construirFacturaDeVenta(venta, orden);
}

/**
 * Cotización: presupuesto para un cliente ANTES de que exista una orden/venta
 * real — vive completamente aparte, nunca toca ordenes/ventas/inventario/caja.
 * El total se calcula acá a partir de los ítems, nunca se confía en un total
 * mandado por el cliente.
 */
export async function crearCotizacion(usuarioId: string, input: CrearCotizacionInput) {
  const subtotal = input.items.reduce((acc, i) => acc + i.cantidad * i.precioUnitario, 0);
  const cotizacion = await repo.crearCotizacion({
    clienteNombre: input.clienteNombre,
    clienteTelefono: input.clienteTelefono,
    nota: input.nota,
    subtotal,
    total: subtotal,
    usuarioId,
  });
  await repo.crearCotizacionItems(cotizacion.id, input.items);
  return repo.getCotizacionPorId(cotizacion.id);
}

export async function editarCotizacion(id: string, input: CrearCotizacionInput) {
  const existente = await repo.getCotizacionPorId(id);
  if (!existente) throw Errors.notFound("Cotización no encontrada");

  const subtotal = input.items.reduce((acc, i) => acc + i.cantidad * i.precioUnitario, 0);
  await repo.actualizarCotizacion(id, {
    clienteNombre: input.clienteNombre,
    clienteTelefono: input.clienteTelefono,
    nota: input.nota,
    subtotal,
    total: subtotal,
  });
  await repo.reemplazarCotizacionItems(id, input.items);
  return repo.getCotizacionPorId(id);
}

export async function listarCotizaciones() {
  return repo.listCotizaciones();
}

export async function obtenerCotizacion(id: string) {
  const cotizacion = await repo.getCotizacionPorId(id);
  if (!cotizacion) throw Errors.notFound("Cotización no encontrada");
  return cotizacion;
}

export async function eliminarCotizacion(id: string) {
  const eliminada = await repo.eliminarCotizacion(id);
  if (!eliminada) throw Errors.notFound("Cotización no encontrada");
  return { eliminada: true };
}

export async function marcarCotizacionFacturada(id: string, ventaId: string) {
  const actualizada = await repo.marcarCotizacionFacturada(id, ventaId);
  if (!actualizada) throw Errors.notFound("Cotización no encontrada");
  return repo.getCotizacionPorId(id);
}

// ============================================================================
// Primitivas de Migao usadas por el módulo `talleres` (Tareas 3-6 y 10 del
// plan de reservas de Talleres). La mesa de un taller nunca aparece en el
// plano normal de Migao (es_taller=true, ver repo.crearMesaTaller y el
// filtro en MeseroPage/EditorMesasPage) ni en /mesero, así que `talleres`
// necesita su propia forma de crear esa mesa, encontrar su orden abierta,
// calcular su consumo y cerrarla sin pasar por el cobro normal — el dinero
// de un taller se cobra como anticipo + saldo desde Caja (ingresos), nunca
// desde el cobro de mesa de Migao.
// ============================================================================

/** Envoltorio delgado sobre repo.crearMesaTaller — `talleres` solo debe
 *  importar migao.service (nunca migao.repository directamente), igual que
 *  el resto de módulos cruzados de este proyecto. */
export async function crearMesaParaReservaTaller(params: { numero: string; capacidad: number }, client: PoolClient) {
  return repo.crearMesaTaller(params, client);
}

/**
 * Orden activa (no cerrada/cancelada) sobre una mesa dada — equivalente,
 * para una sola mesa, a lo que combinarMesasConOrdenes hace en el frontend
 * cruzando TODAS las mesas contra listOrdenesAbiertas. No hay nada
 * reutilizable para una mesa sola: la mesa de un taller ni siquiera aparece
 * en esa lista (se filtra por es_taller en el plano), así que `talleres`
 * necesita poder preguntar directamente "¿esta mesa ya tiene una orden
 * abierta?" sin pasar por el plano de Migao.
 */
export async function obtenerOrdenActivaDeMesa(
  mesaId: number,
  executor: Pool | PoolClient = pool,
): Promise<{ id: string; estado: string } | null> {
  const result = await executor.query(
    `SELECT id, estado FROM ordenes WHERE mesa_id = $1 AND estado NOT IN ('cerrada', 'cancelada')
      ORDER BY created_at DESC LIMIT 1`,
    [mesaId],
  );
  return result.rowCount ? result.rows[0] : null;
}

/** Cuánto vale, en total, lo que de verdad hay que cobrar de una orden —
 *  mismo filtro que usa cerrarOrden internamente (los ítems cancelados, o ya
 *  pagados aparte en pagarItems, no cuentan). Lo usa `talleres` para saber
 *  si el consumo de la mesa superó el anticipo ya cobrado y hay que cobrar
 *  un saldo adicional por Caja antes de cerrar. */
export async function calcularTotalConsumoOrden(ordenId: string, executor: Pool | PoolClient = pool): Promise<number> {
  const itemsRaw = await repo.getItemsPorOrden(ordenId, executor);
  const items = calcularItemsConSubtotal(itemsRaw).filter((i) => i.estado !== "cancelado" && !i.venta_id);
  return items.reduce((acc, i) => acc + i.subtotal, 0);
}

/**
 * Cierra la orden de la mesa de un taller SIN pasar por el cobro normal de
 * Migao — el dinero ya entró aparte (anticipo + saldo vía Caja, ingreso
 * manual registrado por `talleres`), así que esta función nunca llama a
 * cajaService.registrarIngreso ni crea filas en `pagos`. Sí hace el mismo
 * rescate de consumo de inventario que cerrarOrden/cerrarCobroAdministrativo
 * (aplicarConsumoFaltanteAlCerrar), para que el stock quede correcto aunque
 * no haya cobro: sin esto, cualquier ítem que nunca llegó a "listo" en
 * Cocina perdería su consumo para siempre en cuanto la orden quedara
 * 'cerrada'.
 *
 * A diferencia de cerrarOrden, recibe el `client` de una transacción ya
 * abierta por quien llama (el módulo `talleres`, que en la misma
 * transacción también registra el ingreso en Caja) en vez de abrir la suya
 * propia — por eso necesita `usuarioId` explícito (lo exige
 * aplicarConsumoFaltanteAlCerrar para dejar auditoría de quién consumió el
 * inventario), algo que el resto de "cerrar sin cobrar" de este archivo
 * obtiene del usuario autenticado en el controller.
 */
export async function cerrarOrdenSinCobro(ordenId: string, usuarioId: string, client: PoolClient): Promise<void> {
  const orden = await repo.getOrdenById(ordenId, client, true);
  if (!orden) throw Errors.notFound("Orden no encontrada");
  if (orden.estado === "cerrada") throw Errors.conflict("Esta orden ya está cerrada");
  if (orden.estado === "cancelada") throw Errors.conflict("Esta orden fue cancelada");

  const itemsRaw = await repo.getItemsPorOrden(ordenId, client);
  const items = calcularItemsConSubtotal(itemsRaw).filter((i) => i.estado !== "cancelado" && !i.venta_id);
  const alertasInventario = await aplicarConsumoFaltanteAlCerrar(client, items, usuarioId);
  notificarAlertasInventario(alertasInventario);

  await repo.cerrarOrdenEstado(client, ordenId);
}

/**
 * Resuelve (o crea) una mesa por número+piso SIN abrir ninguna orden —
 * usado por migao.controller.ts::crearOrdenController (revisión final, Fix
 * 2) para rechazar de entrada la mesa de un taller o una mesa desactivada
 * antes de llamar a crearOrden. Es el mismo lookup que crearOrden ya hace
 * internamente (llamarlo dos veces es inocuo: getOrCreateMesaPorNumero es
 * idempotente — ON CONFLICT DO NOTHING).
 */
export async function resolverMesaPorNumero(numero: string, piso = 1) {
  return repo.getOrCreateMesaPorNumero(numero, piso);
}

/** Envoltorio delgado sobre repo.desactivarMesa — ver su comentario. */
export async function desactivarMesa(mesaId: number, client: PoolClient): Promise<void> {
  return repo.desactivarMesa(mesaId, client);
}
