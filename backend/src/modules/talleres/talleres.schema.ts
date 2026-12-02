import { z } from "zod";
import { referenciaBancoSchema } from "../../shared/utils/pago-mixto";

// "mixto" no es un método real en la base (ver shared/utils/pago-mixto.ts): es
// una comodidad de UI que se descompone en 1-2 movimientos ya puros al guardar
// el ingreso en Caja (ver talleres.service.ts::crearReserva/cobrarSaldo).
// `referenciaBanco` se exige del lado del servicio (cajaService.registrarIngreso)
// solo cuando de verdad hay algo por banco — mismo patrón que
// con_sentido.schema.ts::registrarVentaSchema. Compartido entre el abono
// inicial (crearReservaSchema) y el cobro del saldo final (cobrarSaldoSchema):
// mismo shape de pago, ambas ramas necesitan ...referenciaBancoSchema.
export const pagoSchema = z.union([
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

export type PagoInput = z.infer<typeof pagoSchema>;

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
    abono: pagoSchema,
  })
  .refine((v) => v.horaFin > v.horaInicio, { message: "horaFin debe ser mayor que horaInicio", path: ["horaFin"] });

export type CrearReservaInput = z.infer<typeof crearReservaSchema>;

// Mismo shape que la parte `abono` de crearReservaSchema (ver pagoSchema) —
// cobrarSaldo (Tarea 5) valida el monto contra el saldo pendiente real del
// lado del servicio (talleres.service.ts::obtenerReserva), no aquí.
export const cobrarSaldoSchema = pagoSchema;

export type CobrarSaldoInput = z.infer<typeof cobrarSaldoSchema>;

// Tarea 10: agregar un participante a una reserva ya creada (mismo límite de
// nombre que crearReservaSchema.participantes).
export const agregarParticipanteSchema = z.object({
  nombre: z.string().trim().min(1).max(150),
});
export type AgregarParticipanteInput = z.infer<typeof agregarParticipanteSchema>;

// `participanteId` es BIGINT (ver talleres_reserva_participantes.id) — llega
// como string en la URL, z.coerce lo valida como entero positivo antes de
// usarlo en la consulta (mismo patrón que migao.schema.ts::unidadesSchema
// para itemId, otro BIGINT recibido por parámetro).
export const participanteIdParamSchema = z.object({
  participanteId: z.coerce.number().int().positive(),
});

// Mismo shape que migao.schema.ts::agregarItemSchema (revisión final, Fix 2:
// "abrir mesa"/"agregar consumo" de la mesa de un taller, servidos por
// endpoints PROPIOS de `talleres` que llaman directo a
// migaoService.crearOrden/agregarItem) — se duplica en vez de importar el
// schema del módulo migao para no abrir una frontera schema↔schema entre
// módulos; el resto del proyecto solo cruza vía *.service.ts.
const itemConsumoSchema = z.object({
  productoId: z.string().uuid(),
  cantidad: z.number().positive(),
  precioUnitario: z.number().nonnegative(),
  observaciones: z.string().trim().max(300).optional(),
});

// migao.service.ts::crearOrden no admite abrir una orden vacía (su propio
// schema exige items.min(1)) — mismo requisito acá.
export const abrirMesaSchema = z.object({
  items: z.array(itemConsumoSchema).min(1, "Agrega al menos un producto antes de abrir la mesa"),
});
export type AbrirMesaInput = z.infer<typeof abrirMesaSchema>;

export const agregarConsumoSchema = itemConsumoSchema;
export type AgregarConsumoInput = z.infer<typeof agregarConsumoSchema>;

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
