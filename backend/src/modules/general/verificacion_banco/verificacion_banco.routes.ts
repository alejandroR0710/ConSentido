import { Request, Response, Router } from "express";
import { z } from "zod";
import { pool } from "../../../shared/db/pool";
import { authMiddleware } from "../../../shared/middlewares/auth.middleware";
import { requirePermission } from "../../../shared/middlewares/rbac.middleware";
import { asyncHandler } from "../../../shared/utils/async-handler";
import { Errors } from "../../../shared/utils/app-error";
import { ok } from "../../../shared/utils/response";
import { agruparCobros } from "./emparejamiento";
import { revisarGmailAhora } from "./script_gmail";
import { liberarPagosDeRegistrados, pendienteDePago } from "./pendientes.repository";
import * as repo from "./verificacion_banco.repository";
import { avisarVerificacionManual, calcularEstado } from "./verificacion_banco.service";

const ids = z.array(z.number().int().positive()).min(1).max(100);
const vincularSchema = z.object({ pagoId: z.number().int().positive(), movimientoIds: ids });
const desvincularSchema = z.object({ movimientoId: z.number().int().positive() });
const manualSchema = z.object({ movimientoId: z.number().int().positive(), motivo: z.string().trim().min(3).max(200) });
const descartarSchema = z.object({ pagoId: z.number().int().positive(), motivo: z.string().trim().min(3).max(200) });

const centavos = (n: number) => Math.round(n * 100);

export const verificacionBancoRouter = Router();
verificacionBancoRouter.use(authMiddleware);

verificacionBancoRouter.get(
  "/estado",
  requirePermission("general.caja.ver"),
  asyncHandler(async (_req: Request, res: Response) => {
    ok(res, await calcularEstado());
  }),
);

verificacionBancoRouter.post(
  "/revisar",
  requirePermission("general.caja.ver"),
  asyncHandler(async (_req: Request, res: Response) => {
    await revisarGmailAhora();
    ok(res, await calcularEstado());
  }),
);

verificacionBancoRouter.post(
  "/vincular",
  requirePermission("general.caja.verificar_banco"),
  asyncHandler(async (req: Request, res: Response) => {
    const { pagoId, movimientoIds } = vincularSchema.parse(req.body);
    const usuarioId = req.auth!.usuarioId;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const pago = await repo.saldoDePagoBloqueado(client, pagoId);
      if (!pago) throw Errors.notFound("Pago no encontrado");
      if (pago.descartado) throw Errors.badRequest("Ese pago fue descartado");
      // Un pago apartado por un cobro pendiente es de ese cobro (o guarda su propina): no se usa en otro.
      if (await pendienteDePago(client, pagoId)) throw Errors.conflict("Ese pago está apartado para un cobro pendiente");
      const filas = await repo.filasDeCobros(client, movimientoIds);
      if (filas.length === 0) throw Errors.notFound("Cobro no encontrado");
      if (filas.some((f) => f.pagoId != null)) throw Errors.badRequest("Ese cobro ya tiene un pago vinculado");
      const total = filas.reduce((s, f) => s + centavos(f.monto), 0);
      if (total > centavos(pago.saldo)) throw Errors.badRequest("El monto supera lo que queda libre de este pago");
      await repo.crearVinculos(client, pagoId, filas, usuarioId);
      // Vincular a mano vale aunque antes se hubiera desvinculado este mismo par.
      await repo.borrarExclusiones(client, filas.map((f) => f.id), pagoId);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    ok(res, await calcularEstado());
  }),
);

verificacionBancoRouter.post(
  "/desvincular",
  requirePermission("general.caja.verificar_banco"),
  asyncHandler(async (req: Request, res: Response) => {
    const { movimientoId } = desvincularSchema.parse(req.body);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const filas = await repo.filasDeCobros(client, [movimientoId]);
      const movIds = filas.map((f) => f.id);
      const pagoIds = await repo.borrarVinculoDeCobro(client, movIds);
      // Sin esto el emparejamiento automático volvería a unir el mismo par en la siguiente consulta.
      await repo.excluirPares(client, movIds, pagoIds);
      // Un cobro registrado desde un pendiente suelta el apartado del pago (si no, nunca quedaría libre).
      await liberarPagosDeRegistrados(client, pagoIds);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    ok(res, await calcularEstado());
  }),
);

verificacionBancoRouter.post(
  "/manual",
  requirePermission("general.caja.verificar_banco"),
  asyncHandler(async (req: Request, res: Response) => {
    const { movimientoId, motivo } = manualSchema.parse(req.body);
    const usuarioId = req.auth!.usuarioId;
    const client = await pool.connect();
    let cobro;
    try {
      await client.query("BEGIN");
      const filas = await repo.filasDeCobros(client, [movimientoId]);
      if (filas.length === 0) throw Errors.notFound("Cobro no encontrado");
      cobro = agruparCobros(filas)[0];
      await repo.marcarManual(client, filas.map((f) => f.id), usuarioId, motivo);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await avisarVerificacionManual(cobro.clave, await repo.nombreDeUsuario(usuarioId), cobro.monto, motivo);
    ok(res, await calcularEstado());
  }),
);

verificacionBancoRouter.post(
  "/descartar",
  requirePermission("general.caja.verificar_banco"),
  asyncHandler(async (req: Request, res: Response) => {
    const { pagoId, motivo } = descartarSchema.parse(req.body);
    if ((await repo.obtenerPagos([pagoId])).length === 0) throw Errors.notFound("Pago no encontrado");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await repo.descartarPago(pagoId, req.auth!.usuarioId, motivo, client);
      await liberarPagosDeRegistrados(client, [pagoId]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    ok(res, await calcularEstado());
  }),
);
