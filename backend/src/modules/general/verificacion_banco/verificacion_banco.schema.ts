import { z } from "zod";

export const entradaGmailSchema = z.object({
  pagos: z
    .array(
      z.object({
        gmailId: z.string().min(1).max(64),
        pagador: z.string().min(1).max(160),
        monto: z.number().positive(),
        cuenta: z.string().regex(/^\d{4}$/),
        fechaPago: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
      }),
    )
    .max(200),
  noReconocidos: z
    .array(
      z.object({
        gmailId: z.string().min(1).max(64),
        asunto: z.string().max(300),
        extracto: z.string().max(400),
        motivo: z.string().min(1).max(40),
      }),
    )
    .max(200),
});

export type EntradaGmail = z.infer<typeof entradaGmailSchema>;
