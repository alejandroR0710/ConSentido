import { z } from "zod";

const FECHA_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const reportesRangoSchema = z
  .object({
    desde: z.string().regex(FECHA_REGEX, "Formato de fecha inválido (YYYY-MM-DD)"),
    hasta: z.string().regex(FECHA_REGEX, "Formato de fecha inválido (YYYY-MM-DD)"),
  })
  .refine((d) => d.desde <= d.hasta, { message: "'desde' no puede ser posterior a 'hasta'", path: ["desde"] });
export type ReportesRangoInput = z.infer<typeof reportesRangoSchema>;

// `reportesRangoSchema.extend(...)` no compila: `.refine()` envuelve el
// ZodObject en un ZodEffects, que no tiene `.extend` (ningún otro *.schema.ts
// del backend hace `.extend()` sobre un esquema ya refinado). `z.intersection`
// logra lo mismo — valida el rango con su refine tal cual más los 3 filtros
// propios de Ventas — sin tocar el `reportesRangoSchema` que ya usa Task 2.
export const reportesVentasFiltrosSchema = z.intersection(
  reportesRangoSchema,
  z.object({
    metodo: z.enum(["efectivo", "banco"]).optional(),
    cliente: z.string().optional(),
    producto: z.string().optional(),
  }),
);
export type ReportesVentasFiltrosInput = z.infer<typeof reportesVentasFiltrosSchema>;

// Mismo patrón que `reportesVentasFiltrosSchema` arriba (z.intersection en
// vez de `.extend()`, que no compila sobre un ZodEffects ya refinado).
export const reportesGastosFiltrosSchema = z.intersection(
  reportesRangoSchema,
  z.object({
    categoriaId: z.coerce.number().int().positive().optional(),
    proveedorId: z.string().optional(),
    metodo: z.enum(["efectivo", "banco"]).optional(),
  }),
);
export type ReportesGastosFiltrosInput = z.infer<typeof reportesGastosFiltrosSchema>;

// Esquema propio (NO `reportesRangoSchema`): este reporte recibe un único
// `mes` (YYYY-MM), no un rango `desde`/`hasta` — ver reportes.service.ts::obtenerCierreCaja.
export const reportesCierreCajaSchema = z.object({
  // `(0[1-9]|1[0-2])` en vez del `\d{2}` original del brief (fix de review,
  // Finding 2): el regex anterior aceptaba `mes=2026-13` — no hay mes 13,
  // así que la comparación de strings `DATE_FORMAT(abierto_en,'%Y-%m') <= $1`
  // de `getPrimerTurnoDelRango` colaba un falso positivo lexicográfico
  // (`'2026-10' <= '2026-13'`), devolviendo un `saldo_inicial` fabricado para
  // un mes que no existe.
  mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Formato de mes inválido (YYYY-MM)"),
});
export type ReportesCierreCajaInput = z.infer<typeof reportesCierreCajaSchema>;

// Reporte "Préstamos" — esquema propio (NO `reportesRangoSchema`): sin
// filtro de fecha obligatorio (Spec: selector de destinatario, no de
// período). `destinatarioUsuarioId` es opcional y sin validar como UUID a
// propósito (mismo criterio que `proveedorId` en `reportesGastosFiltrosSchema`
// arriba) — un id con formato inválido simplemente no matchea ninguna fila
// en `getVales`, no hace falta un 400 propio para eso.
export const reportesPrestamosFiltrosSchema = z.object({
  destinatarioUsuarioId: z.string().optional(),
});
export type ReportesPrestamosFiltrosInput = z.infer<typeof reportesPrestamosFiltrosSchema>;

// Reporte "Ventas financieras" (rol Consulta financiera) — mismo rango +
// `metodo` de `reportesVentasFiltrosSchema`, más `negocio` para elegir qué
// query correr (Con Sentido reutiliza `getVentasDetalle`, Migao usa
// `getVentasMigaoDetalle` — son dos tablas distintas). "combinado" corre
// ambas y las mezcla (ver reportes.service.ts::obtenerVentasCombinadas), no
// es una tercera query propia. Sin `cliente`/`producto`: este rol solo
// filtra por fecha, negocio y método de pago (ver el pedido original).
export const reportesVentasFinancierasFiltrosSchema = z.intersection(
  reportesRangoSchema,
  z.object({
    negocio: z.enum(["con_sentido", "migao", "combinado"]),
    metodo: z.enum(["efectivo", "banco"]).optional(),
  }),
);
export type ReportesVentasFinancierasFiltrosInput = z.infer<typeof reportesVentasFinancierasFiltrosSchema>;

// Task 9 — un único endpoint `GET /reportes/:tipo/exportar` para los 7
// reportes; `tipo` restringe el param de ruta a exactamente estos 7 valores
// (mismos slugs que las 7 rutas de datos de arriba, con guión en vez de
// slash — ej. "ventas-por-tipo", no "ventas/por-tipo").
export const reportesExportarTipoSchema = z.object({
  tipo: z.enum(["resumen", "ventas", "ventas-por-tipo", "gastos", "cierre-caja", "prestamos", "conciliacion"]),
});
export type ReportesExportarTipoInput = z.infer<typeof reportesExportarTipoSchema>;
