import { Router } from "express";
import { authMiddleware } from "../../shared/middlewares/auth.middleware";
import { requireAnyPermission, requirePermission } from "../../shared/middlewares/rbac.middleware";
import { asyncHandler } from "../../shared/utils/async-handler";
import {
  exportarReporteController,
  exportarVentasFinancierasController,
  obtenerCierreCajaController,
  obtenerConciliacionController,
  obtenerGastosController,
  obtenerPrestamosController,
  obtenerResumenController,
  obtenerVentasController,
  obtenerVentasFinancierasController,
  obtenerVentasPorTipoController,
} from "./reportes.controller";

export const reportesRouter = Router();
reportesRouter.use(authMiddleware);

reportesRouter.get(
  "/resumen",
  requirePermission("general.dashboard.analytics.ver"),
  asyncHandler(obtenerResumenController),
);

reportesRouter.get(
  "/ventas",
  requirePermission("general.dashboard.analytics.ver"),
  asyncHandler(obtenerVentasController),
);

reportesRouter.get(
  "/ventas-por-tipo",
  requirePermission("general.dashboard.analytics.ver"),
  asyncHandler(obtenerVentasPorTipoController),
);

reportesRouter.get(
  "/gastos",
  requirePermission("general.dashboard.analytics.ver"),
  asyncHandler(obtenerGastosController),
);

reportesRouter.get(
  "/cierre-caja",
  requirePermission("general.dashboard.analytics.ver"),
  asyncHandler(obtenerCierreCajaController),
);

reportesRouter.get(
  "/prestamos",
  requirePermission("general.dashboard.analytics.ver"),
  asyncHandler(obtenerPrestamosController),
);

reportesRouter.get(
  "/conciliacion",
  requirePermission("general.dashboard.analytics.ver"),
  asyncHandler(obtenerConciliacionController),
);

// "Ventas financieras" (rol Consulta financiera) — rutas propias y
// separadas de `/ventas` y `/:tipo/exportar` de abajo, gateadas también por
// `general.reportes_financieros.ver` (además del permiso de Dashboard
// existente, que Root/Super Root ya tienen) para no tener que ampliar el
// alcance de ninguna ruta del Dashboard completo a este rol nuevo, mucho más
// acotado. Deben declararse ANTES de `/:tipo/exportar` (abajo): Express
// matchea rutas en orden, y "/ventas-financieras/exportar" también calza con
// ese patrón de 2 segmentos `/:tipo/exportar`.
reportesRouter.get(
  "/ventas-financieras",
  requireAnyPermission("general.dashboard.analytics.ver", "general.reportes_financieros.ver"),
  asyncHandler(obtenerVentasFinancierasController),
);

reportesRouter.get(
  "/ventas-financieras/exportar",
  requireAnyPermission("general.dashboard.analytics.ver", "general.reportes_financieros.ver"),
  asyncHandler(exportarVentasFinancierasController),
);

// Task 9 — un único endpoint parametrizado de export a Excel para los 7
// reportes (en vez de 7 rutas `/…/exportar` separadas); `:tipo` se valida
// con `reportesExportarTipoSchema` (Zod enum) dentro del controller, que
// devuelve 400 (VALIDATION_ERROR, ver error-handler.ts) para cualquier valor
// fuera de los 7 slugs soportados. Dos segmentos (`/:tipo/exportar`), nunca
// colisiona con las rutas estáticas de un solo segmento de arriba.
reportesRouter.get(
  "/:tipo/exportar",
  requirePermission("general.dashboard.analytics.ver"),
  asyncHandler(exportarReporteController),
);
