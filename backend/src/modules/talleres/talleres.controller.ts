import { Request, Response } from "express";
import { created, ok } from "../../shared/utils/response";
import {
  agregarParticipanteSchema,
  cobrarSaldoSchema,
  crearReservaSchema,
  listarReservasQuerySchema,
  participanteIdParamSchema,
} from "./talleres.schema";
import * as service from "./talleres.service";

export async function crearReservaController(req: Request, res: Response) {
  const data = crearReservaSchema.parse(req.body);
  const reserva = await service.crearReserva(data, req.auth!.usuarioId);
  return created(res, reserva);
}

export async function listarReservasController(req: Request, res: Response) {
  const { desde, hasta } = listarReservasQuerySchema.parse(req.query);
  const rango = desde && hasta ? { desde, hasta } : undefined;
  const reservas = await service.listarReservas(rango);
  return ok(res, reservas);
}

export async function obtenerReservaController(req: Request, res: Response) {
  const reserva = await service.obtenerReserva(req.params.id);
  return ok(res, reserva);
}

export async function cobrarSaldoController(req: Request, res: Response) {
  const data = cobrarSaldoSchema.parse(req.body);
  await service.cobrarSaldo(req.params.id, data, req.auth!.usuarioId);
  return ok(res, { ok: true });
}

export async function cerrarTallerController(req: Request, res: Response) {
  await service.cerrarTaller(req.params.id, req.auth!.usuarioId);
  return ok(res, { ok: true });
}

export async function agregarParticipanteController(req: Request, res: Response) {
  const { nombre } = agregarParticipanteSchema.parse(req.body);
  const participante = await service.agregarParticipante(req.params.id, nombre);
  return created(res, participante);
}

export async function eliminarParticipanteController(req: Request, res: Response) {
  const { participanteId } = participanteIdParamSchema.parse(req.params);
  await service.eliminarParticipante(req.params.id, participanteId);
  return ok(res, { eliminado: true });
}
