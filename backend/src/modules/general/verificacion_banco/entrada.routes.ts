import { timingSafeEqual } from "crypto";
import { NextFunction, Request, Response, Router } from "express";
import { asyncHandler } from "../../../shared/utils/async-handler";
import { Errors } from "../../../shared/utils/app-error";
import { configBancolombia } from "./config";
import { entradaGmailSchema } from "./verificacion_banco.schema";
import { recibirDeGmail } from "./verificacion_banco.service";

// Entrada servidor a servidor (Apps Script de Gmail): secreto en `x-bancolombia-key`, fail-closed.
function exigirClave(req: Request, _res: Response, next: NextFunction) {
  const esperada = configBancolombia().clave;
  if (!esperada) return next(Errors.unauthorized("La verificación con Bancolombia no está configurada."));
  const recibida = req.headers["x-bancolombia-key"];
  const a = Buffer.from(typeof recibida === "string" ? recibida : "");
  const b = Buffer.from(esperada);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return next(Errors.unauthorized("Clave inválida."));
  }
  next();
}

export const entradaBancolombiaRouter = Router();
entradaBancolombiaRouter.use(exigirClave);

entradaBancolombiaRouter.post(
  "/pagos",
  asyncHandler(async (req: Request, res: Response) => {
    res.json(await recibirDeGmail(entradaGmailSchema.parse(req.body)));
  }),
);
