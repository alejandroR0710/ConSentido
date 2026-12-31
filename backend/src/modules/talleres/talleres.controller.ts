import { Request, Response } from "express";
import { created, ok } from "../../shared/utils/response";
import {
  abrirMesaSchema,
  agregarConsumoSchema,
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

export async function cancelarReservaController(req: Request, res: Response) {
  await service.cancelarReserva(req.params.id, req.auth!.usuarioId);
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

// Fix 2 (revisión final): endpoints PROPIOS de `talleres` para abrir la mesa
// de una reserva y agregarle consumo — llaman directo a las funciones de
// servicio de Migao (ver talleres.service.ts::abrirMesa/agregarConsumo), sin
// pasar por las rutas públicas de Migao ni sus permisos.
export async function abrirMesaController(req: Request, res: Response) {
  const data = abrirMesaSchema.parse(req.body);
  const orden = await service.abrirMesa(req.params.id, data, req.auth!.usuarioId, req.auth!.rolIds);
  return created(res, orden);
}

export async function agregarConsumoController(req: Request, res: Response) {
  const data = agregarConsumoSchema.parse(req.body);
  const item = await service.agregarConsumo(req.params.id, data, req.auth!.usuarioId);
  return created(res, item);
}

export async function obtenerFacturaController(req: Request, res: Response) {
  const factura = await service.obtenerFactura(req.params.id);
  return ok(res, factura);
}
