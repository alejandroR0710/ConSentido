import { Request, Response } from "express";
import { rutaPublicaImagen } from "../../shared/middlewares/upload.middleware";
import { Errors } from "../../shared/utils/app-error";
import { created, ok } from "../../shared/utils/response";
import * as conSentidoRepo from "../con_sentido/con_sentido.repository";
import * as conSentidoService from "../con_sentido/con_sentido.service";
import { vincularCarritoTiendaSchema } from "../con_sentido/con_sentido.schema";
import {
  agregarItemSchema,
  asignarGruposProductoSchema,
  cambiarMesaSchema,
  editarNombreOrdenSchema,
  cerrarOrdenSchema,
  checkItemSchema,
  crearCategoriaProductoSchema,
  crearCotizacionSchema,
  crearMesaSchema,
  crearOrdenSchema,
  crearProductoSchema,
  editarItemSchema,
  editarMesaSchema,
  editarProductoSchema,
  grupoOpcionSchema,
  iniciarCobroSchema,
  marcarCotizacionFacturadaSchema,
  pagarItemsSchema,
  posicionMesaSchema,
  cerrarCobroAdministrativoSchema,
  registrarAbonoSchema,
  reiniciarTodoSchema,
  repartirPropinasSchema,
  resetearOrdenesSchema,
} from "./migao.schema";
import * as service from "./migao.service";

export async function listarCategoriasController(_req: Request, res: Response) {
  const categorias = await service.listarCategorias();
  return ok(res, categorias);
}

export async function crearCategoriaController(req: Request, res: Response) {
  const data = crearCategoriaProductoSchema.parse(req.body);
  const categoria = await service.crearCategoria(data.nombre);
  return created(res, categoria);
}

export async function listarMesasController(_req: Request, res: Response) {
  const mesas = await service.listarMesas();
  return ok(res, mesas);
}

export async function crearMesaController(req: Request, res: Response) {
  const data = crearMesaSchema.parse(req.body);
  const mesa = await service.crearMesa(data);
  return created(res, mesa);
}

export async function moverMesaController(req: Request, res: Response) {
  const data = posicionMesaSchema.parse(req.body);
  const mesa = await service.moverMesa(Number(req.params.id), data);
  return ok(res, mesa);
}

export async function editarMesaController(req: Request, res: Response) {
  const data = editarMesaSchema.parse(req.body);
  const mesa = await service.editarMesa(Number(req.params.id), data);
  return ok(res, mesa);
}

export async function eliminarMesaController(req: Request, res: Response) {
  await service.eliminarMesa(Number(req.params.id));
  return ok(res, { eliminada: true });
}

export async function listarOrdenesAbiertasController(_req: Request, res: Response) {
  const ordenes = await service.listarOrdenesAbiertas();
  return ok(res, ordenes);
}

export async function listarHistorialOrdenesController(_req: Request, res: Response) {
  const ordenes = await service.listarHistorialOrdenes();
  return ok(res, ordenes);
}

// Historial acotado al mesero autenticado (a diferencia del anterior, que ve
// todo el Cajero): solo sus propias órdenes ya cerradas o canceladas.
export async function listarHistorialPropioController(req: Request, res: Response) {
  const ordenes = await service.listarHistorialOrdenes(req.auth!.usuarioId);
  return ok(res, ordenes);
}

// Historial separado de cuentas pagadas "administrativo" (no generan ingreso
// en Caja General) — exclusivo de Root/Super Root, ver migao.routes.ts.
export async function listarHistorialAdministrativoController(_req: Request, res: Response) {
  const ordenes = await service.listarHistorialAdministrativo();
  return ok(res, ordenes);
}

export async function listarHistorialCanceladoController(_req: Request, res: Response) {
  const ordenes = await service.listarHistorialCancelado();
  return ok(res, ordenes);
}

// Historial separado de propinas — dinero del mesero/personal, exclusivo de
// Root/Super Root (migao.propinas.ver), ver migao.routes.ts.
export async function listarPropinasController(_req: Request, res: Response) {
  const propinas = await service.listarPropinas();
  return ok(res, propinas);
}

// Pendiente de repartir de un método, agrupado por día — para elegir qué
// días concretos entran en el reparto (ver PropinasPage).
export async function listarPendientesPropinasPorDiaController(_req: Request, res: Response) {
  const pendientes = await service.listarPendientesPropinasPorDia();
  return ok(res, pendientes);
}

// Propinas de HOY (efectivo/banco) — cuadro aparte en el resumen de Caja General.
export async function obtenerPropinasDeHoyController(_req: Request, res: Response) {
  const propinas = await service.obtenerPropinasDeHoy();
  return ok(res, propinas);
}

// Reparte (liquida) las propinas pendientes de un método — efectivo y banco
// por separado, ver migao.service.ts::repartirPropinas.
export async function repartirPropinasController(req: Request, res: Response) {
  const data = repartirPropinasSchema.parse(req.body);
  const liquidacion = await service.repartirPropinas(req.auth!.usuarioId, data);
  return ok(res, liquidacion);
}

// Historial de a quién se le entregó cuánto — mismo permiso que ver el
// historial general de propinas.
export async function listarEntregasPropinasController(_req: Request, res: Response) {
  const entregas = await service.listarEntregasPropinas();
  return ok(res, entregas);
}

export async function obtenerResumenDiarioIngresosController(_req: Request, res: Response) {
  const dias = await service.obtenerResumenDiarioIngresos();
  return ok(res, dias);
}

export async function crearOrdenController(req: Request, res: Response) {
  const data = crearOrdenSchema.parse(req.body);
  // Guarda del lado del servidor (revisión final, Fix 2): esta ruta pública
  // nunca abre la mesa de un taller (su orden se abre desde el módulo
  // Talleres, llamando a service.crearOrden directo, sin pasar por este
  // controller) ni una mesa ya desactivada (p. ej. la de un taller ya
  // cerrado y liquidado — ver talleres.service.ts::cerrarTaller). Cierra el
  // hueco de "escribir a mano el número TLR- de una mesa" para cualquier
  // camino que llegue a esta ruta, sin importar el permiso que tenga.
  const mesa = await service.resolverMesaPorNumero(data.mesaNumero, data.piso);
  if (mesa.es_taller) {
    throw Errors.conflict("Esta es la mesa de un taller — se abre desde el módulo de Talleres, no aquí");
  }
  if (!mesa.activo) {
    throw Errors.conflict("Esta mesa está desactivada");
  }
  const orden = await service.crearOrden(req.auth!.usuarioId, req.auth!.rolIds, data);
  return created(res, orden);
}

export async function agregarItemController(req: Request, res: Response) {
  const data = agregarItemSchema.parse(req.body);
  const item = await service.agregarItem(req.params.id, data, req.auth!.usuarioId);
  return created(res, item);
}

export async function listarProductosParaLlevarController(_req: Request, res: Response) {
  const productos = await service.listarProductosParaLlevar();
  return ok(res, productos);
}

export async function agregarCargoParaLlevarController(req: Request, res: Response) {
  const data = agregarItemSchema.parse(req.body);
  const item = await service.agregarCargoParaLlevar(req.params.id, data, req.auth!.usuarioId);
  return created(res, item);
}

export async function editarItemController(req: Request, res: Response) {
  const data = editarItemSchema.parse(req.body);
  const item = await service.editarItem(req.params.id, data, req.auth!.usuarioId);
  return ok(res, item);
}

export async function cambiarMesaController(req: Request, res: Response) {
  const data = cambiarMesaSchema.parse(req.body);
  const orden = await service.cambiarMesaOrden(req.params.id, req.auth!.rolIds, data);
  return ok(res, orden);
}

export async function editarNombreOrdenController(req: Request, res: Response) {
  const data = editarNombreOrdenSchema.parse(req.body);
  const orden = await service.editarNombreOrden(req.params.id, data);
  return ok(res, orden);
}

export async function listarProductosController(_req: Request, res: Response) {
  const productos = await service.listarProductos();
  return ok(res, productos);
}

export async function listarProductosCotizablesController(_req: Request, res: Response) {
  const productos = await service.listarProductosCotizables();
  return ok(res, productos);
}

export async function crearProductoController(req: Request, res: Response) {
  const data = crearProductoSchema.parse(req.body);
  const producto = await service.crearProducto(data);
  return created(res, producto);
}

export async function listarProductosAdminController(_req: Request, res: Response) {
  const productos = await service.listarProductosAdmin();
  return ok(res, productos);
}

export async function editarProductoController(req: Request, res: Response) {
  const data = editarProductoSchema.parse(req.body);
  const producto = await service.editarProducto(req.params.id, data);
  return ok(res, producto);
}

export async function listarGruposOpcionesController(_req: Request, res: Response) {
  const grupos = await service.listarGruposOpciones();
  return ok(res, grupos);
}

export async function crearGrupoOpcionesController(req: Request, res: Response) {
  const data = grupoOpcionSchema.parse(req.body);
  const grupo = await service.crearGrupoOpciones(data);
  return created(res, grupo);
}

export async function editarGrupoOpcionesController(req: Request, res: Response) {
  const data = grupoOpcionSchema.parse(req.body);
  const grupo = await service.editarGrupoOpciones(req.params.id, data);
  return ok(res, grupo);
}

export async function eliminarGrupoOpcionesController(req: Request, res: Response) {
  await service.desactivarGrupoOpciones(req.params.id);
  return ok(res, { eliminado: true });
}

export async function obtenerGruposDeProductoController(req: Request, res: Response) {
  const grupoIds = await service.obtenerGruposDeProducto(req.params.id);
  return ok(res, grupoIds);
}

export async function guardarGruposDeProductoController(req: Request, res: Response) {
  const data = asignarGruposProductoSchema.parse(req.body);
  await service.guardarGruposDeProducto(req.params.id, data);
  return ok(res, { guardado: true });
}

export async function subirImagenProductoController(req: Request, res: Response) {
  if (!req.file) throw Errors.badRequest("Falta el archivo de imagen");
  const imagenUrl = rutaPublicaImagen("productos", req.file.filename);
  const producto = await service.actualizarImagenProducto(req.params.id, imagenUrl);
  return ok(res, producto);
}

export async function obtenerDetalleOrdenController(req: Request, res: Response) {
  const detalle = await service.obtenerDetalleOrden(req.params.id);
  return ok(res, detalle);
}

export async function cerrarOrdenController(req: Request, res: Response) {
  const data = cerrarOrdenSchema.parse(req.body);
  const resultado = await service.cerrarOrden(req.params.id, data, req.auth!.usuarioId, req.auth!.rolIds);
  return ok(res, resultado);
}

export async function confirmarEntregaDomicilioController(req: Request, res: Response) {
  const resultado = await service.confirmarEntregaDomicilio(req.params.id);
  return ok(res, resultado);
}

export async function pagarItemsController(req: Request, res: Response) {
  const data = pagarItemsSchema.parse(req.body);
  const resultado = await service.pagarItems(req.params.id, data, req.auth!.usuarioId);
  return ok(res, resultado);
}

export async function iniciarCobroController(req: Request, res: Response) {
  const data = iniciarCobroSchema.parse(req.body);
  const cuenta = await service.iniciarCobro(req.params.id, data, req.auth!.usuarioId);
  return ok(res, cuenta);
}

export async function obtenerCuentaController(req: Request, res: Response) {
  const cuenta = await service.obtenerCuenta(req.params.id);
  return ok(res, cuenta);
}

export async function cerrarCobroAdministrativoController(req: Request, res: Response) {
  const data = cerrarCobroAdministrativoSchema.parse(req.body);
  const cuenta = await service.cerrarCobroAdministrativo(req.params.id, data, req.auth!.usuarioId, req.auth!.rolIds);
  return ok(res, cuenta);
}

export async function registrarAbonoController(req: Request, res: Response) {
  const data = registrarAbonoSchema.parse(req.body);
  const cuenta = await service.registrarAbono(req.params.parteId, data, req.auth!.usuarioId);
  return ok(res, cuenta);
}

// Puerta 1 de la venta combinada mesa + Con Sentido — ver
// docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md.
export async function vincularCarritoTiendaController(req: Request, res: Response) {
  const data = vincularCarritoTiendaSchema.parse(req.body);
  const resultado = await conSentidoService.vincularCarritoTienda(req.params.parteId, data, req.auth!.usuarioId);
  return ok(res, resultado);
}

// Quita del todo el carrito de tienda de una parte (corregir un error o el
// cliente cambia de opinión) — no borra la mesa, solo el vínculo con la
// tienda. Mismo permiso que vincular/editar.
export async function quitarCarritoTiendaController(req: Request, res: Response) {
  await conSentidoService.quitarCarritoTienda(req.params.parteId, req.auth!.usuarioId);
  return ok(res, { ok: true });
}

// El Cajero tiene con_sentido.ventas.vincular_mesa pero NO con_sentido.ventas.ver
// — por eso la factura del carrito de tienda se reimprime desde esta ruta de
// Migao (mismo permiso que vincular), no desde GET /con-sentido/ventas/:id/factura.
export async function obtenerFacturaTiendaDeParteController(req: Request, res: Response) {
  const carrito = await conSentidoRepo.getCarritoTiendaPorParte(req.params.parteId);
  if (!carrito) throw Errors.notFound("Esta parte no tiene un carrito de tienda vinculado");
  const factura = await conSentidoService.obtenerFacturaVenta(carrito.ventaId);
  return ok(res, factura);
}

export async function cancelarOrdenController(req: Request, res: Response) {
  const orden = await service.cancelarOrden(req.params.id, req.auth!.usuarioId);
  return ok(res, orden);
}

export async function resetearOrdenesController(req: Request, res: Response) {
  resetearOrdenesSchema.parse(req.body);
  const resultado = await service.resetearOrdenes();
  return ok(res, resultado);
}

export async function reiniciarTodoController(req: Request, res: Response) {
  reiniciarTodoSchema.parse(req.body);
  const resultado = await service.reiniciarTodo();
  return ok(res, resultado);
}

export async function listarColaDeCocinaController(_req: Request, res: Response) {
  const items = await service.listarColaDeCocina();
  return ok(res, items);
}

export async function listarHistorialDespachadosController(_req: Request, res: Response) {
  const items = await service.listarHistorialDespachados();
  return ok(res, items);
}

export async function empezarPrepararController(req: Request, res: Response) {
  const items = await service.empezarPreparar(req.params.id, req.auth!.usuarioId);
  return ok(res, items);
}

export async function marcarCheckItemController(req: Request, res: Response) {
  const data = checkItemSchema.parse(req.body);
  const item = await service.marcarCheckItem(req.params.id, data);
  return ok(res, item);
}

export async function marcarOrdenListaController(req: Request, res: Response) {
  const resultado = await service.marcarOrdenLista(req.params.id, req.auth!.usuarioId);
  return ok(res, resultado);
}

export async function listarItemsActivosController(_req: Request, res: Response) {
  const items = await service.listarItemsActivos();
  return ok(res, items);
}

export async function entregarItemController(req: Request, res: Response) {
  const item = await service.entregarItem(req.params.id, req.auth!.usuarioId);
  return ok(res, item);
}

export async function obtenerFacturaOrdenController(req: Request, res: Response) {
  const factura = await service.obtenerFacturaOrden(req.params.id);
  return ok(res, factura);
}

// Reimprimir desde Caja General: ahí los movimientos guardan venta_id, no
// orden_id (ver migao.service.ts::obtenerFacturaVenta).
export async function obtenerFacturaVentaController(req: Request, res: Response) {
  const factura = await service.obtenerFacturaVenta(req.params.id);
  return ok(res, factura);
}

export async function crearCotizacionController(req: Request, res: Response) {
  const data = crearCotizacionSchema.parse(req.body);
  const cotizacion = await service.crearCotizacion(req.auth!.usuarioId, data);
  return created(res, cotizacion);
}

export async function editarCotizacionController(req: Request, res: Response) {
  const data = crearCotizacionSchema.parse(req.body);
  const cotizacion = await service.editarCotizacion(req.params.id, data);
  return ok(res, cotizacion);
}

export async function listarCotizacionesController(_req: Request, res: Response) {
  const cotizaciones = await service.listarCotizaciones();
  return ok(res, cotizaciones);
}

export async function obtenerCotizacionController(req: Request, res: Response) {
  const cotizacion = await service.obtenerCotizacion(req.params.id);
  return ok(res, cotizacion);
}

export async function eliminarCotizacionController(req: Request, res: Response) {
  const resultado = await service.eliminarCotizacion(req.params.id);
  return ok(res, resultado);
}

export async function marcarCotizacionFacturadaController(req: Request, res: Response) {
  const { ventaId } = marcarCotizacionFacturadaSchema.parse(req.body);
  const cotizacion = await service.marcarCotizacionFacturada(req.params.id, ventaId);
  return ok(res, cotizacion);
}
