import { z } from "zod";

export const TIPOS_PENDIENTE = ["caja_ingreso", "migao_cerrar", "migao_items", "migao_abono", "con_sentido_venta"] as const;
const TIPOS_MIGAO: readonly string[] = ["migao_cerrar", "migao_items", "migao_abono"];

const id = z.number().int().positive();
const motivo = z.string().trim().min(3).max(200);

export const crearPendienteSchema = z
  .object({
    tipo: z.enum(TIPOS_PENDIENTE),
    // Migao: id de la orden (cerrar / pagar ítems) o de la parte de la cuenta (abono).
    referenciaId: z.string().trim().min(1).max(64).optional(),
    // Cuerpo exacto que habría mandado el botón de registrar; se valida con el schema del tipo.
    payload: z.unknown(),
    montoBanco: z.number().positive(),
    // Clave de idempotencia (uuid del formulario): un doble clic no crea dos pendientes.
    clave: z.string().trim().min(8).max(64),
    // Datos auxiliares que se aplican al registrar (hoy: la cotización que se está facturando).
    extra: z.object({ cotizacionId: z.string().trim().min(1).max(64).optional() }).optional(),
  })
  .refine((d) => !TIPOS_MIGAO.includes(d.tipo) || !!d.referenciaId, {
    message: "Falta la cuenta de Migao (referenciaId)",
    path: ["referenciaId"],
  });
export type CrearPendienteInput = z.infer<typeof crearPendienteSchema>;

export const elegirPagoSchema = z.object({ pagoId: id });
export const aprobarPendienteSchema = z.object({ motivo });
export const cancelarPendienteSchema = z.object({ motivo: z.string().trim().max(200).optional() });
export const cambiarPagoSchema = z.object({ movimientoId: id, pagoId: id });
export const pagosMismoMontoSchema = z.object({ movimientoId: z.coerce.number().int().positive() });
