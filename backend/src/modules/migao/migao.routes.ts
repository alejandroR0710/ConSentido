import { Router } from "express";
import { authMiddleware } from "../../shared/middlewares/auth.middleware";
import { requireAnyPermission, requirePermission } from "../../shared/middlewares/rbac.middleware";
import { crearUploaderImagen } from "../../shared/middlewares/upload.middleware";
import { asyncHandler } from "../../shared/utils/async-handler";
import {
  crearCategoriaInventarioController,
  crearInventarioProductoController,
  editarInventarioProductoController,
  eliminarInventarioProductoController,
  guardarIngredientesProductoController,
  listarCategoriasInventarioController,
  listarConsumoInventarioController,
  listarInventarioController,
  listarMovimientosGlobalInventarioController,
  listarMovimientosInventarioController,
  obtenerIngredientesProductoController,
  registrarMovimientoInventarioController,
} from "./inventario.controller";
import {
  agregarCargoParaLlevarController,
  agregarItemController,
  cambiarMesaController,
  editarNombreOrdenController,
  cancelarOrdenController,
  cerrarOrdenController,
  confirmarEntregaDomicilioController,
  crearCategoriaController,
  crearCotizacionController,
  crearMesaController,
  crearGrupoOpcionesController,
  crearOrdenController,
  crearProductoController,
  editarGrupoOpcionesController,
  editarItemController,
  editarCotizacionController,
  editarMesaController,
  editarProductoController,
  eliminarCotizacionController,
  eliminarGrupoOpcionesController,
  eliminarMesaController,
  empezarPrepararController,
  entregarItemController,
  guardarGruposDeProductoController,
  iniciarCobroController,
  listarCategoriasController,
  listarColaDeCocinaController,
  listarCotizacionesController,
  listarEntregasPropinasController,
  listarGruposOpcionesController,
  listarHistorialAdministrativoController,
  listarHistorialCanceladoController,
  listarHistorialDespachadosController,
  listarHistorialOrdenesController,
  listarHistorialPropioController,
  listarItemsActivosController,
  listarMesasController,
  listarOrdenesAbiertasController,
  listarPendientesPropinasPorDiaController,
  listarProductosAdminController,
  listarProductosController,
  listarProductosCotizablesController,
  listarProductosParaLlevarController,
  listarPropinasController,
  marcarCheckItemController,
  marcarCotizacionFacturadaController,
  marcarOrdenListaController,
  moverMesaController,
  obtenerCotizacionController,
  obtenerCuentaController,
  obtenerDetalleOrdenController,
  obtenerFacturaOrdenController,
  obtenerFacturaTiendaDeParteController,
  obtenerFacturaVentaController,
  obtenerGruposDeProductoController,
  obtenerPropinasDeHoyController,
  obtenerResumenDiarioIngresosController,
  pagarItemsController,
  quitarCarritoTiendaController,
  cerrarCobroAdministrativoController,
  registrarAbonoController,
  reiniciarTodoController,
  repartirPropinasController,
  resetearOrdenesController,
  subirImagenProductoController,
  vincularCarritoTiendaController,
} from "./migao.controller";
import {
  obtenerAmasijosController,
  obtenerBasesController,
  obtenerRecomendacionesController,
  prepararBaseController,
  prepararRecomendadoController,
  obtenerRecetasController,
  crearRecetaLineaController,
  actualizarRecetaLineaController,
  eliminarRecetaLineaController,
} from "./amasijos.controller";

export const migaoRouter = Router();
const subirImagenProducto = crearUploaderImagen("productos");

migaoRouter.use(authMiddleware);

migaoRouter.get("/mesas", requirePermission("migao.mesas.ver"), asyncHandler(listarMesasController));
migaoRouter.post("/mesas", requirePermission("migao.mesas.administrar"), asyncHandler(crearMesaController));
migaoRouter.patch("/mesas/:id", requirePermission("migao.mesas.administrar"), asyncHandler(editarMesaController));
migaoRouter.patch(
  "/mesas/:id/posicion",
  requirePermission("migao.mesas.administrar"),
  asyncHandler(moverMesaController),
);
migaoRouter.delete("/mesas/:id", requirePermission("migao.mesas.administrar"), asyncHandler(eliminarMesaController));
// Ver el catálogo es un permiso propio (migao.productos.ver): lo necesita el mesero
// para buscar productos al armar un pedido, y también el Administrador del menú,
// que no necesariamente tiene acceso a órdenes.
migaoRouter.get("/productos", requirePermission("migao.productos.ver"), asyncHandler(listarProductosController));
migaoRouter.post("/productos", requirePermission("migao.productos.crear"), asyncHandler(crearProductoController));
// El Cajero no tiene migao.productos.ver (no ve el catálogo completo): esta
// lista está acotada a los productos marcados "para llevar", lo único que
// puede agregar a una orden desde cobro (ver agregarCargoParaLlevar).
migaoRouter.get(
  "/productos/para-llevar",
  requirePermission("migao.ordenes.agregar_para_llevar"),
  asyncHandler(listarProductosParaLlevarController),
);
// Categorías del menú (ej. Migaos, Bebidas calientes, Postres): el Administrador las
// crea sobre la marcha al armar el menú, igual que las categorías de gasto en Caja.
migaoRouter.get("/categorias", requirePermission("migao.productos.ver"), asyncHandler(listarCategoriasController));
migaoRouter.post("/categorias", requirePermission("migao.productos.crear"), asyncHandler(crearCategoriaController));
// Listado completo (incluye inactivos) para la pantalla de administración del menú.
migaoRouter.get(
  "/productos/admin",
  requirePermission("migao.productos.editar"),
  asyncHandler(listarProductosAdminController),
);
// Editar o "eliminar" (desactivar, activo:false) un producto — nunca se borra
// físicamente porque puede estar referenciado por órdenes/ventas ya cerradas.
migaoRouter.patch(
  "/productos/:id",
  requirePermission("migao.productos.editar"),
  asyncHandler(editarProductoController),
);
migaoRouter.post(
  "/productos/:id/imagen",
  requirePermission("migao.productos.editar"),
  subirImagenProducto.single("imagen"),
  asyncHandler(subirImagenProductoController),
);
// Receta del producto (qué ingredientes de migao_inventario_productos
// consume por cada unidad vendida) — mismos permisos que el producto en sí.
migaoRouter.get(
  "/productos/:id/ingredientes",
  requirePermission("migao.productos.ver"),
  asyncHandler(obtenerIngredientesProductoController),
);
migaoRouter.put(
  "/productos/:id/ingredientes",
  requirePermission("migao.productos.editar"),
  asyncHandler(guardarIngredientesProductoController),
);
// Catálogo reutilizable de grupos de variantes/adicionales (ej. "Sabores de
// helado") — mismos permisos que el catálogo de productos (spec 2026-12-13).
migaoRouter.get(
  "/grupos-opciones",
  requirePermission("migao.productos.ver"),
  asyncHandler(listarGruposOpcionesController),
);
migaoRouter.post(
  "/grupos-opciones",
  requirePermission("migao.productos.crear"),
  asyncHandler(crearGrupoOpcionesController),
);
migaoRouter.patch(
  "/grupos-opciones/:id",
  requirePermission("migao.productos.editar"),
  asyncHandler(editarGrupoOpcionesController),
);
migaoRouter.delete(
  "/grupos-opciones/:id",
  requirePermission("migao.productos.editar"),
  asyncHandler(eliminarGrupoOpcionesController),
);
// Qué grupos (ya existentes en el catálogo) aplican a un producto — igual
// patrón que la receta de ingredientes (GET trae lo asignado, PUT reemplaza).
migaoRouter.get(
  "/productos/:id/grupos-opciones",
  requirePermission("migao.productos.ver"),
  asyncHandler(obtenerGruposDeProductoController),
);
migaoRouter.put(
  "/productos/:id/grupos-opciones",
  requirePermission("migao.productos.editar"),
  asyncHandler(guardarGruposDeProductoController),
);
migaoRouter.get("/ordenes", requirePermission("migao.ordenes.ver"), asyncHandler(listarOrdenesAbiertasController));
migaoRouter.post("/ordenes", requirePermission("migao.ordenes.crear"), asyncHandler(crearOrdenController));
// Registrado antes de /ordenes/:id: si no, Express interpretaría "historial" como un id.
migaoRouter.get(
  "/ordenes/historial",
  requirePermission("migao.ordenes.ver"),
  asyncHandler(listarHistorialOrdenesController),
);
// "Mi historial": el mesero solo ve las órdenes que él mismo creó y que ya
// Caja cerró o canceló (mientras siguen abiertas no aparecen acá, solo en la
// lista activa normal).
migaoRouter.get(
  "/ordenes/historial-propio",
  requirePermission("migao.ordenes.ver"),
  asyncHandler(listarHistorialPropioController),
);
// Historial separado de cuentas pagadas "administrativo" — exclusivo de
// Root/Super Root, registrado antes de /ordenes/:id por el mismo motivo que
// /ordenes/historial.
migaoRouter.get(
  "/ordenes/historial-administrativo",
  requirePermission("migao.ordenes.pago_administrativo"),
  asyncHandler(listarHistorialAdministrativoController),
);
// Historial separado de órdenes canceladas — mismo permiso que el historial
// normal, registrado antes de /ordenes/:id por el mismo motivo de arriba.
migaoRouter.get(
  "/ordenes/historial-cancelado",
  requirePermission("migao.ordenes.ver"),
  asyncHandler(listarHistorialCanceladoController),
);
// Historial separado de propinas — dinero del mesero/personal, exclusivo de
// Root/Super Root.
migaoRouter.get("/propinas", requirePermission("migao.propinas.ver"), asyncHandler(listarPropinasController));
// Pendiente de un método agrupado por día, para elegir qué días concretos
// entran en el reparto — registrada antes de /propinas/:id (no existe esa
// ruta hoy, pero mismo criterio que el resto del archivo).
migaoRouter.get(
  "/propinas/pendientes-por-dia",
  requirePermission("migao.propinas.ver"),
  asyncHandler(listarPendientesPropinasPorDiaController),
);
// Propinas de HOY (efectivo/banco) — cuadro aparte en el resumen de Caja
// General. A diferencia de lo de arriba, con permiso de Caja (no exclusivo
// de Root/Super Root): el Cajero también necesita verlo ahí.
migaoRouter.get(
  "/propinas/hoy",
  requirePermission("general.caja.ver"),
  asyncHandler(obtenerPropinasDeHoyController),
);
// Repartir (liquidar) las propinas pendientes de un método — mismo permiso
// que ver el historial, ya que esta pantalla ya es exclusiva de Root/Super Root.
migaoRouter.post(
  "/propinas/repartir",
  requirePermission("migao.propinas.ver"),
  asyncHandler(repartirPropinasController),
);
// Historial de a quién se le entregó cuánto — mismo permiso que ver propinas.
migaoRouter.get(
  "/propinas/entregas",
  requirePermission("migao.propinas.ver"),
  asyncHandler(listarEntregasPropinasController),
);
// Subtotal por día y método de pago (efectivo/banco), para agrupar el
// historial de órdenes por día — mismo permiso que ver el historial.
migaoRouter.get(
  "/ordenes/historial-resumen-diario",
  requirePermission("migao.ordenes.ver"),
  asyncHandler(obtenerResumenDiarioIngresosController),
);
migaoRouter.get("/ordenes/:id", requirePermission("migao.ordenes.ver"), asyncHandler(obtenerDetalleOrdenController));
// Factura imprimible de una orden ya cobrada — mismo permiso que ver el
// detalle/historial (cualquiera que ve la orden puede reimprimir su factura).
migaoRouter.get(
  "/ordenes/:id/factura",
  requirePermission("migao.ordenes.ver"),
  asyncHandler(obtenerFacturaOrdenController),
);
// Reimprimir desde Caja General → Historial: ahí cada movimiento guarda el
// venta_id (referencia_id), no el orden_id — ver migao.service.ts::obtenerFacturaVenta.
// También accesible con solo el permiso del rol "Consulta financiera" (ver
// con_sentido.routes.ts, mismo motivo: ese rol no tiene migao.ordenes.ver,
// pero sí necesita el botón "Ver factura" de su propio reporte de Migao).
migaoRouter.get(
  "/ventas/:id/factura",
  requireAnyPermission("migao.ordenes.ver", "general.reportes_financieros.ver"),
  asyncHandler(obtenerFacturaVentaController),
);
// El mesero cambia la mesa de una orden abierta (ej. los comensales se
// cambiaron de mesa a mitad del pedido).
migaoRouter.patch(
  "/ordenes/:id/mesa",
  requirePermission("migao.ordenes.cambiar_mesa"),
  asyncHandler(cambiarMesaController),
);
// Ponerle/cambiarle/borrarle el nombre a una cuenta (ej. "Cumpleaños de
// Juan") sin necesitar el permiso de cambiar mesa — así Caja Migao también
// puede hacerlo, no solo el mesero.
migaoRouter.patch(
  "/ordenes/:id/nombre",
  requirePermission("migao.ordenes.editar_nombre"),
  asyncHandler(editarNombreOrdenController),
);
migaoRouter.post(
  "/ordenes/:id/items",
  requirePermission("migao.ordenes.agregar_item"),
  asyncHandler(agregarItemController),
);
// Vía acotada para que el Cajero cobre envases/cargos "para llevar" sin darle
// el permiso general de agregar cualquier producto (ver agregarCargoParaLlevar
// en migao.service.ts: rechaza cualquier producto que no esté marcado así).
migaoRouter.post(
  "/ordenes/:id/items/para-llevar",
  requirePermission("migao.ordenes.agregar_para_llevar"),
  asyncHandler(agregarCargoParaLlevarController),
);
// Ítems activos (pendiente/preparando/listo) de todas las órdenes: el mesero hace
// polling de esto para notificarse con sonido cuando cocina avanza un ítem.
migaoRouter.get("/items/activos", requirePermission("migao.ordenes.ver"), asyncHandler(listarItemsActivosController));
// Editar/cancelar un ítem es del Mesero; queda registrado en orden_historial y
// regresa el ítem a "pendiente" para que cocina lo vuelva a ver.
migaoRouter.patch(
  "/items/:id",
  requirePermission("migao.ordenes.editar_item"),
  asyncHandler(editarItemController),
);
// El mesero marca como entregado un ítem que cocina ya dejó listo.
migaoRouter.patch(
  "/items/:id/entregar",
  requirePermission("migao.ordenes.entregar_item"),
  asyncHandler(entregarItemController),
);
// Cerrar la mesa/orden es EXCLUSIVO del Cajero: este permiso solo se asigna a ese rol.
migaoRouter.post(
  "/ordenes/:id/cerrar",
  requirePermission("migao.ordenes.cerrar"),
  asyncHandler(cerrarOrdenController),
);
// Mesa de domicilio ya cobrada (estado 'pendiente_entrega', ver
// cerrarOrdenEstado en el repositorio): Caja confirma que el pedido ya se
// entregó, recién ahí cierra de verdad. Mismo permiso que cerrar la cuenta.
migaoRouter.post(
  "/ordenes/:id/confirmar-entrega",
  requirePermission("migao.ordenes.cerrar"),
  asyncHandler(confirmarEntregaDomicilioController),
);
// Motor nuevo de pagos parciales / cuenta dividida por igual — mismo permiso
// que cerrar la cuenta normal, ya que también involucra cobrar plata real.
// POST inicia el cobro (fija cómo queda partida la cuenta, idempotente);
// GET reabre una orden en 'pagando' con su estado real (partes/pendientes).
migaoRouter.post(
  "/ordenes/:id/cobro",
  requirePermission("migao.ordenes.cerrar"),
  asyncHandler(iniciarCobroController),
);
migaoRouter.get(
  "/ordenes/:id/cobro",
  requirePermission("migao.ordenes.cerrar"),
  asyncHandler(obtenerCuentaController),
);
migaoRouter.post(
  "/cuentas/partes/:parteId/abonos",
  requirePermission("migao.ordenes.cerrar"),
  asyncHandler(registrarAbonoController),
);
// Cierre administrativo del cobro en curso (sin ingreso en Caja General) — el
// permiso de Root/Super Root (migao.ordenes.pago_administrativo) lo valida el
// service, igual que en el cobro simple.
migaoRouter.post(
  "/ordenes/:id/cobro/cerrar-administrativo",
  requirePermission("migao.ordenes.cerrar"),
  asyncHandler(cerrarCobroAdministrativoController),
);
// Venta combinada mesa + Con Sentido (ver
// docs/superpowers/specs/2026-10-19-venta-combinada-mesa-con-sentido-design.md):
// vincula/reemplaza el carrito de productos Con Sentido de esta parte.
migaoRouter.put(
  "/cuentas/partes/:parteId/carrito-tienda",
  requirePermission("con_sentido.ventas.vincular_mesa"),
  asyncHandler(vincularCarritoTiendaController),
);
// Quitar del todo el carrito de tienda vinculado — no borra la mesa, mismo
// permiso que vincular/editar.
migaoRouter.delete(
  "/cuentas/partes/:parteId/carrito-tienda",
  requirePermission("con_sentido.ventas.vincular_mesa"),
  asyncHandler(quitarCarritoTiendaController),
);
// Reimprimir la factura de ese carrito una vez pagado — mismo permiso que
// vincularlo (el Cajero no tiene con_sentido.ventas.ver).
migaoRouter.get(
  "/cuentas/partes/:parteId/factura-tienda",
  requirePermission("con_sentido.ventas.vincular_mesa"),
  asyncHandler(obtenerFacturaTiendaDeParteController),
);
// Cobrar solo ALGUNOS productos de una cuenta que sigue abierta — genera su
// propia factura independiente, la mesa sigue aceptando productos nuevos.
// No se combina con el motor de partes de arriba (ver migao.service.ts::pagarItems).
migaoRouter.post(
  "/ordenes/:id/pagar-items",
  requirePermission("migao.ordenes.cerrar"),
  asyncHandler(pagarItemsController),
);
// Cancelar la orden completa (ej. el cliente ya no quiere pedir) también es del Cajero.
migaoRouter.post(
  "/ordenes/:id/cancelar",
  requirePermission("migao.ordenes.cancelar"),
  asyncHandler(cancelarOrdenController),
);
// Reset exclusivo de Super Root: borra por completo el historial de órdenes.
// Registrado antes de /ordenes/:id para que "reset" no se interprete como un id.
migaoRouter.post(
  "/ordenes/reset",
  requirePermission("migao.ordenes.resetear"),
  asyncHandler(resetearOrdenesController),
);

// Reinicio total exclusivo de Super Root: borra TODO el historial de Migao y
// de Caja General de una sola vez (ver migao.repository.ts::reiniciarTodoCompleto).
migaoRouter.post(
  "/reiniciar-todo",
  requirePermission("general.sistema.reiniciar_todo"),
  asyncHandler(reiniciarTodoController),
);

// Cotizaciones: presupuesto para un cliente ANTES de una orden real — vive
// aparte de ordenes/ventas, propios permisos (también los tiene Cajero).
// Buscador de producto/servicio: combina Migao + Con Sentido + Insumos (a
// diferencia de /productos, que es solo el menú de Migao) — mismo permiso
// que ver cotizaciones, es exclusivo de esa pantalla.
migaoRouter.get(
  "/productos-cotizables",
  requirePermission("migao.cotizaciones.ver"),
  asyncHandler(listarProductosCotizablesController),
);
migaoRouter.get(
  "/cotizaciones",
  requirePermission("migao.cotizaciones.ver"),
  asyncHandler(listarCotizacionesController),
);
migaoRouter.post(
  "/cotizaciones",
  requirePermission("migao.cotizaciones.crear"),
  asyncHandler(crearCotizacionController),
);
migaoRouter.get(
  "/cotizaciones/:id",
  requirePermission("migao.cotizaciones.ver"),
  asyncHandler(obtenerCotizacionController),
);
// Editar reemplaza cliente/nota/ítems por completo — mismo permiso que crear,
// no se justifica un permiso aparte para "modificar antes de imprimir/enviar".
migaoRouter.patch(
  "/cotizaciones/:id",
  requirePermission("migao.cotizaciones.crear"),
  asyncHandler(editarCotizacionController),
);
migaoRouter.delete(
  "/cotizaciones/:id",
  requirePermission("migao.cotizaciones.eliminar"),
  asyncHandler(eliminarCotizacionController),
);
// Se llama justo después de registrar el ingreso en Caja General a partir de
// esta cotización — mismo permiso que crear/editar (no borra ni cobra nada,
// solo deja el rastro de qué venta salió de acá).
migaoRouter.patch(
  "/cotizaciones/:id/facturar",
  requirePermission("migao.cotizaciones.crear"),
  asyncHandler(marcarCotizacionFacturadaController),
);

// Cocina: solo ve la cola de ítems pendientes/en preparación de todas las órdenes.
// No tiene acceso a migao.ordenes.* (no ve cobros ni cierra mesas).
migaoRouter.get("/cocina/items", requirePermission("migao.cocina.ver"), asyncHandler(listarColaDeCocinaController));
// Historial de pedidos ya despachados (listo/servido) — pantalla de consulta, no
// cambia ningún estado.
migaoRouter.get(
  "/cocina/historial",
  requirePermission("migao.cocina.ver"),
  asyncHandler(listarHistorialDespachadosController),
);
// La orden completa pasa a "preparando" de una sola vez (no producto por producto).
migaoRouter.post(
  "/ordenes/:id/empezar-preparar",
  requirePermission("migao.cocina.actualizar_estado"),
  asyncHandler(empezarPrepararController),
);
// Check individual por producto mientras la orden está en preparando.
migaoRouter.patch(
  "/items/:id/check",
  requirePermission("migao.cocina.actualizar_estado"),
  asyncHandler(marcarCheckItemController),
);
// Marcar TODA la orden como lista: el backend valida que todo esté checkeado.
migaoRouter.post(
  "/ordenes/:id/marcar-listo",
  requirePermission("migao.cocina.actualizar_estado"),
  asyncHandler(marcarOrdenListaController),
);

// Inventario de Migao: catálogo de insumos "tal como los entrega el
// proveedor" + stock, ver inventario.service.ts. Administrar (crear/editar
// productos, registrar entradas/ajustes) es de Root/Super Root/Cocina; ver
// también lo tiene Administrador (para elegir ingredientes al armar un
// producto del menú).
migaoRouter.get(
  "/inventario/productos",
  requirePermission("migao.inventario.ver"),
  asyncHandler(listarInventarioController),
);
migaoRouter.get(
  "/inventario/categorias",
  requirePermission("migao.inventario.ver"),
  asyncHandler(listarCategoriasInventarioController),
);
// Historial de salidas (consumo automático por órdenes) — solo lectura,
// mismo permiso que ver el inventario.
migaoRouter.get(
  "/inventario/consumo",
  requirePermission("migao.inventario.ver"),
  asyncHandler(listarConsumoInventarioController),
);
migaoRouter.post(
  "/inventario/categorias",
  requirePermission("migao.inventario.administrar"),
  asyncHandler(crearCategoriaInventarioController),
);
migaoRouter.post(
  "/inventario/productos",
  requirePermission("migao.inventario.administrar"),
  asyncHandler(crearInventarioProductoController),
);
// Editar/eliminar un producto ya creado es distinto de crearlo o registrar
// una entrada (arriba, sigue siendo de Cocina): exclusivo de Root/Super Root.
migaoRouter.patch(
  "/inventario/productos/:id",
  requirePermission("migao.inventario.editar_producto"),
  asyncHandler(editarInventarioProductoController),
);
migaoRouter.delete(
  "/inventario/productos/:id",
  requirePermission("migao.inventario.editar_producto"),
  asyncHandler(eliminarInventarioProductoController),
);
migaoRouter.get(
  "/inventario/productos/:id/movimientos",
  requirePermission("migao.inventario.ver"),
  asyncHandler(listarMovimientosInventarioController),
);
migaoRouter.post(
  "/inventario/movimientos",
  requirePermission("migao.inventario.administrar"),
  asyncHandler(registrarMovimientoInventarioController),
);
// Historial global (todos los productos) de un solo tipo — "entrada" para el
// historial de ingresos, "ajuste" para el de ajustes con motivo. Mismo
// permiso que ver el inventario (es solo lectura, no cambia nada).
migaoRouter.get(
  "/inventario/movimientos",
  requirePermission("migao.inventario.ver"),
  asyncHandler(listarMovimientosGlobalInventarioController),
);

// Amasijos y bases: viven como productos normales del inventario general de
// Migao (arriba) — acá solo la receta de cada base y la recomendación de
// preparación (ver amasijos.service.ts).
migaoRouter.get(
  "/amasijos",
  requirePermission("migao.amasijos.ver"),
  asyncHandler(obtenerAmasijosController),
);
migaoRouter.get(
  "/bases",
  requirePermission("migao.amasijos.ver"),
  asyncHandler(obtenerBasesController),
);

// Recomendación de cuántas bases preparar sin bajar del stock mínimo de
// ningún amasijo que necesiten.
migaoRouter.get(
  "/bases/recomendaciones",
  requirePermission("migao.amasijos.ver"),
  asyncHandler(obtenerRecomendacionesController),
);

// Preparar bases: consume amasijos según receta, da entrada a la base —
// mismos movimientos que cualquier entrada/consumo de inventario.
migaoRouter.post(
  "/bases/preparar",
  requirePermission("migao.amasijos.administrar"),
  asyncHandler(prepararBaseController),
);

// Prepara TODAS las bases recomendadas de una sola vez, en un solo lote
// atómico — evita que preparar una base a mano desactualice la
// recomendación de las demás (comparten el mismo cupo de amasijos).
migaoRouter.post(
  "/bases/preparar-recomendado",
  requirePermission("migao.amasijos.administrar"),
  asyncHandler(prepararRecomendadoController),
);

// Recetas de bases (qué amasijos y cuánto arma cada una)
migaoRouter.get(
  "/recetas",
  requirePermission("migao.amasijos.ver"),
  asyncHandler(obtenerRecetasController),
);
migaoRouter.post(
  "/recetas",
  requirePermission("migao.amasijos.administrar"),
  asyncHandler(crearRecetaLineaController),
);
migaoRouter.patch(
  "/recetas/:id",
  requirePermission("migao.amasijos.administrar"),
  asyncHandler(actualizarRecetaLineaController),
);
migaoRouter.delete(
  "/recetas/:id",
  requirePermission("migao.amasijos.administrar"),
  asyncHandler(eliminarRecetaLineaController),
);
