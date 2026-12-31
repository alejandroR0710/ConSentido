import { Router } from "express";
import { authMiddleware } from "../../shared/middlewares/auth.middleware";
import { requireAnyPermission, requirePermission } from "../../shared/middlewares/rbac.middleware";
import { asyncHandler } from "../../shared/utils/async-handler";
import {
  abrirMesaController,
  agregarConsumoController,
  agregarParticipanteController,
  cancelarReservaController,
  cerrarTallerController,
  cobrarSaldoController,
  crearReservaController,
  eliminarParticipanteController,
  listarReservasController,
  obtenerFacturaController,
  obtenerReservaController,
} from "./talleres.controller";

export const talleresRouter = Router();

talleresRouter.use(authMiddleware);

talleresRouter.post("/reservas", requirePermission("talleres.reservas.crear"), asyncHandler(crearReservaController));
talleresRouter.get("/reservas", requirePermission("talleres.reservas.ver"), asyncHandler(listarReservasController));
talleresRouter.get(
  "/reservas/:id",
  requirePermission("talleres.reservas.ver"),
  asyncHandler(obtenerReservaController),
);
talleresRouter.post(
  "/reservas/:id/cobrar-saldo",
  requirePermission("talleres.reservas.cobrar_saldo"),
  asyncHandler(cobrarSaldoController),
);
talleresRouter.post(
  "/reservas/:id/cerrar",
  requirePermission("talleres.reservas.cerrar"),
  asyncHandler(cerrarTallerController),
);
// El cliente avisó que ya no va — permiso dedicado (ver la migración
// 2026-12-03_talleres_cancelar_reserva.sql), distinto de 'cerrar' porque es
// la acción contraria: reversa el dinero ya cobrado en vez de liquidarlo.
talleresRouter.post(
  "/reservas/:id/cancelar",
  requirePermission("talleres.reservas.cancelar"),
  asyncHandler(cancelarReservaController),
);
// Editor de participantes del detalle (Tarea 10) — mismo permiso que crear la
// reserva (talleres.reservas.crear): agregar/quitar un nombre de la lista no
// mueve dinero, pero es la misma acción de "completar los datos de la
// reserva" que ya cubre ese permiso al crearla.
talleresRouter.post(
  "/reservas/:id/participantes",
  requirePermission("talleres.reservas.crear"),
  asyncHandler(agregarParticipanteController),
);
talleresRouter.delete(
  "/reservas/:id/participantes/:participanteId",
  requirePermission("talleres.reservas.crear"),
  asyncHandler(eliminarParticipanteController),
);

// Fix 2 (revisión final): abrir/usar la mesa dedicada de la reserva, sin
// pasar por las rutas de Migao ni sus permisos `migao.ordenes.*` — permiso
// dedicado (`talleres.reservas.usar_mesa`, ver la migración
// 2026-12-01_talleres_usar_mesa.sql) en vez de reusar `talleres.reservas.
// crear`: es una acción distinta (operar la mesa de una reserva YA creada),
// no "completar los datos de la reserva".
talleresRouter.post(
  "/reservas/:id/abrir-mesa",
  requirePermission("talleres.reservas.usar_mesa"),
  asyncHandler(abrirMesaController),
);
talleresRouter.post(
  "/reservas/:id/consumo",
  requirePermission("talleres.reservas.usar_mesa"),
  asyncHandler(agregarConsumoController),
);

// Factura de la reserva (abono + saldo) — mismo permiso que ver el detalle
// (es una lectura más, no una acción nueva), o el del rol "Consulta
// financiera" (ver con_sentido.routes.ts, mismo motivo: ese rol no entra al
// módulo de Talleres, pero sí necesita el botón "Ver factura" de las filas
// de taller en su propio reporte de Ventas).
talleresRouter.get(
  "/reservas/:id/factura",
  requireAnyPermission("talleres.reservas.ver", "general.reportes_financieros.ver"),
  asyncHandler(obtenerFacturaController),
);
