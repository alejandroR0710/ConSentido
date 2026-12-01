import { Router } from "express";
import { authMiddleware } from "../../shared/middlewares/auth.middleware";
import { requirePermission } from "../../shared/middlewares/rbac.middleware";
import { asyncHandler } from "../../shared/utils/async-handler";
import {
  cerrarTallerController,
  cobrarSaldoController,
  crearReservaController,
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
