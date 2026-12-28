import { Request, Response, Router } from "express";
import { authMiddleware } from "../../../shared/middlewares/auth.middleware";
import { requirePermission } from "../../../shared/middlewares/rbac.middleware";
import { asyncHandler } from "../../../shared/utils/async-handler";
import { Errors } from "../../../shared/utils/app-error";
import { created, ok } from "../../../shared/utils/response";
import {
  aprobarPendienteSchema,
  cambiarPagoSchema,
  cancelarPendienteSchema,
  crearPendienteSchema,
  elegirPagoSchema,
  pagosMismoMontoSchema,
} from "./pendientes.schema";
import {
  aprobarPendiente,
  cambiarPagoDeCobro,
  cancelarPendiente,
  crearPendienteService,
  elegirPagoPendiente,
  pagosLibresDePendiente,
  pagosMismoMonto,
  reintentarPendiente,
  vistaDePendiente,
  vistasDePendientesDeUsuario,
} from "./pendientes.service";
import { calcularEstado, emparejarYAvisar, enSerie } from "./verificacion_banco.service";
import { configBancolombia } from "./config";

// Cobros pendientes de verificación: el cobro por banco se guarda sin registrar y se registra solo
// cuando llega el pago de Bancolombia. Montado en /api/v1/caja/cobros-pendientes.
export const cobrosPendientesRouter = Router();
cobrosPendientesRouter.use(authMiddleware);

const auth = (req: Request) => ({ usuarioId: req.auth!.usuarioId, rolIds: req.auth!.rolIds });

function idDe(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw Errors.badRequest("Id de cobro pendiente inválido");
  return id;
}

// Crear: el permiso de registrar de cada tipo lo exige el servicio (caja, Migao o Con Sentido).
// Elegir pago, reintentar y cancelar: quien lo creó o quien tenga general.caja.verificar_banco
// (lo valida el servicio, así la cajera de Con Sentido sin acceso a caja puede manejar el suyo).
// Las acciones sobre un pendiente responden su vista; el frontend refresca el estado completo aparte.
cobrosPendientesRouter.post(
  "/",
  asyncHandler(async (req: Request, res: Response) => {
    const input = crearPendienteSchema.parse(req.body);
    const vista = await crearPendienteService(input, auth(req));
    // Si el pago ya había llegado, se registra de una vez (fuera de la respuesta).
    void emparejarYAvisar().catch((err) => console.error("[verificacion_banco] emparejar tras crear pendiente", err));
    created(res, vista);
  }),
);

// Pendientes del usuario actual (para los chips de la barra): solo requiere sesión, así un vendedor
// sin general.caja.ver también ve los suyos.
cobrosPendientesRouter.get(
  "/mios",
  asyncHandler(async (req: Request, res: Response) => {
    // `activa`: con la verificación apagada los formularios registran normal (sin "listo para verificación").
    ok(res, {
      activa: Boolean(configBancolombia().desde),
      pendientes: await vistasDePendientesDeUsuario(req.auth!.usuarioId, req.query.revisar === "1"),
    });
  }),
);

cobrosPendientesRouter.get(
  "/pagos-mismo-monto",
  requirePermission("general.caja.ver"),
  asyncHandler(async (req: Request, res: Response) => {
    const { movimientoId } = pagosMismoMontoSchema.parse(req.query);
    ok(res, await pagosMismoMonto(movimientoId));
  }),
);

cobrosPendientesRouter.post(
  "/cambiar-pago",
  requirePermission("general.caja.verificar_banco"),
  asyncHandler(async (req: Request, res: Response) => {
    const { movimientoId, pagoId } = cambiarPagoSchema.parse(req.body);
    await enSerie(() => cambiarPagoDeCobro(movimientoId, pagoId, req.auth!.usuarioId));
    ok(res, await calcularEstado());
  }),
);

cobrosPendientesRouter.post(
  "/:id/elegir-pago",
  asyncHandler(async (req: Request, res: Response) => {
    const id = idDe(req);
    const { pagoId } = elegirPagoSchema.parse(req.body);
    await enSerie(() => elegirPagoPendiente(id, pagoId, auth(req)));
    ok(res, await vistaDePendiente(id));
  }),
);

// Pagos libres del mismo valor (ventana del pendiente y últimas 24 h) para elegir a mano.
cobrosPendientesRouter.get(
  "/:id/pagos-24h",
  asyncHandler(async (req: Request, res: Response) => {
    ok(res, await pagosLibresDePendiente(idDe(req), auth(req)));
  }),
);

cobrosPendientesRouter.post(
  "/:id/aprobar",
  requirePermission("general.caja.verificar_banco"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = idDe(req);
    const { motivo } = aprobarPendienteSchema.parse(req.body);
    await enSerie(() => aprobarPendiente(id, motivo, req.auth!.usuarioId));
    ok(res, await vistaDePendiente(id));
  }),
);

cobrosPendientesRouter.post(
  "/:id/reintentar",
  asyncHandler(async (req: Request, res: Response) => {
    const id = idDe(req);
    await enSerie(() => reintentarPendiente(id, auth(req)));
    ok(res, await vistaDePendiente(id));
  }),
);

cobrosPendientesRouter.post(
  "/:id/cancelar",
  asyncHandler(async (req: Request, res: Response) => {
    const id = idDe(req);
    const { motivo } = cancelarPendienteSchema.parse(req.body ?? {});
    await enSerie(() => cancelarPendiente(id, motivo, auth(req)));
    ok(res, await vistaDePendiente(id));
  }),
);
