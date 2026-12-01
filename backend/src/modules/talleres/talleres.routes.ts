import { Router } from "express";
import { authMiddleware } from "../../shared/middlewares/auth.middleware";
import { requirePermission } from "../../shared/middlewares/rbac.middleware";
import { asyncHandler } from "../../shared/utils/async-handler";
import { crearReservaController } from "./talleres.controller";

export const talleresRouter = Router();

talleresRouter.use(authMiddleware);

talleresRouter.post("/reservas", requirePermission("talleres.reservas.crear"), asyncHandler(crearReservaController));
