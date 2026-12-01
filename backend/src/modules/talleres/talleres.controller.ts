import { Request, Response } from "express";
import { created, ok } from "../../shared/utils/response";
import { crearReservaSchema, listarReservasQuerySchema } from "./talleres.schema";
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
