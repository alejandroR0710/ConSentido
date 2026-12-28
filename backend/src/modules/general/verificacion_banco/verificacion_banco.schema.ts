import { z } from "zod";

export const pagoGmailSchema = z.object({
  gmailId: z.string().min(1).max(64),
  pagador: z.string().min(1).max(160),
  monto: z.number().positive(),
  cuenta: z.string().regex(/^\d{4}$/),
  fechaPago: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
});

export const noReconocidoGmailSchema = z.object({
  gmailId: z.string().min(1).max(64),
  asunto: z.string().max(300),
  extracto: z.string().max(400),
  motivo: z.string().min(1).max(40),
});

/** Forma del lote completo. */
export const entradaGmailSchema = z.object({
  pagos: z.array(pagoGmailSchema).max(200),
  noReconocidos: z.array(noReconocidoGmailSchema).max(200),
});

/** Forma de arriba sin validar cada ítem: se validan uno a uno para que uno malo no tumbe el lote. */
export const loteGmailSchema = z.object({
  pagos: z.array(z.unknown()).max(200),
  noReconocidos: z.array(z.unknown()).max(200),
});

export type EntradaGmail = z.infer<typeof entradaGmailSchema>;

const idDe = (x: unknown) => String((x as { gmailId?: unknown } | null)?.gmailId ?? "?").slice(0, 64);

/** Valida ítem por ítem; los inválidos se descartan y se devuelven aparte (gmailId, para el log). */
export function validarLoteGmail(body: unknown): { entrada: EntradaGmail; descartados: string[] } {
  const lote = loteGmailSchema.parse(body);
  const entrada: EntradaGmail = { pagos: [], noReconocidos: [] };
  const descartados: string[] = [];
  for (const p of lote.pagos) {
    const r = pagoGmailSchema.safeParse(p);
    if (r.success) entrada.pagos.push(r.data); else descartados.push(idDe(p));
  }
  for (const n of lote.noReconocidos) {
    const r = noReconocidoGmailSchema.safeParse(n);
    if (r.success) entrada.noReconocidos.push(r.data); else descartados.push(idDe(n));
  }
  return { entrada, descartados };
}
