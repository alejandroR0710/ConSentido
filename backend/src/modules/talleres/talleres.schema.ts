import { z } from "zod";
import { referenciaBancoSchema } from "../../shared/utils/pago-mixto";

// "mixto" no es un método real en la base (ver shared/utils/pago-mixto.ts): es
// una comodidad de UI que se descompone en 1-2 movimientos ya puros al guardar
// el ingreso en Caja (ver talleres.service.ts::crearReserva). `referenciaBanco`
// se exige del lado del servicio (cajaService.registrarIngreso) solo cuando
// de verdad hay algo por banco — mismo patrón que con_sentido.schema.ts::registrarVentaSchema.
const abonoSchema = z.union([
  z.object({
    metodoPago: z.enum(["efectivo", "banco"]),
    monto: z.number().positive(),
    ...referenciaBancoSchema,
  }),
  z
    .object({
      metodoPago: z.literal("mixto"),
      montoEfectivo: z.number().nonnegative(),
      montoBanco: z.number().nonnegative(),
      ...referenciaBancoSchema,
    })
    .refine((v) => v.montoEfectivo + v.montoBanco > 0, {
      message: "El total del abono mixto debe ser mayor a 0",
      path: ["montoEfectivo"],
    }),
]);

export const crearReservaSchema = z
  .object({
    fecha: z.string().trim().min(1), // "YYYY-MM-DD"
    horaInicio: z.string().trim().min(1), // "HH:MM"
    horaFin: z.string().trim().min(1), // "HH:MM"
    cantidadPersonas: z.number().int().positive(),
    responsable: z.string().trim().min(1).max(150),
    descripcion: z.string().trim().max(2000).optional(),
    montoTotal: z.number().positive(),
    participantes: z.array(z.string().trim().min(1).max(150)).default([]),
    abono: abonoSchema,
  })
  .refine((v) => v.horaFin > v.horaInicio, { message: "horaFin debe ser mayor que horaInicio", path: ["horaFin"] });

export type CrearReservaInput = z.infer<typeof crearReservaSchema>;

const FECHA_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// Mismo patrón que analytics.schema.ts::analyticsRangoSchema, pero acá el
// rango es opcional de verdad: sin desde/hasta, listarReservas trae todo
// (lo que necesita, por ejemplo, un calendario que pagina en el cliente).
export const listarReservasQuerySchema = z
  .object({
    desde: z.string().regex(FECHA_REGEX, "Formato de fecha inválido (YYYY-MM-DD)").optional(),
    hasta: z.string().regex(FECHA_REGEX, "Formato de fecha inválido (YYYY-MM-DD)").optional(),
  })
  .refine((v) => (v.desde == null) === (v.hasta == null), {
    message: "Debe enviar 'desde' y 'hasta' juntos, o ninguno de los dos",
    path: ["desde"],
  });
export type ListarReservasQuery = z.infer<typeof listarReservasQuerySchema>;
