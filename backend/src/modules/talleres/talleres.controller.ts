import { Request, Response } from "express";
import { created } from "../../shared/utils/response";
import { crearReservaSchema } from "./talleres.schema";
import * as service from "./talleres.service";

export async function crearReservaController(req: Request, res: Response) {
  const data = crearReservaSchema.parse(req.body);
  const reserva = await service.crearReserva(data, req.auth!.usuarioId);
  return created(res, reserva);
}
