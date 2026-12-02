import { Router } from "express";
import { authMiddleware } from "../../shared/middlewares/auth.middleware";
import { requirePermission } from "../../shared/middlewares/rbac.middleware";
import { asyncHandler } from "../../shared/utils/async-handler";
import {
  agregarParticipanteController,
  cerrarTallerController,
  cobrarSaldoController,
  crearReservaController,
  eliminarParticipanteController,
  listarReservasController,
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
